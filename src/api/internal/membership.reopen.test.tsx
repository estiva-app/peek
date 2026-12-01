/**
 * Reopening Peek (THEJ-2): the profiles that say which agents are the viewer's land seconds after the first
 * membership read, so a device that has seen them before asks for their files in that first read. What goes to the
 * relay is asserted: one read, carrying the agents' `#P` filter, and no second read once the profiles land.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { SignedEvent } from '@estiva-app/protocol'

const ME = 'c'.repeat(64)
const AGENT = 'a'.repeat(64)
const QA2 = 'd'.repeat(64)
const ENTRY = `30852:${AGENT}:7e0a00fb-fd88-413c-9d55-3c396a798f00`

const relay = vi.hoisted(() => ({ asked: [] as Record<string, unknown>[][], held: [] as unknown[] }))
vi.mock('@/nostr/readFrom', () => ({
  readFrom: async (source: string, _url: string, filters: Record<string, unknown>[]) => {
    if (source !== 'relay') return { ok: false, events: [] }
    relay.asked.push(filters)
    const events = (relay.held as SignedEvent[]).filter((e) =>
      filters.some((f) => (f.kinds as number[] | undefined)?.includes(e.kind) && Object.entries(f).every(([k, v]) => !k.startsWith('#') || e.tags.some((t) => t[0] === k.slice(1) && (v as string[]).includes(t[1])))),
    )
    return { ok: true, events }
  },
}))
vi.mock('@/nostr/mutes', () => ({ fetchMutes: async () => ({ state: 'present', keys: [] }) }))
// Who is signed in in this tab: the viewer, unless a test signs someone else in.
const viewer = vi.hoisted(() => ({ pubkey: 'c'.repeat(64) }))
vi.mock('@/auth/heldSession', () => ({ heldToken: () => ({ accessToken: 't', pubkey: viewer.pubkey }) }))
vi.mock('@/lib/useRefreshTriggers', () => ({ useRefreshTriggers: () => {} }))
vi.mock('@/auth/estivaId', () => ({ validToken: () => ({ pubkey: viewer.pubkey }), storedToken: () => ({ pubkey: viewer.pubkey }) }))
vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test' }))
// The workspace's profiles: undefined until they are read, then the agent whose verified tag names the viewer.
const people = vi.hoisted(() => ({ value: undefined as { pubkey: string; name: string; bot?: true; owner?: string }[] | undefined }))
vi.mock('@/api/people', () => ({ useWorkspaceProfiles: () => people.value }))

const { MembershipProvider, useMembership } = await import('./membership')

/** QA-2's comment on the entry the viewer's agent wrote: NIP-22, the entry as its root, its author as `P`. */
const comment: SignedEvent = {
  id: '1'.repeat(64),
  pubkey: QA2,
  kind: 1111,
  created_at: Math.floor(Date.now() / 1000) - 60,
  tags: [['A', ENTRY], ['K', '30852'], ['P', AGENT], ['a', ENTRY], ['k', '30852'], ['p', AGENT]],
  content: 'Why this one?',
  sig: '',
}
const mikysAgent = [{ pubkey: AGENT, name: 'Claude', bot: true as const, owner: ME }]

const wrapper = ({ children }: { children: ReactNode }) => <MembershipProvider>{children}</MembershipProvider>
const open = () => renderHook(() => useMembership(), { wrapper })
const asksForAgentFiles = (filters: Record<string, unknown>[]) => filters.some((f) => '#P' in f)

afterEach(() => {
  relay.asked = []
  relay.held = []
  people.value = undefined
  viewer.pubkey = ME
  localStorage.clear()
})

/** A first open on this device: the profiles land after the first read and say which agents are the viewer's. */
async function openOnceWith(profiles: NonNullable<typeof people.value>) {
  const first = open()
  await waitFor(() => expect(first.result.current.state).toBe('known'))
  people.value = profiles
  first.rerender()
  await act(async () => {})
  first.unmount()
  relay.asked = []
  people.value = undefined
}

describe('MembershipProvider — reopening Peek on a device that has seen the viewer’s agents (THEJ-2)', () => {
  it('asks for the agents’ files in the first read, and reads nothing more when the profiles land', async () => {
    relay.held = [comment]
    // The first open: the profiles land after the first read, and the agents' files are read then.
    const first = open()
    await waitFor(() => expect(first.result.current.state).toBe('known'))
    people.value = mikysAgent
    first.rerender()
    await waitFor(() => expect(first.result.current.termsOf(ENTRY).member).toBe(true))
    first.unmount()
    relay.asked = []

    // Reopened: the profiles are not read yet.
    people.value = undefined
    const again = open()
    await waitFor(() => expect(again.result.current.termsOf(ENTRY).member).toBe(true))
    expect(relay.asked).toHaveLength(1)
    expect(asksForAgentFiles(relay.asked[0])).toBe(true)

    people.value = mikysAgent
    again.rerender()
    expect(again.result.current.termsOf(ENTRY).member).toBe(true)
    await act(async () => {})
    expect(relay.asked).toHaveLength(1)
  })

  it('an agent that is no longer the viewer’s is not asked for on the next reopen', async () => {
    relay.held = [comment]
    await openOnceWith(mikysAgent)
    // The agent's profile now names someone else as its owner.
    await openOnceWith([{ ...mikysAgent[0], owner: QA2 }])

    const { result } = open()
    await waitFor(() => expect(result.current.state).toBe('known'))
    expect(relay.asked).toHaveLength(1)
    expect(asksForAgentFiles(relay.asked[0])).toBe(false)
    expect(result.current.termsOf(ENTRY).member).toBe(false)
  })

  it('someone else signing in in the same tab is not given the previous person’s agents', async () => {
    relay.held = [comment]
    await openOnceWith(mikysAgent)
    const { result, rerender } = open()
    await waitFor(() => expect(result.current.mine).toEqual(new Set([AGENT])))

    viewer.pubkey = QA2
    rerender()
    // What every judge is told is theirs: nothing of the previous person's.
    expect(result.current.mine).toEqual(new Set())
  })

  it('a device that never saw the viewer’s agents asks without them, as before', async () => {
    relay.held = [comment]
    const { result } = open()
    await waitFor(() => expect(result.current.state).toBe('known'))
    expect(relay.asked).toHaveLength(1)
    expect(asksForAgentFiles(relay.asked[0])).toBe(false)
    expect(result.current.termsOf(ENTRY).member).toBe(false)
  })
})
