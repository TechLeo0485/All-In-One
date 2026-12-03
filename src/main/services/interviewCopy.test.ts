import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { matchesShortcut } from '../../shared/shortcut.ts'
import { formatInterviewCopy, interviewGuests, noteToText, parseInterviewFacts, utcStamp } from '../../shared/interviewCopy.ts'

describe('interview copy', () => {
  it('writes the fields in the tracker format, times in UTC', () => {
    const text = formatInterviewCopy({
      role: 'Senior Financial Analyst, Commercial Finance',
      company: 'Mozilla',
      start: '2026-12-07T12:00:00-05:00',
      end: '2026-12-07T17:30:00.000Z',
      tz: 'America/New_York',
      interviewer: 'Cameron Van Hoek',
      interviewerRole: 'Recruiter',
      contact: 'cvanhoek@mozilla.com',
      source: 'Jobright',
      notes: 'Screening\ncall.'
    })
    assert.equal(
      text,
      [
        'role: Senior Financial Analyst, Commercial Finance',
        'company: Mozilla',
        'start: 2026-12-07 17:00 UTC',
        'end: 2026-12-07 17:30 UTC',
        'tz: America/New_York',
        'interviewer: Cameron Van Hoek',
        'interviewer role: Recruiter',
        'contact: cvanhoek@mozilla.com',
        'source: Jobright',
        'notes: Screening call.'
      ].join('\n')
    )
  })

  it('takes the note as text only: no images, links as text, no formatting marks', () => {
    const note = [
      '# Screening',
      '',
      '![image](note-image://abc123)',
      '- Ask about **salary** range',
      '- [x] Sent the [resume](https://example.com/cv.pdf)',
      '---',
      'Remote _first_ role'
    ].join('\n')
    assert.equal(noteToText(note), 'Screening. Ask about salary range. Sent the resume. Remote first role.')
    assert.equal(noteToText(['![image](note-image://only)', '', ''].join(String.fromCharCode(10))), '')
  })

  it('names every guest but the owner and those who declined, comma-separated', () => {
    const guests = [
      { name: 'Norma Liberty', email: 'nliberty@caseworthy.com', status: 'accepted' },
      { name: '', email: 'Dewayne.Allen1916@gmail.com', status: 'accepted' },
      { name: 'Nico Rittmeyer', email: 'nrittmeyer@caseworthy.com', status: 'needs-action' },
      { name: 'Gone Guest', email: 'gone@caseworthy.com', status: 'declined' },
      { name: '', email: 'maybe@caseworthy.com', status: 'tentative' }
    ]
    assert.deepEqual(interviewGuests(guests, 'dewayne.allen1916@gmail.com'), {
      interviewer: 'Norma Liberty, Nico Rittmeyer, maybe@caseworthy.com',
      contact: 'nliberty@caseworthy.com, nrittmeyer@caseworthy.com, maybe@caseworthy.com'
    })
    // Owner unknown: nobody is left out but those who declined.
    assert.equal(interviewGuests(guests, null).contact.split(', ').length, 4)
  })

  it('opens and copies on the shortcut chosen in Settings, and never when it is off', () => {
    const press = (code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
      code,
      ctrlKey: Boolean(mods.ctrl),
      altKey: Boolean(mods.alt),
      shiftKey: Boolean(mods.shift),
      metaKey: false
    })
    assert.equal(matchesShortcut(press('KeyC', { ctrl: true, shift: true }), 'Ctrl+Shift+C'), true)
    assert.equal(matchesShortcut(press('KeyC', { ctrl: true }), 'Ctrl+Shift+C'), false)
    assert.equal(matchesShortcut(press('KeyI', { ctrl: true, alt: true }), 'Ctrl+Alt+I'), true)
    assert.equal(matchesShortcut(press('F8'), 'F8'), true)
    assert.equal(matchesShortcut(press('KeyC', { ctrl: true, shift: true }), ''), false)
  })

  it('leaves a missing time empty', () => {
    assert.equal(utcStamp(''), '')
    assert.equal(utcStamp('not a date'), '')
  })

  it('reads the AI answer, also wrapped in prose, and drops placeholders', () => {
    const facts = parseInterviewFacts(
      'Here it is:\n```json\n{"role":"Engineer","company":"Acme","interviewer":"N/A","interviewer_role":"Recruiter","contact":"a@acme.com","notes":"Screening call."}\n```'
    )
    assert.deepEqual(facts, {
      role: 'Engineer',
      company: 'Acme',
      interviewer: '',
      interviewerRole: 'Recruiter',
      contact: 'a@acme.com',
      notes: 'Screening call.'
    })
  })

  it('reads nothing from an answer without JSON', () => {
    assert.deepEqual(parseInterviewFacts('sorry'), {
      role: '',
      company: '',
      interviewer: '',
      interviewerRole: '',
      contact: '',
      notes: ''
    })
  })
})
