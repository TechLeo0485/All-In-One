/** Calendar source helpers shared by the main process and the renderer. */

export const AUTO_SYNC_OPTIONS = [0, 15, 30, 60, 180] as const

/** Google Calendar "Secret address in iCal format" links. */
export function isGoogleCalendarUrl(url: string): boolean {
  return hostOf(url)?.endsWith('calendar.google.com') ?? false
}

/**
 * Outlook "Publish a calendar" links: outlook.live.com (personal Outlook.com /
 * Hotmail accounts) and outlook.office365.com / outlook.office.com (work or school).
 */
export function isOutlookCalendarUrl(url: string): boolean {
  const host = hostOf(url)
  return host === 'outlook.live.com' || host === 'outlook.office365.com' || host === 'outlook.office.com'
}

/**
 * Outlook shows an HTML link and an ICS link side by side when publishing; people often
 * copy the HTML one. Both share the same token, so ".../calendar.html" maps to
 * ".../calendar.ics" (also "reachcalendar.html" for work accounts).
 */
export function outlookIcsUrl(url: string): string {
  const trimmed = url.trim()
  return isOutlookCalendarUrl(trimmed) ? trimmed.replace(/calendar\.html(?=$|[?#])/i, 'calendar.ics') : trimmed
}

/**
 * Whether a calendar may be fetched on a timer: web links only (Google, Outlook,
 * any ICS feed). Proton is excluded on purpose: Proton calendars (account exports,
 * share links and files) only update when the user clicks refresh.
 */
export function isAutoSyncSource(calendar: { sourceUrl: string; accountId: string | null; enabled: boolean }): boolean {
  if (!calendar.enabled || calendar.accountId) return false
  return hostOf(calendar.sourceUrl) !== null && !isProtonCalendarUrl(calendar.sourceUrl)
}

/** Proton Calendar share links (calendar.proton.me/api/calendar/v1/url/…). */
export function isProtonCalendarUrl(url: string): boolean {
  return hostOf(url)?.endsWith('proton.me') ?? false
}

/** Exported .ics files are stored as file: URLs. */
/**
 * The Teamwork calendar: interviews from the workspace, kept up to date by the
 * Teamwork connection (live updates), never by syncing a link.
 */
export const TEAMWORK_SOURCE_PREFIX = 'teamwork:'

export function isTeamworkSource(url: string): boolean {
  return url.startsWith(TEAMWORK_SOURCE_PREFIX)
}

/**
 * An overview account's group calendars (one per group, read-only). They are
 * Teamwork calendars too, so everything that leaves those alone (syncing,
 * sharing, busy time) leaves these alone.
 */
export const OVERVIEW_SOURCE_PREFIX = `${TEAMWORK_SOURCE_PREFIX}overview/`

/**
 * "Teamwork · Assigned to me": interviews from other members' calendars that
 * are assigned to the member. Shown with the member's own calendars (Mine);
 * the Team side has the same interviews on the caller calendars.
 */
export const ASSIGNED_SOURCE_PREFIX = `${TEAMWORK_SOURCE_PREFIX}assigned/`

export function isAssignedSource(url: string): boolean {
  return url.startsWith(ASSIGNED_SOURCE_PREFIX)
}

export function isOverviewSource(url: string): boolean {
  return url.startsWith(OVERVIEW_SOURCE_PREFIX)
}

export function isFileSource(url: string): boolean {
  return url.trim().toLowerCase().startsWith('file:')
}

/** Calendar apps share links as https://; webcal(s):// is accepted for convenience. */
export function normalizeFeedUrl(url: string): string {
  return url.trim().replace(/^webcals?:\/\//i, 'https://')
}

/** Hostname of an http(s)/webcal(s) URL, or null for files and invalid URLs. */
export function hostOf(url: string): string | null {
  try {
    const parsed = new URL(normalizeFeedUrl(url))
    return /^https?:$/.test(parsed.protocol) ? parsed.hostname.toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * Which set of Team calendars a Teamwork calendar belongs to: 'bidders' (From:
 * one per member whose app the interviews came from) or 'callers' (one per
 * caller and Unassigned). Null for the others (Assigned to me, overview groups).
 */
export function teamCalendarSet(url: string): 'bidders' | 'callers' | null {
  if (!isTeamworkSource(url) || isAssignedSource(url) || isOverviewSource(url)) return null
  const key = url.slice(url.lastIndexOf('/') + 1)
  if (key.startsWith('bidder:')) return 'bidders'
  if (key.startsWith('caller:')) return 'callers'
  return null
}
