import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { acceptEmpty, EMPTY_CONFIRM_MS } from './emptyFeed.ts'

describe('an empty answer from a calendar link', () => {
  const now = Date.parse('2026-12-02T12:00:00Z')

  it('is taken at once for a calendar that had no events', () => {
    assert.equal(acceptEmpty(0, null, now), true)
  })

  it('keeps the last events the first time a calendar with events answers empty', () => {
    assert.equal(acceptEmpty(12, null, now), false)
  })

  it('keeps them while it has been empty for less than the wait', () => {
    assert.equal(acceptEmpty(12, now - EMPTY_CONFIRM_MS + 1, now), false)
  })

  it('is taken once it is still empty after the wait', () => {
    assert.equal(acceptEmpty(12, now - EMPTY_CONFIRM_MS, now), true)
  })
})
