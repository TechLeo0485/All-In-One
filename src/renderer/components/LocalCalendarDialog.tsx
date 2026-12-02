import { useState } from 'react'
import type { LocalCalendarRow } from '@shared/types'
import { useAppStore } from '../stores/appStore'
import { errorMessage } from '../utils/errors'
import { ColorPicker } from './ColorPicker'
import { Button, Field, Modal, TextInput } from './ui'

/**
 * Adds a local calendar, or changes one: its name, color, and whether it is
 * shared with the team (its events go to Teamwork as interviews) or only for
 * the member (they stay on this computer). The built-in Local events only has
 * its color here; whether it goes to Teamwork is on the Teamwork page.
 */
export function LocalCalendarDialog({
  calendar,
  builtIn,
  onClose
}: {
  /** The calendar to change; null with `builtIn` false: a new one. */
  calendar: LocalCalendarRow | null
  builtIn?: boolean
  onClose: () => void
}) {
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const askConfirm = useAppStore((s) => s.askConfirm)
  const loadLocalCalendars = useAppStore((s) => s.loadLocalCalendars)
  const [name, setName] = useState(builtIn ? 'Local events' : (calendar?.name ?? ''))
  const [color, setColor] = useState(builtIn ? (settings?.localEventColor ?? '#10b981') : (calendar?.color ?? '#8b5cf6'))
  const [shared, setShared] = useState(calendar?.shared ?? false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    setError(null)
    if (!builtIn && !name.trim()) return setError('Give the calendar a name')
    if (calendar && calendar.shared && !shared) {
      const ok = await askConfirm({
        title: 'Make it private?',
        message: `The upcoming interviews from ${calendar.name} are deleted from Teamwork. Its events stay here.`,
        confirmLabel: 'Only me',
        danger: true
      })
      if (!ok) return
    }
    setSaving(true)
    try {
      if (builtIn) await updateSettings({ localEventColor: color })
      else if (calendar) await window.api.localCalendars.update(calendar.id, { name: name.trim(), color, shared })
      else await window.api.localCalendars.create({ name: name.trim(), color, shared })
      await loadLocalCalendars()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setSaving(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (!calendar) return
    const count = await window.api.localCalendars.eventCount(calendar.id).catch(() => 0)
    const ok = await askConfirm({
      title: `Delete ${calendar.name}?`,
      message:
        (count ? `Its ${count} ${count === 1 ? 'event is' : 'events are'} deleted too, with their notes.` : 'It has no events.') +
        (calendar.shared ? ' Its upcoming interviews are deleted from Teamwork.' : ''),
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    setSaving(true)
    try {
      await window.api.localCalendars.remove(calendar.id)
      await loadLocalCalendars()
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setSaving(false)
    }
  }

  const choice = (value: boolean, title: string, text: string) => (
    <button
      type="button"
      onClick={() => setShared(value)}
      aria-pressed={shared === value}
      className={`flex-1 rounded-md border px-3 py-2 text-left text-xs transition ${
        shared === value ? 'border-blue-500 bg-blue-500/10 text-slate-100' : 'border-slate-700 text-slate-400 hover:border-slate-500'
      }`}
    >
      <span className="block text-sm font-medium">{title}</span>
      {text}
    </button>
  )

  return (
    <Modal
      title={builtIn ? 'Local events' : calendar ? `Edit ${calendar.name}` : 'New local calendar'}
      onClose={onClose}
      width="max-w-md"
      footer={
        <>
          {calendar && (
            <Button variant="ghost" className="mr-auto text-red-400!" onClick={() => void remove()} disabled={saving}>
              Delete calendar
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : calendar || builtIn ? 'Save' : 'Add calendar'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {!builtIn && (
          <Field label="Name">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Personal, Practice" maxLength={80} autoFocus />
          </Field>
        )}
        <Field label="Color">
          <ColorPicker value={color} onChange={setColor} />
        </Field>
        {builtIn ? (
          <p className="text-xs text-slate-500">Whether Local events go to Teamwork is set on the Teamwork page.</p>
        ) : (
          <div>
            <span className="mb-1 block text-xs font-medium text-slate-300">Who sees it</span>
            <div className="flex gap-2">
              {choice(true, 'Shared with the team', 'Its events go to Teamwork as interviews.')}
              {choice(false, 'Only me', 'Its events stay on this computer.')}
            </div>
          </div>
        )}
        {error && <p className="text-sm text-red-400">{error}</p>}
      </form>
    </Modal>
  )
}
