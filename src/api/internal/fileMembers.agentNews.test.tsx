import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { setAgentOwners } from '@/nostr/agentOwners'

/*
  A comment on an open file re-reads its Members only when it could change them (OPT-3). An agent is never listed
  (NOA-4), so its comment changes them only by adding its person: Claude writing in a file Miky is in asks the relay
  nothing. What is asserted is how many reads go to the relay.
*/
const MIKY = 'c'.repeat(64)
const CLAUDE = 'd'.repeat(64)
const QA1 = 'a'.repeat(64)
const D = '6bd072cb-6c30-4883-abb5-faf880d0c444'
const FILE = `30851:${MIKY}:${D}`
const ROOT = { id: '1'.repeat(64), kind: 30851, pubkey: MIKY, created_at: 1_797_000_000, content: '', tags: [['d', D]], sig: '0'.repeat(128) }

const listeners = vi.hoisted(() => [] as ((news: { object: boolean; mentions: boolean; authors: string[] }) => void)[])
const queryRelay = vi.hoisted(() => vi.fn(async (_url: string, _filters: Record<string, unknown>[]) => ({ ok: true, events: [] as unknown[] })))
vi.mock('@/api/foreign', () => ({ workspaceKeys: async () => ['c'.repeat(64)] }))
vi.mock('@/nostr/bridge', () => ({ queryRelay }))
vi.mock('@/auth/estivaId', () => ({ validToken: () => ({ pubkey: 'c'.repeat(64), accessToken: 't' }) }))
vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test' }))
vi.mock('@/api/conversations', () => ({ isConversationHeld: () => false, onFileNews: (_a: string, l: (typeof listeners)[number]) => (listeners.push(l), () => {}) }))
vi.mock('@/lib/useRefreshTriggers', () => ({ useRefreshTriggers: () => {} }))

import { useFileMembers } from './fileMembers'

afterEach(() => {
  setAgentOwners([])
  listeners.length = 0
  queryRelay.mockClear()
})

describe("a comment on an open file, and its Members (NOA-4)", () => {
  const opened = async () => {
    setAgentOwners([{ pubkey: CLAUDE, owner: MIKY }])
    queryRelay.mockResolvedValue({ ok: true, events: [ROOT] })
    const { result } = renderHook(() => useFileMembers(FILE))
    await waitFor(() => expect(result.current.members?.has(MIKY)).toBe(true))
    return queryRelay.mock.calls.length
  }

  it("asks nothing when the comment is by the agent of somebody listed", async () => {
    const reads = await opened()
    await act(async () => listeners.forEach((l) => l({ object: false, mentions: false, authors: [CLAUDE] })))
    expect(queryRelay.mock.calls.length).toBe(reads)
  })

  it('re-reads when the comment is by somebody not listed', async () => {
    const reads = await opened()
    await act(async () => listeners.forEach((l) => l({ object: false, mentions: false, authors: [QA1] })))
    await waitFor(() => expect(queryRelay.mock.calls.length).toBeGreaterThan(reads))
  })

  it('re-reads when the comment is by a bot that is nobody’s, whose comment can still add someone it names (NOA-5)', async () => {
    const SERVICE = 'f'.repeat(64)
    const reads = await opened()
    setAgentOwners([{ pubkey: CLAUDE, owner: MIKY }, { pubkey: SERVICE, bot: true }])
    await act(async () => listeners.forEach((l) => l({ object: false, mentions: false, authors: [SERVICE] })))
    await waitFor(() => expect(queryRelay.mock.calls.length).toBeGreaterThan(reads))
  })
})
