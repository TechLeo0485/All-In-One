/**
 * A web link or Proton export that had events and suddenly comes back with none (Google
 * sometimes sends an empty calendar for a while; an export can go wrong): the last events
 * are kept, here and on Teamwork, until it is still empty on a sync at least this long
 * after the first empty answer.
 */
export const EMPTY_CONFIRM_MS = 30 * 60_000
/** Calendar id → when its link first answered empty (internal setting, survives restarts). */
export const FIRST_EMPTY_KEY = 'sync.firstEmptyAt'

export const EMPTY_HELD_WARNING =
  'This calendar came back with no events. The last ones are kept (also on Teamwork) in case that was a mistake; if it really is empty, they go on a sync 30 minutes from now or later.'

/**
 * Whether an empty answer is taken as is: always for a calendar without events, else
 * only once it was already empty at least EMPTY_CONFIRM_MS ago. `firstEmptyAt`: when it
 * first answered empty in a row (null: the last answer had events).
 */
export function acceptEmpty(previousCount: number, firstEmptyAt: number | null, now: number): boolean {
  if (previousCount === 0) return true
  return firstEmptyAt !== null && now - firstEmptyAt >= EMPTY_CONFIRM_MS
}
