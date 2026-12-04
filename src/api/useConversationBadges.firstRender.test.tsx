/**
 * A row's dot draws with the row (PEE-73): a list of files the tab was already
 * answered for draws their dots in its first render, before its own read
 * answers — a team's page opened from Initiatives drew its rows 58–141 ms
 * before their dots (4 Dec). Its own read still goes out, and replaces what was
 * remembered.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import type { ForeignObject } from '@estiva-app/interop'

const api = vi.hoisted(() => ({
  conversations: vi.fn<(files?: readonly ForeignObject[]) => Promise<Record<string, unknown[]>>>(async () => ({})),
  /** What the copy on the device answers (PEE-2); nothing, unless a case says so. */
  copy: {} as Record<string, unknown[]>,
  viewer: 'c'.repeat(64),
}))
vi.mock('@/auth/heldSession', () => ({ heldToken: () => ({ pubkey: api.viewer }), useSessionResumed: () => 0 }))
// The copy holds nothing in most cases here: what is drawn early can only be what the tab remembered.
const { fromRelayOnly } = vi.hoisted(() => ({
  fromRelayOnly: (files: readonly ForeignObject[], source?: string) => (source === 'copy' ? Promise.resolve(api.copy) : api.conversations(files)),
}))
vi.mock('@/api', () => ({
  useMembership: () => ({ state: 'known', termsOf: () => ({ member: true, muted: false }), isMentioned: () => false }),
  useForeignObjects: () => ({ conversations: fromRelayOnly }),
}))
vi.mock('@/nostr/useReadStateSync', () => ({
  useReadFrontier: () => ({ ready: true, marker: () => undefined, merged: {} }),
}))
vi.mock('@/auth/estivaId', () => ({ validToken: () => null, storedToken: () => null }))
vi.mock('./useChannelStreams', () => ({ useChannelStreams: () => ({ at: 0, streams: {} }), useHeldChannelEvents: () => [] }))
vi.mock('./useTeams', () => ({ useTeams: () => ({ teams: null, failed: false, reload: async () => {} }), listingOf: () => undefined }))

const ADDRESS = `30851:${'a'.repeat(64)}:one`
const OTHER = `30851:${'a'.repeat(64)}:two`
const fileAt = (address: string) => ({ ref: address, address, folder: 'folder-1' }) as unknown as ForeignObject
const NEW_COMMENT = { id: 'c1', root: 'c1', at: Math.floor(Date.now() / 1000) - 60, by: 'b'.repeat(64) }
const never = () => new Promise<Record<string, unknown[]>>(() => {})

async function mount(files: ForeignObject[]) {
  const { useConversationBadges } = await import('./useConversationBadges')
  return renderHook(() => useConversationBadges(files))
}

beforeEach(() => {
  vi.resetModules()
  api.conversations.mockReset()
  api.conversations.mockImplementation(async (files) => Object.fromEntries((files ?? []).map((f) => [f.ref, [NEW_COMMENT]])))
  api.viewer = 'c'.repeat(64)
  api.copy = {}
})

describe('a row’s dot on a list opened again', () => {
  it('draws in the list’s first render while its own read is still out, and the read still goes', async () => {
    const first = await mount([fileAt(ADDRESS)])
    await waitFor(() => expect(first.result.current.unread[ADDRESS]).toBe(true))
    first.unmount()

    api.conversations.mockImplementation(never)
    const again = await mount([fileAt(ADDRESS)])
    expect(again.result.current.unread[ADDRESS]).toBe(true)
    expect(api.conversations).toHaveBeenCalledTimes(2)
  })

  it('draws a file it was answered for in another list, and nothing for a file nobody asked about', async () => {
    const teams = await mount([fileAt(ADDRESS)])
    await waitFor(() => expect(teams.result.current.unread[ADDRESS]).toBe(true))
    teams.unmount()

    api.conversations.mockImplementation(never)
    const page = await mount([fileAt(OTHER), fileAt(ADDRESS)])
    expect(page.result.current.unread[ADDRESS]).toBe(true)
    expect(page.result.current.unread[OTHER]).toBeUndefined()
  })

  it('goes dark when the list’s own read says there is nothing new any more', async () => {
    const first = await mount([fileAt(ADDRESS)])
    await waitFor(() => expect(first.result.current.unread[ADDRESS]).toBe(true))
    first.unmount()

    api.conversations.mockImplementation(async (files) => Object.fromEntries((files ?? []).map((f) => [f.ref, []])))
    const again = await mount([fileAt(ADDRESS)])
    expect(again.result.current.unread[ADDRESS]).toBe(true)
    await waitFor(() => expect(again.result.current.unread[ADDRESS]).toBe(false))
  })

  it('stays dark once the relay said it was read, though an older copy on the device still has it unread', async () => {
    api.conversations.mockImplementation(async (files) => Object.fromEntries((files ?? []).map((f) => [f.ref, []])))
    const read = await mount([fileAt(ADDRESS)])
    await waitFor(() => expect(read.result.current.unread[ADDRESS]).toBe(false))
    read.unmount()

    // Another list asks the copy, which still holds the comment from before it was read, and its relay read hangs.
    api.copy = { [ADDRESS]: [NEW_COMMENT] }
    api.conversations.mockImplementation(never)
    const stale = await mount([fileAt(ADDRESS)])
    await waitFor(() => expect(stale.result.current.unread[ADDRESS]).toBeDefined())
    stale.unmount()

    api.copy = {}
    const again = await mount([fileAt(ADDRESS)])
    expect(again.result.current.unread[ADDRESS]).toBe(false)
  })

  it('is not drawn for somebody else signed in on the same tab', async () => {
    const first = await mount([fileAt(ADDRESS)])
    await waitFor(() => expect(first.result.current.unread[ADDRESS]).toBe(true))
    first.unmount()

    api.viewer = 'd'.repeat(64)
    api.conversations.mockImplementation(never)
    const other = await mount([fileAt(ADDRESS)])
    expect(other.result.current.unread[ADDRESS]).toBeUndefined()
  })
})
