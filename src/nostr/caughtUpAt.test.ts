import { beforeEach, describe, expect, it } from 'vitest'
import { lastCaughtUp, noteCaughtUp, resetCaughtUpForTest } from './caughtUpAt'

const RELAY = 'wss://relay'
const ME = 'a'.repeat(64)

describe('when a question last had a whole answer (THE-22)', () => {
  beforeEach(() => resetCaughtUpForTest({ device: true }))

  it('is asked only for what is newer after a reload, but compared in full when this page load asks it again', () => {
    noteCaughtUp(RELAY, ME, [{ kinds: [9], '#h': ['b', 'a'] }], 5_000)
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['a', 'b'] })).toBeUndefined()

    resetCaughtUpForTest()
    expect(lastCaughtUp(RELAY, ME, { '#h': ['a', 'b'], kinds: [9] })).toBe(5_000)
    expect(lastCaughtUp(RELAY, 'b'.repeat(64), { kinds: [9], '#h': ['a', 'b'] })).toBeUndefined()
  })

  it("a window of the last days that moved on since the last load is still asked only for what is newer; a wider one is not", () => {
    noteCaughtUp(RELAY, ME, [{ kinds: [9], '#h': ['room'], since: 1_000 }], 5_000)
    resetCaughtUpForTest()
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['room'], since: 1_200 })).toBe(5_000)
    expect(lastCaughtUp(RELAY, ME, { kinds: [9], '#h': ['room'], since: 800 })).toBeUndefined()
  })
})
