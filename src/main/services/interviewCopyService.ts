import { createHash } from 'node:crypto'
import { safeStorage } from 'electron'
import { htmlToPlainText } from '@shared/htmlText'
import {
  DEFAULT_COPY_SOURCE,
  DEFAULT_COPY_TZ,
  DEFAULT_INTERVIEWER_ROLE,
  interviewGuests,
  noteToText,
  parseInterviewFacts,
  type InterviewCopy,
  type InterviewFacts
} from '@shared/interviewCopy'
import type { CalendarEvent, InterviewCopyResult } from '@shared/types'
import { accountRepository } from '../database/accountRepository'
import { calendarRepository } from '../database/calendarRepository'
import { eventRepository } from '../database/eventRepository'
import { noteRepository } from '../database/noteRepository'
import { settingsRepository } from '../database/settingsRepository'
import { calendarOwnerHints, ownerEmail } from '../sync/icsParser'
import { callerService } from './caller/callerService'

const KEY_SETTING = 'groq.key'
const CACHE_SETTING = 'interviewCopy.cache'
/** Answers kept, newest first: copying an interview again needs no new request. */
const CACHE_SIZE = 300
const GROQ_URL = 'https://api.groq.com/openai/v1'
/** Tried in order: Groq retires models now and then, and a retired one answers "model not found". */
const GROQ_MODELS = ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'llama-3.1-8b-instant']
const REQUEST_TIMEOUT_MS = 30_000
/** Long invitations are cut: what matters is near the top. */
const MAX_DESCRIPTION_CHARS = 6_000

type Cache = Array<{ eventId: string; hash: string; facts: InterviewFacts }>

const EMPTY_FACTS: InterviewFacts = { role: '', company: '', interviewer: '', interviewerRole: '', contact: '', notes: '' }

const INSTRUCTIONS = `You read a job interview calendar invitation and return JSON with exactly these keys:
"role": the job title being interviewed for,
"company": the hiring company (not a scheduling tool such as GoodTime, Calendly, Greenhouse, Lever or Workday),
"interviewer": full name of the person from the company who runs the interview,
"interviewer_role": that person's job title (for example "Recruiter", "Hiring Manager", "Senior Engineer"),
"contact": that person's email address.
The candidate (the calendar's owner) is never the interviewer. Prefer someone with an address at the company's own domain.
Use "" for anything the invitation does not say, including "interviewer_role" when no title is given. Never guess an email address.`

class GroqError extends Error {}

/**
 * The interview summary for the member's tracker: times from the event,
 * company and role from Teamwork when filled in there, the rest read from the
 * invitation by Groq with the member's own key (kept encrypted on this computer).
 */
class InterviewCopyService {
  hasKey(): boolean {
    return this.key() !== null
  }

  /** Checks the key with Groq, then keeps it encrypted; null removes it. */
  async setKey(key: string | null): Promise<void> {
    if (key === null) {
      settingsRepository.setInternal(KEY_SETTING, null)
      return
    }
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot store the key securely, so it was not saved.')
    const response = await fetch(`${GROQ_URL}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }).catch(() => {
      throw new Error('Groq could not be reached. Check the connection and try again.')
    })
    if (response.status === 401 || response.status === 403) throw new Error('Groq did not accept this key.')
    if (!response.ok) throw new Error(`Groq answered ${response.status}; try again in a moment.`)
    settingsRepository.setInternal(KEY_SETTING, safeStorage.encryptString(key).toString('base64'))
  }

  /** The summary of an event: read again by Groq only when its invitation changed, or when `again`. */
  async prepare(eventId: string, again = false): Promise<InterviewCopyResult> {
    const event = eventRepository.get(eventId)
    if (!event) throw new Error('This event is gone')
    const teamwork = callerService.interviewDetails(eventId)
    // Notes: the member's own note on the event, as text (images and other files left out).
    const note = noteToText(noteRepository.getForEvent(eventRepository.canonicalId(eventId))?.content ?? '')
    const base: InterviewCopy = {
      role: teamwork?.role ?? '',
      company: teamwork?.company ?? '',
      start: event.startTime,
      end: event.endTime,
      tz: DEFAULT_COPY_TZ,
      interviewer: '',
      interviewerRole: DEFAULT_INTERVIEWER_ROLE,
      contact: '',
      source: DEFAULT_COPY_SOURCE,
      notes: note
    }
    // Who it is with: the invitation's guests but the member (or, for a team interview, whose calendar
    // it came from) and those who declined.
    const guests = interviewGuests(event.attendees, this.ownerOf(event))
    base.interviewer = guests.interviewer
    base.contact = guests.contact
    const key = this.key()
    if (!key) return { copy: base, analyzed: false, keySet: false, error: null }
    const input = this.invitationText(event)
    const hash = createHash('sha256').update(input).digest('hex')
    let facts = again ? null : (this.cache().find((c) => c.eventId === eventId && c.hash === hash)?.facts ?? null)
    if (!facts) {
      try {
        facts = await this.ask(key, input)
      } catch (err) {
        return { copy: base, analyzed: false, keySet: true, error: err instanceof Error ? err.message : String(err) }
      }
      this.remember(eventId, hash, facts)
    }
    return {
      copy: {
        ...base,
        // Teamwork's company and role, when filled in, are the ones the team agreed on.
        role: base.role || facts.role,
        company: base.company || facts.company,
        // The guests when the invitation lists any; otherwise whom Groq found in its text.
        interviewer: base.interviewer || facts.interviewer,
        interviewerRole: facts.interviewerRole || DEFAULT_INTERVIEWER_ROLE,
        contact: base.contact || facts.contact,
        notes: base.notes
      },
      analyzed: true,
      keySet: true,
      error: null
    }
  }

  /**
   * The address of the calendar an event is on (the candidate): its Proton account's, the one
   * its link or name gives, else the guest on the most of its invitations. A team interview
   * looks at the calendar of whose app it came from (the copy it is an alias of).
   */
  private ownerOf(event: CalendarEvent): string | null {
    const original = eventRepository.get(eventRepository.canonicalId(event.id)) ?? event
    const calendar = original.calendarId ? calendarRepository.get(original.calendarId) : null
    if (!calendar) return null
    const account = calendar.accountId ? accountRepository.get(calendar.accountId)?.email : ''
    const hints = [...(account ? [account.toLowerCase()] : []), ...calendarOwnerHints(calendar.sourceUrl, calendar.name)]
    return ownerEmail(eventRepository.listByCalendar(calendar.id), hints)
  }

  private key(): string | null {
    const stored = settingsRepository.getInternal<string | null>(KEY_SETTING, null)
    if (!stored) return null
    try {
      return safeStorage.decryptString(Buffer.from(stored, 'base64'))
    } catch {
      return null
    }
  }

  /** What Groq reads: the invitation, and whose calendar it is (the candidate). */
  private invitationText(event: CalendarEvent): string {
    const calendar = event.calendarId ? calendarRepository.get(event.calendarId) : null
    const owner = calendar?.accountId ? accountRepository.get(calendar.accountId)?.email : ''
    const guests = event.attendees
      .map((a) => `${a.name || '(no name)'} <${a.email}>${a.isOrganizer ? ' (organizer)' : ''}`)
      .join('\n')
    const description = htmlToPlainText(event.description).slice(0, MAX_DESCRIPTION_CHARS)
    return [
      `Title: ${event.title}`,
      owner ? `Calendar owner (the candidate): ${owner}` : '',
      event.location ? `Location: ${event.location}` : '',
      guests ? `Guests:\n${guests}` : '',
      description ? `Description:\n${description}` : ''
    ]
      .filter(Boolean)
      .join('\n\n')
  }

  private async ask(key: string, invitation: string): Promise<InterviewFacts> {
    for (const [n, model] of GROQ_MODELS.entries()) {
      const response = await this.request(key, model, invitation)
      if (this.modelGone(response, await response.clone().text().catch(() => '')) && n < GROQ_MODELS.length - 1) continue
      return this.read(response)
    }
    return EMPTY_FACTS
  }

  /** A retired or unknown model, as Groq reports it. */
  private modelGone(response: Response, body: string): boolean {
    return (response.status === 404 || response.status === 400) && /model/i.test(body) && /not|decommission|exist/i.test(body)
  }

  private async request(key: string, model: string, invitation: string): Promise<Response> {
    try {
      return await fetch(`${GROQ_URL}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: INSTRUCTIONS },
            { role: 'user', content: invitation }
          ]
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch {
      throw new GroqError('Groq could not be reached, so only the event details are filled in.')
    }
  }

  private async read(response: Response): Promise<InterviewFacts> {
    if (response.status === 401 || response.status === 403) {
      throw new GroqError('Groq no longer accepts your key. Set it again in Settings → Interview info.')
    }
    if (response.status === 429) throw new GroqError("Groq's free limit is reached for now; try Read again in a minute.")
    if (!response.ok) throw new GroqError(`Groq answered ${response.status}; try Read again in a moment.`)
    const body = (await response.json().catch(() => null)) as { choices?: Array<{ message?: { content?: string } }> } | null
    const content = body?.choices?.[0]?.message?.content ?? ''
    try {
      return parseInterviewFacts(content)
    } catch {
      return EMPTY_FACTS
    }
  }

  private cache(): Cache {
    return settingsRepository.getInternal<Cache>(CACHE_SETTING, [])
  }

  private remember(eventId: string, hash: string, facts: InterviewFacts): void {
    const rest = this.cache().filter((c) => c.eventId !== eventId)
    settingsRepository.setInternal(CACHE_SETTING, [{ eventId, hash, facts }, ...rest].slice(0, CACHE_SIZE))
  }
}

export const interviewCopyService = new InterviewCopyService()
