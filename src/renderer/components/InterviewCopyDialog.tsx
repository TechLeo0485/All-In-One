import { useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_COPY_SOURCE, DEFAULT_COPY_TZ, formatInterviewCopy, utcStamp, type InterviewCopy } from '@shared/interviewCopy'
import { matchesShortcut, shortcutKeys } from '@shared/shortcut'
import { useAppStore } from '../stores/appStore'
import { errorMessage } from '../utils/errors'
import { Button, Field, inputClass, Modal, Spinner, TextInput } from './ui'

/** The time zone and source used last (America/New_York and Jobright until changed here). */
const PREFS_KEY = 'interviewCopy.prefs'

function storedPrefs(): { tz: string; source: string } {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as { tz?: unknown; source?: unknown } | null
    return {
      tz: typeof v?.tz === 'string' && v.tz ? v.tz : DEFAULT_COPY_TZ,
      source: typeof v?.source === 'string' && v.source ? v.source : DEFAULT_COPY_SOURCE
    }
  } catch {
    return { tz: DEFAULT_COPY_TZ, source: DEFAULT_COPY_SOURCE }
  }
}

const ZONES = (() => {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return [DEFAULT_COPY_TZ]
  }
})()

/**
 * The interview summary for the member's tracker: filled in from the event,
 * Teamwork and (with a Groq key) the invitation; every field can be corrected
 * before copying, and the text shows exactly what is copied.
 */
export function InterviewCopyDialog({ eventId, onClose }: { eventId: string; onClose: () => void }) {
  const notify = useAppStore((s) => s.notify)
  const shortcut = useAppStore((s) => s.settings?.copyInfoShortcut ?? '')
  const setView = useAppStore((s) => s.setView)
  const [copy, setCopy] = useState<InterviewCopy | null>(null)
  const [status, setStatus] = useState<{ analyzed: boolean; keySet: boolean; error: string | null } | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const load = (again: boolean): void => {
    setLoading(true)
    setLoadError(null)
    window.api.interviewCopy
      .prepare(eventId, again)
      .then((result) => {
        const prefs = storedPrefs()
        setCopy({ ...result.copy, tz: prefs.tz, source: prefs.source })
        setStatus({ analyzed: result.analyzed, keySet: result.keySet, error: result.error })
      })
      .catch((err) => setLoadError(errorMessage(err)))
      .finally(() => setLoading(false))
  }
  useEffect(() => load(false), [eventId])

  const text = useMemo(() => (copy ? formatInterviewCopy(copy) : ''), [copy])
  const update = (patch: Partial<InterviewCopy>): void => setCopy((c) => (c ? { ...c, ...patch } : c))

  const copyText = (): void => {
    if (!copy) return
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ tz: copy.tz, source: copy.source }))
    } catch {
      // only a convenience
    }
    navigator.clipboard
      .writeText(text)
      .then(() => {
        notify('Interview info copied')
        onClose()
      })
      .catch((err) => notify(`Could not copy: ${errorMessage(err)}`, 'error'))
  }

  // The hotkey again (or Ctrl+Enter) copies, as the Copy button does.
  const copyRef = useRef(copyText)
  copyRef.current = copyText
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!matchesShortcut(e, shortcut) && !((e.ctrlKey || e.metaKey) && e.key === 'Enter')) return
      e.preventDefault()
      e.stopPropagation()
      copyRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shortcut])

  const field = (label: string, key: keyof InterviewCopy, placeholder = '') => (
    <Field label={label}>
      <TextInput value={copy?.[key] ?? ''} placeholder={placeholder} onChange={(e) => update({ [key]: e.target.value })} />
    </Field>
  )

  return (
    <Modal
      title="Copy interview info"
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <>
          <Button
            variant="ghost"
            className="mr-auto"
            onClick={() => load(true)}
            disabled={loading || !status?.keySet}
            title={status?.keySet ? 'Ask Groq to read the invitation again' : 'Add a Groq key in Settings first'}
          >
            Read again
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={copyText} disabled={!copy || loading} title={`Copy (${shortcut ? `${shortcutKeys(shortcut).join('+')} or ` : ''}Ctrl+Enter)`}>
            Copy
          </Button>
        </>
      }
    >
      {loading && !copy ? (
        <p className="flex items-center gap-2 text-sm text-slate-400">
          <Spinner /> Reading the invitation…
        </p>
      ) : loadError ? (
        <p className="text-sm text-red-400">{loadError}</p>
      ) : copy ? (
        <div className="space-y-4">
          {status && !status.keySet && (
            <p className="rounded-md border border-slate-700 bg-slate-950/50 px-3 py-2 text-xs text-slate-400">
              Only the event&apos;s own details are filled in. Add a free Groq key in{' '}
              <button
                type="button"
                className="text-blue-400 hover:underline"
                onClick={() => {
                  onClose()
                  setView('settings')
                }}
              >
                Settings → Interview info
              </button>{' '}
              to read the role, the company and the interviewer's title from the invitation.
            </p>
          )}
          {status?.error && <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{status.error}</p>}
          {status?.analyzed && (
            <p className="text-xs text-slate-500">Read from the invitation by Groq: check the fields before copying.</p>
          )}
          <div className="grid grid-cols-2 gap-3">
            {field('Role', 'role')}
            {field('Company', 'company')}
            <Field label="Start (UTC)">
              <TextInput value={utcStamp(copy.start)} readOnly />
            </Field>
            <Field label="End (UTC)">
              <TextInput value={utcStamp(copy.end)} readOnly />
            </Field>
            <Field label="Time zone">
              <select className={inputClass} value={copy.tz} onChange={(e) => update({ tz: e.target.value })}>
                {[...new Set([copy.tz, ...ZONES])].map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            </Field>
            {field('Source', 'source', DEFAULT_COPY_SOURCE)}
            {field('Interviewer', 'interviewer')}
            {field('Interviewer role', 'interviewerRole', 'e.g. Recruiter')}
            {field('Contact', 'contact', 'Email')}
            {field('Notes', 'notes', 'From your note on this event')}
          </div>
          <div>
            <span className="mb-1 block text-xs font-medium text-slate-300">What is copied</span>
            <pre className="selectable overflow-x-auto rounded-md border border-slate-800 bg-slate-950 px-3 py-2 text-xs whitespace-pre-wrap text-slate-200">
              {text}
            </pre>
          </div>
          {loading && (
            <p className="flex items-center gap-2 text-xs text-slate-400">
              <Spinner /> Reading again…
            </p>
          )}
        </div>
      ) : null}
    </Modal>
  )
}
