import { create } from 'zustand'
import type {
  AppSettings,
  CalendarEvent,
  CalendarSource,
  CalendarSourceInput,
  LocalCalendarRow,
  LocalEventInput,
  OpenEventRequest,
  ProtonAccount,
  ProtonAccountPatch,
  RecurrenceScope,
  SyncStatus,
  TeamworkView
} from '@shared/types'
import { isAssignedSource, isTeamworkSource, teamCalendarSet } from '@shared/sources'
import { setDisplayTimeZone } from '../utils/dates'
import { errorMessage } from '../utils/errors'
import { applyTheme } from '../utils/theme'

export type View = 'calendar' | 'pipeline' | 'calendars' | 'caller' | 'connections' | 'settings'

/**
 * What the calendar shows: Personal ('mine': this app's own calendars, local
 * calendars and "Assigned to me") or Team (the Team calendars, From or Caller,
 * or an overview's groups; in the Day view, the team's board). Each calendar's
 * own show/hide applies on top.
 */
export type CalendarScope = 'mine' | 'team'
const SCOPE_KEY = 'calendar.mode'
/** Team calendars by caller (default) or by the app each interview came from ('bidders': From). */
const TEAM_VIEW_KEY = 'calendar.teamView'

function storedScope(): CalendarScope {
  try {
    return localStorage.getItem(SCOPE_KEY) === 'team' ? 'team' : 'mine'
  } catch {
    return 'mine'
  }
}

function storedTeamView(): TeamworkView {
  try {
    return localStorage.getItem(TEAM_VIEW_KEY) === 'bidders' ? 'bidders' : 'callers'
  } catch {
    return 'callers'
  }
}

/**
 * Whether the scope leaves this calendar out (only once there are Teamwork
 * calendars to split from). Team shows one set of Team calendars: From or Caller.
 */
export function scopeHides(
  calendar: Pick<CalendarSource, 'sourceUrl'>,
  scope: CalendarScope,
  hasTeam: boolean,
  teamView: TeamworkView
): boolean {
  if (!hasTeam) return false
  // "Assigned to me" belongs with Personal; the Team side has those interviews on the Team calendars.
  const team = isTeamworkSource(calendar.sourceUrl) && !isAssignedSource(calendar.sourceUrl)
  if (scope === 'mine') return team
  if (!team) return true
  const set = teamCalendarSet(calendar.sourceUrl)
  return set !== null && set !== teamView
}

/** Key of a local event's calendar: its local calendar's id, or LOCAL_EVENTS_KEY (the built-in Local events). */
export function localKeyOf(event: Pick<CalendarEvent, 'localCalendarId'>): string {
  return event.localCalendarId ?? LOCAL_EVENTS_KEY
}

/** The built-in Local events and the added local calendars, with their colors and visibility. */
export function localCalendarList(
  settings: AppSettings | null,
  localCalendars: LocalCalendarRow[]
): Array<{ key: string; name: string; color: string; visible: boolean; row: LocalCalendarRow | null }> {
  const hidden = new Set(settings?.hiddenCalendarIds ?? [])
  return [
    {
      key: LOCAL_EVENTS_KEY,
      name: 'Local events',
      color: settings?.localEventColor ?? '#10b981',
      visible: settings?.showLocalEvents ?? true,
      row: null
    },
    ...localCalendars.map((c) => ({ key: c.id, name: c.name, color: c.color, visible: !hidden.has(c.id), row: c }))
  ]
}

/**
 * What the calendar, the sidebar and search show: enabled calendars that are
 * in the scope and not hidden; the local calendars shown (Personal only), key →
 * color; and whether interviews take the color of where they came from (Team by
 * caller with one caller shown: "Only").
 */
export function visibleCalendars(
  calendars: CalendarSource[],
  settings: AppSettings | null,
  scope: CalendarScope,
  teamView: TeamworkView,
  localCalendars: LocalCalendarRow[]
): { calendars: CalendarSource[]; locals: Map<string, string>; colorByFrom: boolean } {
  const hidden = new Set(settings?.hiddenCalendarIds ?? [])
  const hasTeam = calendars.some((c) => c.enabled && isTeamworkSource(c.sourceUrl) && !isAssignedSource(c.sourceUrl))
  const shown = calendars.filter((c) => c.enabled && !hidden.has(c.id) && !scopeHides(c, scope, hasTeam, teamView))
  const localsInView = !(hasTeam && scope === 'team')
  const locals = new Map(
    localsInView ? localCalendarList(settings, localCalendars).filter((l) => l.visible).map((l) => [l.key, l.color]) : []
  )
  const callerCalendars = shown.filter((c) => teamCalendarSet(c.sourceUrl) === 'callers')
  return { calendars: shown, locals, colorByFrom: scope === 'team' && callerCalendars.length === 1 }
}

/** A local event's color (its own, or its local calendar's), whether or not it is shown. */
export function useLocalEventColor(): (e: Pick<CalendarEvent, 'localCalendarId' | 'color'>) => string {
  const settings = useAppStore((s) => s.settings)
  const localCalendars = useAppStore((s) => s.localCalendars)
  return (e) => {
    const key = localKeyOf(e)
    return e.color ?? localCalendarList(settings, localCalendars).find((l) => l.key === key)?.color ?? '#10b981'
  }
}

/** The name of a local event's calendar. */
export function useLocalCalendarName(): (e: Pick<CalendarEvent, 'localCalendarId'>) => string {
  const localCalendars = useAppStore((s) => s.localCalendars)
  return (e) => (e.localCalendarId ? (localCalendars.find((c) => c.id === e.localCalendarId)?.name ?? 'Local calendar') : 'Local events')
}

/** An event's color in the calendar, or undefined when it isn't shown. */
export function eventColor(
  e: Pick<CalendarEvent, 'isLocalEvent' | 'localCalendarId' | 'calendarId' | 'color'>,
  shown: { calendars: Map<string, string>; locals: Map<string, string>; colorByFrom: boolean }
): string | undefined {
  if (e.isLocalEvent) {
    const color = shown.locals.get(localKeyOf(e))
    return color ? (e.color ?? color) : undefined
  }
  const color = shown.calendars.get(e.calendarId ?? '')
  return color && shown.colorByFrom && e.color ? e.color : color
}

/** Tab of the Help popup (opened from the logo, or after an update). */
export type HelpTab = 'guide' | 'whats-new'

/** What the local-event dialog is doing, if open. */
export type EventEditorState =
  | { mode: 'create'; defaults: Partial<LocalEventInput> }
  | { mode: 'edit'; event: CalendarEvent }
  | null

/**
 * In-app confirmation dialog. We don't use window.confirm(): on Windows, Electron
 * doesn't give keyboard focus back to the page after a native dialog, so text
 * inputs stop accepting typing until the window is re-focused.
 */
export interface ConfirmOptions {
  title: string
  message: string
  confirmLabel?: string
  danger?: boolean
}

export interface ConfirmRequest extends ConfirmOptions {
  resolve: (confirmed: boolean) => void
}

/** In-app dialog with a list of options (radio buttons), e.g. "This event / All events". */
export interface ChoiceOptions {
  title: string
  choices: { value: string; label: string }[]
  confirmLabel?: string
  danger?: boolean
}

export interface ChoiceRequest extends ChoiceOptions {
  resolve: (value: string | null) => void
}

/** Events of one calendar in the period the calendar shows. */
export interface EventCounts {
  total: number
  /** Already ended */
  done: number
  /** Still to come (or in progress) */
  scheduled: number
  /** Events per picked status id (Follow-Up, Passed, ...) */
  statuses: Record<string, number>
}

/** Key of local events in PeriodStats.counts (the others are calendar ids). */
export const LOCAL_EVENTS_KEY = 'local'

/** Counts for the week/month/day the calendar shows, per calendar. */
export interface PeriodStats {
  /** e.g. "Week · Oct 4 – 10, 2026" */
  label: string
  counts: Record<string, EventCounts>
}

export interface Toast {
  id: number
  kind: 'error' | 'info'
  message: string
}

/**
 * Global UI state. Persistent data lives in SQLite (main process); this store only
 * caches what the UI needs and wraps the IPC calls so components stay simple.
 * Events themselves are not stored here: FullCalendar requests them per visible
 * range, and `eventsVersion` is bumped to tell it to refetch.
 */
interface AppState {
  ready: boolean
  view: View
  calendars: CalendarSource[]
  protonAccounts: ProtonAccount[]
  settings: AppSettings | null
  syncStatus: SyncStatus
  selectedEventId: string | null
  /** Date the calendar should navigate to (set when opening an event from a reminder) */
  focusDate: { date: string; seq: number } | null
  eventsVersion: number
  /** Set by the calendar page for the sidebar; null while another page is open. */
  periodStats: PeriodStats | null
  eventEditor: EventEditorState
  toasts: Toast[]
  /** Open tab of the Help popup; null while it's closed. */
  helpTab: HelpTab | null
  calendarScope: CalendarScope
  setCalendarScope(scope: CalendarScope): void
  /** Team calendars by caller, or From (by the app each interview came from). */
  teamView: TeamworkView
  setTeamView(view: TeamworkView): void
  /** Local calendars besides the built-in Local events. */
  localCalendars: LocalCalendarRow[]
  loadLocalCalendars(): Promise<void>
  /** Shows exactly these calendars of `among` (the rest of `among` hidden); local events on or off. */
  showCalendars(among: string[], shown: string[], showLocal?: boolean): Promise<void>

  init(): Promise<void>
  setView(view: View): void
  /** Opens the Help popup on a tab (or switches tab); null closes it. */
  setHelpTab(tab: HelpTab | null): void
  selectEvent(id: string | null): void
  /** Reminder or tray click: show the calendar, jump to the date and select the event. */
  openEvent(request: OpenEventRequest): void
  refreshEvents(): void
  notify(message: string, kind?: Toast['kind']): void
  confirmRequest: ConfirmRequest | null
  /** Shows the in-app confirmation dialog; resolves true if the user confirms. */
  askConfirm(options: ConfirmOptions): Promise<boolean>
  resolveConfirm(confirmed: boolean): void
  choiceRequest: ChoiceRequest | null
  /** Shows the in-app choice dialog; resolves the picked value, or null if cancelled. */
  askChoice(options: ChoiceOptions): Promise<string | null>
  resolveChoice(value: string | null): void
  /**
   * For a date of a repeating event: asks which dates an edit/delete applies to.
   * `allowThis` = false when the change can't apply to one date (a new repeat rule).
   */
  askRecurrenceScope(action: 'edit' | 'delete', allowThis?: boolean): Promise<RecurrenceScope | null>
  dismissToast(id: number): void

  loadCalendars(): Promise<void>
  setProtonAccounts(accounts: ProtonAccount[]): void
  addProtonAccount(label: string): Promise<boolean>
  updateProtonAccount(id: string, patch: ProtonAccountPatch): Promise<boolean>
  removeProtonAccount(id: string): Promise<void>
  protonAction(action: 'openLogin' | 'openProton' | 'syncAccount', id: string): Promise<void>
  syncAllProtonAccounts(): Promise<void>
  createCalendar(input: CalendarSourceInput): Promise<boolean>
  updateCalendar(id: string, input: Partial<CalendarSourceInput>): Promise<boolean>
  removeCalendar(id: string): Promise<void>
  toggleCalendarVisibility(id: string): Promise<void>
  /** Native file picker for an exported .ics file; resolves to a file: URL or null. */
  pickIcsFile(): Promise<string | null>

  syncAll(): Promise<void>
  syncOne(id: string): Promise<void>
  applySyncStatus(status: SyncStatus): void

  updateSettings(patch: Partial<AppSettings>): Promise<void>

  openEventEditor(state: Exclude<EventEditorState, null>): void
  closeEventEditor(): void
  /** `scope`: which dates of a repeating event the edit applies to. */
  saveLocalEvent(input: LocalEventInput, scope?: RecurrenceScope): Promise<boolean>
  deleteLocalEvent(id: string, scope?: RecurrenceScope): Promise<void>
  /** A status id from Settings, or null to clear the status. */
  setEventStatus(id: string, statusId: string | null): Promise<void>
  setEventImportant(id: string, important: boolean): Promise<void>
  /** Follow-up reminder (ISO time) for an event marked Follow-Up; null removes it. */
  setFollowUpReminder(id: string, remindAt: string | null): Promise<void>
}

let toastSeq = 0

export const useAppStore = create<AppState>((set, get) => {
  /** Runs an IPC call, turning failures into a toast instead of an unhandled rejection. */
  async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn()
    } catch (err) {
      get().notify(errorMessage(err), 'error')
      return undefined
    }
  }

  return {
    ready: false,
    view: 'calendar',
    calendars: [],
    protonAccounts: [],
    settings: null,
    syncStatus: { running: false, syncingIds: [], queuedIds: [], nextFetch: null, lastRunAt: null, results: [] },
    selectedEventId: null,
    focusDate: null,
    eventsVersion: 0,
    periodStats: null,
    eventEditor: null,
    toasts: [],
    helpTab: null,

    async init() {
      const [calendars, settings, syncStatus, protonAccounts, localCalendars] = await Promise.all([
        window.api.calendars.list(),
        window.api.settings.get(),
        window.api.sync.status(),
        window.api.proton.listAccounts(),
        window.api.localCalendars.list()
      ])
      setDisplayTimeZone(settings.primaryTimeZone)
      applyTheme(settings.theme)
      set({ calendars, settings, syncStatus, protonAccounts, localCalendars, ready: true })
      window.api.localCalendars.onChanged(() => void get().loadLocalCalendars())
    },

    setView: (view) => set({ view }),
    setHelpTab: (tab) => set({ helpTab: tab }),
    selectEvent: (id) => set({ selectedEventId: id }),
    openEvent: (request) =>
      set((s) => ({
        view: 'calendar',
        selectedEventId: request.eventId,
        focusDate: { date: request.startTime, seq: (s.focusDate?.seq ?? 0) + 1 }
      })),
    refreshEvents: () => set((s) => ({ eventsVersion: s.eventsVersion + 1 })),

    notify(message, kind = 'info') {
      const id = ++toastSeq
      set((s) => ({ toasts: [...s.toasts, { id, kind, message }] }))
      setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 4000)
    },
    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

    confirmRequest: null,
    askConfirm(options) {
      // A newer request replaces (and cancels) one that is still open.
      get().confirmRequest?.resolve(false)
      return new Promise<boolean>((resolve) => set({ confirmRequest: { ...options, resolve } }))
    },
    resolveConfirm(confirmed) {
      const request = get().confirmRequest
      set({ confirmRequest: null })
      request?.resolve(confirmed)
    },

    choiceRequest: null,
    askChoice(options) {
      get().choiceRequest?.resolve(null)
      return new Promise<string | null>((resolve) => set({ choiceRequest: { ...options, resolve } }))
    },
    resolveChoice(value) {
      const request = get().choiceRequest
      set({ choiceRequest: null })
      request?.resolve(value)
    },
    async askRecurrenceScope(action, allowThis = true) {
      const choices = [
        ...(allowThis ? [{ value: 'this', label: 'This event' }] : []),
        { value: 'following', label: 'This and following events' },
        { value: 'all', label: 'All events' }
      ]
      const value = await get().askChoice({
        title: action === 'edit' ? 'Edit recurring event' : 'Delete recurring event',
        choices,
        confirmLabel: action === 'edit' ? 'Save' : 'Delete',
        danger: action === 'delete'
      })
      return value as RecurrenceScope | null
    },

    async loadCalendars() {
      const calendars = await attempt(() => window.api.calendars.list())
      if (calendars) set({ calendars })
    },

    async createCalendar(input) {
      const created = await attempt(() => window.api.calendars.create(input))
      if (!created) return false
      set((s) => ({ calendars: [...s.calendars, created] }))
      return true
    },

    async updateCalendar(id, input) {
      const updated = await attempt(() => window.api.calendars.update(id, input))
      if (!updated) return false
      // CalendarPage refetches by itself when color / enabled state change.
      set((s) => ({ calendars: s.calendars.map((c) => (c.id === id ? updated : c)) }))
      return true
    },

    async removeCalendar(id) {
      const ok = await attempt(() => window.api.calendars.remove(id).then(() => true))
      if (!ok) return
      set((s) => ({ calendars: s.calendars.filter((c) => c.id !== id), selectedEventId: null }))
      get().refreshEvents()
    },

    calendarScope: storedScope(),
    setCalendarScope(scope) {
      try {
        localStorage.setItem(SCOPE_KEY, scope)
      } catch {
        // Remembering the choice is a convenience only.
      }
      set({ calendarScope: scope })
    },

    teamView: storedTeamView(),
    setTeamView(view) {
      try {
        localStorage.setItem(TEAM_VIEW_KEY, view)
      } catch {
        // Remembering the choice is a convenience only.
      }
      set({ teamView: view })
    },

    localCalendars: [],
    async loadLocalCalendars() {
      const localCalendars = await attempt(() => window.api.localCalendars.list())
      if (localCalendars) {
        set({ localCalendars })
        get().refreshEvents()
      }
    },

    async showCalendars(among, shown, showLocal) {
      const keep = new Set(shown)
      const others = (get().settings?.hiddenCalendarIds ?? []).filter((id) => !among.includes(id))
      const hiddenCalendarIds = [...others, ...among.filter((id) => !keep.has(id))]
      await get().updateSettings(showLocal === undefined ? { hiddenCalendarIds } : { hiddenCalendarIds, showLocalEvents: showLocal })
    },

    async toggleCalendarVisibility(id) {
      const hidden = get().settings?.hiddenCalendarIds ?? []
      const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id]
      await get().updateSettings({ hiddenCalendarIds: next })
    },

    setProtonAccounts(accounts) {
      const before = get().protonAccounts
      set({ protonAccounts: accounts })
      // An export just finished: calendars may have been created or relinked.
      const finished = accounts.some((a) => a.status !== 'syncing' && before.find((b) => b.id === a.id)?.status === 'syncing')
      if (finished) void get().loadCalendars()
    },

    async addProtonAccount(label) {
      const account = await attempt(() => window.api.proton.addAccount(label))
      if (!account) return false
      set((s) => ({ protonAccounts: [...s.protonAccounts.filter((a) => a.id !== account.id), account] }))
      return true
    },

    async updateProtonAccount(id, patch) {
      const account = await attempt(() => window.api.proton.updateAccount(id, patch))
      if (!account) return false
      set((s) => ({ protonAccounts: s.protonAccounts.map((a) => (a.id === id ? account : a)) }))
      return true
    },

    async removeProtonAccount(id) {
      const ok = await attempt(() => window.api.proton.removeAccount(id).then(() => true))
      if (!ok) return
      set((s) => ({ protonAccounts: s.protonAccounts.filter((a) => a.id !== id), selectedEventId: null }))
      await get().loadCalendars()
      get().refreshEvents()
    },

    async protonAction(action, id) {
      await attempt(() => window.api.proton[action](id))
    },

    async syncAllProtonAccounts() {
      await attempt(() => window.api.proton.syncAll())
    },

    async pickIcsFile() {
      return (await attempt(() => window.api.calendars.pickIcsFile())) ?? null
    },

    async syncAll() {
      await attempt(() => window.api.sync.runAll())
    },

    async syncOne(id) {
      await attempt(() => window.api.sync.runOne(id))
    },

    /** Called for every status push from the main process. */
    applySyncStatus(status) {
      const wasRunning = get().syncStatus.running
      set({ syncStatus: status })
      if (wasRunning && !status.running) {
        // A run just finished: reload calendars (last sync / error) and events.
        void get().loadCalendars()
        get().refreshEvents()
      }
    },

    async updateSettings(patch) {
      // CalendarPage refetches by itself when visibility / local event options change.
      const settings = await attempt(() => window.api.settings.update(patch))
      if (!settings) return
      // Before set(): components re-render with the new zone already in place.
      setDisplayTimeZone(settings.primaryTimeZone)
      applyTheme(settings.theme)
      set({ settings })
    },

    openEventEditor: (state) => set({ eventEditor: state }),
    closeEventEditor: () => set({ eventEditor: null }),

    async saveLocalEvent(input, scope) {
      const editor = get().eventEditor
      const saved = await attempt(() =>
        editor?.mode === 'edit'
          ? window.api.events.updateLocal(editor.event.id, input, scope)
          : window.api.events.createLocal(input)
      )
      if (!saved) return false
      set({ eventEditor: null, selectedEventId: saved.id })
      get().refreshEvents()
      return true
    },

    async deleteLocalEvent(id, scope) {
      const ok = await attempt(() => window.api.events.removeLocal(id, scope).then(() => true))
      if (!ok) return
      // Deleting a date of a series removes other dates too; the selection only matters for this one.
      set((s) => ({ selectedEventId: s.selectedEventId === id ? null : s.selectedEventId }))
      get().refreshEvents()
    },

    async setEventStatus(id, statusId) {
      const ok = await attempt(() => window.api.events.setStatus(id, statusId).then(() => true))
      if (ok) get().refreshEvents()
    },

    async setEventImportant(id, important) {
      const ok = await attempt(() => window.api.events.setImportant(id, important).then(() => true))
      if (ok) get().refreshEvents()
    },

    async setFollowUpReminder(id, remindAt) {
      const ok = await attempt(() => window.api.events.setFollowUpReminder(id, remindAt).then(() => true))
      if (ok) get().refreshEvents()
    }
  }
})
