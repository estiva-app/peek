/**
 * What the viewer's own agents created is the viewer's too (THEJ-2, SPEC §11.8), and the profiles that say which
 * agents are theirs land after the first read. What goes to the relay is asserted: the whole read once, then only the
 * comments on the agents' files — never the whole read again — and the agent's file is then one the viewer is in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import type { SignedEvent } from '@estiva-app/protocol'

const ME = 'c'.repeat(64)
const AGENT = 'a'.repeat(64)
const QA2 = 'd'.repeat(64)
const ENTRY = `30852:${AGENT}:7e0a00fb-fd88-413c-9d55-3c396a798f00`

const relay = vi.hoisted(() => ({ asked: [] as Record<string, unknown>[][], held: [] as unknown[] }))
/** The relay's answer to each filter it is asked: a `#P` filter gets the comments on what that author created. */
vi.mock('./readFrom', () => ({
  readFrom: async (source: string, _url: string, filters: Record<string, unknown>[]) => {
    if (source !== 'relay') return { ok: false, events: [] }
    relay.asked.push(filters)
    const events = (relay.held as SignedEvent[]).filter((e) =>
      filters.some((f) => (f.kinds as number[] | undefined)?.includes(e.kind) && Object.entries(f).every(([k, v]) => !k.startsWith('#') || e.tags.some((t) => t[0] === k.slice(1) && (v as string[]).includes(t[1])))),
    )
    return { ok: true, events }
  },
}))
vi.mock('./mutes', () => ({ fetchMutes: async () => ({ state: 'present', keys: [] }) }))
vi.mock('@/auth/heldSession', () => ({ heldToken: () => ({ accessToken: 't', pubkey: 'c'.repeat(64) }) }))
vi.mock('@/lib/useRefreshTriggers', () => ({ useRefreshTriggers: () => {} }))

const { useMembershipSync } = await import('./useMembershipSync')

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

afterEach(() => {
  relay.asked = []
  relay.held = []
})

const asksForAgentFiles = (filters: Record<string, unknown>[]) => filters.some((f) => '#P' in f)

describe('useMembershipSync — the viewer’s agents land after the first read (THEJ-2)', () => {
  it('asks only for the agents’ legs and the viewer’s own changes, and the agent’s entry is then one the viewer is in', async () => {
    relay.held = [comment]
    const { result, rerender } = renderHook(({ agents }) => useMembershipSync('https://relay.test', agents), {
      initialProps: { agents: new Set<string>() as ReadonlySet<string> },
    })
    await waitFor(() => expect(result.current.state).toBe('known'))
    expect(relay.asked).toHaveLength(1)
    expect(asksForAgentFiles(relay.asked[0])).toBe(false)
    expect(result.current.files.get(ENTRY)?.member).not.toBe(true)

    rerender({ agents: new Set([AGENT]) })
    await waitFor(() => expect(result.current.files.get(ENTRY)?.member).toBe(true))
    expect(relay.asked).toHaveLength(2)
    // What the agent wrote, what names or places it, the comments on its files (30 days), and the viewer's own
    // changes to themselves, so an old leave still holds (NOA-4). Nothing the first read already asked.
    const legs = relay.asked[1] as Record<string, unknown>[]
    expect(legs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kinds: [1111], '#P': [AGENT] }),
        expect.objectContaining({ kinds: [1111, 9], authors: [AGENT] }),
        expect.objectContaining({ kinds: [1851], authors: [ME], '#p': [ME] }),
      ]),
    )
    expect(legs.every((f) => JSON.stringify(f).includes(AGENT) || JSON.stringify(f).includes(`"authors":["${ME}"]`))).toBe(true)
  })

  it('a colleague’s agent adds nothing: the viewer is not in its entry', async () => {
    relay.held = [comment]
    const { result } = renderHook(() => useMembershipSync('https://relay.test', new Set<string>()))
    await waitFor(() => expect(result.current.state).toBe('known'))
    expect(result.current.files.get(ENTRY)?.member).not.toBe(true)
  })
})
