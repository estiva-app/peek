/**
 * The copy on the device a reload draws Desk from (PEE-2): what it keeps, what
 * it answers, and that signing out leaves nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memorySnapshotStorage } from '@estiva-app/platform'
import type { SignedEvent } from '@estiva-app/protocol'
import {
  clearDeviceCopy,
  copyKeptAtOpen,
  copyKeptBeforeOpen,
  followSignOutElsewhere,
  keepPlaintext,
  keepRelayAnswer,
  plaintextFromCopy,
  readFromCopy,
  resetDeviceCopyForTest,
  warmDeviceCopy,
} from './deviceCopy'
import { caughtUpAt, timesCopy } from './reopen'
import { rememberedOwnAgents, rememberOwnAgents, resetOwnAgentsForTest } from './agentOwners'
import { rememberRecent, resetRecentsForTests } from '@/lib/recents'
import { readTopicOrder, resetTopicOrderForTest, writeTopicOrder } from '@/lib/topicOrder'

const RELAY = 'https://relay.test'
const ME = 'a'.repeat(64)
const SOMEONE = 'b'.repeat(64)
const blob: SignedEvent = {
  id: '1'.repeat(64),
  kind: 30078,
  pubkey: ME,
  created_at: 1_800_000_000,
  tags: [['d', 'estiva-peek:open-work:v1']],
  content: 'ciphertext',
  sig: '0'.repeat(128),
}
const filter = { kinds: [30078], authors: [ME], '#d': ['estiva-peek:open-work:v1'] }
/** Moves the fake clock on, letting every timer and promise due by then run. */
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** Past the idle slot a relay answer is kept in. */
const settle = () => wait(100)

// The page's localStorage, which this environment lacks: where the device remembers whose copy it holds.
const kept = new Map<string, string>()
const pageStorage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
  get length() {
    return kept.size
  },
  key: (i: number) => [...kept.keys()][i] ?? null,
}
vi.stubGlobal('localStorage', pageStorage)

/** What the launcher's Recent holds on this device, as a new page would read it. */
const recentOnDevice = () => {
  resetRecentsForTests()
  return JSON.parse(kept.get('estiva-peek:recents') ?? '[]') as unknown[]
}
const openPrivateFile = () =>
  rememberRecent({ kind: 'file', id: `30851:${ME}:private`, title: 'Quarter close', summary: 'Layoffs before Friday', caption: 'Finance' })

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  resetDeviceCopyForTest()
  kept.clear()
})

describe('the copy on the device', () => {
  it('answers a read the relay answered before, and only for that person', async () => {
    resetDeviceCopyForTest(memorySnapshotStorage())
    expect(await readFromCopy(RELAY, [filter], ME)).toBeNull()
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await settle()
    expect(await readFromCopy(RELAY, [filter], ME)).toEqual([blob])
    expect(await readFromCopy(RELAY, [filter], SOMEONE)).toBeNull()
  })

  it('somebody else signing in on this device removes the previous person’s copy first', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_200)
    expect(storage.records.size).toBe(1)

    resetDeviceCopyForTest(storage) // a new page, signed in as somebody else
    expect(await readFromCopy(RELAY, [filter], SOMEONE)).toBeNull()
    expect(storage.records.size).toBe(0)
  })

  it('survives a reload: a new page reads what the last one kept, plaintext included', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await settle()
    keepPlaintext('ciphertext', '{"v":1}')
    // Past the save delay, then the page goes away.
    await wait(1_100)

    resetDeviceCopyForTest(storage)
    expect(await readFromCopy(RELAY, [filter], ME)).toEqual([blob])
    expect(plaintextFromCopy('ciphertext')).toBe('{"v":1}')
  })

  it('tells a reopen from the first open: kept before only when the last page left something for this person (THE-22)', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    // The first open on this device: an empty copy.
    await readFromCopy(RELAY, [filter], ME)
    expect(copyKeptBeforeOpen()).toBe(false)
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_100)

    resetDeviceCopyForTest(storage) // a reopen, signed in as the same person
    await readFromCopy(RELAY, [filter], ME)
    expect(copyKeptBeforeOpen()).toBe(true)

    resetDeviceCopyForTest(storage) // a new page, signed in as somebody else: the previous copy is wiped first
    await readFromCopy(RELAY, [filter], SOMEONE)
    expect(copyKeptBeforeOpen()).toBe(false)
  })

  it('says whether a page load had anything kept only once it knows: unknown before the copy is read and while signing out', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    expect(copyKeptAtOpen()).toBeUndefined() // not read yet: never called "nothing kept" on a guess
    await readFromCopy(RELAY, [filter], ME)
    expect(copyKeptAtOpen()).toBe(false) // the first open on this device
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_100)

    resetDeviceCopyForTest(storage) // a reopen
    await readFromCopy(RELAY, [filter], ME)
    expect(copyKeptAtOpen()).toBe(true)

    void clearDeviceCopy() // a sign-out under way
    expect(copyKeptAtOpen()).toBeUndefined()
  })

  it('signing out removes every copy', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_100)
    expect(storage.records.size).toBe(1)
    await clearDeviceCopy()
    expect(storage.records.size).toBe(0)
    expect(await readFromCopy(RELAY, [filter], ME)).toBeNull()
    // An answer still arriving while the page leaves is not kept.
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_200)
    expect(storage.records.size).toBe(0)
  })

  it('signed out in a tab on an older build: Peek opened signed out removes the copy that build could not reach', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_100)
    expect(storage.records.size).toBe(1)
    // The older build's sign-out cleared only its own database, and said so in the owner key.
    pageStorage.setItem('peek-device-copy-owner', 'signed-out')

    resetDeviceCopyForTest(storage) // a new page, nobody signed in
    warmDeviceCopy(RELAY, undefined)
    await wait(0)
    expect(storage.records.size).toBe(0)
  })

  it('opened signed out after a session ran out, never signed out: the copy stays for that person', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_100)

    resetDeviceCopyForTest(storage) // a new page, the session gone
    warmDeviceCopy(RELAY, undefined)
    await wait(0)
    expect(storage.records.size).toBe(1)
  })
})

describe('the launcher’s Recent on the device (SUM-7)', () => {
  // Recent reads the page's storage as `window.localStorage`; only here, since
  // with a `window` the copy would reach for the browser's IndexedDB.
  beforeEach(() => {
    ;(globalThis as { window?: unknown }).window = { localStorage: pageStorage }
  })
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  it('signing out forgets the files opened, with their summaries and projects (SUM-7)', async () => {
    resetDeviceCopyForTest(memorySnapshotStorage())
    openPrivateFile()
    expect(recentOnDevice()).toHaveLength(1)
    await clearDeviceCopy()
    expect(recentOnDevice()).toEqual([])
  })

  it('somebody else signing in does not see the files the previous person opened (SUM-7)', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    expect(await readFromCopy(RELAY, [filter], ME)).toBeNull()
    openPrivateFile()

    resetDeviceCopyForTest(storage) // a new page, signed in as somebody else
    await readFromCopy(RELAY, [filter], SOMEONE)
    expect(recentOnDevice()).toEqual([])
  })
})

describe('the Topics column’s last order on the device (TOPI-10)', () => {
  // It says which topics you are in and when each was last active: it goes with the copy.
  const PRIVATE_TOPIC = `30840:${ME}:board-only`
  beforeEach(() => {
    ;(globalThis as { window?: unknown }).window = { localStorage: pageStorage }
    resetTopicOrderForTest()
  })
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  it('signing out removes it, and a watch still open in this tab cannot write it back', async () => {
    resetDeviceCopyForTest(memorySnapshotStorage())
    writeTopicOrder(ME, new Map([[PRIVATE_TOPIC, 1_800_000_000]]))
    expect(readTopicOrder(ME).size).toBe(1)
    await clearDeviceCopy()
    expect(readTopicOrder(ME).size).toBe(0)
    writeTopicOrder(ME, new Map([[PRIVATE_TOPIC, 1_800_000_100]]))
    expect(readTopicOrder(ME).size).toBe(0)
  })

  it('somebody else signing in does not find the previous person’s topics', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    expect(await readFromCopy(RELAY, [filter], ME)).toBeNull()
    writeTopicOrder(ME, new Map([[PRIVATE_TOPIC, 1_800_000_000]]))

    resetDeviceCopyForTest(storage) // a new page, signed in as somebody else
    await readFromCopy(RELAY, [filter], SOMEONE)
    expect(readTopicOrder(ME).size).toBe(0)
    // Theirs is kept from their own next read.
    writeTopicOrder(SOMEONE, new Map([[PRIVATE_TOPIC, 1_800_000_000]]))
    expect(readTopicOrder(SOMEONE).size).toBe(1)
  })
})

describe('the person’s own agents, remembered on the device (THEJ-2)', () => {
  // They name who used Peek on this browser: they go with the copy.
  const AGENT = 'c'.repeat(64)
  beforeEach(() => resetOwnAgentsForTest())

  it('signing out removes them, and profiles still arriving in this tab cannot write them back', async () => {
    resetDeviceCopyForTest(memorySnapshotStorage())
    rememberOwnAgents(ME, new Set([AGENT]))
    expect(rememberedOwnAgents(ME)).toEqual(new Set([AGENT]))
    await clearDeviceCopy()
    expect([...kept.keys()].filter((k) => k.includes(ME))).toEqual([])
    rememberOwnAgents(ME, new Set([AGENT]))
    expect(rememberedOwnAgents(ME).size).toBe(0)
  })

  it('somebody else signing in does not find the previous person’s agents', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    expect(await readFromCopy(RELAY, [filter], ME)).toBeNull()
    rememberOwnAgents(ME, new Set([AGENT]))

    resetDeviceCopyForTest(storage) // a new page, signed in as somebody else
    await readFromCopy(RELAY, [filter], SOMEONE)
    expect([...kept.keys()].filter((k) => k.includes(ME))).toEqual([])
  })
})

describe('when each question last had a whole answer, on the device (THE-22)', () => {
  // The questions name the teams and people this person reads: they go with the copy.
  const TEAM_QUESTION = { kinds: [9, 1111], '#h': ['board-only'] }
  /** A question answered whole, and the copy saved holding it: its time is kept on the device. */
  const caughtUpAndSaved = (at: number) => {
    caughtUpAt.noteCaughtUp(RELAY, ME, [TEAM_QUESTION], at, () => false)
    caughtUpAt.caughtUpSaved(caughtUpAt.caughtUpNoted())
  }
  // Each test a new page load on a fresh device: an earlier test's sign-out stays with its own page.
  beforeEach(() => caughtUpAt.reload({ device: true }))

  it('signing out removes them, and a save still finishing in this tab cannot write them back', async () => {
    resetDeviceCopyForTest(memorySnapshotStorage())
    caughtUpAndSaved(1_800_000_000)
    expect(kept.get('peek.caughtUpAt')).toContain('board-only')
    await clearDeviceCopy()
    expect(kept.has('peek.caughtUpAt')).toBe(false)
    caughtUpAndSaved(1_800_000_100)
    expect(kept.has('peek.caughtUpAt')).toBe(false)
  })
})

describe('when each file last changed, on the device (THE-21, SPD-3)', () => {
  // The rows name the files and teams this person reads: they go with the copy.
  const TIMES = { fields: 'times', kinds: [30851], '#a': [`30850:${ME}:plan`] }
  const ROW = { a: `30851:${ME}:board-only-issue`, created_at: 1_800_000_000, h: 'board-only', under: `30850:${ME}:plan`, changes: [] }
  const reads = () => ({
    whole: async () => [ROW],
    plain: async () => ({ ok: true, events: [] }),
    rosters: async () => ({ ok: false, events: [] }),
  })
  // Each test a new page load on a fresh device: an earlier test's sign-out stays with its own page.
  beforeEach(() => timesCopy.reload({ device: true }))

  it('signing out removes them, and a times read after it keeps nothing', async () => {
    resetDeviceCopyForTest(memorySnapshotStorage())
    await timesCopy.read(RELAY, ME, [TIMES], reads())
    expect(kept.get('peek.timesCopy')).toContain('board-only-issue')
    await clearDeviceCopy()
    expect(kept.has('peek.timesCopy')).toBe(false)
    await timesCopy.read(RELAY, ME, [TIMES], reads())
    expect(kept.has('peek.timesCopy')).toBe(false)
  })
})

describe('the copy on the device, across tabs', () => {

  it('signing out in another tab: this one clears too and keeps nothing more (PEE-3)', async () => {
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_100)
    expect(storage.records.size).toBe(1)

    // What the other tab's clearDeviceCopy writes, as this tab's `storage` event sees it.
    followSignOutElsewhere({ key: 'peek-device-copy-owner', newValue: 'signed-out' })
    await wait(0)
    expect(storage.records.size).toBe(0)
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_200)
    expect(storage.records.size).toBe(0)
  })

  it('another tab opening its copy is not a sign-out', async () => {
    // The control: the owner key also changes when somebody signs in.
    const storage = memorySnapshotStorage()
    resetDeviceCopyForTest(storage)
    keepRelayAnswer(RELAY, [filter], ME, [blob])
    await wait(1_100)
    followSignOutElsewhere({ key: 'peek-device-copy-owner', newValue: 'wss://x|someone' })
    await wait(0)
    expect(storage.records.size).toBe(1)
  })
})
