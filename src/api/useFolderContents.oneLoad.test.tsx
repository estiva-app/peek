/**
 * A team opened from the Desk asks the relay nothing twice — THE-19.
 *
 * The team's page reads the Folder listing and the team's files at once, and
 * both read the team's projects. Each read was a load of its own, so the relay
 * was asked for each project's newest version twice (Miky's team, 29 November:
 * the last 2 repeats). What is pinned here is what the relay is asked: once,
 * when the two reads go out together; again, when this tab wrote in between or
 * the team is read again later. And the team's rows, which mount once its files
 * draw, ask nothing: each read the listing again once it was 5 s old.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { FolderContents, FolderSummary, QueryFn } from '@estiva-app/interop'

/** What reached the relay: one line per filter a load did not already hold. */
const relay = vi.hoisted(() => {
  // Before the module loads: the listing keeps the `Date.now` it found then, so its fresh time is on this clock.
  vi.useFakeTimers()
  return { asked: [] as string[], writes: 0, viewer: 'miky' }
})
/** A load as interop's is (APP-2): each filter asked once, its answer held for the rest of the load. */
const newLoad = vi.hoisted(() => (): QueryFn => {
  const held = new Map<string, Promise<unknown[]>>()
  return ((filters: unknown[]) => {
    const key = JSON.stringify(filters)
    if (!held.has(key)) {
      relay.asked.push(key)
      held.set(key, Promise.resolve([]))
    }
    return held.get(key)!
  }) as unknown as QueryFn
})
const PROJECT_READ = [{ kinds: [30850], authors: ['aa'], '#d': ['project'], fields: 'newest' }]

/* Each seam read asks the relay for the team's project, in the load it is given or one of its own — as the viewer's do. */
const seam = vi.hoisted(() => ({
  listFolders: async (read?: QueryFn): Promise<FolderSummary[] | null> => {
    await (read ?? newLoad())(PROJECT_READ as never)
    return [{ id: 'team', name: 'Team', hasState: true }]
  },
  listFoldersFromDevice: async () => null,
  resolveFolderContents: async (folder: string, _options?: unknown, read?: QueryFn): Promise<FolderContents> => {
    await (read ?? newLoad())(PROJECT_READ as never)
    return { id: folder, hasState: true, source: 'state', files: [] }
  },
  resolveFolderContentsFromDevice: async () => undefined,
  archivedChildren: async () => [],
}))
vi.mock('@/api', () => ({ useForeignObjects: () => seam }))
vi.mock('./foreign', () => ({ folderLoad: () => newLoad() }))
vi.mock('@/nostr/bridge', () => ({ writesSoFar: () => relay.writes }))
vi.mock('@/auth/heldSession', () => ({ heldToken: () => ({ pubkey: relay.viewer }) }))
vi.mock('@/nostr/freshness', () => ({ recordReadFailure: vi.fn() }))

import { clearFolderListing, useFolderContents, useFolders } from './useFolderContents'

const settle = () => act(async () => {})
/** The team page: the listing and the open team's files, mounted together. */
const openTeam = () =>
  renderHook(() => {
    useFolders()
    useFolderContents('team')
  })

beforeEach(() => {
  relay.asked = []
  relay.writes = 0
  relay.viewer = 'miky'
  clearFolderListing()
})
afterAll(() => {
  vi.useRealTimers()
})

describe('a team page’s listing and files (THE-19)', () => {
  it('asks the relay for the team’s project once', async () => {
    openTeam()
    await settle()
    expect(relay.asked).toHaveLength(1)
  })

  it('asks again as someone else signed in since the listing was asked, never reading as whoever was', async () => {
    renderHook(() => useFolders())
    await settle()
    relay.viewer = 'katerina'
    renderHook(() => useFolderContents('team'))
    await settle()
    expect(relay.asked).toHaveLength(2)
  })

  it('reads a team again in a load of its own when the page reloads it, as something may have changed', async () => {
    const { result } = renderHook(() => {
      useFolders()
      return useFolderContents('team')
    })
    await settle()
    await act(() => result.current.reload())
    expect(relay.asked).toHaveLength(2)
  })

  it('asks again when this tab wrote after the listing was asked', async () => {
    let listed!: () => void
    const wrote = new Promise<void>((resolve) => (listed = resolve))
    const real = seam.listFolders
    seam.listFolders = async (read) => {
      const folders = await real(read)
      relay.writes += 1 // a write published while the listing was out
      listed()
      return folders
    }
    try {
      renderHook(() => useFolders())
      await settle()
      await wrote
      renderHook(() => useFolderContents('team'))
      await settle()
      expect(relay.asked).toHaveLength(2)
    } finally {
      seam.listFolders = real
    }
  })

  it('asks nothing when the team’s rows mount after the listing went stale', async () => {
    renderHook(() => useFolders())
    await settle()
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    // Twenty rows, each asking whether Move may be offered: from what the tab holds.
    for (let row = 0; row < 20; row++) renderHook(() => useFolders({ read: false }))
    await settle()
    expect(relay.asked).toHaveLength(1)
  })

  it('asks again for the team read well after the listing answered', async () => {
    renderHook(() => useFolders())
    await settle()
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    renderHook(() => useFolderContents('team'))
    await settle()
    expect(relay.asked).toHaveLength(2)
  })
})
