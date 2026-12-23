/**
 * Your own message in a room that is still being read (PEE-111), through the hook the composer calls, with the real
 * stores and fold over a fake relay. A long room draws its newest comments first (PEE-7), or what the device kept
 * (PEE-4), with the composer ready, while the whole conversation is read — for tens of seconds on a busy connection.
 * What is sent then is drawn then, and is still there when that read, which began before it, lands.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withAddedApps } from '@/test/addedApps'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { installWireRelay, ME, signed, type WireRelay } from '@/test/wireRelay'
import { useFileConversation } from '@/api/useFileConversation'
import { conversationsFor, resetConversationsForTests } from '@/api/conversations'
import { conversationWith, type ConversationContainer, type FileConversation } from '@/nostr/fileConversation'
import type { SignedEvent } from '@estiva-app/protocol'

vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))
vi.mock('@/auth/estivaId', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/estivaId')>()),
  validToken: () => ({ accessToken: 'wire-token', pubkey: 'c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2' }),
  storedToken: () => ({ accessToken: 'wire-token', pubkey: 'c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2' }),
}))

/**
 * What the device kept of the room; none unless a case sets it. The copy's own read is `conversationFromCopy.ts`'s: with
 * no copy it rejects before it asks anything, as elsewhere in these tests (`comments.wire.test.tsx` says why).
 */
const copy = vi.hoisted(() => ({ events: null as unknown[] | null, gate: Promise.resolve() }))
vi.mock('@/nostr/conversationFromCopy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/nostr/conversationFromCopy')>()
  return {
    conversationFromCopy: (...args: Parameters<typeof actual.conversationFromCopy>) =>
      copy.events ? actual.conversationFromCopy(...args) : Promise.reject(new Error('no copy on this device')),
  }
})
vi.mock('@/nostr/readFrom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/nostr/readFrom')>()
  const { matchesFilter } = await import('@/platform/conversationStore')
  return {
    ...actual,
    readFrom: async (...args: Parameters<typeof actual.readFrom>) => {
      if (args[0] === 'copy') await copy.gate
      return args[0] === 'copy' && copy.events
        ? { ok: true, events: (copy.events as SignedEvent[]).filter((event) => args[2].some((filter) => matchesFilter(event, filter as never))) }
        : actual.readFrom(...args)
    },
  }
})

const CATH = 'a8a7d739dda599143ec2e88a1c3b2d69808cd2a50001179c786f51d00dc3c697'
const FOLDER = '05bebd5b-1b6e-4f47-9d3e-6b7a1c2d3e4f'
const KIND = 30840
/** Each case has its own room, so a read one leaves out is never the next one's. */
let d = ''
let ADDRESS = ''
let room: ConversationContainer
let theRoom: SignedEvent
/** More than a first page, so the room draws its newest comments while the rest are read. */
let LONG: SignedEvent[] = []

const manifest = signed(
  {
    kind: 31990,
    tags: [['d', 'bare-file'], ['k', String(KIND)]],
    content: JSON.stringify({
      name: 'File',
      projections: { [KIND]: { widget: 'card', slots: { title: { tag: 'title' } } } },
      actions: [{ id: 'comment', label: 'Comment', appliesTo: String(KIND), emits: { kind: 1111, scope: 'address' }, input: { type: 'string' } }],
    }),
  },
  CATH,
)
const comment = (n: number, author = CATH) =>
  signed(
    {
      kind: 1111,
      created_at: 1_700_000_000 + n,
      content: `Message ${n}`,
      tags: [['A', ADDRESS], ['K', String(KIND)], ['P', CATH], ['a', ADDRESS], ['k', String(KIND)], ['p', CATH], ['h', FOLDER]],
    },
    author,
  )
/** The read only the whole conversation makes: more comments by id than a first page has. */
const wholeRead = (filter: Record<string, unknown>) => Array.isArray(filter.ids) && filter.ids.length > 30
/** Any read of comments by id: a short room's only one, and a long one's first page. */
const anyRead = (filter: Record<string, unknown>) => Array.isArray(filter.ids)

let relay: WireRelay
let cases = 0
beforeEach(() => {
  d = `room-${++cases}`
  ADDRESS = `${KIND}:${CATH}:${d}`
  room = { kind: 'file', address: ADDRESS, h: FOLDER }
  theRoom = signed({ kind: KIND, tags: [['d', d], ['title', 'Smoke test'], ['h', FOLDER]] }, CATH)
  LONG = Array.from({ length: 40 }, (_, i) => comment(i))
  copy.events = null
  copy.gate = Promise.resolve()
  frames = []
  resetConversationsForTests()
  relay = installWireRelay()
})
afterEach(cleanup)
afterAll(() => vi.unstubAllGlobals())

/** Every list drawn, one per render, so a message that went away for one frame is seen. */
let frames: string[][] = []
const mount = (roots: readonly SignedEvent[]) =>
  renderHook(() => {
    const conversation = useFileConversation(room, roots.map((root) => root.id))
    const { state } = conversation
    if (typeof state === 'object' && 'roots' in state) frames.push(state.roots.map((root) => root.body))
    return conversation
  })
type Mounted = ReturnType<typeof mount>
const drawnIn = (hook: Mounted): FileConversation | undefined => {
  const state = hook.result.current.state
  return typeof state === 'object' && 'roots' in state ? state : undefined
}
const words = (hook: Mounted) => drawnIn(hook)?.roots.map((root) => root.body) ?? []

/** The long room, its newest comments drawn and the whole read still out. */
async function stillLoading() {
  relay.seed(...withAddedApps([manifest]), theRoom, ...LONG)
  const land = relay.holdReads(wholeRead)
  const hook = mount(LONG)
  await waitFor(() => expect(words(hook)).toHaveLength(30))
  return { hook, land }
}
const landed = (hook: Mounted) => waitFor(() => expect(words(hook).length).toBeGreaterThanOrEqual(LONG.length))

describe('a message sent while the room is still being read (PEE-111)', () => {
  it('is drawn at once under the newest comments, and stays when the whole read lands without it', async () => {
    const { hook, land } = await stillLoading()
    await act(async () => {
      expect((await hook.result.current.actions.comment('Sent early')).ok).toBe(true)
    })
    expect(words(hook).at(-1)).toBe('Sent early')
    // Still the newest page of a room with more coming.
    expect(drawnIn(hook)?.earlier).toBeDefined()

    const drawnBefore = frames.length
    await act(async () => land())
    await landed(hook)
    expect(words(hook).filter((body) => body === 'Sent early')).toHaveLength(1)
    expect(drawnIn(hook)?.earlier).toBeUndefined()
    // In every frame since: the read never took it off the screen and put it back.
    expect(frames.slice(drawnBefore - 1).every((list) => list.includes('Sent early'))).toBe(true)
    expect(relay.sentOf(1111)).toHaveLength(1)
  })

  it('is drawn before the relay answers for it, and is held when the whole read lands first', async () => {
    const { hook, land } = await stillLoading()
    const fetchNow = globalThis.fetch
    let answer = () => {}
    const held = new Promise<void>((resolve) => (answer = resolve))
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (String(input).endsWith('/events')) await held
      return fetchNow(input, init)
    })
    let sending!: Promise<unknown>
    await act(async () => {
      sending = hook.result.current.actions.comment('On its way')
      await waitFor(() => expect(words(hook).at(-1)).toBe('On its way'))
    })
    await act(async () => land())
    await landed(hook)
    expect(words(hook).at(-1)).toBe('On its way')
    /*
      A catch-up now must not take a message the relay has not answered for as lost access (OPT-6): it would drop the
      conversation.
    */
    await act(() => hook.result.current.reload())
    expect(words(hook)).toHaveLength(LONG.length + 1)
    await act(async () => {
      answer()
      await sending
    })
    expect(words(hook).filter((body) => body === 'On its way')).toHaveLength(1)
  })

  it('refused, is taken out — also when the whole read landed in between', async () => {
    const { hook, land } = await stillLoading()
    relay.refuse({ when: (event) => event.kind === 1111 })
    await act(async () => {
      expect((await hook.result.current.actions.comment('Refused early')).ok).toBe(false)
    })
    expect(words(hook)).not.toContain('Refused early')
    await act(async () => land())
    await landed(hook)
    expect(words(hook)).toEqual(LONG.map((one) => one.content))
  })

  it('is drawn over what the device kept, and stays when the relay’s answer lands', async () => {
    const short = LONG.slice(0, 3)
    relay.seed(...withAddedApps([manifest]), theRoom, ...short)
    copy.events = [...withAddedApps([manifest]), theRoom, ...short]
    const land = relay.holdReads(anyRead)
    const hook = mount(short)
    await waitFor(() => expect(words(hook)).toHaveLength(3))
    await act(async () => {
      await hook.result.current.actions.comment('Over the copy')
    })
    expect(words(hook)).toEqual([...short.map((one) => one.content), 'Over the copy'])
    await act(async () => land())
    await waitFor(() => expect(relay.asked.some((filter) => filter.since !== undefined)).toBe(true))
    expect(words(hook)).toEqual([...short.map((one) => one.content), 'Over the copy'])
  })

  it('stays over what the device kept when the first read fails, and nothing is sent twice', async () => {
    const short = LONG.slice(0, 3)
    relay.seed(...withAddedApps([manifest]), theRoom, ...short)
    copy.events = [...withAddedApps([manifest]), theRoom, ...short]
    const land = relay.holdReads(anyRead)
    const hook = mount(short)
    await waitFor(() => expect(words(hook)).toHaveLength(3))
    const answering = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (String(input).endsWith('/query')) throw new TypeError('fetch failed')
      return answering(input, init)
    })
    await act(async () => {
      await hook.result.current.actions.comment('Read failed')
    })
    await act(async () => land())
    expect(words(hook).at(-1)).toBe('Read failed')
    expect(relay.sentOf(1111)).toHaveLength(1)
  })

  it('a message sent over the placeholder is drawn at once, more still coming, and is there with the first page', async () => {
    relay.seed(...withAddedApps([manifest]), theRoom, ...LONG)
    const landPage = relay.holdReads(anyRead)
    const hook = mount(LONG)
    await act(async () => {
      await hook.result.current.actions.comment('Before the page')
    })
    expect(words(hook)).toEqual(['Before the page'])
    expect(drawnIn(hook)?.earlier).toEqual({ messages: 0 })
    const land = relay.holdReads(wholeRead)
    await act(async () => landPage())
    await waitFor(() => expect(words(hook).length).toBeGreaterThan(29))
    expect(words(hook).at(-1)).toBe('Before the page')
    await act(async () => land())
    await landed(hook)
    expect(words(hook).at(-1)).toBe('Before the page')
  })

  it('a short room this device has no copy of: sent over its placeholder, drawn at once and once the room is read', async () => {
    const short = LONG.slice(0, 3)
    relay.seed(...withAddedApps([manifest]), theRoom, ...short)
    const land = relay.holdReads(anyRead)
    const hook = mount(short)
    await act(async () => {
      expect((await hook.result.current.actions.comment('Over the placeholder')).ok).toBe(true)
      expect((await hook.result.current.actions.comment('And another')).ok).toBe(true)
    })
    expect(words(hook)).toEqual(['Over the placeholder', 'And another'])
    await act(async () => land())
    await waitFor(() => expect(words(hook)).toHaveLength(5))
    expect(words(hook)).toEqual([...short.map((one) => one.content), 'Over the placeholder', 'And another'])
    expect(drawnIn(hook)?.earlier).toBeUndefined()
  })

  it('refused over the placeholder, is taken out and the placeholder is back', async () => {
    const short = LONG.slice(0, 3)
    relay.seed(...withAddedApps([manifest]), theRoom, ...short)
    const land = relay.holdReads(anyRead)
    relay.refuse({ when: (event) => event.kind === 1111 })
    const hook = mount(short)
    await act(async () => {
      expect((await hook.result.current.actions.comment('Refused early')).ok).toBe(false)
    })
    expect(frames).toContainEqual(['Refused early'])
    expect(hook.result.current.state).toBe('loading')
    await act(async () => land())
    await waitFor(() => expect(words(hook)).toHaveLength(3))
    expect(words(hook)).not.toContain('Refused early')
  })

  it('your own edit of a message drawn meanwhile shows its new words, and the whole read does not bring the old back', async () => {
    const mine = comment(41, ME)
    const roots = [...LONG, mine]
    relay.seed(...withAddedApps([manifest]), theRoom, ...roots)
    const land = relay.holdReads(wholeRead)
    const hook = mount(roots)
    await waitFor(() => expect(words(hook)).toContain('Message 41'))
    await act(async () => {
      expect((await hook.result.current.actions.edit(mine.id, 'Corrected', [])).ok).toBe(true)
    })
    const corrected = () => expect(drawnIn(hook)?.decorations.byId[mine.id]?.edit?.body).toBe('Corrected')
    corrected()
    await act(async () => land())
    await landed(hook)
    corrected()
    expect(relay.sentOf(40003)).toHaveLength(1)
  })

  it('a reply and a reaction on a message drawn meanwhile are drawn too, and stay', async () => {
    const { hook, land } = await stillLoading()
    const last = drawnIn(hook)!.roots.at(-1)!
    await act(async () => {
      expect((await hook.result.current.actions.reply({ id: last.id, author: last.author, kind: 1111 } as never, 'A reply')).ok).toBe(true)
      expect((await hook.result.current.actions.react(last.id, '👍')).ok).toBe(true)
    })
    const both = () => {
      const now = drawnIn(hook)!
      expect(now.replies[last.id]?.map((reply) => reply.body)).toEqual(['A reply'])
      expect(now.decorations.byId[last.id]?.reactions).toHaveLength(1)
    }
    both()
    await act(async () => land())
    await landed(hook)
    both()
  })

  it('your own delete of a message drawn meanwhile takes it out, and the whole read does not bring it back', async () => {
    const mine = comment(41, ME)
    relay.seed(mine)
    const roots = [...LONG, mine]
    relay.seed(...withAddedApps([manifest]), theRoom, ...LONG)
    const land = relay.holdReads(wholeRead)
    const hook = mount(roots)
    await waitFor(() => expect(words(hook)).toContain('Message 41'))
    await act(async () => {
      expect((await hook.result.current.actions.remove(mine.id)).ok).toBe(true)
    })
    expect(words(hook)).not.toContain('Message 41')
    await act(async () => land())
    await landed(hook)
    expect(words(hook)).not.toContain('Message 41')
  })

  it('what the device kept is not drawn once the relay said the room is not yours, nor when it is opened again', async () => {
    const short = LONG.slice(0, 3)
    relay.seed(...withAddedApps([manifest]), theRoom, ...short)
    copy.events = [...withAddedApps([manifest]), theRoom, ...short]
    let answerCopy = () => {}
    copy.gate = new Promise((resolve) => (answerCopy = resolve))
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'relay_membership_required' }), { status: 403 }))
    const hook = mount(short)
    await waitFor(() => expect(hook.result.current.state).toEqual({ failed: 'not_a_member' }))
    await act(async () => answerCopy())
    hook.unmount()

    copy.events = null
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    const again = mount(short)
    await act(async () => {})
    expect(again.result.current.state).toBe('loading')
    expect(frames).toEqual([])
  })

  it('a read that lands after somebody else signed in leaves what is theirs alone', async () => {
    const { hook, land } = await stillLoading()
    await act(async () => {
      await hook.result.current.actions.comment('Sent early')
    })
    hook.unmount()
    const theirs = conversationsFor('https://relay.test', CATH)
    const kept = { roots: [], replies: {}, decorations: { byId: {}, reactionTargetsOmitted: 0 }, threads: {} } as unknown as FileConversation
    theirs.replace('file theirs', kept, [], Date.now())
    await act(async () => land())
    await waitFor(() => expect(relay.asked.filter(wholeRead).length).toBeGreaterThan(0))
    await act(async () => {})
    expect(conversationsFor('https://relay.test', CATH)).toBe(theirs)
    expect(theirs.keys()).toEqual(['file theirs'])
    expect(theirs.value('file theirs')).toBe(kept)
  })

  it('what is drawn is what a cold read of the same events draws', async () => {
    const { hook, land } = await stillLoading()
    await act(async () => {
      await hook.result.current.actions.comment('Sent early')
    })
    await act(async () => land())
    await landed(hook)
    const { matchesFilter } = await import('@/platform/conversationStore')
    const all = [manifest, theRoom, ...LONG, ...relay.sentOf(1111)]
    const cold = await conversationWith(room, [...LONG.map((one) => one.id), relay.sentOf(1111)[0].id], async (filters) =>
      all.filter((event) => filters.some((filter) => matchesFilter(event, filter as never))),
    )
    expect(drawnIn(hook)?.roots.map((root) => [root.id, root.body])).toEqual(cold.roots.map((root) => [root.id, root.body]))
  })
})
