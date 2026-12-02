import { randomUUID } from 'node:crypto'
import type { LocalCalendarInput, LocalCalendarRow } from '@shared/types'
import { getDb } from './connection'

interface Row {
  id: string
  name: string
  color: string
  shared: number
  created_at: string
}

const toCalendar = (row: Row): LocalCalendarRow => ({ id: row.id, name: row.name, color: row.color, shared: row.shared === 1 })

/**
 * Local calendars the member adds besides the built-in "Local events" (whose
 * events have no local calendar id, and whose color and visibility live in
 * Settings). Each is either shared with the team (sent to Teamwork) or private.
 */
export const localCalendarRepository = {
  list(): LocalCalendarRow[] {
    return (getDb().prepare('SELECT * FROM local_calendars ORDER BY created_at').all() as Row[]).map(toCalendar)
  },

  get(id: string): LocalCalendarRow | null {
    const row = getDb().prepare('SELECT * FROM local_calendars WHERE id = ?').get(id) as Row | undefined
    return row ? toCalendar(row) : null
  },

  create(input: LocalCalendarInput): LocalCalendarRow {
    const id = randomUUID()
    getDb()
      .prepare('INSERT INTO local_calendars (id, name, color, shared, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.name, input.color, input.shared ? 1 : 0, new Date().toISOString())
    return this.get(id)!
  },

  update(id: string, patch: Partial<LocalCalendarInput>): LocalCalendarRow {
    const current = this.get(id)
    if (!current) throw new Error('This local calendar is gone')
    const next = { ...current, ...patch }
    getDb()
      .prepare('UPDATE local_calendars SET name = ?, color = ?, shared = ? WHERE id = ?')
      .run(next.name, next.color, next.shared ? 1 : 0, id)
    return this.get(id)!
  },

  /** Removes the calendar with its events (and their notes, statuses and Important marks). */
  remove(id: string): void {
    const db = getDb()
    db.transaction(() => {
      const ids = db.prepare('SELECT id FROM events WHERE is_local_event = 1 AND local_calendar_id = ?').pluck().all(id) as string[]
      for (const table of ['notes', 'event_statuses', 'event_important']) {
        const del = db.prepare(`DELETE FROM ${table} WHERE event_id = ?`)
        for (const eventId of ids) del.run(eventId)
      }
      db.prepare('DELETE FROM events WHERE is_local_event = 1 AND local_calendar_id = ?').run(id)
      db.prepare('DELETE FROM local_series WHERE local_calendar_id = ?').run(id)
      db.prepare('DELETE FROM local_calendars WHERE id = ?').run(id)
    })()
  },

  /** How many events (dates) a calendar holds, for the delete confirmation. */
  eventCount(id: string): number {
    return getDb().prepare('SELECT count(*) FROM events WHERE is_local_event = 1 AND local_calendar_id = ?').pluck().get(id) as number
  }
}
