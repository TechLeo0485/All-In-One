import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { app, BrowserWindow, dialog, net, Notification, powerMonitor, safeStorage, shell } from 'electron'
import { IPC } from '@shared/ipcChannels'
import { ASSIGNED_SOURCE_PREFIX, hostOf, isFileSource, isTeamworkSource, TEAMWORK_SOURCE_PREFIX } from '@shared/sources'
import type {
  AvailabilityBusy,
  AvailabilityPeople,
  AvailabilityPerson,
  CalendarEvent,
  EventAttendee,
  CalendarSource,
  CallerEventShare,
  CallerShareRow,
  CallerShares,
  CallerStatus,
  CallerAssignResult,
  CallerQueued,
  JobLinkSuggestion,
  TeamBoard,
  TeamBoardCaller,
  CallerCandidate,
  CallerSyncResult,
  CallerTag,
  CallerWorkspace,
  OpenEventRequest,
  TeamworkInterview
} from '@shared/types'
import { accountRepository } from '../../database/accountRepository'
import { localCalendarRepository } from '../../database/localCalendarRepository'
import { calendarRepository } from '../../database/calendarRepository'
import { eventRepository } from '../../database/eventRepository'
import { settingsRepository } from '../../database/settingsRepository'
import { makeEventId } from '../../sync/icsParser'
import { syncService } from '../../sync/syncService'
import { overviewService } from '../overview/overviewService'
import { protonAccountService } from '../proton/protonAccountService'
import { createNotification } from '../windowsIdentity'
import { buildIcs } from './icsBuilder'
import { backoff, type BusyBlock, missedSummary, queuedOutcome, teamworkHasLatest } from './syncRules'

/**
 * Connection to Teamwork (the Caller website). Any member signs in here and
 * chooses which of this app's calendars to share with a profile of their
 * workspace. Calendars stay in this app as before: links, Proton logins and
 * files never leave this computer. What is shared is only the events of a
 * shared calendar, uploaded every time that calendar syncs (Sync one, Sync
 * all, the auto-sync timer or a Proton export). Teamwork turns them into the
 * profile's interviews.
 *
 * Single events can be shared too, without their calendar: each profile gets one
 * "picked interviews" calendar on Teamwork holding just the events picked for it.
 * It is sent again whenever one of those events' calendars syncs, so a moved or
 * cancelled invitation follows; a picked event that left its calendar drops out.
 *
 * The session token is kept encrypted with the operating system's key store
 * (Electron safeStorage); it never reaches the renderer.
 */

const CONNECTION_KEY = 'caller.connection'
const TOKEN_KEY = 'caller.token'
/** Shares per workspace: slug → local calendar id → share. */
const SHARES_KEY = 'caller.shares'
const REQUEST_TIMEOUT_MS = 60_000
/** Largest calendar file Teamwork accepts. */
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
const DAY_MS = 24 * 60 * 60 * 1000

interface Connection {
  serverUrl: string
  email: string
  userName: string
  userId: string
  workspaces: CallerWorkspace[]
  workspaceSlug: string | null
  lastSyncAt: string | null
  /** Signed in with an overview account: no workspace, the overview service shows its groups. */
  overview?: boolean
}

interface StoredShare {
  connectionId: string
  profileId: string
  profileName: string
  lastUploadAt: string | null
  lastError: string | null
  eventCount: number | null
  /** Fingerprint of the last file sent: an unchanged calendar isn't sent again. */
  lastHash?: string | null
  /** The name it has on Teamwork (renamed there when it changes here). */
  name?: string
}

type SharesByWorkspace = Record<string, Record<string, StoredShare>>

/** Events picked for one profile, sent as one desktop calendar. */
interface StoredPick {
  connectionId: string
  profileName: string
  eventIds: string[]
  lastUploadAt: string | null
  lastError: string | null
  /** Fingerprint of the last file sent: unchanged picks aren't sent again. */
  lastHash?: string | null
}

/** Picks per workspace: slug → profile id → pick. */
type PicksByWorkspace = Record<string, Record<string, StoredPick>>

const PICKS_KEY = 'caller.picks'
/** Other accounts that used this computer: their shares, picks and waiting changes, by user id. */
const ACCOUNT_STASH_KEY = 'caller.accountStash'
/** The Teamwork calendar of this app: workspace and local calendar id. */
/** Before 1.2.2: one Teamwork calendar. Removed on the first rebuild. */
const TEAMWORK_CALENDAR_KEY = 'caller.teamworkCalendar'
/** One Teamwork calendar per caller (and one for unassigned interviews): `byCaller[userId | 'unassigned']`. */
const TEAMWORK_CALENDARS_KEY = 'caller.teamworkCalendars'
/** The "Teamwork · Assigned to me" calendar (shown with Mine): `{ slug, id }`. */
const ASSIGNED_CALENDAR_KEY = 'caller.assignedCalendar'
const UNASSIGNED = 'unassigned'
/** Owners' choice of how the Teamwork calendars are split. */
/** Set once the Teamwork calendars made before 1.2.6 (which all reminded) were switched to "assigned only". */
const TEAMWORK_NOTIFY_FIXED_KEY = 'caller.teamworkNotifyFixed'
/** Calendar keys of the "by bidder" view: `bidder:<userId>` (or `bidder:unknown`). */
const BIDDER_PREFIX = 'bidder:'
/** Team calendars by caller: `caller:<userId>`, and `caller:unassigned`. */
const CALLER_PREFIX = 'caller:'
const UNASSIGNED_COLOR = '#94a3b8'
type TeamworkCalendars = { slug: string; byCaller: Record<string, string> }
/** Teamwork details of the member's own events: local event id → label and link. */
const ANNOTATIONS_KEY = 'caller.annotations'
/** Done while offline, waiting to be sent (in order). */
const QUEUE_KEY = 'caller.queue'
/** The last interviews, busy time and colors Teamwork sent: shown while offline and right after a restart. */
const CACHE_KEY = 'caller.cache'
/** When this app was last connected, per workspace: what Teamwork told the member after that is summed up on reconnect. */
const ONLINE_UNTIL_KEY = 'caller.onlineUntil'
/** Missed notifications older than this aren't summed up. */
const MISSED_DAYS = 7

/** Something done while offline. `base` is what it was when done: sent only if Teamwork still says so. */
interface QueuedAction extends CallerQueued {
  slug: string
  base: string
  callerId?: string | null
  url?: string | null
  path?: string
  calendarId?: string
  color?: string
}

interface Cache {
  slug: string
  savedAt: string
  items: AppInterview[]
  busy: MemberBusy[]
  unassignedColor: string
  callers?: Array<{ userId: string; name: string; level: number | null; color: string }>
}
/** Busy time sent last, per workspace: skip sending when nothing changed. */
const BUSY_HASH_KEY = 'caller.busyHash'
/** Calendars sync in bursts; busy time is sent once they settle. */
const BUSY_DEBOUNCE_MS = 5_000
/** Calendars (and LOCAL_PICK for local events) the member turned off: slug → ids. Every other one is sent. */
const NOT_SENT_KEY = 'caller.notSent'
/** Local events go to Teamwork as one calendar, kept with the picks under this key. */
const LOCAL_PICK = 'local'
/** Picks of the added local calendars: `local:<id>`. */
const LOCAL_PICK_PREFIX = 'local:'
const isLocalPick = (key: string): boolean => key === LOCAL_PICK || key.startsWith(LOCAL_PICK_PREFIX)
/** The pick a local event goes with: its local calendar's, or the built-in Local events'. */
const localPickOf = (localCalendarId: string | null): string => (localCalendarId ? `${LOCAL_PICK_PREFIX}${localCalendarId}` : LOCAL_PICK)
/** Local events sent: from this long ago, up to a year ahead. */
const LOCAL_PAST_DAYS = 30
const LOCAL_FUTURE_DAYS = 366

/** The one role shown on a member's Teamwork calendar. */
function roleLabel(roles: string[]): string {
  if (roles.includes('admin') || roles.includes('owner')) return 'Owner'
  if (roles.includes('caller')) return 'Caller'
  if (roles.includes('bidder')) return 'Bidder'
  return 'Member'
}

/** Members and calendar managers change colors on Teamwork. */
/** Owners (and the admin, who is one too) may see the interviews by bidder. */
function isOwnerOf(membership: { roles?: string[]; isAdmin?: boolean }): boolean {
  return Boolean(membership.isAdmin) || Boolean(membership.roles?.includes('owner')) || Boolean(membership.roles?.includes('admin'))
}

function canSetColors(permissions: string[]): boolean {
  return permissions.includes('members.manage') || permissions.includes('calendar.manage')
}

/** Teamwork's "Team view in the desktop app": the whole team's interviews (Team side). */
function canSeeTeam(permissions: string[]): boolean {
  return permissions.includes('interviews.appAll')
}

/** Another member's busy time from their app (start and end only). */
interface MemberBusy {
  userId: string
  name: string
  color: string
  mine: boolean
  blocks: Array<{ start: string; end: string }>
  /** The admin only: the events behind the busy time (title, place, guests). */
  events?: BusyBlock[]
}
/** Days before and after today the Teamwork calendar holds. */
const LIVE_PAST_DAYS = 7
const LIVE_FUTURE_DAYS = 60
/** Messages arriving close together are fetched once. */
const LIVE_DEBOUNCE_MS = 500
/** After the team Sync: how long every app waits for the others to send before reloading the interviews. */
const APPS_SYNC_RELOAD_MS = 10_000
const LIVE_RETRY_MIN_MS = 2_000
const LIVE_RETRY_MAX_MS = 60_000
/** While waiting to reconnect: how often the operating system is asked whether the network is back. */
const NETWORK_CHECK_MS = 3_000
/** Teamwork pings every 25 s: this long without a byte, the stream is dead. */
const STREAM_SILENCE_MS = 70_000
/** Something didn't get through while connected: checked again after this, doubling, up to the longest. */
const RECHECK_MIN_MS = 30_000
const RECHECK_MAX_MS = 10 * 60_000
/** Resumes: PDF or Word, up to 10 MB (as Teamwork allows). */
const MAX_RESUME_BYTES = 10 * 1024 * 1024
const RESUME_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
}

/** An interview as `GET /events/app` returns it (only the fields used here). */
interface AppInterview {
  assignedToMe: boolean
  source: { connectionId: string; uid: string; recurrenceKey: string } | null
  /** Who brought it in (whose calendar it came from, or who added it); missing from older Teamwork servers. */
  bidder?: { userId: string; name: string; color: string } | null
  event: {
    id: string
    title: string
    description: string
    start: string
    end: string
    status: string
    location: string
    meetingUrl: string | null
    attendees: EventAttendee[]
    assignees: Array<{ userId: string; name: string }>
    interview: {
      profile: { fullName: string } | null
      company: { name: string } | null
      role: string | null
      round: number | null
      rounds: number | null
      lockedTo: { userId: string; name: string } | null
      /** Older Teamwork servers don't send these. */
      caller?: { userId: string; name: string; level: number | null; color: string } | null
      bidders?: Array<{ userId: string; name: string }>
      resume?: { attachmentId: string; filename: string; size: number } | null
      link?: { url: string; site: string; sharedBy: string | null; sharedAt: string } | null
      canManageResume?: boolean
      canEditDetails?: boolean
      canAssign?: boolean
    } | null
  }
}

type Annotations = Record<string, { label: string; url: string; interviewId?: string }>

/** A calendar as Teamwork returns it after an upload. */
interface ServerCalendar {
  id: string
  status: 'active' | 'error' | 'disabled'
  lastError: string | null
  eventCount: number
  profile: { id: string; fullName: string } | null
}

const EMPTY: Connection = { serverUrl: '', email: '', userName: '', userId: '', workspaces: [], workspaceSlug: null, lastSyncAt: null }

class CallerError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    /** Teamwork could not be reached at all (no answer): what was being done can wait and go later. */
    readonly network = false
  ) {
    super(message)
    this.name = 'CallerError'
  }
}

/**
 * "https://teamwork.example.com/" → "https://teamwork.example.com". Plain http
 * is allowed for self-hosted addresses; the sign-in then travels unencrypted,
 * which the Teamwork page points out.
 */
function normalizeServerUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new CallerError('Enter the address of the Teamwork website, like https://teamwork.example.com')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new CallerError('The Teamwork address must start with https:// or http://')
  }
  return url.origin
}

/**
 * The address Teamwork actually answers at: an http address that redirects to
 * https (or a www/apex hop) becomes the final one, so the sign-in and every
 * later call go there directly.
 */
async function resolveServerUrl(serverUrl: string): Promise<string> {
  try {
    const response = await fetch(`${serverUrl}/api/health`, { redirect: 'follow', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    return new URL(response.url || serverUrl).origin
  } catch {
    throw new CallerError('Teamwork could not be reached. Check the address and the internet connection.')
  }
}

/** Where a calendar comes from, for the list: "Proton · Work", a web host, or "File". */
function sourceLabel(calendar: CalendarSource): string {
  if (calendar.accountId) {
    const account = accountRepository.get(calendar.accountId)
    return `Proton · ${account?.label ?? 'account'}`
  }
  if (isFileSource(calendar.sourceUrl)) return 'File'
  return hostOf(calendar.sourceUrl) ?? 'Link'
}

/**
 * A calendar's name on Teamwork: a Proton calendar goes by its account's label
 * (every Proton account's first calendar is "My calendar"), with the calendar's
 * own name when the account has several; others by their name.
 */
function teamworkName(calendar: CalendarSource): string {
  const name = calendar.name.trim() || 'Calendar'
  if (!calendar.accountId) return name.slice(0, 80)
  const label = accountRepository.get(calendar.accountId)?.label.trim()
  if (!label) return name.slice(0, 80)
  const single = calendarRepository.list().filter((c) => c.accountId === calendar.accountId).length <= 1
  return (single || name === label ? label : `${label} · ${name}`).slice(0, 80)
}

class CallerService {
  /** Uploads per calendar, one after another, so two syncs never race. */
  private uploads = new Map<string, Promise<void>>()

  constructor() {
    // Every successful sync of a shared calendar uploads it.
    syncService.onCalendarSynced((calendar, ics) => {
      void this.uploadShared(calendar, ics)
      void this.uploadPicksOf(calendar.id)
      // A calendar not on Teamwork yet (new, or added while offline): shared now, then sent.
      const slug = this.connection().workspaceSlug
      if (slug && this.token() && !this.allShares()[slug]?.[calendar.id] && this.wantsSent(slug, calendar)) {
        void this.ensureShares(slug).catch((err) => console.warn('[teamwork] calendar not shared:', errorText(err)))
      }
    })
  }

  // ---------------------------------------------------------------------------
  // Busy time: every calendar not shared with a profile goes to Teamwork as
  // start and end times only, so whoever assigns sees when the member is busy.

  private busyTimer: NodeJS.Timeout | null = null
  /** The workspace's Unassigned color (Teamwork's calendar colors). */
  private unassignedColor = UNASSIGNED_COLOR
  private colorsTimer: NodeJS.Timeout | null = null

  /**
   * Changes the Teamwork color behind one of the Teamwork calendars: the
   * caller's member color, or the workspace's Unassigned color. Everyone sees it.
   */
  async setColor(calendarId: string, color: string): Promise<{ queued: boolean }> {
    const slug = this.requireWorkspace()
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw new CallerError('Pick a color.')
    const stored = settingsRepository.getInternal<TeamworkCalendars | null>(TEAMWORK_CALENDARS_KEY, null)
    const key = Object.entries(stored?.slug === slug ? stored.byCaller : {}).find(([, id]) => id === calendarId)?.[0]
    if (!key) throw new CallerError('This is not a Teamwork calendar.')
    const queue = (): { queued: boolean } => {
      const name = (calendarRepository.get(calendarId)?.name ?? 'Teamwork').replace(/^Teamwork · /, '')
      this.enqueue({
        slug,
        kind: 'color',
        label: `Color of ${name}`,
        interviewId: null,
        calendarId,
        color: color.toLowerCase(),
        base: (calendarRepository.get(calendarId)?.color ?? '').toLowerCase()
      })
      return { queued: true }
    }
    if (!this.liveUp) return queue()
    try {
      await this.sendColor(slug, key, color)
    } catch (err) {
      if (err instanceof CallerError && err.network) return queue()
      throw err
    }
    await this.refreshInterviews(slug)
    return { queued: false }
  }

  private async sendColor(slug: string, rawKey: string, color: string): Promise<void> {
    const key = rawKey.startsWith(BIDDER_PREFIX)
      ? rawKey.slice(BIDDER_PREFIX.length)
      : rawKey.startsWith(CALLER_PREFIX)
        ? rawKey.slice(CALLER_PREFIX.length)
        : rawKey
    if (key === 'unknown') throw new CallerError('This calendar has no member to color.')
    try {
      if (key === UNASSIGNED) {
        await this.request(`/workspaces/${slug}/calendar/colors`, { method: 'PUT', body: { unassigned: color.toLowerCase() } })
      } else {
        await this.request(`/workspaces/${slug}/members/${encodeURIComponent(key)}`, { method: 'PATCH', body: { color: color.toLowerCase() } })
      }
    } catch (err) {
      if (err instanceof CallerError && err.status === 403) {
        throw new CallerError('Only owners, the admin and calendar managers change colors on Teamwork.')
      }
      throw err
    }
  }

  /** What this member may do here, and the workspace's Unassigned color (read on every full load). */
  private async refreshWorkspaceInfo(slug: string): Promise<void> {
    const [ctx, colors, members] = await Promise.all([
      this.request<{ membership: { permissions: string[]; roles?: string[]; isAdmin?: boolean } }>(`/workspaces/${slug}`),
      this.request<{ unassigned: string }>(`/workspaces/${slug}/calendar/colors`).catch(() => null),
      // The Team view's columns: every caller, with level and color (members who may list members).
      this.request<Array<{ userId: string; name: string; roles: string[]; callerLevel: number | null; status: string; color: string; avatar?: string | null }>>(
        `/workspaces/${slug}/members`
      ).catch(() => null)
    ])
    if (members) {
      this.callers = members
        .filter((m) => m.status === 'active' && m.roles.includes('caller'))
        .map((m) => ({ userId: m.userId, name: m.name, level: m.callerLevel ?? null, color: m.color }))
      this.members = members
        .filter((m) => m.status === 'active')
        .map((m) => ({ userId: m.userId, name: m.name, color: m.color, role: roleLabel(m.roles), avatar: m.avatar ?? null }))
    }
    if (colors?.unassigned && /^#[0-9a-f]{6}$/i.test(colors.unassigned)) this.unassignedColor = colors.unassigned
    const can = canSetColors(ctx.membership.permissions)
    const owner = isOwnerOf(ctx.membership)
    const team = canSeeTeam(ctx.membership.permissions)
    const c = this.connection()
    if (
      c.workspaces.some(
        (w) => w.slug === slug && (w.canSetColors !== can || Boolean(w.isOwner) !== owner || Boolean(w.canSeeTeam) !== team)
      )
    ) {
      this.saveConnection({
        workspaces: c.workspaces.map((w) => (w.slug === slug ? { ...w, canSetColors: can, isOwner: owner, canSeeTeam: team } : w))
      })
      // Allowed or no longer allowed to see the team: the Team calendars come or go.
      if (this.interviewsById.size) this.rebuildTeamwork(slug)
    }
  }
  private busyMembers: MemberBusy[] = []
  private busyRefreshTimer: NodeJS.Timeout | null = null

  private scheduleBusy(): void {
    if (this.busyTimer) clearTimeout(this.busyTimer)
    this.busyTimer = setTimeout(() => {
      this.busyTimer = null
      void this.sendBusy().catch((err) => {
        console.warn('[teamwork] busy time not sent:', errorText(err))
        const slug = this.connection().workspaceSlug
        if (slug && this.liveUp) this.scheduleRecheck(slug)
      })
    }, BUSY_DEBOUNCE_MS)
  }

  /**
   * The member's busy time: none any more. Every event goes to Teamwork as an
   * interview, so there is nothing left to send as busy; an empty list clears
   * what earlier versions sent.
   */
  private busyBlocks(_slug: string): BusyBlock[] {
    return []
  }

  /** Sends the member's busy time to the chosen workspace (only when it changed, unless `force`). */
  private async sendBusy(force = false): Promise<void> {
    const slug = this.connection().workspaceSlug
    if (!slug || !this.token()) return
    const blocks = this.busyBlocks(slug)
    const hash = fingerprint(JSON.stringify(blocks))
    const sent = settingsRepository.getInternal<Record<string, string>>(BUSY_HASH_KEY, {})
    if (!force && sent[slug] === hash) return
    await this.request(`/workspaces/${slug}/calendar/busy`, { method: 'PUT', body: { blocks, hash } })
    settingsRepository.setInternal(BUSY_HASH_KEY, { ...sent, [slug]: hash })
  }

  /** Other members' busy time, for members who assign or see every interview (others get none). */
  private async refreshBusy(slug: string): Promise<void> {
    const from = new Date(Date.now() - LIVE_PAST_DAYS * DAY_MS).toISOString()
    const to = new Date(Date.now() + LIVE_FUTURE_DAYS * DAY_MS).toISOString()
    try {
      this.busyMembers = await this.request<MemberBusy[]>(
        `/workspaces/${slug}/calendar/busy?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
      )
    } catch (err) {
      if (!(err instanceof CallerError && (err.status === 403 || err.status === 404))) throw err
      this.busyMembers = []
    }
  }

  // ---------------------------------------------------------------------------
  // Live updates from Teamwork (Server-Sent Events)

  private live: AbortController | null = null
  private lastEventId: string | null = null
  private interviewsById = new Map<string, AppInterview>()
  private pendingIds = new Set<string>()
  private pendingAssigned = new Set<string>()
  /** Interviews Teamwork flagged as just come in (the member is an owner). */
  private pendingNew = new Set<string>()
  /** Shows an event's details in the app's window (set at startup). */
  private openEventInApp: ((request: OpenEventRequest) => void) | null = null
  private pendingTimer: NodeJS.Timeout | null = null

  /**
   * Opens the live connection to the chosen workspace (if signed in): the
   * Teamwork calendar is filled once, then only what Teamwork says changed is
   * fetched. Reconnects by itself, catching up on what it missed.
   */
  /** The stream to Teamwork is open right now. */
  private liveUp = false
  private lastCheckedAt: string | null = null
  /** Wakes the retry wait at once (network back, computer awake). */
  private wakeRetry: (() => void) | null = null
  private powerHooked = false

  private setLiveUp(up: boolean): void {
    if (this.liveUp === up) return
    const slug = this.connection().workspaceSlug
    if (!up && slug) this.markOnline(slug)
    this.liveUp = up
    this.notifyChanged()
  }

  private notifyChanged(): void {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.callerChanged)
  }

  startLive(): void {
    if (!this.powerHooked) {
      this.powerHooked = true
      // Waking from sleep: the stream died meanwhile; reconnect at once instead of waiting out the backoff.
      powerMonitor.on('resume', () => this.wakeRetry?.())
    }
    if (this.live) return
    const c = this.connection()
    if (!c.serverUrl || !this.token() || !c.workspaceSlug) return
    // Until Teamwork answers (or while it can't be reached): what it said last time.
    if (this.interviewsById.size === 0) this.loadCache(c.workspaceSlug)
    const abort = new AbortController()
    this.live = abort
    void this.runLive(c.workspaceSlug, abort.signal)
  }

  stopLive(): void {
    this.live?.abort()
    this.live = null
    this.clearRecheck()
    this.setLiveUp(false)
    if (this.pendingTimer) clearTimeout(this.pendingTimer)
    this.pendingTimer = null
    this.pendingIds.clear()
    this.pendingAssigned.clear()
    this.pendingNew.clear()
  }

  /**
   * The events in this app that show Teamwork interviews assigned to the member
   * (not cancelled): reminded of like any event, whatever their calendar's
   * reminder setting, in the Callers and the Bidders view alike.
   */
  assignedEventIds(): ReadonlySet<string> {
    const ids = new Set<string>()
    for (const i of this.interviewsById.values()) {
      if (!i.assignedToMe || i.event.status === 'cancelled') continue
      const eventId = this.eventIdByInterview[i.event.id]
      if (eventId) ids.add(eventId)
    }
    return ids
  }

  /** How a notification opens an interview in the app's window. */
  setOpenEvent(open: (request: OpenEventRequest) => void): void {
    this.openEventInApp = open
  }

  private restartLive(): void {
    this.stopLive()
    this.lastEventId = null
    this.interviewsById.clear()
    this.startLive()
  }

  /**
   * Holds the live stream open and, every time it opens (sign-in, another
   * workspace, a dropped connection, waking up, the network back), checks
   * everything against Teamwork: reloads the interviews and busy time, and
   * sends again whatever Teamwork doesn't hold in its latest copy. Between
   * opens, only what Teamwork says changed is fetched. No polling.
   */
  private async runLive(slug: string, signal: AbortSignal): Promise<void> {
    let delay = LIVE_RETRY_MIN_MS
    let loaded = false
    while (!signal.aborted) {
      const { serverUrl } = this.connection()
      const token = this.token()
      if (!serverUrl || !token) break
      // This connection only: ended by the watchdog when it goes quiet, or with the whole loop.
      const attempt = new AbortController()
      const endAttempt = (): void => attempt.abort()
      signal.addEventListener('abort', endAttempt)
      let lastByteAt = Date.now()
      // Teamwork sends something at least every 25 s. Silence for longer means the
      // connection died without either side being told (sleep, a network switch):
      // reconnect, catching up on what was missed, instead of waiting forever.
      const watchdog = setInterval(() => {
        if (Date.now() - lastByteAt > STREAM_SILENCE_MS) attempt.abort()
      }, 10_000)
      try {
        const response = await fetch(`${serverUrl}/api/workspaces/${slug}/stream`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Origin: serverUrl,
            Accept: 'text/event-stream',
            'X-App-Version': app.getVersion(),
            ...(this.lastEventId ? { 'Last-Event-ID': this.lastEventId } : {})
          },
          signal: attempt.signal
        })
        if (response.status === 401) {
          this.saveToken(null)
          break
        }
        if (response.status === 426) {
          // Too old for Teamwork: stop here (no retries) until the app is updated; nothing is lost.
          this.setUpdateRequired(await this.updateMessage(response))
          break
        }
        if (!response.ok || !response.body) throw new Error(`Teamwork answered ${response.status}`)
        delay = LIVE_RETRY_MIN_MS
        this.setLiveUp(true)
        loaded = true
        void this.reconcile(slug)
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          lastByteAt = Date.now()
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
          let end: number
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            this.onLiveMessage(slug, buffer.slice(0, end))
            buffer = buffer.slice(end + 2)
          }
        }
      } catch (err) {
        if (signal.aborted) break
        console.warn('[teamwork] live connection dropped:', attempt.signal.aborted ? 'it went quiet' : errorText(err))
      } finally {
        clearInterval(watchdog)
        signal.removeEventListener('abort', endAttempt)
      }
      this.setLiveUp(false)
      if (signal.aborted) break
      // No stream yet (Teamwork down, or an older server): still show what can be loaded.
      if (!loaded) {
        loaded = true
        await this.refreshInterviews(slug).catch((err) => console.warn('[teamwork] first load failed:', errorText(err)))
      }
      await this.waitToRetry(delay, signal)
      delay = Math.min(delay * 2, LIVE_RETRY_MAX_MS)
    }
  }

  /** One Server-Sent Events message: `id:`, `event:` and `data:` lines. */
  private onlineMarkedAt = 0

  private onLiveMessage(slug: string, block: string): void {
    if (Date.now() - this.onlineMarkedAt > 60_000) this.markOnline(slug)
    let event = 'message'
    let data = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('id:')) this.lastEventId = line.slice(3).trim()
      else if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    if (event === 'apps.sync') {
      // The admin asked every app for its current state: what Teamwork lacks is sent from the copy
      // this app has, without downloading anyone's calendars again.
      // Then, once every app has had time to send, the interviews Teamwork made of it all are
      // loaded again, so every app shows the same.
      void this.reconcile(slug, { fromCopies: true }).finally(() => {
        setTimeout(() => {
          if (this.connection().workspaceSlug === slug) void this.refreshInterviews(slug).catch(() => undefined)
        }, APPS_SYNC_RELOAD_MS)
      })
      return
    }
    if (event === 'resync') {
      // Teamwork restarted, or this app missed more than it keeps: check everything (as on every reconnect).
      void this.reconcile(slug)
      return
    }
    if (event === 'colors.changed') {
      if (this.colorsTimer) return
      this.colorsTimer = setTimeout(() => {
        this.colorsTimer = null
        void this.refreshInterviews(slug).catch((err) => console.warn('[teamwork] colors update failed:', errorText(err)))
      }, LIVE_DEBOUNCE_MS)
      return
    }
    if (event === 'busy.changed') {
      if (this.busyRefreshTimer) return
      this.busyRefreshTimer = setTimeout(() => {
        this.busyRefreshTimer = null
        void this.refreshBusy(slug)
          .then(() => this.rebuildTeamwork(slug))
          .catch((err) => console.warn('[teamwork] busy time update failed:', errorText(err)))
      }, LIVE_DEBOUNCE_MS)
      return
    }
    if (event !== 'interviews.changed' || !data) return
    try {
      const message = JSON.parse(data) as { ids?: string[]; assignedToYou?: string[]; newForYou?: string[] }
      for (const id of message.ids ?? []) this.pendingIds.add(id)
      for (const id of message.assignedToYou ?? []) this.pendingAssigned.add(id)
      for (const id of message.newForYou ?? []) this.pendingNew.add(id)
    } catch {
      return
    }
    if (!this.pendingTimer) this.pendingTimer = setTimeout(() => void this.flushLive(slug), LIVE_DEBOUNCE_MS)
  }

  /**
   * Waits before reconnecting; ends early when the computer wakes or the
   * network comes back (the operating system is asked every few seconds,
   * no request is made).
   */
  private waitToRetry(delay: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let wasOnline = net.isOnline()
      const done = (): void => {
        clearTimeout(timer)
        clearInterval(watch)
        signal.removeEventListener('abort', done)
        if (this.wakeRetry === done) this.wakeRetry = null
        resolve()
      }
      const timer = setTimeout(done, delay)
      const watch = setInterval(() => {
        const online = net.isOnline()
        if (online && !wasOnline) done()
        wasOnline = online
      }, NETWORK_CHECK_MS)
      signal.addEventListener('abort', done)
      this.wakeRetry = done
    })
  }

  private reconciling = false
  private reconcileAgain = false
  private recheckTimer: NodeJS.Timeout | null = null
  private recheckTries = 0

  /**
   * While connected, something didn't get through (a send failed, an upload
   * erred): the full check runs again after a wait that doubles each time.
   * A reconnect runs it at once anyway.
   */
  private scheduleRecheck(slug: string, soon = false): void {
    if (this.recheckTimer) clearTimeout(this.recheckTimer)
    const delay = soon ? 5_000 : backoff(this.recheckTries, RECHECK_MIN_MS, RECHECK_MAX_MS)
    if (!soon) this.recheckTries++
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null
      if (this.liveUp && this.connection().workspaceSlug === slug) void this.reconcile(slug)
    }, delay)
  }

  private clearRecheck(): void {
    if (this.recheckTimer) clearTimeout(this.recheckTimer)
    this.recheckTimer = null
    this.recheckTries = 0
  }

  /**
   * Checks everything against Teamwork: the interviews and busy time shown
   * here, and what Teamwork holds of this member's shared calendars, picked
   * events and busy time (by the fingerprint the app sent with each). What
   * Teamwork doesn't hold in its latest copy is sent again. One at a time;
   * asked again meanwhile, it runs once more after.
   */
  private async reconcile(slug: string, opts: { fromCopies?: boolean } = {}): Promise<void> {
    if (this.reconciling) {
      this.reconcileAgain = true
      // A full check asked meanwhile wins over a copies-only one.
      if (!opts.fromCopies) this.reconcileFull = true
      return
    }
    this.reconcileFull = !opts.fromCopies
    this.reconciling = true
    try {
      do {
        this.reconcileAgain = false
        let ok = true
        const step = (what: string) => (err: unknown) => {
          ok = false
          console.warn(`[teamwork] ${what}:`, errorText(err))
        }
        await this.refreshInterviews(slug).catch(step('reload failed'))
        await this.notifyMissed(slug).catch(step('missed notifications not read'))
        if (!(await this.flushQueue(slug))) ok = false
        await this.ensureShares(slug).catch(step('sharing calendars failed'))
        const fromCopies = !this.reconcileFull
        this.reconcileFull = false
        await this.reconcileUploads(slug, fromCopies).catch(step('check of shared calendars failed'))
        await this.reconcileBusy(slug).catch(step('check of busy time failed'))
        this.lastCheckedAt = new Date().toISOString()
        if (ok) this.markOnline(slug)
        this.notifyChanged()
        // Something didn't get through: try again in a while (sooner when the connection reopens).
        if (ok) this.clearRecheck()
        else this.scheduleRecheck(slug)
      } while (this.reconcileAgain && this.connection().workspaceSlug === slug)
    } finally {
      this.reconciling = false
    }
  }

  /** Shared calendars and picks Teamwork doesn't hold in the copy last sent: sent again. */
  /** Set when a full check (one that may download calendars) is due. */
  private reconcileFull = false

  /** Where the last file sent of each calendar is kept, to send again without downloading it. */
  private copyFile(calendarId: string): string {
    return join(app.getPath('userData'), 'teamwork-sent', `${calendarId.replace(/[^A-Za-z0-9_-]/g, '_')}.ics`)
  }

  private async readCopy(calendarId: string): Promise<string | null> {
    return readFile(this.copyFile(calendarId), 'utf8').catch(() => null)
  }

  /**
   * Shared calendars and picks Teamwork doesn't hold in the copy last sent:
   * sent again, from the copy this app kept; without one, the calendar syncs
   * first (unless `fromCopies`: then it waits for its own next sync).
   */
  private async reconcileUploads(slug: string, fromCopies = false): Promise<void> {
    const shares = this.allShares()[slug] ?? {}
    const picks = this.allPicks()[slug] ?? {}
    if (Object.keys(shares).length === 0 && Object.keys(picks).length === 0) return
    const userId = this.connection().userId
    const server = await this.request<Array<{ id: string; provider: string; sharedBy: { id: string } | null; clientHash?: string | null }>>(
      `/workspaces/${slug}/calendar/connections`
    )
    const byId = new Map(server.filter((c) => c.provider === 'desktop' && c.sharedBy?.id === userId).map((c) => [c.id, c]))
    const resync: CalendarSource[] = []
    for (const [localId, share] of Object.entries(shares)) {
      // Not listed: probably removed on the website. Only a definite "not found" when sending
      // (uploadShared) stops sharing here, so a short or failed list never drops a share.
      const held = byId.get(share.connectionId)
      if (teamworkHasLatest(held, share)) continue
      const calendar = calendarRepository.get(localId)
      if (!calendar) continue
      // Teamwork's copy differs: whatever was recorded as sent, send it again.
      this.saveShare(slug, localId, { ...share, lastHash: null })
      const copy = await this.readCopy(localId)
      if (copy) await this.uploadShared(calendar, copy)
      else if (!fromCopies) resync.push(calendar)
    }
    if (resync.length) await this.syncLocal(resync).catch((err) => console.warn('[teamwork] resync failed:', errorText(err)))
    for (const [profileId, pick] of Object.entries(picks)) {
      const held = byId.get(pick.connectionId)
      if (teamworkHasLatest(held, pick)) continue
      this.savePick(slug, profileId, { ...pick, lastHash: null })
      await this.uploadPick(slug, profileId)
    }
  }

  /** Busy time Teamwork doesn't hold in its latest copy: sent again. */
  private async reconcileBusy(slug: string): Promise<void> {
    const held = await this.request<{ hash: string | null }>(`/workspaces/${slug}/calendar/busy/mine`)
    const hash = fingerprint(JSON.stringify(this.busyBlocks(slug)))
    if (held.hash === hash) return
    await this.sendBusy(true)
  }

  // ---------------------------------------------------------------------------
  // Offline: what Teamwork said last (cache), what was done here (queue), what was missed

  private cachedAt: string | null = null
  private cacheTimer: NodeJS.Timeout | null = null

  /** Saves Teamwork's state shortly after it changes (several changes, one write). */
  private scheduleCacheSave(slug: string): void {
    if (this.cacheTimer) clearTimeout(this.cacheTimer)
    this.cacheTimer = setTimeout(() => {
      this.cacheTimer = null
      if (this.connection().workspaceSlug !== slug || this.interviewsById.size === 0) return
      const cache: Cache = {
        slug,
        savedAt: new Date().toISOString(),
        items: [...this.interviewsById.values()],
        busy: this.busyMembers,
        unassignedColor: this.unassignedColor,
        callers: this.callers
      }
      settingsRepository.setInternal(CACHE_KEY, cache)
      this.cachedAt = cache.savedAt
    }, 1_000)
  }

  /** Shows what Teamwork said last time, until it answers again. */
  private loadCache(slug: string): void {
    const cache = settingsRepository.getInternal<Cache | null>(CACHE_KEY, null)
    if (!cache || cache.slug !== slug) return
    this.interviewsById = new Map(cache.items.map((i) => [i.event.id, i]))
    this.busyMembers = cache.busy ?? []
    if (cache.unassignedColor) this.unassignedColor = cache.unassignedColor
    if (cache.callers) this.callers = cache.callers
    this.cachedAt = cache.savedAt
    this.rebuildTeamwork(slug)
  }

  private queue(): QueuedAction[] {
    return settingsRepository.getInternal<QueuedAction[] | null>(QUEUE_KEY, null) ?? []
  }

  private saveQueue(list: QueuedAction[]): void {
    settingsRepository.setInternal(QUEUE_KEY, list)
    this.notifyChanged()
  }

  private enqueue(action: Omit<QueuedAction, 'id' | 'createdAt'>): void {
    this.saveQueue([...this.queue(), { ...action, id: randomUUID(), createdAt: new Date().toISOString() }])
    // Connected but the send didn't get through: don't wait for the next reconnect.
    if (this.liveUp) this.scheduleRecheck(action.slug, true)
  }

  cancelQueued(id: string): CallerStatus {
    this.saveQueue(this.queue().filter((q) => q.id !== id))
    return this.status()
  }

  /** What Teamwork says now for what an action changes; null when the interview is gone. */
  private currentOf(a: Pick<QueuedAction, 'kind' | 'interviewId' | 'calendarId'>): string | null {
    if (a.kind === 'color') return a.calendarId ? (calendarRepository.get(a.calendarId)?.color ?? '').toLowerCase() : null
    const i = a.interviewId ? this.interviewsById.get(a.interviewId) : undefined
    if (!i) return null
    const d = i.event.interview
    if (a.kind === 'assign') return d?.caller?.userId ?? i.event.assignees[0]?.userId ?? ''
    if (a.kind === 'link') return d?.link?.url ?? ''
    return d?.resume?.attachmentId ?? ''
  }

  /**
   * Sends what was done here while offline, in order. Each goes only if
   * Teamwork still says what it said when it was done; if someone changed it
   * meanwhile, it isn't overwritten: it's dropped and the member is told.
   * Teamwork unreachable again: the rest waits for the next connection.
   */
  private async flushQueue(slug: string): Promise<boolean> {
    for (const a of this.queue().filter((q) => q.slug === slug)) {
      if (!this.queue().some((q) => q.id === a.id)) continue // cancelled meanwhile
      const outcome = queuedOutcome(a, this.currentOf(a))
      // Already so on Teamwork (it got through before the app could note it, e.g. a crash): done.
      if (outcome === 'done') {
        this.saveQueue(this.queue().filter((q) => q.id !== a.id))
        continue
      }
      if (outcome === 'gone') {
        this.dropQueued(a, a.kind === 'color' ? 'that calendar is gone.' : 'the interview is no longer on Teamwork.')
        continue
      }
      if (outcome === 'changed') {
        this.dropQueued(a, 'someone changed it on Teamwork meanwhile, so it was not overwritten.')
        continue
      }
      try {
        if (a.kind === 'assign') {
          const result = await this.sendAssign(slug, a.interviewId!, a.callerId ?? null, false)
          if (!result.ok) {
            this.dropQueued(a, `${result.locked} Do it again now that you're online.`)
            continue
          }
        } else if (a.kind === 'link') {
          await this.sendLink(slug, a.interviewId!, a.url ?? null)
        } else if (a.kind === 'resume') {
          await this.sendResume(slug, a.interviewId!, a.path!)
        } else {
          const stored = settingsRepository.getInternal<TeamworkCalendars | null>(TEAMWORK_CALENDARS_KEY, null)
          const key = Object.entries(stored?.slug === slug ? stored.byCaller : {}).find(([, id]) => id === a.calendarId)?.[0]
          if (!key) {
            this.dropQueued(a, 'that calendar is gone.')
            continue
          }
          await this.sendColor(slug, key, a.color!)
          await this.refreshInterviews(slug)
        }
        this.saveQueue(this.queue().filter((q) => q.id !== a.id))
      } catch (err) {
        // Unreachable again: the rest waits, in order, for the next try.
        if (err instanceof CallerError && (err.network || err.status === 426)) return false
        this.dropQueued(a, errorText(err))
      }
    }
    return true
  }

  private dropQueued(a: QueuedAction, reason: string): void {
    this.saveQueue(this.queue().filter((q) => q.id !== a.id))
    if (!Notification.isSupported()) return
    createNotification({ title: 'Not sent to Teamwork', body: `${a.label}: ${reason}` }).show()
  }

  private markOnline(slug: string): void {
    this.onlineMarkedAt = Date.now()
    const all = settingsRepository.getInternal<Record<string, string> | null>(ONLINE_UNTIL_KEY, null) ?? {}
    settingsRepository.setInternal(ONLINE_UNTIL_KEY, { ...all, [slug]: new Date().toISOString() })
  }

  /**
   * After being away: one desktop notification summing up what Teamwork told
   * the member meanwhile (unread, from the last week). Clicking opens them.
   */
  private async notifyMissed(slug: string): Promise<void> {
    const since = (settingsRepository.getInternal<Record<string, string> | null>(ONLINE_UNTIL_KEY, null) ?? {})[slug]
    if (!since) return
    const page = await this.request<{ items: Array<{ type: string; readAt: string | null; createdAt: string }> }>(
      `/workspaces/${slug}/notifications?unread=true&limit=50`
    )
    const line = missedSummary(page.items, since, Date.now(), MISSED_DAYS)
    if (!line || !Notification.isSupported()) return
    const notification = createNotification({ title: 'While you were away', body: line })
    notification.on('click', () => void shell.openExternal(`${this.connection().serverUrl}/app/${slug}/notifications`))
    notification.show()
  }

  /** Fetches just the interviews Teamwork said changed. */
  private async flushLive(slug: string): Promise<void> {
    this.pendingTimer = null
    const ids = [...this.pendingIds]
    const assigned = new Set(this.pendingAssigned)
    const fresh = new Set(this.pendingNew)
    this.pendingIds.clear()
    this.pendingAssigned.clear()
    this.pendingNew.clear()
    if (ids.length === 0) return
    const arrived: AppInterview[] = []
    try {
      for (let i = 0; i < ids.length; i += 200) {
        const page = await this.request<{ items: AppInterview[]; removed: string[] }>(
          `/workspaces/${slug}/events/app?ids=${ids.slice(i, i + 200).join(',')}`
        )
        for (const id of page.removed) this.interviewsById.delete(id)
        for (const item of page.items) {
          const before = this.interviewsById.get(item.event.id)
          this.interviewsById.set(item.event.id, item)
          if (assigned.has(item.event.id) && item.assignedToMe) this.notifyAssigned(slug, item)
          else if (fresh.has(item.event.id) && this.stillNew(item)) arrived.push(item)
          else if (before && item.assignedToMe && this.resumeAdded(before, item)) this.notifyResume(item)
        }
      }
      this.rebuildTeamwork(slug)
      // After the rebuild, so a click finds the interview's event in the calendar.
      if (arrived.length) this.notifyArrived(slug, arrived)
    } catch (err) {
      console.warn('[teamwork] update failed:', errorText(err))
    }
  }

  /** Loads every interview in the Teamwork calendar's window (first connection, or a resync). */
  private async refreshInterviews(slug: string): Promise<void> {
    const from = Date.now() - LIVE_PAST_DAYS * DAY_MS
    const to = Date.now() + LIVE_FUTURE_DAYS * DAY_MS
    const load = (start: number, end: number) =>
      this.request<{ items: AppInterview[]; truncated?: boolean }>(
        `/workspaces/${slug}/events/app?from=${encodeURIComponent(new Date(start).toISOString())}&to=${encodeURIComponent(new Date(end).toISOString())}`
      )
    const page = await load(from, to)
    let items = page.items
    // More than one answer holds: load the window a week at a time, so nothing is left out.
    if (page.truncated) {
      const byId = new Map<string, AppInterview>()
      for (let start = from; start < to; start += 7 * DAY_MS) {
        for (const item of (await load(start, Math.min(start + 7 * DAY_MS, to))).items) byId.set(item.event.id, item)
      }
      items = [...byId.values()]
    }
    this.interviewsById = new Map(items.map((i) => [i.event.id, i]))
    await Promise.all([
      this.refreshBusy(slug).catch((err) => console.warn('[teamwork] busy time not loaded:', errorText(err))),
      this.refreshWorkspaceInfo(slug).catch((err) => console.warn('[teamwork] workspace not loaded:', errorText(err)))
    ])
    this.rebuildTeamwork(slug)
  }

  /** "Acme – Engineer", or the invitation's title. */
  private labelOf(i: AppInterview): string {
    const d = i.event.interview
    return d?.company && d.role ? `${d.company.name} – ${d.role}` : i.event.title || 'Interview'
  }

  private detailsOf(i: AppInterview): string {
    const d = i.event.interview
    const round = d?.round ? (d.rounds && d.rounds > 1 ? `Round ${d.round} of ${d.rounds}` : `Round ${d.round}`) : null
    const caller = i.event.assignees[0]?.name
    return [this.labelOf(i), round, d?.profile?.fullName, caller ? `Caller: ${caller}` : 'No caller yet'].filter(Boolean).join(' · ')
  }

  /** Who takes it: the caller Teamwork names, or the first assignee on older servers. */
  private callerOf(i: AppInterview): TeamworkInterview['caller'] {
    const c = i.event.interview?.caller ?? (i.event.assignees[0] ? { ...i.event.assignees[0], level: null, color: '#7c3aed' } : null)
    return c ? { name: c.name, level: c.level, color: c.color, mine: i.assignedToMe } : null
  }

  private interviewOf(i: AppInterview): TeamworkInterview {
    const d = i.event.interview
    return {
      id: i.event.id,
      company: d?.company?.name ?? null,
      role: d?.role ?? null,
      round: d?.round ? (d.rounds && d.rounds > 1 ? `Round ${d.round} of ${d.rounds}` : `Round ${d.round}`) : null,
      locked: Boolean(d?.lockedTo),
      profile: d?.profile?.fullName ?? null,
      bidders: (d?.bidders ?? []).map((b) => b.name),
      caller: this.callerOf(i),
      resume: d?.resume ? { filename: d.resume.filename, size: d.resume.size } : null,
      link:
        d?.link && /^https?:\/\//i.test(d.link.url) ? { url: d.link.url, site: d.link.site, sharedBy: d.link.sharedBy } : null,
      canUploadResume: Boolean(d?.canManageResume),
      canEditDetails: Boolean(d?.canEditDetails) && i.event.status !== 'cancelled',
      canAssign: Boolean(d?.canAssign) && i.event.status !== 'cancelled',
      callerId: d?.caller?.userId ?? i.event.assignees[0]?.userId ?? null,
      pending: this.queue()
        .filter((q) => q.interviewId === i.event.id)
        .map((q) => q.label)
    }
  }

  // ---------------------------------------------------------------------------
  // Get availability

  /** Whose free time can be looked up: the member, and (connected) each caller. */
  availabilityPeople(): AvailabilityPeople {
    const c = this.connection()
    if (!c.serverUrl || !this.token() || !c.workspaceSlug) return { connected: false, callers: [] }
    const withApp = new Set(this.busyMembers.map((m) => m.userId))
    const byId = new Map<string, AvailabilityPerson>()
    for (const k of this.callers) {
      byId.set(k.userId, { userId: k.userId, name: k.name, color: k.color, mine: k.userId === c.userId, hasApp: k.userId === c.userId || withApp.has(k.userId) })
    }
    if (byId.size === 0) {
      for (const i of this.interviewsById.values()) {
        const k = i.event.interview?.caller
        if (k && !byId.has(k.userId)) {
          byId.set(k.userId, { userId: k.userId, name: k.name, color: k.color, mine: k.userId === c.userId, hasApp: k.userId === c.userId || withApp.has(k.userId) })
        }
      }
    }
    return { connected: true, callers: [...byId.values()].sort((a, b) => a.name.localeCompare(b.name)) }
  }

  /**
   * Busy time between `from` and `to`. `me`: every timed event of this app's
   * calendars that are switched on (not Teamwork's team calendars), local
   * events, and the interviews assigned to the member. A caller: the busy time
   * their app sends to Teamwork and the interviews given to them. `any`: each caller.
   */
  availabilityBusy(who: string, from: string, to: string): AvailabilityBusy[] {
    const start = Date.parse(from)
    const end = Date.parse(to)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new CallerError('Pick a valid range')
    const c = this.connection()
    const me = (): AvailabilityBusy => ({ userId: c.userId || null, name: 'Me', hasApp: true, blocks: this.myBusy(from, to) })
    if (who === 'me') return [me()]
    const people = this.availabilityPeople().callers
    const pick = who === 'any' ? people : people.filter((p) => p.userId === who)
    if (pick.length === 0) throw new CallerError(who === 'any' ? 'No callers in this workspace yet' : 'That caller is not in this workspace')
    return pick.map((p) => (p.mine ? { ...me(), name: p.name } : this.callerBusy(p, start, end)))
  }

  private myBusy(from: string, to: string): Array<{ start: string; end: string }> {
    const calendars = new Map(calendarRepository.list().map((cal) => [cal.id, cal]))
    const blocks = eventRepository
      .listInRange(from, to)
      .filter((e) => {
        if (e.allDay || e.myResponse === 'declined') return false
        if (!e.calendarId) return true
        const cal = calendars.get(e.calendarId)
        // Teamwork's team calendars hold everyone's interviews: the member's own come below.
        return Boolean(cal?.enabled) && !isTeamworkSource(cal!.sourceUrl)
      })
      .map((e) => ({ start: e.startTime, end: e.endTime }))
    const start = Date.parse(from)
    const end = Date.parse(to)
    for (const i of this.interviewsById.values()) {
      if (!i.assignedToMe || i.event.status === 'cancelled') continue
      if (Date.parse(i.event.start) < end && Date.parse(i.event.end) > start) blocks.push({ start: i.event.start, end: i.event.end })
    }
    return blocks
  }

  private callerBusy(p: AvailabilityPerson, start: number, end: number): AvailabilityBusy {
    const inRange = (b: { start: string; end: string }): boolean => Date.parse(b.start) < end && Date.parse(b.end) > start
    const blocks = (this.busyMembers.find((m) => m.userId === p.userId)?.blocks ?? []).filter(inRange).map((b) => ({ start: b.start, end: b.end }))
    for (const i of this.interviewsById.values()) {
      if (i.event.status === 'cancelled') continue
      const callerId = i.event.interview?.caller?.userId ?? i.event.assignees[0]?.userId
      if (callerId === p.userId && inRange(i.event)) blocks.push({ start: i.event.start, end: i.event.end })
    }
    return { userId: p.userId, name: p.name, hasApp: p.hasApp, blocks }
  }

  /** The callers to choose from, as Teamwork's assignment rule ranks them (recommended first). */
  async candidates(interviewId: string): Promise<CallerCandidate[]> {
    const slug = this.requireWorkspace()
    if (!this.liveUp) return this.offlineCandidates()
    let rec: {
      candidates: Array<{
        caller: { id: string; name: string; level: number | null }
        interviewCount: number
        status: CallerCandidate['status']
        recommended: boolean
      }>
    }
    try {
      rec = await this.fetchCandidates(slug, interviewId)
    } catch (err) {
      if (err instanceof CallerError && err.network) return this.offlineCandidates()
      throw err
    }
    const list = rec.candidates.map((c) => ({
      userId: c.caller.id,
      name: c.caller.name,
      level: c.caller.level,
      status: c.status,
      interviewCount: c.interviewCount,
      recommended: c.recommended
    }))
    return [...list.filter((c) => c.recommended), ...list.filter((c) => !c.recommended)]
  }

  /** Offline: the callers this app knows from Teamwork's last state, without Teamwork's ranking. */
  private offlineCandidates(): CallerCandidate[] {
    const counts = new Map<string, number>()
    for (const i of this.interviewsById.values()) {
      const id = i.event.interview?.caller?.userId ?? i.event.assignees[0]?.userId
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return [...this.knownCallers()]
      .map(([userId, name]) => ({ userId, name, level: null, status: 'unknown' as const, interviewCount: counts.get(userId) ?? 0, recommended: false }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Callers (and members with busy time) this app knows: id → name. */
  private knownCallers(): Map<string, string> {
    const known = new Map<string, string>()
    for (const i of this.interviewsById.values()) {
      const c = i.event.interview?.caller ?? i.event.assignees[0]
      if (c) known.set(c.userId, c.name)
    }
    for (const m of this.busyMembers) known.set(m.userId, m.name)
    return known
  }

  private fetchCandidates(slug: string, interviewId: string) {
    return this.request<{
      candidates: Array<{
        caller: { id: string; name: string; level: number | null }
        interviewCount: number
        status: CallerCandidate['status']
        recommended: boolean
      }>
    }>(`/workspaces/${slug}/events/${encodeURIComponent(interviewId)}/recommendation`)
  }

  /**
   * Gives the interview to a caller. A later round stays with the earlier
   * round's caller: others are refused, the admin is asked first (`locked`),
   * then sends `force`.
   */
  async assign(interviewId: string, callerId: string | null, force: boolean): Promise<CallerAssignResult> {
    const slug = this.requireWorkspace()
    const queue = (): CallerAssignResult => {
      const i = this.interviewsById.get(interviewId)
      const who = callerId ? (this.knownCallers().get(callerId) ?? 'a caller') : null
      this.enqueue({
        slug,
        kind: 'assign',
        label: `${who ? `Assign ${who}` : 'Unassign'} → ${i ? this.labelOf(i) : 'interview'}`,
        interviewId,
        callerId,
        base: this.currentOf({ kind: 'assign', interviewId }) ?? ''
      })
      return { ok: true, queued: true }
    }
    if (!this.liveUp) return queue()
    try {
      return await this.sendAssign(slug, interviewId, callerId, force)
    } catch (err) {
      if (err instanceof CallerError && err.network) return queue()
      throw err
    }
  }

  private async sendAssign(slug: string, interviewId: string, callerId: string | null, force: boolean): Promise<CallerAssignResult> {
    try {
      await this.request(`/workspaces/${slug}/events/${encodeURIComponent(interviewId)}/caller`, {
        method: 'PUT',
        body: { callerId, force, notify: true }
      })
    } catch (err) {
      if (err instanceof CallerError && err.status === 409) return { ok: false, locked: err.message }
      throw err
    }
    const page = await this.request<{ items: AppInterview[]; removed: string[] }>(
      `/workspaces/${slug}/events/app?ids=${encodeURIComponent(interviewId)}`
    )
    for (const id of page.removed) this.interviewsById.delete(id)
    for (const item of page.items) this.interviewsById.set(item.event.id, item)
    this.rebuildTeamwork(slug)
    return { ok: true }
  }

  private tagOf(i: AppInterview): CallerTag {
    return { caller: this.callerOf(i), round: i.event.interview?.round ?? null, locked: Boolean(i.event.interview?.lockedTo) }
  }

  /** Job links the interview probably came from; none offline (Teamwork works them out). */
  async jobLinkSuggestions(interviewId: string): Promise<JobLinkSuggestion[]> {
    const slug = this.requireWorkspace()
    try {
      return await this.request<JobLinkSuggestion[]>(`/workspaces/${slug}/events/${encodeURIComponent(interviewId)}/job-link-suggestions`)
    } catch (err) {
      if (err instanceof CallerError && (err.network || err.status === 404)) return []
      throw err
    }
  }

  /** Fills in the interview's company and role, as on the website (from a job link suggestion). */
  async setInterviewDetails(interviewId: string, company: string, role: string, jobLinkId?: string): Promise<void> {
    const slug = this.requireWorkspace()
    try {
      await this.request(`/workspaces/${slug}/events/${encodeURIComponent(interviewId)}/interview`, {
        method: 'PUT',
        // From a job link: Teamwork also shares its page (e.g. Jobright's), if no link is shared yet.
        // Both empty: company and role are taken off.
        body: { company: company.trim(), role: role.trim(), ...(jobLinkId ? { jobLinkId } : {}) }
      })
    } catch (err) {
      if (err instanceof CallerError && err.network) throw new CallerError("You're offline: connect to Teamwork to fill this in.")
      throw err
    }
    await this.refreshInterview(slug, interviewId)
  }

  /** Every caller of the workspace (from the members list), for the Team view's columns. */
  private callers: Array<{ userId: string; name: string; level: number | null; color: string }> = []
  /** Every active member of the workspace with the one role shown: each has a Teamwork calendar. */
  private members: Array<{ userId: string; name: string; color: string; role: string; avatar: string | null }> = []
  /** Team calendar id → its member's picture (data URL), for the sidebar. */
  private avatarsByCalendar: Record<string, string> = {}
  /** Interview id → the event in this app that shows it. */
  private eventIdByInterview: Record<string, string> = {}

  /**
   * The Team view's Day board, as on the Teamwork website: every caller (by
   * level) with their interviews of the day, and the ones nobody has yet.
   * Members who can't list members see the callers this app knows from the
   * interviews instead.
   */
  teamBoard(from: string, to: string): TeamBoard {
    const c = this.connection()
    const signedIn = Boolean(c.serverUrl && this.token() && c.workspaceSlug)
    const start = Date.parse(from)
    const end = Date.parse(to)
    const myId = c.userId
    const queued = new Set(this.queue().map((q) => q.interviewId).filter(Boolean))
    const cards = [...this.interviewsById.values()]
      .filter((i) => Date.parse(i.event.start) < end && Date.parse(i.event.end) > start)
      .sort((a, b) => a.event.start.localeCompare(b.event.start))
      .map((i) => {
        const d = i.event.interview
        const round = d?.round ? `R${d.round}` : null
        const eventId = this.eventIdByInterview[i.event.id] ?? null
        return {
          interviewId: i.event.id,
          eventId,
          company: d?.company?.name ?? null,
          status: eventId ? (eventRepository.get(eventId)?.status ?? null) : null,
          start: i.event.start,
          end: i.event.end,
          title: this.labelOf(i),
          profile: d?.profile?.fullName ?? null,
          round,
          lockedTo: d?.lockedTo ? { userId: d.lockedTo.userId, name: d.lockedTo.name } : null,
          callerId: d?.caller?.userId ?? i.event.assignees[0]?.userId ?? null,
          needsDetails: !(d?.company && d.role),
          cancelled: i.event.status === 'cancelled',
          canAssign: Boolean(d?.canAssign) && i.event.status !== 'cancelled',
          pending: queued.has(i.event.id)
        }
      })
    // Callers: the workspace's (with levels), else the ones these interviews name.
    const byId = new Map<string, TeamBoardCaller>()
    for (const k of this.callers) byId.set(k.userId, { ...k, mine: k.userId === myId })
    if (byId.size === 0) {
      for (const i of this.interviewsById.values()) {
        const k = i.event.interview?.caller
        if (k && !byId.has(k.userId)) byId.set(k.userId, { userId: k.userId, name: k.name, level: k.level, color: k.color, mine: k.userId === myId })
      }
    }
    // An interview's caller who isn't listed (no longer a caller) still gets a column.
    for (const card of cards) {
      if (!card.callerId || byId.has(card.callerId)) continue
      const i = this.interviewsById.get(card.interviewId)
      const k = i?.event.interview?.caller ?? i?.event.assignees[0]
      if (k) byId.set(card.callerId, { userId: card.callerId, name: k.name, level: (k as { level?: number | null }).level ?? null, color: (k as { color?: string }).color ?? UNASSIGNED_COLOR, mine: card.callerId === myId })
    }
    return {
      signedIn,
      callers: [...byId.values()].sort((a, b) => (a.level ?? 99) - (b.level ?? 99) || a.name.localeCompare(b.name)),
      cards,
      canAssign: cards.some((x) => x.canAssign),
      unassignedColor: this.unassignedColor,
      offlineSince: this.liveUp ? null : this.cachedAt
    }
  }

  /** Caller tags of the events that are Teamwork interviews (built with the Teamwork calendar). */
  private tagsByEvent: Record<string, CallerTag> = {}

  tags(): Record<string, CallerTag> {
    return this.tagsByEvent
  }

  private resumeAdded(before: AppInterview, after: AppInterview): boolean {
    const next = after.event.interview?.resume?.attachmentId
    return Boolean(next && next !== before.event.interview?.resume?.attachmentId)
  }

  /** Shares one link on the interview for everyone on it, or removes it (null). */
  async shareLink(interviewId: string, url: string | null): Promise<{ queued: boolean }> {
    const slug = this.requireWorkspace()
    const link = url === null ? null : url.trim()
    if (link !== null && !/^https?:\/\/\S+$/i.test(link)) throw new CallerError('Paste a link that starts with https://')
    const queue = (): { queued: boolean } => {
      const i = this.interviewsById.get(interviewId)
      this.enqueue({
        slug,
        kind: 'link',
        label: `${link ? 'Share a link' : 'Remove the link'} → ${i ? this.labelOf(i) : 'interview'}`,
        interviewId,
        url: link,
        base: this.currentOf({ kind: 'link', interviewId }) ?? ''
      })
      return { queued: true }
    }
    if (!this.liveUp) return queue()
    try {
      await this.sendLink(slug, interviewId, link)
    } catch (err) {
      if (err instanceof CallerError && err.network) return queue()
      throw err
    }
    return { queued: false }
  }

  private async sendLink(slug: string, interviewId: string, link: string | null): Promise<void> {
    const path = `/workspaces/${slug}/events/${encodeURIComponent(interviewId)}/link`
    if (link === null) await this.request(path, { method: 'DELETE' })
    else await this.request(path, { method: 'PUT', body: { url: link } })
    await this.refreshInterview(slug, interviewId)
  }

  /** Shows a change right away; Teamwork's live update follows for everyone else. */
  private async refreshInterview(slug: string, interviewId: string): Promise<void> {
    const page = await this.request<{ items: AppInterview[] }>(`/workspaces/${slug}/events/app?ids=${encodeURIComponent(interviewId)}`)
    for (const item of page.items) this.interviewsById.set(item.event.id, item)
    this.rebuildTeamwork(slug)
  }

  /**
   * Makes a PDF or Word file the interview's resume on Teamwork, as the website
   * does: an upload target for the profile + company + role, the file to storage,
   * then attached (the old one is replaced, the caller told). The file is the one
   * dropped on the card (its path), else one the member picks.
   */
  async uploadResume(interviewId: string, dropped?: string): Promise<{ name: string; queued: boolean } | null> {
    const slug = this.requireWorkspace()
    let path: string | undefined
    if (dropped !== undefined) {
      if (!dropped) throw new CallerError('Drop a file saved on this computer (PDF or Word).')
      path = dropped
    } else {
      const win = BrowserWindow.getFocusedWindow()
      const options = {
        title: 'Upload resume',
        properties: ['openFile' as const],
        filters: [{ name: 'Resume (PDF or Word)', extensions: ['pdf', 'doc', 'docx'] }]
      }
      const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
      path = picked.canceled ? undefined : picked.filePaths[0]
    }
    if (!path) return null
    const contentType = RESUME_TYPES[extname(path).toLowerCase()]
    if (!contentType) throw new CallerError('A resume must be a PDF or Word file (.pdf, .doc or .docx).')
    const { size } = await stat(path)
    if (size === 0) throw new CallerError('This file is empty.')
    if (size > MAX_RESUME_BYTES) throw new CallerError('A resume can be at most 10 MB.')
    const filename = basename(path).slice(0, 200)
    const queue = (): { name: string; queued: boolean } => {
      const i = this.interviewsById.get(interviewId)
      this.enqueue({
        slug,
        kind: 'resume',
        label: `Resume ${filename} → ${i ? this.labelOf(i) : 'interview'}`,
        interviewId,
        path,
        base: this.currentOf({ kind: 'resume', interviewId }) ?? ''
      })
      return { name: filename, queued: true }
    }
    if (!this.liveUp) return queue()
    try {
      await this.sendResume(slug, interviewId, path)
    } catch (err) {
      if (err instanceof CallerError && err.network) return queue()
      throw err
    }
    return { name: filename, queued: false }
  }

  /** Uploads a resume file from this computer and makes it the interview's resume. */
  private async sendResume(slug: string, interviewId: string, path: string): Promise<void> {
    const contentType = RESUME_TYPES[extname(path).toLowerCase()]
    if (!contentType) throw new CallerError('A resume must be a PDF or Word file (.pdf, .doc or .docx).')
    let data: Buffer
    try {
      data = await readFile(path)
    } catch {
      throw new CallerError('The file is no longer where it was picked from.')
    }
    const size = data.length
    const filename = basename(path).slice(0, 200)

    const { targetId } = await this.request<{ targetId: string }>(`/workspaces/${slug}/events/${interviewId}/resume/slot`, { method: 'POST', body: {} })
    const ticket = await this.request<{ attachment: { id: string }; upload: { url: string; headers: Record<string, string> } }>(
      `/workspaces/${slug}/files/uploads`,
      { method: 'POST', body: { targetType: 'interview_resume', targetId, filename, contentType, size } }
    )
    const uploadUrl = /^https?:\/\//i.test(ticket.upload.url) ? ticket.upload.url : `${this.connection().serverUrl}${ticket.upload.url}`
    let stored: Response
    try {
      stored = await fetch(uploadUrl, { method: 'PUT', headers: ticket.upload.headers, body: data, signal: AbortSignal.timeout(5 * 60_000) })
    } catch {
      throw new CallerError('The resume could not be uploaded. Check the internet connection.', 0, true)
    }
    if (!stored.ok) throw new CallerError(`Teamwork's file storage refused the upload (${stored.status}).`)
    await this.request(`/workspaces/${slug}/files/${ticket.attachment.id}/complete`, { method: 'POST', body: {} })
    await this.request(`/workspaces/${slug}/events/${interviewId}/resume/file`, { method: 'PUT', body: { attachmentId: ticket.attachment.id } })
    await this.refreshInterview(slug, interviewId)
  }

  /**
   * Saves an interview's resume (uploaded on Teamwork by an owner, the admin or a bidder)
   * where the member picks, Downloads by default, and shows it in its folder.
   */
  async downloadResume(interviewId: string): Promise<string | null> {
    const slug = this.requireWorkspace()
    let interview = this.interviewsById.get(interviewId)
    if (!interview?.event.interview?.resume) {
      const page = await this.request<{ items: AppInterview[] }>(`/workspaces/${slug}/events/app?ids=${encodeURIComponent(interviewId)}`)
      interview = page.items[0]
      if (interview) this.interviewsById.set(interview.event.id, interview)
    }
    const resume = interview?.event.interview?.resume
    if (!resume) throw new CallerError('This interview has no resume on Teamwork.')
    const ticket = await this.request<{ url: string }>(`/workspaces/${slug}/files/${resume.attachmentId}/download`)
    const url = /^https?:\/\//i.test(ticket.url) ? ticket.url : `${this.connection().serverUrl}${ticket.url}`
    let response: Response
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) })
    } catch {
      throw new CallerError('The resume could not be downloaded. Check the internet connection.')
    }
    if (!response.ok) throw new CallerError(`The resume could not be downloaded (${response.status}).`)
    const data = Buffer.from(await response.arrayBuffer())
    const safeName = resume.filename.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 150) || 'resume.pdf'
    const win = BrowserWindow.getFocusedWindow()
    const options = { title: 'Save resume', defaultPath: join(app.getPath('downloads'), safeName) }
    const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
    if (picked.canceled || !picked.filePath) return null
    await writeFile(picked.filePath, data)
    shell.showItemInFolder(picked.filePath)
    return picked.filePath
  }

  private urlOf(slug: string, id: string): string {
    return `${this.connection().serverUrl}/app/${slug}/calendar/${id}`
  }

  /**
   * Writes the Team calendars, two sets of every workspace interview (the
   * sidebar shows one at a time): From, one calendar per member whose app it
   * came from; and Caller, one per caller plus Unassigned, each interview in
   * the color of the member it came from. An interview from one of the
   * member's own calendars also gets that event's details card (Personal shows
   * that event, Team the Teamwork copy). Members who may not see the team get
   * no Team calendars, only "Assigned to me".
   */
  private rebuildTeamwork(slug: string): void {
    const shares = this.allShares()[slug] ?? {}
    const picks = this.allPicks()[slug] ?? {}
    const ownCalendars = new Map(Object.entries(shares).map(([localId, share]) => [share.connectionId, localId]))
    const ownPicks = new Map(Object.values(picks).map((pick) => [pick.connectionId, pick.eventIds]))
    const annotations: Annotations = {}
    const tags: Record<string, CallerTag> = {}
    const eventIds: Record<string, string> = {}
    const myId = this.connection().userId
    const memberById = new Map(this.members.map((m) => [m.userId, m]))
    const memberGroup = (userId: string, fallback: { name: string; color: string }) => {
      const m = memberById.get(userId)
      const name = m ? `${m.name} · ${m.role}` : fallback.name
      return { name: userId === myId ? `${name} (you)` : name, color: m?.color ?? fallback.color, mine: false, rows: [] }
    }
    const callerById = new Map(this.callers.map((k) => [k.userId, k]))
    const callerCalendar = (userId: string, fallback: { name: string; color?: string }) => {
      const k = callerById.get(userId)
      const name = k?.name ?? memberById.get(userId)?.name ?? fallback.name
      const color = k?.color ?? memberById.get(userId)?.color ?? fallback.color ?? this.unassignedColor
      return { name: userId === myId ? `${name} (you)` : name, color, mine: false, rows: [] }
    }
    const unassignedCalendar = () => ({ name: 'Unassigned', color: this.unassignedColor, mine: false, rows: [] })
    type Row = Parameters<typeof eventRepository.replaceCalendarEvents>[1][number]
    const groups = new Map<
      string,
      { name: string; color: string; mine: boolean; rows: Array<{ key: string; tag: CallerTag | null; row: Omit<Row, 'id'> }> }
    >()
    type Entry = { key: string; tag: CallerTag | null; row: Omit<Row, 'id'> }
    // Interview → its From calendar's key: the Caller calendar's copy is an alias of that one.
    const fromKeyOf = new Map<string, string>()
    // Interviews from others' calendars assigned to the member: also on "Assigned to me" (Mine).
    const assignedRows: Entry[] = []
    for (const i of this.interviewsById.values()) {
      if (i.event.status === 'cancelled') continue
      const own = this.ownEventOf(i, ownCalendars, ownPicks)
      const label = this.detailsOf(i)
      // From one of the member's own calendars (or a local event): its own event carries the
      // details, and stays the one reminders and notifications open. Mine shows that event (not
      // "Assigned to me"); Team shows the member's Teamwork calendar with every interview of theirs.
      // Mine and Team never show at once, so it never appears twice.
      if (own) {
        annotations[own] = { label, url: this.urlOf(slug, i.event.id), interviewId: i.event.id }
        tags[own] = this.tagOf(i)
        eventIds[i.event.id] = own
      }
      // On the calendar of the member it came from (whose calendar, or who added it), in their color.
      const bidder = i.bidder ?? null
      const key = `${BIDDER_PREFIX}${bidder?.userId ?? 'unknown'}`
      let group = groups.get(key)
      if (!group) {
        group = bidder ? memberGroup(bidder.userId, bidder) : { name: 'Someone else', color: this.unassignedColor, mine: false, rows: [] }
        groups.set(key, group)
      }
      const meeting = i.event.meetingUrl ?? ''
      const entry = {
        key: i.event.id,
        tag: this.tagOf(i),
        row: {
          externalId: i.event.id,
          title: this.labelOf(i),
          description: [label, `Open on Teamwork: ${this.urlOf(slug, i.event.id)}`, i.event.description].filter(Boolean).join('\n\n'),
          startTime: i.event.start,
          endTime: i.event.end,
          allDay: false,
          location: meeting || i.event.location,
          attendees: i.event.attendees,
          myResponse: null
        }
      }
      group.rows.push(entry)
      fromKeyOf.set(i.event.id, key)
      if (i.assignedToMe && !own) assignedRows.push(entry)
      // By caller: on the calendar of whoever takes it (or Unassigned), colored by where it came from.
      const caller = i.event.interview?.caller ?? i.event.assignees[0] ?? null
      const callerKey = `${CALLER_PREFIX}${caller?.userId ?? UNASSIGNED}`
      let callerGroup = groups.get(callerKey)
      if (!callerGroup) {
        callerGroup = caller ? callerCalendar(caller.userId, caller) : unassignedCalendar()
        groups.set(callerKey, callerGroup)
      }
      callerGroup.rows.push({ ...entry, row: { ...entry.row, color: group.color } })
    }
    // Every member of the workspace has a From calendar, and every caller a Caller one, empty ones too.
    for (const m of this.members) {
      const key = `${BIDDER_PREFIX}${m.userId}`
      if (!groups.has(key)) groups.set(key, memberGroup(m.userId, m))
    }
    for (const k of this.callers) {
      const key = `${CALLER_PREFIX}${k.userId}`
      if (!groups.has(key)) groups.set(key, callerCalendar(k.userId, k))
    }
    if (!groups.has(`${CALLER_PREFIX}${UNASSIGNED}`)) groups.set(`${CALLER_PREFIX}${UNASSIGNED}`, unassignedCalendar())
    // Not allowed to see the team: no Team calendars (the interviews here are theirs and assigned ones anyway).
    if (!this.seesTeam(slug)) groups.clear()
    const calendarIds = this.teamworkCalendars(slug, groups)
    const avatars: Record<string, string> = {}
    for (const m of this.members) {
      for (const prefix of [BIDDER_PREFIX, CALLER_PREFIX]) {
        const id = calendarIds.get(`${prefix}${m.userId}`)
        if (id && m.avatar) avatars[id] = m.avatar
      }
    }
    this.avatarsByCalendar = avatars
    for (const [key, group] of groups) {
      const calendarId = calendarIds.get(key)!
      for (const r of group.rows) {
        if (!r.tag) continue
        tags[makeEventId(calendarId, r.key)] = r.tag
        // Opened from the Day board or a notification: the From calendar's copy (the Caller one's is the same).
        if (key.startsWith(BIDDER_PREFIX)) eventIds[r.key] ??= makeEventId(calendarId, r.key)
      }
      const fromIdOf = (rowKey: string): string | null => {
        const fromCalendar = calendarIds.get(fromKeyOf.get(rowKey) ?? '')
        return key.startsWith(CALLER_PREFIX) && fromCalendar ? makeEventId(fromCalendar, rowKey) : null
      }
      eventRepository.replaceCalendarEvents(
        calendarId,
        group.rows.map(({ key: rowKey, row }) => ({ ...row, id: makeEventId(calendarId, rowKey), aliasOf: fromIdOf(rowKey) }))
      )
      calendarRepository.setSyncSuccess(calendarId, null)
    }
    // Mine: "Teamwork · Assigned to me", in the member's caller color (no reminders of its own:
    // assigned interviews remind through assignedEventIds).
    const assignedId = this.assignedCalendar(slug)
    // The same interview as on the From calendar (its status, Important mark and note are that
    // one's); without Team calendars, this copy is the one reminders and notifications open.
    const fromIdOf = (rowKey: string): string | null => {
      const fromCalendar = calendarIds.get(fromKeyOf.get(rowKey) ?? '')
      return fromCalendar ? makeEventId(fromCalendar, rowKey) : null
    }
    for (const r of assignedRows) {
      if (r.tag) tags[makeEventId(assignedId, r.key)] = r.tag
      eventIds[r.key] ??= makeEventId(assignedId, r.key)
    }
    eventRepository.replaceCalendarEvents(
      assignedId,
      assignedRows.map(({ key: rowKey, row }) => ({ ...row, id: makeEventId(assignedId, rowKey), aliasOf: fromIdOf(rowKey) }))
    )
    calendarRepository.setSyncSuccess(assignedId, null)
    // Marks made on a copy before it was one (e.g. a status on "Assigned to me") move to the original.
    eventRepository.foldAliasMarks()
    settingsRepository.setInternal(ANNOTATIONS_KEY, annotations)
    this.tagsByEvent = tags
    this.eventIdByInterview = eventIds
    this.scheduleCacheSave(slug)
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.callerChanged)
  }

  /** The member's own local event behind an interview, if it came from their shared calendar or a pick. */
  private ownEventOf(i: AppInterview, ownCalendars: Map<string, string>, ownPicks: Map<string, string[]>): string | null {
    const source = i.source
    if (!source) return null
    const pickIds = ownPicks.get(source.connectionId)
    if (pickIds) {
      // Sent with its external id as the UID, or its own id when it has none (a local event).
      // Just made: Teamwork may answer before the app noted what it sent, so look it up by UID too.
      return (
        pickIds.find((id) => {
          const e = eventRepository.get(id)
          return Boolean(e) && (e!.externalId || e!.id) === source.uid
        }) ?? this.formerOwnEventOf(i)
      )
    }
    const localCalendarId = ownCalendars.get(source.connectionId)
    if (!localCalendarId) return this.formerOwnEventOf(i)
    // A single event's id is its UID; a repeating one's "UID::<original time>": match the UID and the time.
    const single = eventRepository.get(makeEventId(localCalendarId, source.uid))
    if (single) return single.id
    const start = Date.parse(i.event.start)
    const near = eventRepository.listInRange(new Date(start - DAY_MS).toISOString(), new Date(start + DAY_MS).toISOString())
    return (
      near.find(
        (e) => e.calendarId === localCalendarId && e.externalId?.startsWith(`${source.uid}::`) && Date.parse(e.startTime) === start
      )?.id ?? this.formerOwnEventOf(i)
    )
  }

  /**
   * The member's own event behind an interview they brought in, found by its
   * UID: for a calendar no longer sent (until Teamwork has deleted its
   * interviews), or one whose sent events aren't noted yet. So it isn't shown a
   * second time ("Assigned to me").
   */
  private formerOwnEventOf(i: AppInterview): string | null {
    const source = i.source
    if (!source || !i.bidder || i.bidder.userId !== this.connection().userId) return null
    const start = Date.parse(i.event.start)
    const team = new Set(calendarRepository.list().filter((c) => isTeamworkSource(c.sourceUrl)).map((c) => c.id))
    const near = eventRepository.listInRange(new Date(start - DAY_MS).toISOString(), new Date(start + DAY_MS).toISOString())
    return (
      near.find((e) => {
        if (e.calendarId && team.has(e.calendarId)) return false
        // Local events are sent with their own id when they have no external one.
        if ((e.externalId || e.id) === source.uid) return true
        return Boolean(e.externalId?.startsWith(`${source.uid}::`)) && Date.parse(e.startTime) === start
      })?.id ?? null
    )
  }

  /**
   * The Teamwork calendar of each caller with interviews here: created the first
   * time (in the caller's Teamwork color; reminders only for the member's own),
   * renamed when the caller is, and removed once nothing is left on it. The
   * member's on/off choice and color stay as long as the calendar does.
   */
  private teamworkCalendars(slug: string, groups: Map<string, { name: string; color: string; mine: boolean }>): Map<string, string> {
    this.removeLegacyTeamworkCalendar()
    const stored = settingsRepository.getInternal<TeamworkCalendars | null>(TEAMWORK_CALENDARS_KEY, null)
    const byCaller: Record<string, string> = {}
    // Another workspace now: start over.
    const previous = stored?.slug === slug ? stored.byCaller : {}
    if (stored && stored.slug !== slug) for (const id of Object.values(stored.byCaller)) this.removeCalendar(id)
    for (const [key, group] of groups) {
      // Members' and callers' calendars sit under the sidebar's Team heading: just "Ann · Caller", "Ann".
      const name = (key.startsWith(BIDDER_PREFIX) || key.startsWith(CALLER_PREFIX) ? group.name : `Teamwork · ${group.name}`).slice(0, 80)
      const existing = previous[key] ? calendarRepository.get(previous[key]) : null
      if (existing) {
        // Colors are set on Teamwork (or from here, which saves there): the calendar follows.
        if (existing.name !== name || existing.color.toLowerCase() !== group.color.toLowerCase()) {
          calendarRepository.update(existing.id, { name, color: group.color })
        }
        byCaller[key] = existing.id
      } else {
        byCaller[key] = calendarRepository.create({
          name,
          color: group.color,
          sourceUrl: `${TEAMWORK_SOURCE_PREFIX}${slug}/${key}`,
          enabled: true,
          // Reminders come for the interviews assigned to the member (see assignedEventIds), not whole calendars.
          notify: false
        }).id
      }
    }
    for (const [key, id] of Object.entries(previous)) if (!byCaller[key]) this.removeCalendar(id)
    // Before 1.2.6 every Teamwork calendar reminded of every interview on it: once, they stop.
    // (A member who switches one back on afterwards keeps that.)
    if (!settingsRepository.getInternal<boolean>(TEAMWORK_NOTIFY_FIXED_KEY, false)) {
      for (const id of Object.values(byCaller)) {
        if (calendarRepository.get(id)?.notify) calendarRepository.update(id, { notify: false })
      }
      settingsRepository.setInternal(TEAMWORK_NOTIFY_FIXED_KEY, true)
    }
    settingsRepository.setInternal(TEAMWORK_CALENDARS_KEY, { slug, byCaller })
    return new Map(Object.entries(byCaller))
  }

  private removeCalendar(id: string): void {
    if (calendarRepository.get(id)) calendarRepository.remove(id)
  }

  private removeLegacyTeamworkCalendar(): void {
    const legacy = settingsRepository.getInternal<{ slug: string; calendarId: string } | null>(TEAMWORK_CALENDAR_KEY, null)
    if (!legacy) return
    this.removeCalendar(legacy.calendarId)
    settingsRepository.setInternal(TEAMWORK_CALENDAR_KEY, null)
  }

  /** Signing out: the Teamwork calendars and the Teamwork details of own events go away. */
  /** The "Teamwork · Assigned to me" calendar of this workspace: made the first time, in the member's color. */
  private assignedCalendar(slug: string): string {
    const stored = settingsRepository.getInternal<{ slug: string; id: string } | null>(ASSIGNED_CALENDAR_KEY, null)
    const color = this.callers.find((c) => c.userId === this.connection().userId)?.color ?? '#2563eb'
    const existing = stored ? calendarRepository.get(stored.id) : null
    if (existing && stored!.slug === slug) {
      if (existing.color.toLowerCase() !== color.toLowerCase()) calendarRepository.update(existing.id, { color })
      return existing.id
    }
    if (existing) this.removeCalendar(existing.id)
    const id = calendarRepository.create({
      name: 'Teamwork · Assigned to me',
      color,
      sourceUrl: `${ASSIGNED_SOURCE_PREFIX}${slug}`,
      enabled: true,
      notify: false
    }).id
    settingsRepository.setInternal(ASSIGNED_CALENDAR_KEY, { slug, id })
    return id
  }

  private clearTeamwork(): void {
    this.removeLegacyTeamworkCalendar()
    const assigned = settingsRepository.getInternal<{ slug: string; id: string } | null>(ASSIGNED_CALENDAR_KEY, null)
    if (assigned) this.removeCalendar(assigned.id)
    settingsRepository.setInternal(ASSIGNED_CALENDAR_KEY, null)
    const stored = settingsRepository.getInternal<TeamworkCalendars | null>(TEAMWORK_CALENDARS_KEY, null)
    for (const id of Object.values(stored?.byCaller ?? {})) this.removeCalendar(id)
    settingsRepository.setInternal(TEAMWORK_CALENDARS_KEY, null)
    settingsRepository.setInternal(ANNOTATIONS_KEY, {})
    this.interviewsById.clear()
    this.busyMembers = []
    this.tagsByEvent = {}
    settingsRepository.setInternal(CACHE_KEY, null)
    settingsRepository.setInternal(QUEUE_KEY, [])
    this.cachedAt = null
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.callerChanged)
  }

  /** A desktop notification for an interview newly assigned to the member; a click opens it here. */
  private notifyAssigned(slug: string, i: AppInterview): void {
    if (!Notification.isSupported()) return
    const notification = createNotification({ title: 'New interview assigned to you', body: `${this.labelOf(i)} · ${this.whenOf(i)}` })
    notification.on('click', () => this.openInterview(slug, i.event.id))
    notification.show()
  }

  /** Still worth telling an owner about: upcoming, not cancelled, nobody on it yet. */
  private stillNew(i: AppInterview): boolean {
    return i.event.status !== 'cancelled' && !i.event.interview?.caller && Date.parse(i.event.end) > Date.now()
  }

  /**
   * Owners: interviews that just came in from a member's calendar. A click opens
   * the interview here, where the company and role, then the caller, are
   * suggested. Several at once: one notification, opening the earliest.
   */
  private notifyArrived(slug: string, items: AppInterview[]): void {
    if (!Notification.isSupported()) return
    const sorted = [...items].sort((a, b) => Date.parse(a.event.start) - Date.parse(b.event.start))
    const first = sorted[0]!
    const profile = first.event.interview?.profile?.fullName
    const notification =
      sorted.length === 1
        ? createNotification({
            title: profile ? `New interview for ${profile}` : 'New interview',
            body: `${this.labelOf(first)} · ${this.whenOf(first)}
Click to add the company and role, then pick the caller.`
          })
        : createNotification({
            title: `${sorted.length} new interviews`,
            body: `The first: ${this.labelOf(first)} · ${this.whenOf(first)}
Click to open it.`
          })
    notification.on('click', () => this.openInterview(slug, first.event.id))
    notification.show()
  }

  /** Shows the interview's details in the app; on the website when the app has no event for it. */
  private openInterview(slug: string, interviewId: string): void {
    const eventId = this.eventIdByInterview[interviewId]
    const i = this.interviewsById.get(interviewId)
    if (eventId && i && this.openEventInApp) this.openEventInApp({ eventId, startTime: i.event.start })
    else void shell.openExternal(this.urlOf(slug, interviewId))
  }

  private whenOf(i: AppInterview): string {
    return new Date(i.event.start).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  }

  /** A desktop notification when a resume is added to one of the member's interviews. */
  private notifyResume(i: AppInterview): void {
    if (!Notification.isSupported()) return
    const notification = createNotification({
      title: 'Resume added',
      body: `${this.labelOf(i)}: ${i.event.interview?.resume?.filename ?? 'resume'} is ready to download.`
    })
    notification.on('click', () => void this.downloadResume(i.event.id).catch(() => undefined))
    notification.show()
  }

  private annotations(): Annotations {
    return settingsRepository.getInternal<Annotations>(ANNOTATIONS_KEY, {})
  }

  private allPicks(): PicksByWorkspace {
    return settingsRepository.getInternal<PicksByWorkspace>(PICKS_KEY, {})
  }

  private savePick(slug: string, profileId: string, pick: StoredPick | null): void {
    const all = this.allPicks()
    const forWorkspace = { ...(all[slug] ?? {}) }
    if (pick) forWorkspace[profileId] = pick
    else delete forWorkspace[profileId]
    settingsRepository.setInternal(PICKS_KEY, { ...all, [slug]: forWorkspace })
  }

  private connection(): Connection {
    return { ...EMPTY, ...settingsRepository.getInternal<Partial<Connection>>(CONNECTION_KEY, {}) }
  }

  private saveConnection(patch: Partial<Connection>): Connection {
    const next = { ...this.connection(), ...patch }
    settingsRepository.setInternal(CONNECTION_KEY, next)
    return next
  }

  private token(): string | null {
    const stored = settingsRepository.getInternal<string | null>(TOKEN_KEY, null)
    if (!stored) return null
    try {
      return safeStorage.decryptString(Buffer.from(stored, 'base64'))
    } catch {
      return null
    }
  }

  private saveToken(token: string | null): void {
    if (token && !safeStorage.isEncryptionAvailable()) {
      throw new CallerError('This computer cannot store the sign-in securely, so it was not saved.')
    }
    settingsRepository.setInternal(TOKEN_KEY, token ? safeStorage.encryptString(token).toString('base64') : null)
  }

  private allShares(): SharesByWorkspace {
    return settingsRepository.getInternal<SharesByWorkspace>(SHARES_KEY, {})
  }

  private saveShare(slug: string, localId: string, share: StoredShare | null): void {
    const all = this.allShares()
    const forWorkspace = { ...(all[slug] ?? {}) }
    if (share) forWorkspace[localId] = share
    else delete forWorkspace[localId]
    settingsRepository.setInternal(SHARES_KEY, { ...all, [slug]: forWorkspace })
  }

  /** Calls the Teamwork API. A 401 means the session ended: the sign-in is forgotten. */
  private async request<T>(path: string, init: { method?: string; body?: unknown; token?: string | null } = {}): Promise<T> {
    const { serverUrl } = this.connection()
    const token = init.token === undefined ? this.token() : init.token
    if (!serverUrl || !token) throw new CallerError('Sign in to Teamwork first', 401)
    let response: Response
    try {
      response = await fetch(`${serverUrl}/api${path}`, {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          // Teamwork's CSRF protection wants the site's own origin on changes, as its pages send.
          Origin: serverUrl,
          // Teamwork turns away versions it no longer supports (426), so they don't half-sync.
          'X-App-Version': app.getVersion(),
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch {
      throw new CallerError('Teamwork could not be reached. Check the internet connection and the address.', 0, true)
    }
    if (response.status === 401) {
      this.saveToken(null)
      throw new CallerError('Your Teamwork sign-in ended. Sign in again.', 401)
    }
    if (response.status === 426) {
      const message = await this.updateMessage(response)
      this.setUpdateRequired(message)
      throw new CallerError(message, 426)
    }
    const text = await response.text()
    let body: unknown
    try {
      body = text ? (JSON.parse(text) as unknown) : undefined
    } catch {
      body = undefined
    }
    if (!response.ok) {
      const message = (body as { error?: { message?: string } } | undefined)?.error?.message
      throw new CallerError(message ?? `Teamwork answered with an error (${response.status})`, response.status)
    }
    return body as T
  }

  /** Teamwork turned this version away (426): its message, until the app is updated. */
  private updateRequired: string | null = null

  private setUpdateRequired(message: string): void {
    if (this.updateRequired === message) return
    this.updateRequired = message
    this.notifyChanged()
  }

  private async updateMessage(response: Response): Promise<string> {
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null
    return body?.error?.message ?? 'This version of the app is too old for Teamwork. Update it to keep syncing.'
  }

  // ---------------------------------------------------------------------------
  // Sign-in and workspace

  status(): CallerStatus {
    const c = this.connection()
    return {
      serverUrl: c.serverUrl,
      email: c.email,
      userName: c.userName,
      workspaces: c.workspaces,
      workspaceSlug: c.workspaceSlug,
      lastSyncAt: c.lastSyncAt,
      signedIn: Boolean(c.serverUrl && this.token()),
      live: this.liveUp ? 'connected' : this.live ? 'connecting' : 'off',
      lastCheckedAt: this.lastCheckedAt,
      queue: this.queue()
        .filter((q) => q.slug === c.workspaceSlug)
        .map(({ id, kind, label, createdAt, interviewId }) => ({ id, kind, label, createdAt, interviewId })),
      cachedAt: this.liveUp ? null : this.cachedAt,
      updateRequired: this.updateRequired,
      overview: Boolean(c.overview && c.serverUrl && this.token())
    }
  }

  /** The overview account's session, for the overview service (null for members). */
  overviewSession(): { serverUrl: string; token: string } | null {
    const c = this.connection()
    const token = this.token()
    return c.overview && c.serverUrl && token ? { serverUrl: c.serverUrl, token } : null
  }

  /** A request as the overview account (its sign-in ending signs it out here). */
  overviewRequest<T>(path: string): Promise<T> {
    return this.request<T>(path)
  }

  /** The overview account's sign-in ended. */
  overviewSignedOut(): void {
    this.saveToken(null)
    this.notifyChanged()
  }

  /** Whether the member may see the whole team's interviews in this workspace (Team calendars). */
  private seesTeam(slug: string): boolean {
    const w = this.connection().workspaces.find((x) => x.slug === slug)
    // Before the app knew the permission: as before, everyone.
    return w?.canSeeTeam ?? true
  }

  async signIn(rawServerUrl: string, email: string, password: string): Promise<CallerStatus> {
    const serverUrl = await resolveServerUrl(normalizeServerUrl(rawServerUrl))
    let response: Response
    try {
      response = await fetch(`${serverUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: serverUrl, 'X-App-Version': app.getVersion() },
        body: JSON.stringify({ email: email.trim(), password }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch {
      throw new CallerError('Teamwork could not be reached. Check the address and the internet connection.')
    }
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string; error?: { message?: string } }
      throw new CallerError(body.error?.message ?? body.message ?? 'Sign-in failed. Check the email and password.')
    }
    const token = response.headers.get('set-auth-token')
    if (!token) throw new CallerError('This Teamwork server does not support the desktop app yet.')

    this.saveConnection({ serverUrl })
    const me = await this.request<{
      user: { id: string; name: string; email: string; platformRole?: string }
      memberships: Array<{ workspace: { slug: string; name: string } }>
    }>('/me', { token })
    // An overview account (e.g. the group's CEO): no workspace of its own; its groups show read-only.
    if (me.user.platformRole === 'viewer') {
      const before = this.connection().userId
      if (before && before !== me.user.id) this.switchAccount(before, me.user.id)
      this.stopLive()
      this.clearTeamwork()
      this.saveToken(token)
      this.saveConnection({
        email: me.user.email,
        userName: me.user.name,
        userId: me.user.id,
        workspaces: [],
        workspaceSlug: null,
        overview: true
      })
      overviewService.start()
      this.notifyChanged()
      return this.status()
    }
    const workspaces: CallerWorkspace[] = []
    for (const m of me.memberships) {
      const ctx = await this.request<{ membership: { permissions: string[]; roles?: string[]; isAdmin?: boolean } }>(
        `/workspaces/${m.workspace.slug}`,
        { token }
      )
      workspaces.push({
        slug: m.workspace.slug,
        name: m.workspace.name,
        canShareAny: ctx.membership.permissions.includes('calendarSources.manage'),
        canSetColors: canSetColors(ctx.membership.permissions),
        isOwner: isOwnerOf(ctx.membership),
        canSeeTeam: canSeeTeam(ctx.membership.permissions)
      })
    }
    if (workspaces.length === 0) throw new CallerError('This account is not a member of any workspace yet.')
    // Another account on this computer: its sharing, picks and waiting changes are set aside (and come
    // back when it signs in again); nothing of one account is shown to, or sent as, the other.
    const before = this.connection().userId
    if (before && before !== me.user.id) this.switchAccount(before, me.user.id)
    // Was an overview account here: its group calendars go.
    if (this.connection().overview) overviewService.clear()
    this.saveToken(token)
    const previous = this.connection().workspaceSlug
    this.saveConnection({
      overview: false,
      email: me.user.email,
      userName: me.user.name,
      userId: me.user.id,
      workspaces,
      workspaceSlug: workspaces.some((w) => w.slug === previous) ? previous : workspaces[0]!.slug
    })
    this.restartLive()
    return this.status()
  }

  /**
   * Another account signs in here: the previous one's shares, picks and waiting
   * changes are kept aside under its id, the new one's (if it used this computer
   * before) come back, and everything cached from Teamwork is dropped.
   */
  private switchAccount(from: string, to: string): void {
    type Stash = { shares: SharesByWorkspace; picks: PicksByWorkspace; queue: QueuedAction[] }
    const stash = settingsRepository.getInternal<Record<string, Stash> | null>(ACCOUNT_STASH_KEY, null) ?? {}
    stash[from] = { shares: this.allShares(), picks: this.allPicks(), queue: this.queue() }
    const theirs = stash[to]
    delete stash[to]
    settingsRepository.setInternal(ACCOUNT_STASH_KEY, stash)
    settingsRepository.setInternal(SHARES_KEY, theirs?.shares ?? {})
    settingsRepository.setInternal(PICKS_KEY, theirs?.picks ?? {})
    settingsRepository.setInternal(QUEUE_KEY, theirs?.queue ?? [])
    settingsRepository.setInternal(CACHE_KEY, null)
    settingsRepository.setInternal(ONLINE_UNTIL_KEY, {})
    settingsRepository.setInternal(BUSY_HASH_KEY, {})
    this.cachedAt = null
    this.busyMembers = []
    this.callers = []
    this.interviewsById.clear()
  }

  /** Signs out. Shares are kept, so signing in again resumes them. */
  async signOut(): Promise<CallerStatus> {
    const token = this.token()
    this.stopLive()
    if (token) await this.request('/auth/sign-out', { method: 'POST', body: {}, token }).catch(() => undefined)
    this.saveToken(null)
    this.clearTeamwork()
    if (this.connection().overview) {
      overviewService.clear()
      this.saveConnection({ overview: false })
    }
    return this.status()
  }

  selectWorkspace(slug: string): CallerStatus {
    const c = this.connection()
    if (!c.workspaces.some((w) => w.slug === slug)) throw new CallerError('Choose one of your workspaces')
    const changed = c.workspaceSlug !== slug
    this.saveConnection({ workspaceSlug: slug })
    if (changed) this.restartLive()
    return this.status()
  }

  private requireWorkspace(): string {
    const c = this.connection()
    if (!c.serverUrl || !this.token()) throw new CallerError('Sign in to Teamwork first', 401)
    if (!c.workspaceSlug) throw new CallerError('Choose a workspace first')
    return c.workspaceSlug
  }

  // ---------------------------------------------------------------------------
  // Sharing

  /** Calendars (and local events) the member turned off for this workspace. */
  private notSent(slug: string): Set<string> {
    return new Set(settingsRepository.getInternal<Record<string, string[]>>(NOT_SENT_KEY, {})[slug] ?? [])
  }

  private saveNotSent(slug: string, ids: Set<string>): void {
    const all = settingsRepository.getInternal<Record<string, string[]>>(NOT_SENT_KEY, {})
    settingsRepository.setInternal(NOT_SENT_KEY, { ...all, [slug]: [...ids] })
  }

  /** Why a calendar can't go to Teamwork (it comes from Teamwork), or null. */
  private blockedReason(calendar: CalendarSource): string | null {
    if (isTeamworkSource(calendar.sourceUrl)) return 'This is a Teamwork calendar.'
    const teamworkHost = hostOf(this.connection().serverUrl)
    return teamworkHost && hostOf(calendar.sourceUrl) === teamworkHost ? 'This is a Teamwork feed; its interviews are on Teamwork already.' : null
  }

  /** Sent unless turned off; Teamwork's own calendars and switched-off calendars never. */
  private wantsSent(slug: string, calendar: CalendarSource): boolean {
    return calendar.enabled && !this.blockedReason(calendar) && !this.notSent(slug).has(calendar.id)
  }

  private ensuring: Promise<void> | null = null
  private ensureAgain = false

  /**
   * Makes Teamwork hold what this app sends: every calendar switched on (and
   * the local events, as one calendar) is shared, without a profile; turned
   * off or removed ones stop. Events picked one by one for a profile (before
   * profiles went away) now go with their calendars. One run at a time.
   */
  private ensureShares(slug: string): Promise<void> {
    if (this.ensuring) {
      this.ensureAgain = true
      return this.ensuring
    }
    this.ensuring = (async () => {
      try {
        do {
          this.ensureAgain = false
          await this.applyShares(slug)
        } while (this.ensureAgain)
      } finally {
        this.ensuring = null
      }
    })()
    return this.ensuring
  }

  private async applyShares(slug: string): Promise<void> {
    if (!this.token() || this.connection().workspaceSlug !== slug) return
    const off = this.notSent(slug)
    const calendars = calendarRepository.list()
    const byId = new Map(calendars.map((c) => [c.id, c]))
    for (const [key, pick] of Object.entries(this.allPicks()[slug] ?? {})) {
      if (isLocalPick(key)) continue
      await this.deleteConnection(slug, pick.connectionId)
      this.savePick(slug, key, null)
    }
    for (const [localId, share] of Object.entries(this.allShares()[slug] ?? {})) {
      const calendar = byId.get(localId)
      // Switched off in the sidebar only: kept (it syncs again once switched on).
      if (calendar && !off.has(localId) && !this.blockedReason(calendar)) continue
      await this.deleteConnection(slug, share.connectionId)
      this.saveShare(slug, localId, null)
      this.dropCopy(localId)
    }
    const added: CalendarSource[] = []
    for (const calendar of calendars) {
      const existing = this.allShares()[slug]?.[calendar.id]
      if (existing) {
        // Its name here changed (or it went by "My calendar"): renamed on Teamwork.
        const name = teamworkName(calendar)
        if (existing.name !== name) {
          await this.request(`/workspaces/${slug}/calendar/connections/${existing.connectionId}`, { method: 'PATCH', body: { name } })
            .then(() => {
              const current = this.allShares()[slug]?.[calendar.id]
              if (current) this.saveShare(slug, calendar.id, { ...current, name })
            })
            .catch((err) => console.warn('[teamwork] calendar not renamed:', errorText(err)))
        }
        continue
      }
      if (!this.wantsSent(slug, calendar)) continue
      const name = teamworkName(calendar)
      const server = await this.request<ServerCalendar>(`/workspaces/${slug}/calendar/connections/shared`, {
        method: 'POST',
        body: { name }
      })
      this.saveShare(slug, calendar.id, {
        connectionId: server.id,
        profileId: '',
        profileName: '',
        lastUploadAt: null,
        lastError: null,
        eventCount: null,
        name
      })
      added.push(calendar)
    }
    // Local calendars: the built-in Local events (unless turned off) and each added one shared with the team.
    const wantedLocal = this.localCalendarsOf(slug).filter((l) => l.send)
    for (const [key, pick] of Object.entries(this.allPicks()[slug] ?? {})) {
      if (!isLocalPick(key) || wantedLocal.some((l) => l.key === key)) continue
      // Turned off, made private or deleted: its upcoming interviews leave Teamwork.
      await this.deleteConnection(slug, pick.connectionId)
      this.savePick(slug, key, null)
    }
    for (const l of wantedLocal) {
      if (this.allPicks()[slug]?.[l.key]) continue
      const name = `${this.connection().userName || 'Member'} · ${l.name}`.slice(0, 80)
      const created = await this.request<ServerCalendar>(`/workspaces/${slug}/calendar/connections/shared`, { method: 'POST', body: { name } })
      this.savePick(slug, l.key, { connectionId: created.id, profileName: '', eventIds: [], lastUploadAt: null, lastError: null })
      void this.uploadPick(slug, l.key)
    }
    // Their uploads follow the sync (see the constructor).
    if (added.length) await this.syncLocal(added)
  }

  /** Forgets the copy kept of a calendar that is no longer sent. */
  private dropCopy(calendarId: string): void {
    void rm(this.copyFile(calendarId), { force: true }).catch(() => undefined)
  }

  /** Removes a calendar from Teamwork: its upcoming interviews go with it (past ones stay). */
  private async deleteConnection(slug: string, connectionId: string): Promise<void> {
    await this.request(`/workspaces/${slug}/calendar/connections/${connectionId}`, { method: 'DELETE' }).catch((err) => {
      // Already removed on the website: nothing left to stop.
      if (!(err instanceof CallerError && err.status === 404)) throw err
    })
  }

  /** This app's calendars and local events, and whether and how each goes to Teamwork. */
  async listShares(): Promise<CallerShares> {
    const slug = this.requireWorkspace()
    await this.ensureShares(slug).catch((err) => console.warn('[teamwork] calendars not shared:', errorText(err)))
    const shares = this.allShares()[slug] ?? {}
    const off = this.notSent(slug)
    const calendars: CallerShareRow[] = calendarRepository
      .list()
      .filter((c) => !isTeamworkSource(c.sourceUrl))
      .map((c) => ({
        localCalendarId: c.id,
        name: teamworkName(c),
        color: c.color,
        source: sourceLabel(c),
        blocked: this.blockedReason(c),
        send: !off.has(c.id) && !this.blockedReason(c),
        share: shares[c.id] ?? null
      }))
    const picks = this.allPicks()[slug] ?? {}
    return {
      calendars,
      locals: this.localCalendarsOf(slug).map((l) => {
        const pick = picks[l.key]
        return {
          id: l.id,
          name: l.name,
          color: l.color,
          send: l.send,
          eventCount: pick ? pick.eventIds.length : null,
          lastUploadAt: pick?.lastUploadAt ?? null,
          lastError: pick?.lastError ?? null
        }
      })
    }
  }

  /**
   * The member's local calendars and whether each goes to Teamwork: the built-in
   * Local events unless turned off here, an added one when shared with the team.
   */
  private localCalendarsOf(slug: string): Array<{ key: string; id: string; name: string; color: string; send: boolean }> {
    const off = this.notSent(slug)
    return [
      { key: LOCAL_PICK, id: LOCAL_PICK, name: 'Local events', color: settingsRepository.get().localEventColor, send: !off.has(LOCAL_PICK) },
      ...localCalendarRepository.list().map((c) => ({ key: localPickOf(c.id), id: c.id, name: c.name, color: c.color, send: c.shared }))
    ]
  }

  /**
   * A calendar stopped going to Teamwork, which deleted its upcoming interviews:
   * they leave this app now, not only once the live update arrives (or, offline,
   * on the next reconnect).
   */
  private async reloadAfterUnshare(slug: string): Promise<void> {
    await this.refreshInterviews(slug).catch((err) => console.warn('[teamwork] reload after turning off failed:', errorText(err)))
  }

  /** A calendar or Proton account was renamed: its name on Teamwork follows. */
  calendarsRenamed(): void {
    const slug = this.connection().workspaceSlug
    if (!slug || !this.token()) return
    void this.ensureShares(slug).catch((err) => console.warn('[teamwork] calendars not renamed:', errorText(err)))
  }

  /** A local calendar was added, changed or deleted: Teamwork follows (shared ones only). */
  localCalendarsChanged(): void {
    const slug = this.connection().workspaceSlug
    if (!slug || !this.token()) return
    const before = new Set(Object.keys(this.allPicks()[slug] ?? {}))
    void this.ensureShares(slug)
      .then(async () => {
        const now = Object.keys(this.allPicks()[slug] ?? {})
        // Events may have moved between local calendars: each shared one is sent again.
        for (const key of now) if (isLocalPick(key)) void this.uploadPick(slug, key)
        // One stopped going to Teamwork (made private or deleted): its interviews leave here too.
        if ([...before].some((key) => !now.includes(key))) await this.reloadAfterUnshare(slug)
      })
      .catch((err) => console.warn('[teamwork] local calendars not shared:', errorText(err)))
  }

  /** Sends a calendar (or LOCAL_PICK: the local events) to Teamwork again, as an interview each event. */
  async share(localCalendarId: string): Promise<CallerShares> {
    return this.setSent(localCalendarId, true)
  }

  /** Stops sending it: Teamwork deletes its upcoming interviews. */
  async unshare(localCalendarId: string): Promise<CallerShares> {
    return this.setSent(localCalendarId, false)
  }

  private async setSent(id: string, on: boolean): Promise<CallerShares> {
    const slug = this.requireWorkspace()
    // An added local calendar: shared with the team, or private (in every workspace).
    if (localCalendarRepository.get(id)) {
      localCalendarRepository.update(id, { shared: on })
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.localCalendarsChanged)
      await this.ensureShares(slug)
      if (!on) await this.reloadAfterUnshare(slug)
      return this.listShares()
    }
    if (id !== LOCAL_PICK) {
      const calendar = calendarRepository.get(id)
      if (!calendar) throw new CallerError('This calendar is gone')
      if (on && this.blockedReason(calendar)) throw new CallerError(this.blockedReason(calendar)!)
    }
    const off = this.notSent(slug)
    if (on) off.delete(id)
    else off.add(id)
    this.saveNotSent(slug, off)
    await this.ensureShares(slug)
    if (!on) await this.reloadAfterUnshare(slug)
    return this.listShares()
  }

  /**
   * The Teamwork calendars' Sync button: Teamwork asks every connected app to
   * send what it lacks of that app's calendars (from the copy each app has;
   * nothing is downloaded), updates the interviews, and every app reloads them.
   */
  async reloadInterviews(): Promise<void> {
    const slug = this.requireWorkspace()
    // Every connected app (this one too) sends what Teamwork lacks of its calendars, from the copy
    // it has: no calendar is downloaded. Members without the right to ask: just the reload.
    // Each app, this one too, reloads the interviews once they all had time to send (see 'apps.sync').
    await this.request<{ sent: number }>(`/workspaces/${slug}/desktop-apps/sync`, { method: 'POST' }).catch(() => null)
    await this.refreshInterviews(slug)
    this.lastCheckedAt = new Date().toISOString()
    this.notifyChanged()
  }

  /** Team calendar id → its member's picture, for the sidebar. */
  avatars(): Record<string, string> {
    return this.avatarsByCalendar
  }

  /** "None of these": Teamwork stops suggesting job links for this interview. */
  async dismissSuggestions(interviewId: string): Promise<void> {
    const slug = this.requireWorkspace()
    await this.request(`/workspaces/${slug}/events/${encodeURIComponent(interviewId)}/job-link-suggestions/dismiss`, { method: 'POST' })
  }

  /** Syncs every calendar shared in any workspace; their uploads follow. */
  async syncShared(): Promise<CallerSyncResult[]> {
    const ids = new Set(Object.values(this.allShares()).flatMap((forWorkspace) => Object.keys(forWorkspace)))
    // Calendars of picked events sync too, so the picked copies are current.
    for (const id of this.pickedEventIds()) {
      const calendarId = eventRepository.get(id)?.calendarId
      if (calendarId) ids.add(calendarId)
    }
    const calendars = calendarRepository.list().filter((c) => ids.has(c.id))
    if (calendars.length > 0) await this.syncLocal(calendars)
    await Promise.all(calendars.map((c) => this.uploads.get(c.id)))
    await this.uploadAllPicks()
    this.saveConnection({ lastSyncAt: new Date().toISOString() })
    const slug = this.connection().workspaceSlug
    const shares = (slug && this.allShares()[slug]) || {}
    const calendarResults = calendars
      .filter((c) => shares[c.id])
      .map((c) => {
        const s = shares[c.id]!
        return s.lastError
          ? { name: c.name, ok: false, message: s.lastError }
          : { name: c.name, ok: true, message: `${s.eventCount ?? 0} events sent` }
      })
    const picks = (slug && this.allPicks()[slug]) || {}
    const pickResults = slug
      ? this.localCalendarsOf(slug).flatMap((l) => {
          const pick = picks[l.key]
          if (!pick) return []
          return [
            pick.lastError
              ? { name: l.name, ok: false, message: pick.lastError }
              : { name: l.name, ok: true, message: `${pick.eventIds.length} ${pick.eventIds.length === 1 ? 'event' : 'events'} sent` }
          ]
        })
      : []
    return [...calendarResults, ...pickResults]
  }

  // ---------------------------------------------------------------------------
  // Single events

  private pickedEventIds(): string[] {
    return Object.values(this.allPicks()).flatMap((forWorkspace) => Object.values(forWorkspace).flatMap((p) => p.eventIds))
  }

  /** One event's sharing state in the chosen workspace. */
  async eventShare(eventId: string): Promise<CallerEventShare> {
    const c = this.connection()
    const empty: CallerEventShare = {
      signedIn: false,
      workspaceName: null,
      profiles: [],
      profileId: null,
      calendarSharedWith: null,
      fromTeamwork: false,
      teamwork: null,
      error: null
    }
    if (!c.serverUrl || !this.token() || !c.workspaceSlug) return empty
    const slug = c.workspaceSlug
    const event = eventRepository.get(eventId)
    const base = {
      ...empty,
      signedIn: true,
      workspaceName: c.workspaces.find((w) => w.slug === slug)?.name ?? null,
      profileId: null,
      // Sent to Teamwork: its calendar is, or (a local event) the local events are.
      calendarSharedWith: (
        event?.isLocalEvent
          ? this.allPicks()[slug]?.[localPickOf(event.localCalendarId)]
          : event?.calendarId
            ? this.allShares()[slug]?.[event.calendarId]
            : null
      )
        ? 'Teamwork'
        : null,
      fromTeamwork: Boolean(event?.calendarId && isTeamworkSource(calendarRepository.get(event.calendarId)?.sourceUrl ?? '')),
      teamwork: this.teamworkInfo(slug, event)
    }
    return base
  }

  /** Company, role and round Teamwork has for the interview behind an event, if any. */
  interviewDetails(eventId: string): { company: string | null; role: string | null; round: string | null } | null {
    const slug = this.connection().workspaceSlug
    const event = eventRepository.get(eventId)
    if (!slug || !event) return null
    const interview = this.teamworkInfo(slug, event)?.interview
    return interview ? { company: interview.company, role: interview.role, round: interview.round } : null
  }

  /** The workspace interview behind an event: its own Teamwork event, or the member's event that became one. */
  private teamworkInfo(slug: string, event: CalendarEvent | null): CallerEventShare['teamwork'] {
    if (!event) return null
    const annotated = this.annotations()[event.id]
    if (annotated) {
      const interview = annotated.interviewId ? this.interviewsById.get(annotated.interviewId) : undefined
      return {
        label: annotated.label,
        url: annotated.url,
        interview: interview ? this.interviewOf(interview) : null,
        offlineSince: this.liveUp ? null : this.cachedAt
      }
    }
    const calendar = event.calendarId ? calendarRepository.get(event.calendarId) : null
    // Another member's busy time: nothing on Teamwork to show.
    if (event.externalId?.startsWith('busy:')) return null
    if (calendar && isTeamworkSource(calendar.sourceUrl) && event.externalId) {
      const interview = this.interviewsById.get(event.externalId)
      return {
        label: interview ? this.detailsOf(interview) : event.title,
        url: this.urlOf(slug, event.externalId),
        interview: interview ? this.interviewOf(interview) : null,
        offlineSince: this.liveUp ? null : this.cachedAt
      }
    }
    return null
  }

  /** Shares one event with a profile without sharing its calendar; null stops sharing it. */
  async shareEvent(eventId: string, profileId: string | null): Promise<CallerEventShare> {
    const slug = this.requireWorkspace()
    const event = eventRepository.get(eventId)
    if (!event) throw new CallerError('This event is gone')
    if (event.calendarId && isTeamworkSource(calendarRepository.get(event.calendarId)?.sourceUrl ?? '')) {
      throw new CallerError('This interview comes from Teamwork.')
    }
    if (event.calendarId && this.allShares()[slug]?.[event.calendarId]) {
      throw new CallerError('Its whole calendar is shared already, so this event is on Teamwork.')
    }
    const touched = new Set<string>()
    // An event is picked for one profile at most.
    for (const [pid, pick] of Object.entries(this.allPicks()[slug] ?? {})) {
      if (pick.eventIds.includes(eventId) && pid !== profileId) {
        this.savePick(slug, pid, { ...pick, eventIds: pick.eventIds.filter((id) => id !== eventId) })
        touched.add(pid)
      }
    }
    if (profileId) {
      let pick = this.allPicks()[slug]?.[profileId]
      if (!pick) {
        const name = `${this.connection().userName || 'Member'}'s picked interviews`.slice(0, 80)
        const created = await this.request<ServerCalendar>(`/workspaces/${slug}/calendar/connections/shared`, {
          method: 'POST',
          body: { name, profileId }
        })
        pick = { connectionId: created.id, profileName: created.profile?.fullName ?? 'Profile', eventIds: [], lastUploadAt: null, lastError: null }
      }
      if (!pick.eventIds.includes(eventId)) this.savePick(slug, profileId, { ...pick, eventIds: [...pick.eventIds, eventId] })
      touched.add(profileId)
    }
    await Promise.all([...touched].map((pid) => this.uploadPick(slug, pid)))
    this.scheduleBusy()
    return this.eventShare(eventId)
  }

  private localTimer: NodeJS.Timeout | null = null

  /**
   * A local event was changed or deleted: picks holding a local event (or one
   * that's gone) are sent again, so Teamwork's interview follows it. Busy time too.
   */
  localEventsChanged(): void {
    if (this.localTimer) clearTimeout(this.localTimer)
    this.localTimer = setTimeout(() => {
      this.localTimer = null
      for (const [slug, forWorkspace] of Object.entries(this.allPicks())) {
        for (const [profileId, pick] of Object.entries(forWorkspace)) {
          const affected =
            isLocalPick(profileId) ||
            pick.eventIds.some((id) => {
              const event = eventRepository.get(id)
              return !event || event.isLocalEvent
            })
          if (affected) void this.uploadPick(slug, profileId).catch((err) => console.warn('[teamwork] pick not sent:', errorText(err)))
        }
      }
      this.scheduleBusy()
    }, 1_000)
  }

  /** A local calendar's events Teamwork gets (`key`: its pick): a month back to a year ahead. */
  private localEvents(key: string): CalendarEvent[] {
    const from = new Date(Date.now() - LOCAL_PAST_DAYS * DAY_MS).toISOString()
    const to = new Date(Date.now() + LOCAL_FUTURE_DAYS * DAY_MS).toISOString()
    return eventRepository.listInRange(from, to).filter((e) => e.isLocalEvent && localPickOf(e.localCalendarId) === key)
  }

  /** After a calendar synced: sends again every pick holding one of its events (or an event that left it). */
  private async uploadPicksOf(calendarId: string): Promise<void> {
    for (const [slug, forWorkspace] of Object.entries(this.allPicks())) {
      for (const [profileId, pick] of Object.entries(forWorkspace)) {
        const affected = pick.eventIds.some((id) => {
          const event = eventRepository.get(id)
          return !event || event.calendarId === calendarId
        })
        if (affected) await this.uploadPick(slug, profileId)
      }
    }
  }

  private async uploadAllPicks(): Promise<void> {
    for (const [slug, forWorkspace] of Object.entries(this.allPicks())) {
      for (const profileId of Object.keys(forWorkspace)) await this.uploadPick(slug, profileId)
    }
  }

  /**
   * Sends one profile's picked events as its "picked interviews" calendar.
   * Events no longer in their calendar are dropped from the pick, so Teamwork
   * removes or cancels them like any removed invitation.
   */
  private uploadPick(slug: string, profileId: string): Promise<void> {
    if (!this.token()) return Promise.resolve()
    const key = `pick:${slug}:${profileId}`
    const previous = this.uploads.get(key) ?? Promise.resolve()
    const run = previous.then(async () => {
      const pick = this.allPicks()[slug]?.[profileId]
      if (!pick) return
      const local = isLocalPick(profileId)
      const events = local
        ? this.localEvents(profileId)
        : pick.eventIds.map((id) => eventRepository.get(id)).filter((e): e is CalendarEvent => Boolean(e))
      const kept = events.map((e) => e.id)
      const localName =
        profileId === LOCAL_PICK
          ? 'Local events'
          : (localCalendarRepository.get(profileId.slice(LOCAL_PICK_PREFIX.length))?.name ?? 'Local calendar')
      const ics = buildIcs(events, local ? localName : `Picked for ${pick.profileName}`)
      // The stamp line changes every time; the fingerprint ignores it.
      const hash = fingerprint(ics.replace(/^DTSTAMP:.*$/gm, ''))
      if (pick.lastHash === hash && !pick.lastError && kept.length === pick.eventIds.length && kept.every((id, n) => pick.eventIds[n] === id)) return
      try {
        const result = await this.request<ServerCalendar>(`/workspaces/${slug}/calendar/connections/${pick.connectionId}/ics`, {
          method: 'POST',
          body: { ics, fileName: 'picked-interviews.ics', hash }
        })
        this.savePick(slug, profileId, {
          ...pick,
          eventIds: kept,
          profileName: result.profile?.fullName ?? pick.profileName,
          lastUploadAt: new Date().toISOString(),
          lastError: result.status === 'error' ? (result.lastError ?? 'Teamwork could not read the events') : null,
          lastHash: result.status === 'error' ? null : hash
        })
      } catch (err) {
        if (err instanceof CallerError && err.status === 404) {
          // Removed on the website: the picks are gone there too.
          this.savePick(slug, profileId, null)
          return
        }
        this.savePick(slug, profileId, { ...pick, lastError: err instanceof Error ? err.message : String(err) })
        if (this.liveUp) this.scheduleRecheck(slug)
      }
    })
    const settled = run.catch(() => undefined)
    this.uploads.set(key, settled)
    return settled
  }

  /** Proton calendars are exported first (as their Sync button does); other calendars sync directly. */
  private async syncLocal(calendars: CalendarSource[]): Promise<void> {
    const accounts = [...new Set(calendars.map((c) => c.accountId).filter((id): id is string => Boolean(id)))]
    const others = calendars.filter((c) => !c.accountId)
    await Promise.all([
      ...accounts.map((id) => protonAccountService.sync(id)),
      ...others.map((c) => syncService.syncOne(c.id, { force: true }))
    ])
  }

  /** After a calendar synced: uploads it to every workspace it is shared in. */
  private uploadShared(calendar: CalendarSource, ics: string): Promise<void> {
    const targets = Object.keys(this.allShares()).filter((slug) => this.allShares()[slug]?.[calendar.id])
    if (targets.length === 0 || !this.token()) return Promise.resolve()
    // Kept, so "Sync" can send the current state again without downloading the calendar.
    void mkdir(join(app.getPath('userData'), 'teamwork-sent'), { recursive: true })
      .then(() => writeFile(this.copyFile(calendar.id), ics, 'utf8'))
      .catch((err) => console.warn('[teamwork] copy not kept:', errorText(err)))
    const previous = this.uploads.get(calendar.id) ?? Promise.resolve()
    const run = previous.then(async () => {
      for (const slug of targets) {
        const share = this.allShares()[slug]?.[calendar.id]
        if (!share) continue
        const hash = fingerprint(ics)
        // Nothing changed since the last successful send: no request at all.
        if (share.lastHash === hash && !share.lastError) continue
        try {
          if (Buffer.byteLength(ics, 'utf8') > MAX_UPLOAD_BYTES) throw new CallerError('This calendar is too large to share (8 MB at most)')
          const result = await this.request<ServerCalendar>(`/workspaces/${slug}/calendar/connections/${share.connectionId}/ics`, {
            method: 'POST',
            body: { ics, fileName: calendar.name, hash }
          })
          this.saveShare(slug, calendar.id, {
            ...share,
            profileName: result.profile?.fullName ?? share.profileName,
            lastUploadAt: new Date().toISOString(),
            lastError: result.status === 'error' ? (result.lastError ?? 'Teamwork could not read the calendar') : null,
            eventCount: result.eventCount,
            lastHash: result.status === 'error' ? null : hash
          })
        } catch (err) {
          if (err instanceof CallerError && err.status === 404) {
            // Removed on the website: stop sharing here too.
            this.saveShare(slug, calendar.id, null)
            continue
          }
          this.saveShare(slug, calendar.id, { ...share, lastError: err instanceof Error ? err.message : String(err) })
          if (this.liveUp) this.scheduleRecheck(slug)
        }
      }
    })
    const settled = run.catch(() => undefined)
    this.uploads.set(calendar.id, settled)
    return settled
  }

  // ---------------------------------------------------------------------------
  // Interviews

}

export const callerService = new CallerService()

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Short fingerprint of a file's text, to skip sending an unchanged calendar. */
function fingerprint(text: string): string {
  return createHash('sha1').update(text).digest('hex')
}
