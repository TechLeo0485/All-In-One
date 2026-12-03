/**
 * The interview summary the member copies into their own tracker, one
 * "key: value" line each, in this order:
 *
 *   role: Senior Financial Analyst, Commercial Finance
 *   company: Mozilla
 *   start: 2026-12-07 17:00 UTC
 *   end: 2026-12-07 17:30 UTC
 *   tz: America/New_York
 *   interviewer: Cameron Van Hoek
 *   interviewer role: Recruiter
 *   contact: cvanhoek@mozilla.com
 *   source: Jobright
 *   notes: Screening call.
 */
export interface InterviewCopy {
  role: string
  company: string
  /** ISO instants; written in UTC. */
  start: string
  end: string
  /** IANA zone the interview is in for the member (America/New_York by default). */
  tz: string
  interviewer: string
  interviewerRole: string
  contact: string
  source: string
  notes: string
}

export const DEFAULT_COPY_TZ = 'America/New_York'
export const DEFAULT_COPY_SOURCE = 'Jobright'
/** When the invitation doesn't say who the interviewer is: most first calls are with a recruiter. */
export const DEFAULT_INTERVIEWER_ROLE = 'Recruiter'

/**
 * Who the interview is with: every guest except the calendar's owner (the
 * candidate) and those who declined; not answered yet and maybe count.
 * Names (an address when there is no name) and addresses, comma-separated.
 */
export function interviewGuests(
  attendees: Array<{ name: string; email: string; status: string }>,
  owner: string | null
): { interviewer: string; contact: string } {
  const me = owner?.toLowerCase() ?? null
  const seen = new Set<string>()
  const guests = attendees.filter((a) => {
    const email = a.email.trim().toLowerCase()
    if (!email || email === me || a.status === 'declined' || seen.has(email)) return false
    seen.add(email)
    return true
  })
  return {
    interviewer: guests.map((a) => a.name.trim() || a.email.trim()).join(', '),
    contact: guests.map((a) => a.email.trim()).join(', ')
  }
}

/**
 * A meeting note (markdown) as plain text for the "notes" line: images and any
 * other embedded files left out, links as their text, formatting marks removed,
 * one sentence per line of the note.
 */
export function noteToText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // images (pasted ones are note-image:// links)
    .replace(/<[^>]+>/g, ' ') // stray HTML
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links: their text
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+\[[ xX]\]\s*|[-*+]\s+|\d+[.)]\s+)/, '') // headings, quotes, lists, tasks
        .replace(/(\*\*|__|~~|`)/g, '')
        .replace(/(^|\s)[*_](\S[^*_]*\S|\S)[*_](?=\s|$|[.,;:!?])/g, '$1$2') // *italic* / _italic_
        .trim()
    )
    .filter((line) => line && !/^([-*_]\s*){3,}$/.test(line)) // empty lines and rules
    .map((line) => (/[.!?:;]$/.test(line) ? line : `${line}.`))
    .join(' ')
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** "2026-12-07 17:00 UTC"; empty for a missing or unreadable time. */
export function utcStamp(iso: string): string {
  const d = new Date(iso)
  if (!iso || Number.isNaN(d.getTime())) return ''
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`
}

/** One line per field, values on a single line (line breaks and extra spaces folded). */
export function formatInterviewCopy(c: InterviewCopy): string {
  const one = (value: string): string => value.replace(/\s+/g, ' ').trim()
  return [
    ['role', c.role],
    ['company', c.company],
    ['start', utcStamp(c.start)],
    ['end', utcStamp(c.end)],
    ['tz', c.tz],
    ['interviewer', c.interviewer],
    ['interviewer role', c.interviewerRole],
    ['contact', c.contact],
    ['source', c.source],
    ['notes', c.notes]
  ]
    .map(([key, value]) => `${key}: ${one(value)}`)
    .join('\n')
}

/** What the AI is asked to find in an invitation (the rest comes from the event itself). */
export interface InterviewFacts {
  role: string
  company: string
  interviewer: string
  interviewerRole: string
  contact: string
  notes: string
}

/** Reads the AI's JSON answer, keeping only short text values of the expected fields. */
export function parseInterviewFacts(text: string): InterviewFacts {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    // Some answers wrap the JSON in prose or a code fence: take the outermost object.
    const match = /\{[\s\S]*\}/.exec(text)
    value = match ? JSON.parse(match[0]) : {}
  }
  const o = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  const field = (...keys: string[]): string => {
    for (const key of keys) {
      const v = o[key]
      if (typeof v === 'string' && v.trim() && !/^(n\/?a|none|null|unknown)$/i.test(v.trim())) return v.trim().slice(0, 300)
    }
    return ''
  }
  return {
    role: field('role', 'job_title', 'position'),
    company: field('company', 'company_name'),
    interviewer: field('interviewer', 'interviewer_name'),
    interviewerRole: field('interviewer_role', 'interviewerRole', 'interviewer_title'),
    contact: field('contact', 'interviewer_email', 'email'),
    notes: field('notes', 'note', 'summary')
  }
}
