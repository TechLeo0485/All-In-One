import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { APP_NAME } from '@shared/brand'
import { IPC } from '@shared/ipcChannels'
import type { AppSettings } from '@shared/types'
import { calendarRepository } from '../database/calendarRepository'
import { eventRepository } from '../database/eventRepository'
import { localCalendarRepository } from '../database/localCalendarRepository'
import { localEventRepository } from '../database/localEventRepository'
import { noteImageRepository } from '../database/noteImageRepository'
import { noteRepository } from '../database/noteRepository'
import { settingsRepository } from '../database/settingsRepository'
import { isFileSource } from '@shared/sources'
import { findStatus } from '@shared/eventStatus'
import { MAX_NOTE_IMAGE_BYTES, NOTE_IMAGE_TYPES } from '@shared/noteImages'
import { callerService } from '../services/caller/callerService'
import { interviewCopyService } from '../services/interviewCopyService'
import { overviewService } from '../services/overview/overviewService'
import { connectionService } from '../services/connections/connectionService'
import { fileSourceService } from '../services/fileSourceService'
import { protonAccountService } from '../services/proton/protonAccountService'
import { reminderService } from '../services/reminderService'
import { shortcutService } from '../services/shortcutService'
import { updateService } from '../services/updateService'
import { whatsNewService } from '../services/whatsNewService'
import { syncService } from '../sync/syncService'
import * as v from './validation'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

/**
 * Registers all `ipcMain.handle` endpoints. Handlers are thin: validate input,
 * call a repository/service, return plain serializable data.
 */
/** Main-process side effects the handlers trigger (wired up in index.ts). */
export interface HandlerHooks {
  onSettingsChanged(patch: Partial<AppSettings>, settings: AppSettings): void
  /** Local events or calendar notification switches changed: re-check reminders. */
  onEventsChanged(): void
}

export function registerIpcHandlers(hooks: HandlerHooks): void {
  const handle = (channel: string, handler: Handler): void => {
    ipcMain.handle(channel, handler)
  }
  const withEventsChanged = <T>(result: T): T => {
    hooks.onEventsChanged()
    return result
  }

  /** Local files may only be used if they were chosen in the native dialog. */
  const assertFileAllowed = (sourceUrl: string | undefined, currentUrl?: string): void => {
    if (sourceUrl && isFileSource(sourceUrl) && !fileSourceService.isAllowed(sourceUrl, currentUrl)) {
      throw new Error('Please choose the file with the "Choose file" button')
    }
  }

  // Calendars
  handle(IPC.calendarsList, () => calendarRepository.list())
  handle(IPC.calendarsCreate, (_e, input) => {
    const parsed = v.calendarInput(input)
    assertFileAllowed(parsed.sourceUrl)
    const calendar = calendarRepository.create(parsed)
    // Fetch the new feed right away; the UI is notified through status events.
    if (calendar.enabled) void syncService.syncOne(calendar.id, { force: true })
    return calendar
  })
  handle(IPC.calendarsUpdate, (_e, id, input) => {
    const before = calendarRepository.get(v.id(id))
    const patch = v.partialCalendarInput(input)
    assertFileAllowed(patch.sourceUrl, before?.sourceUrl)
    if (before?.accountId && patch.sourceUrl !== undefined && patch.sourceUrl !== before.sourceUrl) {
      throw new Error('The source of a Proton account calendar is managed automatically')
    }
    const calendar = calendarRepository.update(v.id(id), patch)
    if (before && patch.name !== undefined && patch.name !== before.name) callerService.calendarsRenamed()
    const urlChanged = before && patch.sourceUrl !== undefined && patch.sourceUrl !== before.sourceUrl
    // Choosing a new source (e.g. "Update from file") is an explicit request to read it.
    if (calendar.enabled && urlChanged) void syncService.syncOne(calendar.id, { force: true })
    return withEventsChanged(calendar) // enabled / notify affect reminders
  })
  handle(IPC.calendarsRemove, (_e, id) => {
    calendarRepository.remove(v.id(id))
    settingsRepository.pruneHiddenCalendars(calendarRepository.list().map((c) => c.id))
    hooks.onEventsChanged()
  })
  handle(IPC.calendarsPickIcsFile, (e) => fileSourceService.pickFile(BrowserWindow.fromWebContents(e.sender)))

  // Interview summary for the member's tracker (Groq, with the member's own key).
  handle(IPC.interviewCopyPrepare, (_e, eventId, again) => interviewCopyService.prepare(v.id(eventId, 'eventId'), again === true))
  handle(IPC.interviewCopyHasKey, () => interviewCopyService.hasKey())
  handle(IPC.interviewCopySetKey, (_e, key) => {
    if (key === null) return interviewCopyService.setKey(null)
    const trimmed = v.str(key, 'Groq key', { required: true, max: 200 }).trim()
    if (!/^[A-Za-z0-9_-]{20,}$/.test(trimmed)) throw new Error('That does not look like a Groq key (it starts with gsk_).')
    return interviewCopyService.setKey(trimmed)
  })

  // Local calendars (besides the built-in Local events). Shared ones go to Teamwork.
  const localCalendarsChanged = (): void => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.localCalendarsChanged)
    callerService.localCalendarsChanged()
  }
  handle(IPC.localCalendarsList, () => localCalendarRepository.list())
  handle(IPC.localCalendarsCreate, (_e, input) => {
    const created = localCalendarRepository.create(v.localCalendarInput(input))
    localCalendarsChanged()
    return created
  })
  handle(IPC.localCalendarsUpdate, (_e, id, patch) => {
    const updated = localCalendarRepository.update(v.id(id), v.partialLocalCalendarInput(patch))
    localCalendarsChanged()
    return updated
  })
  handle(IPC.localCalendarsRemove, (_e, id) => {
    const lid = v.id(id)
    localCalendarRepository.remove(lid)
    settingsRepository.update({ hiddenCalendarIds: settingsRepository.get().hiddenCalendarIds.filter((x) => x !== lid) })
    localCalendarsChanged()
    hooks.onEventsChanged()
  })
  handle(IPC.localCalendarsEventCount, (_e, id) => localCalendarRepository.eventCount(v.id(id)))

  // Events
  handle(IPC.eventsListInRange, (_e, start, end) => {
    const to = v.rangeBound(end, 'end')
    // Repeating local events are generated ahead lazily; make sure this range is covered.
    localEventRepository.ensureGeneratedThrough(to.slice(0, 10))
    return eventRepository.listInRange(v.rangeBound(start, 'start'), to)
  })
  handle(IPC.eventsGet, (_e, id) => eventRepository.get(v.id(id)))
  handle(IPC.eventsSearch, (_e, query) => eventRepository.search(v.str(query, 'Search', { max: 200 })))
  handle(IPC.eventsCreateLocal, (_e, input) => {
    const result = withEventsChanged(localEventRepository.create(v.localEventInput(input)))
    // Local events count as busy time on Teamwork.
    callerService.localEventsChanged()
    return result
  })
  // A local event shared with a profile follows on Teamwork when it's changed or deleted.
  handle(IPC.eventsUpdateLocal, (_e, id, input, scope) => {
    const result = withEventsChanged(localEventRepository.update(v.id(id), v.localEventInput(input), v.recurrenceScope(scope)))
    callerService.localEventsChanged()
    return result
  })
  handle(IPC.eventsRemoveLocal, (_e, id, scope) => {
    const result = withEventsChanged(localEventRepository.remove(v.id(id), v.recurrenceScope(scope)))
    callerService.localEventsChanged()
    return result
  })
  // A Team calendar's copy of an interview keeps its status, Important mark and note on the original.
  handle(IPC.eventsSetStatus, (_e, id, status) => {
    if (!eventRepository.get(v.id(id))) throw new Error('Event not found')
    const eid = eventRepository.canonicalId(v.id(id))
    const statusId = v.eventStatusId(status)
    if (statusId !== null && !findStatus(settingsRepository.get().eventStatuses, statusId)) {
      throw new Error('Unknown status')
    }
    withEventsChanged(eventRepository.setStatus(eid, statusId))
  })
  handle(IPC.eventsSetImportant, (_e, id, important) => {
    if (!eventRepository.get(v.id(id))) throw new Error('Event not found')
    const eid = eventRepository.canonicalId(v.id(id))
    if (typeof important !== 'boolean') throw new Error('Invalid important flag')
    withEventsChanged(eventRepository.setImportant(eid, important))
  })
  handle(IPC.eventsSetFollowUpReminder, (_e, id, remindAt) => {
    withEventsChanged(
      eventRepository.setFollowUpReminder(eventRepository.canonicalId(v.id(id)), v.optionalTime(remindAt, 'Reminder time'))
    )
  })
  handle(IPC.eventsListWithStatus, () => eventRepository.listWithStatus())

  // Notes
  handle(IPC.notesGet, (_e, eventId) => noteRepository.getForEvent(eventRepository.canonicalId(v.id(eventId, 'eventId'))))
  handle(IPC.notesSave, (_e, eventId, content) => {
    if (!eventRepository.get(v.id(eventId, 'eventId'))) throw new Error('Event not found')
    const eid = eventRepository.canonicalId(v.id(eventId, 'eventId'))
    // Keep whitespace as typed: markdown is sensitive to it.
    if (typeof content !== 'string' || content.length > 1_000_000) throw new Error('Invalid note content')
    return noteRepository.save(eid, content)
  })
  handle(IPC.notesRemove, (_e, eventId) => noteRepository.remove(eventRepository.canonicalId(v.id(eventId, 'eventId'))))
  handle(IPC.notesPreviews, (_e, eventIds) => {
    if (!Array.isArray(eventIds) || eventIds.length > 5000) throw new Error('Invalid event list')
    const ids = eventIds.map((x) => v.id(x, 'eventId'))
    const canonical = ids.map((id) => eventRepository.canonicalId(id))
    const previews = noteRepository.previews(canonical)
    // Keyed by the ids asked for (a copy shows its original's note).
    return Object.fromEntries(ids.flatMap((id, n) => (previews[canonical[n]!] ? [[id, previews[canonical[n]!]!]] : [])))
  })
  handle(IPC.notesAddImage, (_e, data, mimeType) => {
    if (!(data instanceof Uint8Array) || data.byteLength === 0) throw new Error('Invalid image')
    if (data.byteLength > MAX_NOTE_IMAGE_BYTES) {
      throw new Error(`Images can be at most ${MAX_NOTE_IMAGE_BYTES / 1024 / 1024} MB`)
    }
    if (!(NOTE_IMAGE_TYPES as readonly unknown[]).includes(mimeType)) throw new Error('Unsupported image type')
    return noteImageRepository.add(mimeType as string, Buffer.from(data))
  })

  // Sync
  handle(IPC.syncRunAll, () => syncService.syncAll())
  handle(IPC.syncRunOne, (_e, id) => syncService.syncOne(v.id(id)))
  handle(IPC.syncStatus, () => syncService.getStatus())

  // Settings
  handle(IPC.settingsGet, () => settingsRepository.get())
  handle(IPC.settingsUpdate, (_e, patch) => {
    const parsed = v.settingsPatch(patch)
    // Check the shortcut before saving it: another app may already use it.
    if (parsed.globalShortcut !== undefined && !shortcutService.apply(parsed.globalShortcut)) {
      throw new Error('That shortcut is already used by another app. Try a different one.')
    }
    const settings = settingsRepository.update(parsed)
    if (parsed.eventStatuses) {
      eventRepository.pruneStatuses(settings.eventStatuses.map((s) => s.id))
      hooks.onEventsChanged() // renamed/recolored/removed statuses show on events
    }
    hooks.onSettingsChanged(parsed, settings)
    return settings
  })

  // App
  handle(IPC.appInfo, () => ({ name: APP_NAME, version: app.getVersion(), dataFolder: app.getPath('userData') }))
  handle(IPC.appSuspendShortcut, (_e, suspended) => shortcutService.setSuspended(Boolean(suspended)))
  handle(IPC.appWhatsNew, () => whatsNewService.get())
  handle(IPC.appWhatsNewSeen, () => whatsNewService.markSeen())

  // Updates
  handle(IPC.updatesStatus, () => updateService.getStatus())
  handle(IPC.updatesCheck, () => updateService.check(true))
  handle(IPC.updatesDownload, () => updateService.download())
  handle(IPC.updatesSkip, () => updateService.skip())
  handle(IPC.updatesInstall, () => updateService.install())

  // Notifications
  handle(IPC.notificationsTest, () => reminderService.showTest())

  // Proton accounts
  const accountLabel = (value: unknown): string => v.str(value, 'Account name', { required: true, max: 100 })
  handle(IPC.protonListAccounts, () => protonAccountService.list())
  handle(IPC.protonAddAccount, (_e, label) => protonAccountService.add(accountLabel(label)))
  handle(IPC.protonUpdateAccount, async (_e, id, patch) => {
    const p = (patch ?? {}) as Record<string, unknown>
    const account = await protonAccountService.update(v.id(id), {
      label: p.label === undefined ? undefined : accountLabel(p.label),
      email: p.email === undefined ? undefined : v.protonEmail(p.email)
    })
    // Its calendars go to Teamwork by the account's label.
    if (p.label !== undefined) callerService.calendarsRenamed()
    return account
  })
  handle(IPC.protonRemoveAccount, async (_e, id) => {
    await protonAccountService.remove(v.id(id))
    settingsRepository.pruneHiddenCalendars(calendarRepository.list().map((c) => c.id))
  })
  handle(IPC.protonOpenLogin, (_e, id) => protonAccountService.openLogin(v.id(id)))
  handle(IPC.protonOpenProton, (_e, id) => protonAccountService.openProton(v.id(id)))
  // Don't make the renderer wait for a multi-minute export; progress arrives via push events.
  handle(IPC.protonSyncAccount, (_e, id) => void protonAccountService.sync(v.id(id)))
  handle(IPC.protonSyncAll, () => void protonAccountService.syncAll())

  // Caller server (the renderer never sees the session token)
  handle(IPC.connectionsStatus, () => connectionService.status())
  handle(IPC.connectionsConnect, (_e, address, key, name) =>
    connectionService.connect(
      v.str(address, 'Address', { required: true, max: 2000 }),
      // Optional: without one, the address alone connects this app.
      v.str(key, 'API key', { max: 400 }),
      v.str(name, 'Name', { max: 60 })
    )
  )
  handle(IPC.connectionsDisconnect, (_e, id) => connectionService.disconnect(v.str(id, 'Connection', { required: true, max: 64 })))
  handle(IPC.connectionsDismissEnded, () => connectionService.dismissEnded())
  handle(IPC.connectionsSetListen, (_e, id, on) =>
    connectionService.setListen(v.str(id, 'Connection', { required: true, max: 64 }), on === true)
  )
  handle(IPC.callerStatus, () => callerService.status())
  handle(IPC.callerSignIn, (_e, serverUrl, email, password) =>
    callerService.signIn(
      v.str(serverUrl, 'Caller address', { required: true, max: 300 }),
      v.str(email, 'Email', { required: true, max: 254 }),
      // Passwords are sent as typed (not trimmed).
      typeof password === 'string' && password.length > 0 && password.length <= 200
        ? password
        : (() => {
            throw new Error('Password is required')
          })()
    )
  )
  handle(IPC.callerSignOut, () => callerService.signOut())
  handle(IPC.callerSelectWorkspace, (_e, slug) => callerService.selectWorkspace(v.str(slug, 'Workspace', { required: true, max: 64 })))
  handle(IPC.callerListShares, () => callerService.listShares())
  handle(IPC.callerShare, (_e, localCalendarId) => callerService.share(v.id(localCalendarId)))
  handle(IPC.callerUnshare, (_e, localCalendarId) => callerService.unshare(v.id(localCalendarId)))
  handle(IPC.callerSyncShared, () => callerService.syncShared())
  handle(IPC.callerRefreshInterviews, () => callerService.reloadInterviews())
  handle(IPC.callerAvatars, () => callerService.avatars())
  handle(IPC.callerDismissSuggestions, (_e, interviewId) =>
    callerService.dismissSuggestions(v.str(interviewId, 'Interview', { required: true, max: 64 }))
  )
  handle(IPC.callerEventShare, (_e, eventId) => callerService.eventShare(v.id(eventId)))
  handle(IPC.callerTags, () => callerService.tags())
  handle(IPC.callerDownloadResume, (_e, interviewId) =>
    callerService.downloadResume(v.str(interviewId, 'Interview', { required: true, max: 64 }))
  )
  handle(IPC.callerUploadResume, (_e, interviewId, dropped) =>
    callerService.uploadResume(
      v.str(interviewId, 'Interview', { required: true, max: 64 }),
      dropped === undefined || dropped === null ? undefined : v.str(dropped, 'File', { max: 4096 })
    )
  )
  handle(IPC.overviewGroups, () => overviewService.groupList())
  handle(IPC.overviewInterview, (_e, eventId) => overviewService.interviewInfo(v.id(eventId)))
  handle(IPC.overviewBoard, (_e, groupId, view, from, to) =>
    overviewService.board(
      v.str(groupId, 'Group', { required: true, max: 64 }),
      view === 'bidders' ? 'bidders' : 'callers',
      v.str(from, 'From', { required: true, max: 40 }),
      v.str(to, 'To', { required: true, max: 40 })
    )
  )
  handle(IPC.callerSetColor, (_e, calendarId, color) =>
    callerService.setColor(
      v.str(calendarId, 'Calendar', { required: true, max: 64 }),
      v.str(color, 'Color', { required: true, max: 7 })
    )
  )
  handle(IPC.callerJobLinkSuggestions, (_e, interviewId) =>
    callerService.jobLinkSuggestions(v.str(interviewId, 'Interview', { required: true, max: 64 }))
  )
  handle(IPC.callerSetInterviewDetails, (_e, interviewId, company, role, jobLinkId) =>
    callerService.setInterviewDetails(
      v.str(interviewId, 'Interview', { required: true, max: 64 }),
      // Both empty: company and role are taken off.
      v.str(company, 'Company', { max: 160 }),
      v.str(role, 'Role', { max: 160 }),
      jobLinkId === undefined || jobLinkId === null ? undefined : v.str(jobLinkId, 'Job link', { required: true, max: 64 })
    )
  )
  handle(IPC.availabilityPeople, () => callerService.availabilityPeople())
  handle(IPC.availabilityBusy, (_e, who, from, to) =>
    callerService.availabilityBusy(
      v.str(who, 'Who', { required: true, max: 64 }),
      v.str(from, 'From', { required: true, max: 40 }),
      v.str(to, 'To', { required: true, max: 40 })
    )
  )
  handle(IPC.callerTeamBoard, (_e, from, to) =>
    callerService.teamBoard(v.str(from, 'From', { required: true, max: 40 }), v.str(to, 'To', { required: true, max: 40 }))
  )
  handle(IPC.callerCancelQueued, (_e, id) => callerService.cancelQueued(v.str(id, 'Item', { required: true, max: 64 })))
  handle(IPC.callerShareLink, (_e, interviewId, url) =>
    callerService.shareLink(
      v.str(interviewId, 'Interview', { required: true, max: 64 }),
      url === null ? null : v.str(url, 'Link', { required: true, max: 2048 })
    )
  )
  handle(IPC.callerCandidates, (_e, interviewId) =>
    callerService.candidates(v.str(interviewId, 'Interview', { required: true, max: 64 }))
  )
  handle(IPC.callerAssign, (_e, interviewId, callerId, force) =>
    callerService.assign(
      v.str(interviewId, 'Interview', { required: true, max: 64 }),
      callerId === null ? null : v.str(callerId, 'Caller', { required: true, max: 64 }),
      force === true
    )
  )
  handle(IPC.callerShareEvent, (_e, eventId, profileId) =>
    callerService.shareEvent(v.id(eventId), profileId === null ? null : v.str(profileId, 'Profile', { required: true, max: 64 }))
  )
}
