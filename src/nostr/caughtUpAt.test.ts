import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CAUGHT_UP_WRITE_AFTER_MS,
  caughtUpNoted,
  caughtUpSaved,
  clearCaughtUp,
  lastCaughtUp,
  noteCaughtUp,
  resetCaughtUpForTest,
} from './caughtUpAt'

const RELAY = 'wss://relay'
const ME = 'a'.repeat(64)

/** The answer is noted, and the copy holding it is saved. */
function answered(filter: Record<string, unknown>, at: number) {
  noteCaughtUp(RELAY, ME, [filter], at)
  caughtUpSaved(caughtUpNoted())
}

describe('when a question last had a whole answer (THE-22)', () => {
  beforeEach(() => resetCaughtUpForTest({ device: true }))
  afterEach(() => vi.useRealTimers())

  it('is asked only for what is newer after a reload, but compared in full when this page load asks it again', () => {
    answered({ kinds: [9], '#h': ['b', 'a'] }, 5_000)
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['a', 'b'] })).toBeUndefined()

    resetCaughtUpForTest()
    expect(lastCaughtUp(RELAY, ME, { '#h': ['a', 'b'], kinds: [9] })).toBe(5_000)
    expect(lastCaughtUp(RELAY, 'b'.repeat(64), { kinds: [9], '#h': ['a', 'b'] })).toBeUndefined()
  })

  it('a window of the last days is asked only for what is newer on every reload as it moves on; a wider one is not', () => {
    answered({ kinds: [9], '#h': ['room'], since: 1_000 }, 5_000)
    resetCaughtUpForTest()
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['room'], since: 800 })).toBeUndefined()
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['room'], since: 1_200 })).toBe(5_000)

    answered({ kinds: [9], '#h': ['room'], since: 1_200 }, 6_000)
    resetCaughtUpForTest()
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['room'], since: 1_400 })).toBe(6_000)
  })

  it('a tab closed before the copy saved the answer reopens comparing in full, not asking past what the copy holds', () => {
    answered({ kinds: [9], '#h': ['room'] }, 5_000)
    noteCaughtUp(RELAY, ME, [{ kinds: [9], '#h': ['room'] }], 6_000)
    const upTo = caughtUpNoted() - 1

    caughtUpSaved(upTo)
    resetCaughtUpForTest()

    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['room'] })).toBe(5_000)
  })

  it('keeps the time when the copy had nothing new to save, but not while an answer still waits to be taken in', () => {
    vi.useFakeTimers()
    noteCaughtUp(RELAY, ME, [{ kinds: [9], '#h': ['busy'] }], 5_000, () => false)
    vi.advanceTimersByTime(CAUGHT_UP_WRITE_AFTER_MS)
    resetCaughtUpForTest()
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['busy'] })).toBeUndefined()

    noteCaughtUp(RELAY, ME, [{ kinds: [9], '#h': ['quiet'] }], 5_000, () => true)
    vi.advanceTimersByTime(CAUGHT_UP_WRITE_AFTER_MS)
    resetCaughtUpForTest()
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['quiet'] })).toBe(5_000)
  })

  it('forgets every question at sign-out: they name the teams and people this person follows', () => {
    answered({ kinds: [9], '#h': ['room'] }, 5_000)
    clearCaughtUp()
    resetCaughtUpForTest()
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['room'] })).toBeUndefined()
  })
})
