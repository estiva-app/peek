/**
 * An open tab follows the workspace's apps (ANE-4): what an app's changed manifest draws differently is drawn anew, with
 * no reload, and a read that fails never takes a card off the screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { SignedEvent } from '@estiva-app/protocol'
import type { ForeignObject } from '@estiva-app/interop'

vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))
vi.mock('@/auth/estivaId', () => ({ validToken: () => ({ accessToken: 't', pubkey: 'v'.repeat(64) }), storedToken: () => ({ accessToken: 't', pubkey: 'v'.repeat(64) }) }))
vi.mock('@/nostr/useLiveFile', () => ({ joinFolderWatch: () => () => {} }))

const APP = 'a'.repeat(64)
const CARD = `30852:${'b'.repeat(64)}:card`
const LISTED = `30852:${'b'.repeat(64)}:listed`

const relay = vi.hoisted(() => ({
  stage: 'Lead',
  added: true,
  refuse: false,
  resolves: 0,
  hold: null as null | Promise<void>,
  push: [] as ((event: unknown) => void)[],
}))
const manifest = () =>
  ({
    id: `manifest-${relay.stage}`, sig: 's', pubkey: APP, kind: 31990, created_at: 1,
    tags: [['d', 'acme'], ['k', '30852'], ['web', 'https://acme.test/o/<bech32>', 'naddr'], ['urls', 'https://acme.test/customer/<slug>-<d>', '30852']],
    content: JSON.stringify({ name: 'Acme' }),
  }) as unknown as SignedEvent
const list = () => ({ id: `list-${relay.added}`, sig: 's', pubkey: 'r'.repeat(64), kind: 13534, created_at: 1, content: '', tags: relay.added ? [['member', APP, 'app']] : [] }) as unknown as SignedEvent

vi.mock('@/nostr/liveTopics', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/nostr/liveTopics')),
  getLiveClient: () => ({
    state: () => 'live',
    relay: {
      subscribe: (_filters: unknown, onEvent: (event: unknown) => void, options: { onEose: () => void }) => {
        relay.push.push(onEvent)
        options.onEose()
        return { close: () => { relay.push = relay.push.filter((each) => each !== onEvent) } }
      },
    },
  }),
}))
vi.mock('@/nostr/bridge', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/nostr/bridge')),
  queryRelay: async (_url: string, filters: { kinds?: number[] }[]) => {
    const kinds = new Set(filters.flatMap((filter) => filter.kinds ?? []))
    return { ok: true, events: [...(kinds.has(31990) ? [manifest()] : []), ...(kinds.has(13534) ? [list()] : [])] }
  },
}))
const objectFor = (reference: string) =>
  ({ ref: reference, address: reference, kind: 30852, slots: { title: { value: relay.added ? relay.stage : 'plain' } }, comments: [], actions: [], meta: [] }) as unknown as ForeignObject
const answer = async (references: readonly string[]) => {
  relay.resolves += references.length
  const objects = Object.fromEntries(references.map((reference) => [reference, objectFor(reference)]))
  if (relay.hold) await relay.hold
  if (relay.refuse) throw new Error('busy')
  return objects
}
vi.mock('@/nostr/foreign', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/nostr/foreign')),
  resolveObjectAsViewer: async (reference: string) => (await answer([reference]))[reference],
  resolveObjectsAsViewer: (references: string[]) => answer(references),
  resolveRootsAsViewer: (references: string[]) => answer(references),
}))

import { clearListingCaches } from '@/platform/listingCache'
import { currentRouteWords, forgetRouteWords } from '@/lib/objectUrl'
import { forgetUrlShapes } from '@/nostr/foreign'
import { useFollowedApps, useHeldObject, useResolvedReferences, useRouteWords } from './foreign'

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const said = (object: ForeignObject | null | undefined | 'loading') => (object && object !== 'loading' ? object.slots.title?.value : object)
const publish = (event: SignedEvent) => act(async () => { for (const each of relay.push) each(event) })
/** Every tab reads within 2.5 s of hearing a change. */
const HEARD_MS = 3_000

const NO_REFERENCES: string[] = []
const LISTING = [LISTED]
function open({ listing = false } = {}) {
  return renderHook(() => {
    useRouteWords()
    useFollowedApps()
    return { card: said(useHeldObject(CARD).object), row: said(useResolvedReferences(listing ? LISTING : NO_REFERENCES, { roots: true })[LISTED]) }
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(relay, { stage: 'Lead', added: true, refuse: false, resolves: 0, hold: null, push: [] })
  forgetUrlShapes()
  forgetRouteWords()
  clearListingCaches()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('an app the workspace added', () => {
  it('publishes its manifest again: the card and the list on screen say so with no reload', async () => {
    const { result } = open({ listing: true })
    await settle(100)
    expect(result.current).toEqual({ card: 'Lead', row: 'Lead' })
    relay.stage = 'Prospect'
    await publish(manifest())
    await settle(HEARD_MS)
    expect(result.current).toEqual({ card: 'Prospect', row: 'Prospect' })
  })

  it('is removed: its card goes plain and its links lose its word', async () => {
    const { result } = open()
    await settle(100)
    expect(currentRouteWords().byWord.customer).toBeDefined()
    relay.added = false
    await publish(list())
    await settle(HEARD_MS)
    expect(result.current.card).toBe('plain')
    expect(currentRouteWords().byWord.customer).toBeUndefined()
  })

  it('is gone soon after the open when it was taken back while the tab was closed, which the first read cannot see', async () => {
    const { result } = open()
    await settle(100)
    // Nothing is heard: the change is older than what the tab listens for.
    relay.added = false
    await settle(60_000)
    expect(result.current.card).toBe('plain')
    expect(currentRouteWords().byWord.customer).toBeUndefined()
  })

  it('changes nothing: what is on screen is not read again', async () => {
    open({ listing: true })
    await settle(100)
    const before = relay.resolves
    await publish(manifest())
    await publish(list())
    await settle(10 * 60_000)
    expect(relay.resolves).toBe(before)
  })
})

describe('a card read again because its app changed', () => {
  it('stays drawn while the relay refuses it, and changes once it answers', async () => {
    const { result } = open({ listing: true })
    await settle(100)
    relay.stage = 'Prospect'
    relay.refuse = true
    await publish(manifest())
    await settle(HEARD_MS)
    expect(result.current).toEqual({ card: 'Lead', row: 'Lead' })
    relay.refuse = false
    await settle(60_000)
    expect(result.current).toEqual({ card: 'Prospect', row: 'Prospect' })
  })

  it('is asked once more when a read from before the change is still out', async () => {
    let release = () => {}
    relay.hold = new Promise((resolve) => { release = resolve })
    const { result } = open({ listing: true })
    await settle(100)
    relay.stage = 'Prospect'
    await publish(manifest())
    await settle(HEARD_MS)
    relay.hold = null
    release()
    await settle(100)
    expect(result.current).toEqual({ card: 'Prospect', row: 'Prospect' })
  })

  it('is read again when it is next drawn, if it was off the screen', async () => {
    const app = renderHook(() => { useRouteWords(); useFollowedApps() })
    const first = renderHook(() => said(useHeldObject(CARD).object))
    await settle(100)
    first.unmount()
    relay.stage = 'Prospect'
    await publish(manifest())
    await settle(HEARD_MS)
    const again = renderHook(() => said(useHeldObject(CARD).object))
    await settle(100)
    expect(again.result.current).toBe('Prospect')
    app.unmount()
  })
})
