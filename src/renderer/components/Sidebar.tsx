import { useEffect, useMemo, useRef, useState } from 'react'
import {
  localCalendarList,
  localKeyOf,
  scopeHides,
  LOCAL_EVENTS_KEY,
  useAppStore,
  type EventCounts,
  type PeriodStats,
  type View
} from '../stores/appStore'
import { formatAge, formatRelative } from '../utils/dates'
import { isProtonStale } from '../utils/proton'
import { DEFAULT_EVENT_STATUSES } from '@shared/eventStatus'
import { isAssignedSource, isOverviewSource, isTeamworkSource, teamCalendarSet } from '@shared/sources'
import type { EventStatusDef, LocalCalendarRow, ProtonAccount } from '@shared/types'
import { useNow } from '../hooks/useNow'
import { useMediaQuery } from '../hooks/useMediaQuery'
import {
  AlertIcon,
  CalendarIcon,
  ClockIcon,
  EyeIcon,
  EyeOffIcon,
  KanbanIcon,
  LayersIcon,
  LinkIcon,
  PaletteIcon,
  PanelLeftIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon
} from './icons'
import { Button, ColorDot, Spinner } from './ui'
import { errorMessage } from '../utils/errors'
import { AppLogo } from './AppLogo'
import { TeamworkColorDialog } from './TeamworkColorDialog'
import { LocalCalendarDialog } from './LocalCalendarDialog'
import { SearchBox } from './SearchBox'
import { APP_NAME } from '@shared/brand'

function CalendarRow({
  name,
  color,
  visible,
  error,
  onToggle,
  onSync,
  syncing = false,
  syncTitle,
  counts,
  flashKey,
  onColor,
  colorTitle,
  onOnly,
  avatar
}: {
  name: string
  color: string
  /** A Teamwork member's picture, shown small next to the name. */
  avatar?: string | null
  /** Shows this calendar alone (the others in view hidden). */
  onOnly?: () => void
  /** Teamwork calendars: changes the caller's color on Teamwork (for members allowed to). */
  onColor?: () => void
  colorTitle?: string
  visible: boolean
  error?: string | null
  onToggle: () => void
  /** Omitted for rows that can't be synced (local events). */
  onSync?: () => void
  syncing?: boolean
  syncTitle?: string
  /** Events in the period the calendar shows; omitted while the calendar page isn't open. */
  counts?: EventCounts
  /**
   * Set while an event of this calendar is selected: the row keeps an outline, and
   * flashes once each time the key changes (a new selection).
   */
  flashKey?: number | null
}) {
  const rowRef = useRef<HTMLLIElement>(null)
  useEffect(() => {
    const el = rowRef.current
    if (!flashKey || !el) return
    el.classList.remove(ROW_FLASH_CLASS)
    void el.offsetWidth // restart the animation
    el.classList.add(ROW_FLASH_CLASS)
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    const done = (): void => el.classList.remove(ROW_FLASH_CLASS)
    el.addEventListener('animationend', done, { once: true })
    return () => el.removeEventListener('animationend', done)
  }, [flashKey])
  const iconButton = 'shrink-0 rounded p-1 text-slate-500 hover:bg-slate-700 hover:text-slate-200 disabled:hover:bg-transparent'
  // The hover buttons take the place of the counts.
  const onHover = 'hidden group-focus-within:block group-hover:block'
  return (
    <li
      ref={rowRef}
      className={`group flex items-center rounded-md pr-1 hover:bg-slate-800 ${flashKey ? ROW_SELECTED_CLASS : ''}`}
      style={{ '--row-color': color } as React.CSSProperties}
    >
      <button
        onClick={onToggle}
        title={visible ? `Hide ${name}` : `Show ${name}`}
        className="flex min-w-0 flex-1 items-center gap-2.5 py-1.5 pl-2 text-left text-sm"
      >
        <span
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded border-2"
          style={{ borderColor: color, backgroundColor: visible ? color : 'transparent' }}
        />
        {avatar && (
          <img src={avatar} alt="" className={`h-4 w-4 shrink-0 rounded-full object-cover ${visible ? '' : 'opacity-50'}`} />
        )}
        <span className={`flex-1 truncate ${visible ? 'text-slate-200' : 'text-slate-500'}`}>{name}</span>
        {error && (
          <span title={`Last sync failed: ${error}`} className="text-amber-400">
            <AlertIcon size={14} />
          </span>
        )}
        {counts && <RowCounts counts={counts} dim={!visible} />}
      </button>
      {onOnly && (
        <button
          onClick={onOnly}
          title={`Show only ${name}`}
          className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-slate-400 hover:bg-slate-700 hover:text-slate-100 ${onHover}`}
        >
          Only
        </button>
      )}
      <button onClick={onToggle} title={visible ? `Hide ${name}` : `Show ${name}`} className={`${iconButton} ${onHover}`}>
        {visible ? <EyeIcon size={14} /> : <EyeOffIcon size={14} />}
      </button>
      {onColor && (
        <button onClick={onColor} title={colorTitle ?? `Color for ${name}`} aria-label={colorTitle ?? `Color for ${name}`} className={`${iconButton} ${onHover}`}>
          <PaletteIcon size={14} />
        </button>
      )}
      {onSync && (
        <button
          onClick={onSync}
          disabled={syncing}
          title={syncTitle ?? `Sync ${name}`}
          // Stays visible while syncing so the spinner shows progress.
          className={`${iconButton} ${syncing ? '' : onHover}`}
        >
          {syncing ? <Spinner /> : <RefreshIcon size={14} />}
        </button>
      )}
    </li>
  )
}

/** Outline in the calendar's color, and a single pulse of it on selection (index.css). */
const ROW_SELECTED_CLASS = 'calendar-row-selected'
const ROW_FLASH_CLASS = 'calendar-row-flash'

/**
 * Which sidebar row to outline for the selected event: its calendar, or local events;
 * null once nothing is selected. `token` grows with every selection so picking another
 * event of the same calendar (or the same event again) flashes once more.
 */
function useSelectedEventFlash(): { key: string; token: number } | null {
  const selectedEventId = useAppStore((s) => s.selectedEventId)
  const [flash, setFlash] = useState<{ key: string; token: number } | null>(null)
  const token = useRef(0)
  useEffect(() => {
    if (!selectedEventId) {
      setFlash(null)
      return
    }
    let cancelled = false
    window.api.events
      .get(selectedEventId)
      .then((event) => {
        if (cancelled || !event) return
        setFlash({ key: event.calendarId ?? localKeyOf(event), token: ++token.current })
      })
      .catch(() => undefined) // only a visual hint; the details panel reports errors
    return () => {
      cancelled = true
    }
  }, [selectedEventId])
  return flash
}

const NO_EVENTS: EventCounts = { total: 0, done: 0, scheduled: 0, statuses: {} }

/** Colors of the three counts, shared by the period summary and the rows. */
const COUNT_STYLES = { total: 'text-slate-200', done: 'text-emerald-400', scheduled: 'text-sky-400' }

/** "12 8 4": total, done, scheduled (the summary above the list labels them). */
function RowCounts({ counts, dim }: { counts: EventCounts; dim: boolean }) {
  const { total, done, scheduled } = counts
  return (
    <span
      title={`${total} ${total === 1 ? 'event' : 'events'}: ${done} done, ${scheduled} scheduled`}
      className={`flex shrink-0 gap-1.5 pr-1 text-[11px] tabular-nums group-focus-within:hidden group-hover:hidden ${dim ? 'opacity-50' : ''}`}
    >
      {total === 0 ? (
        <span className="text-slate-600">0</span>
      ) : (
        <>
          <span className={COUNT_STYLES.total}>{total}</span>
          <span className={COUNT_STYLES.done}>{done}</span>
          <span className={COUNT_STYLES.scheduled}>{scheduled}</span>
        </>
      )}
    </span>
  )
}

/** Card above the calendar list: totals of the visible calendars and local events for the shown week/month/day. */
function PeriodSummary({ stats, counts, statusDefs }: { stats: PeriodStats; counts: EventCounts; statusDefs: EventStatusDef[] }) {
  const { total, done, scheduled } = counts
  // Picked statuses (Follow-Up, Passed, ...) in the Settings order; unused ones show 0.
  const statusCounts = statusDefs.map((s) => ({ ...s, count: counts.statuses[s.id] ?? 0 }))
  const items = [
    { label: 'Total', value: total, style: COUNT_STYLES.total },
    { label: 'Done', value: done, style: COUNT_STYLES.done },
    { label: 'Scheduled', value: scheduled, style: COUNT_STYLES.scheduled }
  ]
  return (
    <div className="mb-4 rounded-lg border border-slate-800 bg-slate-950/40 px-3 pt-2 pb-2.5" title="Events of the visible calendars and local events">
      <div className="truncate text-[11px] text-slate-500">{stats.label}</div>
      <div className="mt-1.5 grid grid-cols-3">
        {items.map((item) => (
          <div key={item.label}>
            <div className={`text-lg leading-tight font-semibold tabular-nums ${item.style}`}>{item.value}</div>
            <div className="text-[10px] tracking-wide text-slate-500 uppercase">{item.label}</div>
          </div>
        ))}
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-800">
        <div className="h-full rounded-full bg-emerald-500 transition-[width]" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
      </div>
      {statusCounts.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 border-t border-slate-800 pt-2 text-[11px] text-slate-400">
          {statusCounts.map((s) => (
            <span key={s.id} className="flex items-center gap-1">
              <ColorDot color={s.color} size={6} />
              <span className={`font-semibold tabular-nums ${s.count ? 'text-slate-200' : 'text-slate-500'}`}>{s.count}</span>
              {s.label}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

function NavButton({ view, label, icon, compact = false }: { view: View; label: string; icon: React.ReactNode; compact?: boolean }) {
  const current = useAppStore((s) => s.view)
  const setView = useAppStore((s) => s.setView)
  const active = current === view
  if (compact) {
    return (
      <button
        onClick={() => setView(view)}
        title={label}
        aria-label={label}
        className={`flex h-9 w-9 items-center justify-center rounded-md ${
          active ? 'bg-slate-800 text-slate-50' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
        }`}
      >
        {icon}
      </button>
    )
  }
  return (
    <button
      onClick={() => setView(view)}
      className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm ${
        active ? 'bg-slate-800 font-medium text-slate-50' : 'text-slate-300 hover:bg-slate-800'
      }`}
    >
      {icon}
      {label}
    </button>
  )
}

/** Below this window width the sidebar is an icon rail; the full one opens as a drawer over the calendar. */
const NARROW_QUERY = '(max-width: 1099px)'
const COLLAPSED_KEY = 'sidebar.collapsed'

/**
 * Wide window: the full sidebar, which the user may collapse to the rail (remembered).
 * Narrow window: always the rail; expanding it slides the full sidebar over the
 * calendar until something is picked, Escape or a click outside.
 */
/** "Ann · Caller (you)" (or an older "Teamwork · Ann (you)") → "Ann". */
function teamworkPerson(calendarName: string): string {
  return calendarName
    .replace(/^Teamwork · /, '')
    .replace(/ \(you\)$/, '')
    .replace(/ · (Owner|Caller|Bidder|Member)$/, '')
}

/** Team calendar id → its member's picture, refreshed whenever Teamwork changes. */
function useTeamworkAvatars(): Record<string, string> {
  const [avatars, setAvatars] = useState<Record<string, string>>({})
  useEffect(() => {
    let alive = true
    const load = (): void => {
      window.api.caller
        .avatars()
        .then((a) => alive && setAvatars(a))
        .catch(() => undefined)
    }
    load()
    const off = window.api.caller.onChanged(load)
    return () => {
      alive = false
      off()
    }
  }, [])
  return avatars
}

/**
 * What the signed-in member may do with the Team calendars: change colors
 * (owners, the admin, calendar managers) and run the team Sync (owners).
 */
interface TeamworkSidebarInfo {
  canSetColors: boolean
  isOwner: boolean
}

function useTeamworkSidebarInfo(): TeamworkSidebarInfo {
  const [info, setInfo] = useState<TeamworkSidebarInfo>({ canSetColors: false, isOwner: false })
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void window.api.caller
        .status()
        .then((s) => {
          if (!alive) return
          const w = s.workspaces.find((x) => x.slug === s.workspaceSlug)
          setInfo({ canSetColors: Boolean(w?.canSetColors), isOwner: Boolean(w?.isOwner) })
        })
        .catch(() => undefined)
    }
    load()
    const off = window.api.caller.onChanged(load)
    return () => {
      alive = false
      off()
    }
  }, [])
  return info
}

/** The member's own Team calendar first, the others by name, Unassigned last. */
function teamworkRank(c: { name: string; sourceUrl: string }): number {
  if (c.sourceUrl.endsWith('unassigned')) return 2
  return c.name.endsWith('(you)') ? 0 : 1
}

/**
 * The Teamwork calendars' Sync button (owners and the admin): every connected
 * app sends Teamwork what it lacks, from the copy that app has (nobody's
 * calendars are downloaded again), and the interviews reload here.
 */
function TeamworkReload() {
  const notify = useAppStore((s) => s.notify)
  const [busy, setBusy] = useState(false)
  const reload = (): void => {
    setBusy(true)
    window.api.caller
      .refreshInterviews()
      .catch((err) => notify(`Could not reload from Teamwork: ${errorMessage(err)}`, 'error'))
      .finally(() => setBusy(false))
  }
  return (
    <button
      type="button"
      onClick={reload}
      disabled={busy}
      title="Every connected app sends its current calendars to Teamwork (nobody's calendars are downloaded again), then the team's interviews reload here"
      aria-label="Sync the team's calendars from their apps"
      className="flex shrink-0 items-center gap-1 rounded px-1 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200 disabled:opacity-60"
    >
      <RefreshIcon size={10} className={busy ? 'animate-spin' : ''} />
      Sync
    </button>
  )
}

export function Sidebar() {
  const narrow = useMediaQuery(NARROW_QUERY)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === '1')
  const [drawerOpen, setDrawerOpen] = useState(false)
  // Opened from the rail's search button (or Ctrl+F): the search box takes the focus.
  const [focusSearch, setFocusSearch] = useState(false)
  const rail = narrow || collapsed

  const saveCollapsed = (value: boolean): void => {
    localStorage.setItem(COLLAPSED_KEY, value ? '1' : '0')
    setCollapsed(value)
  }
  const expand = (search: boolean): void => {
    setFocusSearch(search)
    if (narrow) setDrawerOpen(true)
    else saveCollapsed(false)
  }
  const expandRef = useRef(expand)
  expandRef.current = expand

  useEffect(() => {
    if (!rail) setDrawerOpen(false)
  }, [rail])

  // The search box (and its own Ctrl+F) only exists in the full sidebar, so the rail opens it.
  useEffect(() => {
    if (!rail || drawerOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'k')) {
        e.preventDefault()
        expandRef.current(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rail, drawerOpen])

  // The drawer is for one action: changing page, opening an event or the editor closes it.
  useEffect(() => {
    if (!drawerOpen) return
    const unsubscribe = useAppStore.subscribe((s, prev) => {
      if (s.view !== prev.view || s.selectedEventId !== prev.selectedEventId || (s.eventEditor && !prev.eventEditor)) {
        setDrawerOpen(false)
      }
    })
    // Escape in the search box clears it first (SearchBox); the next one closes the drawer.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement)) setDrawerOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      unsubscribe()
      window.removeEventListener('keydown', onKey)
    }
  }, [drawerOpen])

  if (!rail) {
    return (
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800 bg-slate-900">
        <SidebarContent focusSearch={focusSearch} toggleTitle="Collapse sidebar" onToggle={() => saveCollapsed(true)} />
      </aside>
    )
  }
  return (
    <>
      <SidebarRail onExpand={expand} />
      {drawerOpen && (
        <>
          <div className="absolute inset-0 z-[45] bg-black/40" onMouseDown={() => setDrawerOpen(false)} />
          <aside className="absolute inset-y-0 left-0 z-[45] flex w-64 flex-col border-r border-slate-800 bg-slate-900 shadow-2xl">
            <SidebarContent focusSearch={focusSearch} toggleTitle="Close sidebar" onToggle={() => setDrawerOpen(false)} />
          </aside>
        </>
      )}
    </>
  )
}

/** Refresh-everything state, shared by the full sidebar and the rail. */
function useRefreshAll() {
  const syncStatus = useAppStore((s) => s.syncStatus)
  const accounts = useAppStore((s) => s.protonAccounts)
  const syncAll = useAppStore((s) => s.syncAll)
  const syncAllProtonAccounts = useAppStore((s) => s.syncAllProtonAccounts)
  const accountSyncing = accounts.some((a) => a.status === 'syncing')
  const refreshEverything = (): void => {
    void syncAll()
    void syncAllProtonAccounts()
  }
  return { syncStatus, accounts, accountSyncing, busy: syncStatus.running || accountSyncing, refreshEverything }
}

/** Icons only: expand, new event, search, refresh and the pages. */
function SidebarRail({ onExpand }: { onExpand: (focusSearch: boolean) => void }) {
  const openEventEditor = useAppStore((s) => s.openEventEditor)
  const setView = useAppStore((s) => s.setView)
  const calendars = useAppStore((s) => s.calendars)
  const { accounts, busy, refreshEverything } = useRefreshAll()
  // The full sidebar shows these warnings per calendar; here a dot says "look inside".
  const needsAttention =
    accounts.some((a) => a.status === 'login-required' || a.status === 'error') || calendars.some((c) => c.enabled && c.lastSyncError)
  const railButton = 'relative flex h-9 w-9 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800 hover:text-slate-200'

  return (
    <aside className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-slate-800 bg-slate-900 py-3">
      <button onClick={() => onExpand(false)} title="Expand sidebar" aria-label="Expand sidebar" className={railButton}>
        <PanelLeftIcon size={18} />
        {needsAttention && <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-400" />}
      </button>
      <button
        onClick={() => {
          setView('calendar')
          openEventEditor({ mode: 'create', defaults: {} })
        }}
        title="New local event"
        aria-label="New local event"
        className="my-1 flex h-9 w-9 items-center justify-center rounded-md bg-blue-600 text-white hover:bg-blue-500"
      >
        <PlusIcon size={18} />
      </button>
      <button onClick={() => onExpand(true)} title="Search events (Ctrl+F)" aria-label="Search events" className={railButton}>
        <SearchIcon size={18} />
      </button>
      <button
        onClick={refreshEverything}
        disabled={busy}
        title="Refresh all calendars and Proton accounts"
        aria-label="Refresh all calendars"
        className={`${railButton} disabled:opacity-60`}
      >
        {busy ? <Spinner /> : <RefreshIcon size={18} />}
      </button>

      <nav className="mt-auto flex flex-col items-center gap-1 border-t border-slate-800 pt-3">
        <NavButton compact view="calendar" label="Calendar" icon={<CalendarIcon size={18} />} />
        <NavButton compact view="pipeline" label="Pipeline" icon={<KanbanIcon size={18} />} />
        <NavButton compact view="calendars" label="Manage calendars" icon={<LayersIcon size={18} />} />
        <NavButton compact view="connections" label="Connections" icon={<LinkIcon size={18} />} />
        <NavButton compact view="settings" label="Settings" icon={<SettingsIcon size={18} />} />
      </nav>
    </aside>
  )
}

function SidebarContent({ focusSearch, toggleTitle, onToggle }: { focusSearch: boolean; toggleTitle: string; onToggle: () => void }) {
  const teamworkInfo = useTeamworkSidebarInfo()
  const canSetTeamworkColors = teamworkInfo.canSetColors
  const [coloring, setColoring] = useState<{ id: string; name: string; color: string } | null>(null)
  // The local calendar being added (null row) or changed; 'builtIn': the built-in Local events.
  const [editingLocal, setEditingLocal] = useState<{ row: LocalCalendarRow | null; builtIn: boolean } | null>(null)
  const now = useNow() // keeps "Last sync … ago" and the stale-sync badges current
  const calendars = useAppStore((s) => s.calendars)
  const settings = useAppStore((s) => s.settings)
  const toggleVisibility = useAppStore((s) => s.toggleCalendarVisibility)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const openEventEditor = useAppStore((s) => s.openEventEditor)
  const setView = useAppStore((s) => s.setView)
  const setHelpTab = useAppStore((s) => s.setHelpTab)
  const syncOne = useAppStore((s) => s.syncOne)
  const protonAction = useAppStore((s) => s.protonAction)
  const { syncStatus, accounts, accountSyncing, busy, refreshEverything } = useRefreshAll()

  const periodStats = useAppStore((s) => s.periodStats)
  const flash = useSelectedEventFlash()
  const flashKeyFor = (key: string): number | null => (flash?.key === key ? flash.token : null)
  const hidden = settings?.hiddenCalendarIds ?? []
  const scope = useAppStore((s) => s.calendarScope)
  const setCalendarScope = useAppStore((s) => s.setCalendarScope)
  const teamView = useAppStore((s) => s.teamView)
  const setTeamView = useAppStore((s) => s.setTeamView)
  const localCalendars = useAppStore((s) => s.localCalendars)
  const showCalendars = useAppStore((s) => s.showCalendars)
  const allEnabled = useMemo(() => calendars.filter((c) => c.enabled), [calendars])
  // Personal / Team: once there are Team calendars, the list shows one side at a time (Team: From or Caller).
  const hasTeam = allEnabled.some((c) => isTeamworkSource(c.sourceUrl) && !isAssignedSource(c.sourceUrl))
  const hasTeamSets = allEnabled.some((c) => teamCalendarSet(c.sourceUrl) !== null)
  const enabled = useMemo(
    () => allEnabled.filter((c) => !scopeHides(c, scope, hasTeam, teamView)),
    [allEnabled, scope, hasTeam, teamView]
  )
  const localInView = !hasTeam || scope === 'mine'
  // The built-in Local events and the added local calendars (Personal only).
  const locals = useMemo(() => (localInView ? localCalendarList(settings, localCalendars) : []), [localInView, settings, localCalendars])
  const builtInShown = settings?.showLocalEvents ?? true
  // Calendars here hidden through the hidden list: the calendars, and the added local calendars.
  const inView = [...enabled.map((c) => c.id), ...locals.filter((l) => l.row).map((l) => l.key)]
  const rowsInView = inView.length + (localInView ? 1 : 0)
  const allShown = inView.every((id) => !hidden.includes(id)) && (!localInView || builtInShown)
  const noneShown = inView.every((id) => hidden.includes(id)) && (!localInView || !builtInShown)
  const showAll = (): void => void showCalendars(inView, inView, localInView ? true : undefined)
  const showNone = (): void => void showCalendars(inView, [], localInView ? false : undefined)
  const showOnly = (key: string): void =>
    void showCalendars(inView, key === LOCAL_EVENTS_KEY ? [] : [key], localInView ? key === LOCAL_EVENTS_KEY : undefined)

  // Totals of what the calendar shows: visible calendars plus the local calendars shown.
  const summary = useMemo(() => {
    if (!periodStats) return null
    const keys = enabled.filter((c) => !hidden.includes(c.id)).map((c) => c.id)
    for (const l of locals) if (l.visible) keys.push(l.key)
    const sum: EventCounts = { total: 0, done: 0, scheduled: 0, statuses: {} }
    for (const key of keys) {
      const c = periodStats.counts[key]
      if (!c) continue
      sum.total += c.total
      sum.done += c.done
      sum.scheduled += c.scheduled
      for (const [id, n] of Object.entries(c.statuses)) sum.statuses[id] = (sum.statuses[id] ?? 0) + n
    }
    return sum
  }, [periodStats, enabled, hidden, locals])

  // Group calendars under their Proton account (5+ accounts get crowded otherwise).
  const teamworkAvatars = useTeamworkAvatars()
  // A Proton account's only calendar ("My calendar") goes by the account's name.
  const rowName = (c: { accountId: string | null; id: string }): string | null => {
    if (!c.accountId) return null
    const account = accounts.find((a) => a.id === c.accountId)
    if (!account) return null
    return enabled.filter((x) => x.accountId === account.id).length === 1 ? account.label : null
  }
  const groups = useMemo(() => {
    const result: { key: string; title: string | null; alert?: string; account?: ProtonAccount; items: typeof enabled }[] = []
    // A Proton account with a single calendar is listed as that calendar (named after the account),
    // like any other calendar, instead of a heading over one row.
    const singles: typeof enabled = []
    for (const a of accounts) {
      const items = enabled.filter((c) => c.accountId === a.id)
      const alert = a.status === 'login-required' ? 'Login needed' : a.status === 'error' ? 'Sync failed' : undefined
      if (items.length === 1 && !alert) singles.push(items[0]!)
      else if (items.length || alert) result.push({ key: a.id, title: a.label, alert, account: a, items })
    }
    // Team: one calendar per member (From) or per caller (Caller), the member's own first and Unassigned last.
    const teamwork = enabled
      .filter((c) => isTeamworkSource(c.sourceUrl))
      .sort((a, b) => teamworkRank(a) - teamworkRank(b) || a.name.localeCompare(b.name))
    const other = [
      ...singles,
      ...enabled.filter((c) => !isTeamworkSource(c.sourceUrl) && (!c.accountId || !accounts.some((a) => a.id === c.accountId)))
    ].sort((a, b) => (rowName(a) ?? a.name).localeCompare(rowName(b) ?? b.name))
    if (other.length) result.push({ key: 'other', title: result.length || teamwork.length ? 'Other calendars' : null, items: other })
    // An overview account's calendars are its groups (labels, never the workspaces' names).
    if (teamwork.length) {
      const title = teamwork.every((c) => isOverviewSource(c.sourceUrl))
        ? 'Groups'
        : teamView === 'bidders'
          ? 'From (whose app)'
          : 'Callers'
      result.push({ key: 'teamwork', title, items: teamwork })
    }
    return result
  }, [accounts, enabled, teamView])

  return (
    <>
      {coloring && (
        <TeamworkColorDialog calendarId={coloring.id} name={coloring.name} color={coloring.color} onClose={() => setColoring(null)} />
      )}
      {editingLocal && (
        <LocalCalendarDialog calendar={editingLocal.row} builtIn={editingLocal.builtIn} onClose={() => setEditingLocal(null)} />
      )}
      <div className="flex items-center gap-2.5 pt-4 pr-3 pb-3 pl-4">
        <button
          onClick={() => setHelpTab('guide')}
          title="Help and what's new"
          className="-m-1 flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-1 text-left hover:bg-slate-800"
        >
          <AppLogo size={32} />
          <span className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight">{APP_NAME}</span>
        </button>
        <button
          onClick={onToggle}
          title={toggleTitle}
          aria-label={toggleTitle}
          className="shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
        >
          <PanelLeftIcon />
        </button>
      </div>

      <div className="px-3">
        <Button
          variant="primary"
          className="w-full"
          onClick={() => {
            setView('calendar')
            openEventEditor({ mode: 'create', defaults: {} })
          }}
        >
          <PlusIcon /> New local event
        </Button>
        <div className="mt-2">
          <SearchBox autoFocus={focusSearch} />
        </div>
      </div>

      <div className="mt-5 flex-1 overflow-y-auto px-3">
        {periodStats && summary && <PeriodSummary stats={periodStats} counts={summary} statusDefs={settings?.eventStatuses ?? DEFAULT_EVENT_STATUSES} />}
        <div className="mb-1 flex items-center justify-between px-2">
          <h3>
            <button
              onClick={() => setView('calendar')}
              title="Show the calendar"
              className="-mx-1 rounded px-1 text-xs font-semibold tracking-wide text-slate-500 uppercase hover:text-slate-200"
            >
              Calendars
            </button>
          </h3>
          <button
            onClick={refreshEverything}
            disabled={busy}
            title="Refresh all calendars and Proton accounts"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 disabled:opacity-60"
          >
            {busy ? <Spinner /> : <RefreshIcon size={14} />}
          </button>
        </div>
        <div className="mb-2 flex items-center gap-2 px-2">
          {hasTeam && (
            <div role="radiogroup" aria-label="Show calendars" className="flex flex-1 items-center gap-px rounded-md bg-slate-800 p-0.5">
              {(['mine', 'team'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={scope === s}
                  onClick={() => setCalendarScope(s)}
                  title={
                    s === 'mine'
                      ? 'Your own calendars, local calendars and the interviews assigned to you'
                      : "The team's interviews, by caller or by whose app they came from (in the Day view, the team board)"
                  }
                  className={`flex-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                    scope === s ? 'bg-slate-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {s === 'mine' ? 'Personal' : 'Team'}
                </button>
              ))}
            </div>
          )}
          <div className={`flex shrink-0 items-center gap-1 text-[11px] ${hasTeam ? '' : 'ml-auto'}`}>
            <button
              type="button"
              onClick={showAll}
              disabled={allShown}
              title="Show every calendar here"
              className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40 disabled:hover:bg-transparent"
            >
              All
            </button>
            <button
              type="button"
              onClick={showNone}
              disabled={noneShown}
              title="Hide every calendar here (then show the ones you want)"
              className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40 disabled:hover:bg-transparent"
            >
              None
            </button>
          </div>
        </div>

        {hasTeamSets && scope === 'team' && (
          <div role="radiogroup" aria-label="Team calendars by" className="mx-2 mb-2 flex items-center gap-px rounded-md bg-slate-800/60 p-0.5">
            {(
              [
                ['callers', 'Caller', 'One calendar per caller and Unassigned: how many calls each takes. Only shows one caller, in the colors of the apps the calls came from.'],
                ['bidders', 'From', 'One calendar per member whose app the interviews came from, with who takes each one.']
              ] as const
            ).map(([value, label, title]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={teamView === value}
                onClick={() => setTeamView(value)}
                title={title}
                className={`flex-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  teamView === value ? 'bg-slate-600 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {groups.map((group) => (
          <div key={group.key} className="mb-2">
            {group.title && (
              <div className="flex items-center gap-1 px-2 pt-1 pb-0.5">
                <button
                  onClick={() => group.key !== 'other' && setView('calendars')}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-medium text-slate-400"
                  title={group.key !== 'other' ? 'Manage this Proton account' : undefined}
                >
                  <span className="truncate">{group.title}</span>
                  {group.alert && (
                    <span className="flex shrink-0 items-center gap-0.5 text-amber-400">
                      <AlertIcon size={11} /> {group.alert}
                    </span>
                  )}
                </button>
                {group.key === 'teamwork' && teamworkInfo.isOwner && <TeamworkReload />}
                {group.account && isProtonStale(group.account, now) && (
                  // Proton only syncs on request: a gentle nudge once the data gets old.
                  <button
                    onClick={() => void protonAction('syncAccount', group.key)}
                    title={`${group.account.lastExportAt ? `Last synced ${formatAge(group.account.lastExportAt, now)}` : 'Never synced'}. Click to sync now.`}
                    className="flex shrink-0 items-center gap-1 rounded px-1 text-[10px] text-amber-300/80 hover:bg-slate-800 hover:text-amber-200"
                  >
                    <ClockIcon size={10} />
                    {group.account.lastExportAt ? formatAge(group.account.lastExportAt, now) : 'never synced'}
                  </button>
                )}
              </div>
            )}
            <ul className="space-y-0.5">
              {group.items.map((c) => (
                <CalendarRow
                  key={c.id}
                  name={rowName(c) ?? c.name}
                  avatar={group.key === 'teamwork' ? teamworkAvatars[c.id] : undefined}
                  color={c.color}
                  visible={!hidden.includes(c.id)}
                  error={c.lastSyncError}
                  onToggle={() => void toggleVisibility(c.id)}
                  onColor={
                    group.key === 'teamwork' && canSetTeamworkColors && !isAssignedSource(c.sourceUrl)
                      ? () => setColoring({ id: c.id, name: teamworkPerson(c.name), color: c.color })
                      : undefined
                  }
                  colorTitle={group.key === 'teamwork' ? `Change ${teamworkPerson(c.name)}'s color on Teamwork` : undefined}
                  // Proton downloads a whole account in one export, so its calendars sync per account.
                  // Teamwork calendars update by themselves (live), so they have no sync button.
                  onSync={
                    group.key === 'teamwork'
                      ? undefined
                      : () => void (c.accountId ? protonAction('syncAccount', c.accountId) : syncOne(c.id))
                  }
                  syncing={
                    syncStatus.syncingIds.includes(c.id) || accounts.some((a) => a.id === c.accountId && a.status === 'syncing')
                  }
                  syncTitle={c.accountId ? `Sync ${group.title ?? 'this Proton account'}` : `Sync ${c.name}`}
                  counts={periodStats ? (periodStats.counts[c.id] ?? NO_EVENTS) : undefined}
                  flashKey={flashKeyFor(c.id)}
                  onOnly={rowsInView > 1 ? () => showOnly(c.id) : undefined}
                />
              ))}
            </ul>
          </div>
        ))}

        {settings && localInView && (
          <div className="mb-2">
            <div className="flex items-center gap-1 px-2 pt-1 pb-0.5">
              <span className="flex-1 truncate text-[11px] font-medium text-slate-400">Local calendars</span>
              <button
                type="button"
                onClick={() => setEditingLocal({ row: null, builtIn: false })}
                title="Add a local calendar: shared with the team, or only for you"
                aria-label="Add a local calendar"
                className="flex shrink-0 items-center gap-0.5 rounded px-1 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <PlusIcon size={10} /> Add
              </button>
            </div>
            <ul className="space-y-0.5">
              {locals.map((l) => (
                <CalendarRow
                  key={l.key}
                  name={l.row ? `${l.name}${l.row.shared ? '' : ' (only me)'}` : l.name}
                  counts={periodStats ? (periodStats.counts[l.key] ?? NO_EVENTS) : undefined}
                  flashKey={flashKeyFor(l.key)}
                  color={l.color}
                  visible={l.visible}
                  onToggle={() =>
                    void (l.row ? toggleVisibility(l.key) : updateSettings({ showLocalEvents: !settings.showLocalEvents }))
                  }
                  onColor={() => setEditingLocal({ row: l.row, builtIn: !l.row })}
                  colorTitle={l.row ? `Edit ${l.name}` : 'Color of Local events'}
                  onOnly={rowsInView > 1 ? () => showOnly(l.key) : undefined}
                />
              ))}
            </ul>
          </div>
        )}

        {enabled.length === 0 && (
          <p className="mt-2 px-2 text-xs text-slate-500">
            No calendars yet.{' '}
            <button className="text-blue-400 hover:underline" onClick={() => setView('calendars')}>
              Add a calendar
            </button>
          </p>
        )}

        <p className="mt-3 flex items-center gap-1.5 px-2 text-xs text-slate-500">
          <ColorDot color={busy ? '#3b82f6' : '#475569'} size={6} />
          {accountSyncing
            ? 'Downloading from Proton…'
            : syncStatus.running
              ? syncLabel(syncStatus.syncingIds.length + syncStatus.queuedIds.length)
              : `Last sync ${formatRelative(syncStatus.lastRunAt)}`}
        </p>
      </div>

      <nav className="space-y-0.5 border-t border-slate-800 p-3">
        <NavButton view="calendar" label="Calendar" icon={<CalendarIcon />} />
        <NavButton view="pipeline" label="Pipeline" icon={<KanbanIcon />} />
        <NavButton view="calendars" label="Manage calendars" icon={<LayersIcon />} />
        <NavButton view="connections" label="Connections" icon={<LinkIcon />} />
        <NavButton view="settings" label="Settings" icon={<SettingsIcon />} />
      </nav>
    </>
  )
}

/** Google links are fetched slowly, so the count includes those still waiting their turn. */
function syncLabel(count: number): string {
  return count === 0 ? 'Syncing…' : `Syncing ${count === 1 ? '1 calendar' : `${count} calendars`}…`
}
