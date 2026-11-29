import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
  The loader's first read is the Folder listing (`loadFoldersAhead`): whether it is asked is whether Peek loads ahead.
  A reopen from the copy loads nothing ahead (Miky, 29 Nov, THE-22); an open with no copy loads as before (PEE-5).
*/
const kept = vi.hoisted(() => ({ value: false }))
const listingAsked = vi.hoisted(() => vi.fn(async () => []))

vi.mock('@/nostr/deviceCopy', () => ({ copyKeptBeforeOpen: () => kept.value }))
vi.mock('./useFolderContents', () => ({ loadFoldersAhead: listingAsked }))
vi.mock('./useForeignConversation', () => ({ loadForeignObjectAhead: vi.fn(async () => null) }))
vi.mock('./useFileConversation', () => ({ loadConversationAhead: vi.fn(async () => 'read') }))
vi.mock('./useFileParents', () => ({ loadFileParentsAhead: vi.fn(async () => undefined) }))
vi.mock('@/nostr/bridge', () => ({ getSocketReader: () => null, whenClickReadsQuiet: async () => undefined }))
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

async function openDesk() {
  const { useLoadAhead } = await import('./loadAhead')
  renderHook(() => useLoadAhead(true))
  // The loader's steps run on the next turns of the queue.
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('loading ahead from the Desk', () => {
  beforeEach(() => {
    vi.resetModules()
    listingAsked.mockClear()
  })
  afterEach(() => {
    kept.value = false
  })

  it('loads the teams ahead on an open with no copy on the device', async () => {
    kept.value = false
    await openDesk()
    expect(listingAsked).toHaveBeenCalledTimes(1)
  })

  it('loads nothing ahead on a reopen from the copy, which already holds it', async () => {
    kept.value = true
    await openDesk()
    expect(listingAsked).not.toHaveBeenCalled()
  })
})
