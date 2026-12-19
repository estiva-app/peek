import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearRailMemory, keepRailMemory, NO_RAIL_MEMORY } from '@/lib/railMemory'

/*
  The loader's first read is the Folder listing (`loadFoldersAhead`): whether it is asked is whether Peek loads ahead.
  A reopen from the copy does not load that or the conversations ahead (Miky, 29 Nov, THE-22); an open with no copy
  loads as before (PEE-5). Initiatives, Teams and the pages they go back to load on both (Miky, 18 Dec, PEE-109).
*/
const kept = vi.hoisted(() => ({ value: false }))
const listingAsked = vi.hoisted(() => vi.fn(async () => []))
const ahead = vi.hoisted(() => ({
  initiatives: vi.fn(async () => undefined as void),
  /** Whether the copy on the device holds Initiatives' rows. */
  fromCopy: vi.fn(async () => true),
  address: vi.fn(async (_word: string, identifier: string): Promise<string | null> => `30840:author:${identifier}`),
  file: vi.fn<(address: string) => Promise<null>>(async () => null),
  quiet: vi.fn(async () => undefined as void),
}))

vi.mock('@/nostr/deviceCopy', () => ({ copyKeptBeforeOpen: () => kept.value }))
vi.mock('./useFolderContents', () => ({ loadFoldersAhead: listingAsked }))
vi.mock('./useForeignConversation', () => ({ loadForeignObjectAhead: ahead.file, loadFileAddressAhead: ahead.address }))
vi.mock('./useTopicsColumn', () => ({ loadInitiativesAhead: ahead.initiatives, holdInitiativesFromCopy: ahead.fromCopy }))
vi.mock('./useFileConversation', () => ({ loadConversationAhead: vi.fn(async () => 'read') }))
vi.mock('./useFileParents', () => ({ loadFileParentsAhead: vi.fn(async () => undefined) }))
vi.mock('@/nostr/bridge', () => ({ getSocketReader: () => null, whenClickReadsQuiet: ahead.quiet }))
vi.mock('./foreign', () => ({ useRelayViewer: () => () => ({ relayUrl: 'wss://relay.test', token: { pubkey: 'a'.repeat(64) } }) }))
vi.mock('./desk', () => ({ useDeskItems: () => ({ openWork: [] }), useScreenerItems: () => [] }))
vi.mock('./internal/starred', () => ({ useStarred: () => ({ entries: [] }) }))
vi.mock('./internal/dms', () => ({ useDmChannels: () => ({ channelOf: () => undefined, state: 'present' }) }))
vi.mock('./internal/membership', () => ({
  useMembership: () => ({ state: 'known', isMember: () => false, memberFiles: [] }),
}))
vi.mock('./useChannelStreams', () => ({
  channelsAskedFor: vi.fn(),
  trackAhead: vi.fn(() => () => {}),
  useHeldChannelEvents: () => [],
  useTabChannelStoreForAhead: () => ({ sync: async () => undefined }),
}))

const PAGE = '7a384136-31a6-4d91-80ac-1d599464d2f2'
const OTHER_PAGE = '0ebd5fdd-c58a-416e-b8a7-cbdcec77b77f'

/** The browser's idle moment after Desk is painted: at once, unless a test holds it back and calls `run` itself. */
const idle = { atOnce: true, run: () => {} }

async function openDesk(drawn = true) {
  const { useLoadAhead } = await import('./loadAhead')
  renderHook(() => useLoadAhead(drawn))
  // The loader's steps run on the next turns of the queue.
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

describe('loading ahead from the Desk', () => {
  beforeEach(() => {
    vi.resetModules()
    listingAsked.mockClear()
    ahead.fromCopy.mockResolvedValue(true)
    for (const asked of [ahead.initiatives, ahead.fromCopy, ahead.address, ahead.file, ahead.quiet]) asked.mockClear()
    clearRailMemory()
    idle.atOnce = true
    vi.stubGlobal('requestIdleCallback', (run: () => void) => {
      idle.run = run
      if (idle.atOnce) run()
      return 1
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    kept.value = false
    clearRailMemory()
  })

  it('loads the teams ahead on an open with no copy on the device', async () => {
    kept.value = false
    await openDesk()
    expect(listingAsked).toHaveBeenCalledTimes(1)
  })

  it('leaves the teams and conversations to the copy on a reopen, which already holds them', async () => {
    kept.value = true
    await openDesk()
    expect(listingAsked).not.toHaveBeenCalled()
  })

  it('on a reopen, takes Initiatives and Teams from the copy and asks the relay nothing (PEE-109)', async () => {
    kept.value = true
    await openDesk()
    await vi.waitFor(() => expect(ahead.fromCopy).toHaveBeenCalledTimes(1))
    for (let i = 0; i < 40; i++) await Promise.resolve()
    expect(ahead.initiatives).not.toHaveBeenCalled()
  })

  it.each([
    ['an open with no copy', false],
    ['a reopen whose copy lacks them', true],
  ])('loads Initiatives and Teams from the relay on %s (PEE-109)', async (_open, reopen) => {
    kept.value = reopen
    ahead.fromCopy.mockResolvedValue(false)
    await openDesk()
    await vi.waitFor(() => expect(ahead.initiatives).toHaveBeenCalledTimes(1))
  })

  it('on a reopen whose copy lacks them, goes on with the relay after it was busy, not back to the copy (PEE-109)', async () => {
    vi.useFakeTimers()
    try {
      kept.value = true
      // The copy's topics are held by the first try, so asked again it would say there is nothing left to take.
      ahead.fromCopy.mockResolvedValue(true).mockResolvedValueOnce(false)
      ahead.initiatives.mockRejectedValueOnce(new Error('too many concurrent requests'))
      await openDesk()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(ahead.initiatives).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('loads nothing ahead before Desk has drawn (PEE-109)', async () => {
    kept.value = true
    keepRailMemory({ ...NO_RAIL_MEMORY, topicsPath: `/topic/widgets-${PAGE}` })
    await openDesk(false)
    expect(ahead.fromCopy).not.toHaveBeenCalled()
    expect(ahead.initiatives).not.toHaveBeenCalled()
    expect(ahead.address).not.toHaveBeenCalled()
  })

  it.each([
    ['an open with no copy', false],
    ['a reopen from the copy', true],
  ])('on %s, starts only once the browser has painted Desk and is idle (PEE-109)', async (_open, reopen) => {
    kept.value = reopen
    ahead.fromCopy.mockResolvedValue(false)
    idle.atOnce = false
    await openDesk()
    expect(ahead.fromCopy).not.toHaveBeenCalled()
    expect(ahead.initiatives).not.toHaveBeenCalled()
    idle.run()
    await vi.waitFor(() => expect(ahead.initiatives).toHaveBeenCalledTimes(1))
  })

  it('loads the page Initiatives and Teams each go back to (PEE-109)', async () => {
    keepRailMemory({ ...NO_RAIL_MEMORY, topicsPath: `/topic/widgets-${PAGE}?thread=abc`, foldersPath: `/project/build-${OTHER_PAGE}` })
    await openDesk()
    await vi.waitFor(() => expect(ahead.file).toHaveBeenCalledTimes(2))
    expect(ahead.address.mock.calls.map(([word, identifier]) => [word, identifier])).toEqual([
      ['topic', PAGE],
      ['project', OTHER_PAGE],
    ])
    expect(ahead.file.mock.calls.map(([address]) => address)).toEqual([`30840:author:${PAGE}`, `30840:author:${OTHER_PAGE}`])
  })

  it('on a reopen, only finds the page they go back to: its conversation draws from the copy (PEE-109)', async () => {
    kept.value = true
    keepRailMemory({ ...NO_RAIL_MEMORY, topicsPath: `/topic/widgets-${PAGE}` })
    await openDesk()
    await vi.waitFor(() => expect(ahead.address).toHaveBeenCalledWith('topic', PAGE, expect.anything()))
    for (let i = 0; i < 40; i++) await Promise.resolve()
    expect(ahead.file).not.toHaveBeenCalled()
  })

  it('loads no page when the rail’s items go back to their lists alone (PEE-109)', async () => {
    kept.value = true
    keepRailMemory({ ...NO_RAIL_MEMORY, topicsPath: '/topics', foldersPath: '/folders' })
    await openDesk()
    await vi.waitFor(() => expect(ahead.fromCopy).toHaveBeenCalledTimes(1))
    expect(ahead.address).not.toHaveBeenCalled()
    expect(ahead.file).not.toHaveBeenCalled()
  })
})
