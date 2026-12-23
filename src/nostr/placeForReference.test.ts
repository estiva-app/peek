/**
 * PRO-11's last clause: the `web` template must name a URL that opens the object.
 *
 * NIP-89 lets an app say "open one of my objects here". Peek published that
 * claim before it had any routing, so a consumer resolved a Topic, offered
 * "open in Peek", and landed the person on their desk — the failure RFC 0.4
 * §13.6 names: renders fine, quietly does less.
 */
import { describe, expect, it, vi } from 'vitest'

// Anything not answered by a test is an empty read — a channel with no `39000`, say.
const { queryRelay } = vi.hoisted(() => ({ queryRelay: vi.fn(async (..._args: unknown[]) => ({ ok: true, events: [] as unknown[] })) }))
vi.mock('./bridge', () => ({ queryRelay, publishSigned: vi.fn(), signViaEstivaId: vi.fn() }))

import { addrToNaddr, encodeNevent } from '@estiva-app/protocol'
import { placeForReferenceAsViewer } from './foreign'

const AUTHOR = 'b38fd2687b17bbde2e8079577cba601936acfe1b731d2d2ba7cdef29a063db46'
const FOLDER = '925897ad-796e-4bc6-999c-ca19df26c4aa'
const MESSAGE_ID = 'c'.repeat(64)
const token = { accessToken: 't', pubkey: AUTHOR } as never
/** Every file kind but a project's: the kinds one file's forms can be (SPEC §6.15). */
const FORM_KINDS = [30840, 30842, 30851, 30852]
const resolve = (reference: string) => placeForReferenceAsViewer(reference, 'https://relay.test', token)

describe('a Topic answers from the pointer, with no read at all', () => {
  it('reads the channel uuid out of the naddr', async () => {
    /*
      A Topic's `d` *is* the channel uuid — measured across all 50 production
      channels (RFC 0.4 §5.2). So the answer is already in the reference and
      fetching would be asking a question we hold the answer to.
    */
    queryRelay.mockClear()
    expect(await resolve(`nostr:${addrToNaddr(`39000:${AUTHOR}:${FOLDER}`, [])}`)).toEqual({ folder: FOLDER })
    expect(queryRelay).not.toHaveBeenCalled()
  })

  it('takes a bare address too, as every other reference path does', async () => {
    expect(await resolve(`39000:${AUTHOR}:${FOLDER}`)).toEqual({ folder: FOLDER })
  })

  it('refuses another app’s object that is not a file rather than redirecting somewhere arbitrary', async () => {
    // A long-form article's naddr is a perfectly good reference that Peek has
    // nowhere to open. Saying so beats landing the person on a desk.
    queryRelay.mockClear()
    expect(await resolve(`30023:${AUTHOR}:${FOLDER}`)).toBeNull()
    expect(queryRelay).not.toHaveBeenCalled()
  })
})

describe('a Message has no address, so its Folder has to be fetched', () => {
  it('reads the h tag off the event', async () => {
    // A kind:9 carries no `d` at all, so nothing but its event id names it.
    queryRelay.mockResolvedValueOnce({
      ok: true,
      events: [{ id: MESSAGE_ID, kind: 9, pubkey: AUTHOR, tags: [['h', FOLDER]], content: '', created_at: 1, sig: '' }],
    })
    // The message comes back with its Folder: the topic view lands on it
    // rather than merely opening the topic around it (RIC-16).
    expect(await resolve(`nostr:${encodeNevent({ id: MESSAGE_ID, relays: [] })}`)).toEqual({ folder: FOLDER, message: MESSAGE_ID })
  })

  it('accepts a bare event id, which is what a pasted `e` tag gives you', async () => {
    queryRelay.mockResolvedValueOnce({
      ok: true,
      events: [{ id: MESSAGE_ID, kind: 9, pubkey: AUTHOR, tags: [['h', FOLDER]], content: '', created_at: 1, sig: '' }],
    })
    expect(await resolve(MESSAGE_ID)).toEqual({ folder: FOLDER, message: MESSAGE_ID })
  })

  /*
    PEE-36: a DM's channel is not a Folder. Landing by `h` opened an empty page
    called "DM" that offered to delete the conversation.
  */
  it('opens a message in the viewer’s DM as that DM, with its thread', async () => {
    const PARTNER = 'd'.repeat(64)
    const ROOT = 'e'.repeat(64)
    queryRelay
      .mockResolvedValueOnce({
        ok: true,
        events: [{ id: MESSAGE_ID, kind: 9, pubkey: PARTNER, tags: [['h', FOLDER], ['e', ROOT, '', 'root']], content: '', created_at: 1, sig: '' }],
      })
      .mockResolvedValueOnce({
        ok: true,
        events: [{ id: 'f'.repeat(64), kind: 39000, pubkey: AUTHOR, tags: [['d', FOLDER], ['t', 'dm'], ['p', AUTHOR], ['p', PARTNER]], content: '', created_at: 1, sig: '' }],
      })
    expect(await resolve(MESSAGE_ID)).toEqual({ folder: FOLDER, dm: PARTNER, message: MESSAGE_ID, thread: ROOT })
  })

  it('refuses a message in a group DM rather than calling its channel a Folder', async () => {
    queryRelay
      .mockResolvedValueOnce({
        ok: true,
        events: [{ id: MESSAGE_ID, kind: 9, pubkey: AUTHOR, tags: [['h', FOLDER]], content: '', created_at: 1, sig: '' }],
      })
      .mockResolvedValueOnce({
        ok: true,
        events: [{ id: 'f'.repeat(64), kind: 39000, pubkey: AUTHOR, tags: [['d', FOLDER], ['t', 'dm'], ['p', AUTHOR], ['p', 'd'.repeat(64)], ['p', 'a'.repeat(64)]], content: '', created_at: 1, sig: '' }],
      })
    expect(await resolve(MESSAGE_ID)).toBeNull()
  })

  it('returns null for an event that is not readable from here', async () => {
    queryRelay.mockResolvedValueOnce({ ok: true, events: [] })
    expect(await resolve(`nostr:${encodeNevent({ id: MESSAGE_ID, relays: [] })}`)).toBeNull()
  })

  it('returns null for an event carrying no Folder', async () => {
    queryRelay.mockResolvedValueOnce({
      ok: true,
      events: [{ id: MESSAGE_ID, kind: 9, pubkey: AUTHOR, tags: [], content: '', created_at: 1, sig: '' }],
    })
    expect(await resolve(`nostr:${encodeNevent({ id: MESSAGE_ID, relays: [] })}`)).toBeNull()
  })
})

describe('a bare file opens beside the Folder it lives in', () => {
  /*
    FOL-17. A topic started since #194 is a `kind:30840` in the team's channel,
    and interop hands a consumer Peek's `/o/<naddr>` for it because Peek's
    manifest says it renders every file's conversation. The place is the
    Folder from the file's `h`, with the file named so `FoldersPage` opens it —
    a file is not a container and has no page of its own.
  */
  const FILE_D = '0f7d2c1e-2b0a-4a25-9a2a-1a2b3c4d5e6f'
  const ADDRESS = `30840:${AUTHOR}:${FILE_D}`
  const bareFile = (tags: string[][]) => ({
    id: 'd'.repeat(64), kind: 30840, pubkey: AUTHOR, tags, content: '', created_at: 1, sig: '',
  })

  it('fetches the file by address and reads its h', async () => {
    queryRelay.mockClear()
    queryRelay.mockResolvedValueOnce({
      ok: true,
      events: [bareFile([['d', FILE_D], ['title', 'FOL-15 test topic 2'], ['h', FOLDER], ['a', `30850:${AUTHOR}:folders`]])],
    })
    expect(await resolve(`nostr:${addrToNaddr(ADDRESS, [])}`)).toEqual({ folder: FOLDER, file: ADDRESS })
    // One read, by the file's id across the kinds a form can be (§6.15) — not a `#k` sweep.
    expect(queryRelay).toHaveBeenCalledTimes(1)
    expect(queryRelay.mock.calls[0][1]).toEqual([{ fields: 'newest', kinds: FORM_KINDS, '#d': [FILE_D] }])
  })

  it('takes the bare address, and names the file by its address rather than its naddr', async () => {
    queryRelay.mockResolvedValueOnce({ ok: true, events: [bareFile([['d', FILE_D], ['title', 't'], ['h', FOLDER]])] })
    expect(await resolve(ADDRESS)).toEqual({ folder: FOLDER, file: ADDRESS })
  })

  it('is unopenable when the file cannot be read from here', async () => {
    // A member of a Folder the viewer is not in: the relay answers nothing,
    // and nothing is where to send them.
    queryRelay.mockResolvedValueOnce({ ok: true, events: [] })
    expect(await resolve(ADDRESS)).toBeNull()
  })

  it('is unopenable when the file names no Folder', async () => {
    queryRelay.mockResolvedValueOnce({ ok: true, events: [bareFile([['d', FILE_D], ['title', 't']])] })
    expect(await resolve(ADDRESS)).toBeNull()
  })

  /*
    LIN-3: a page, a project and an issue open in Peek too, and their link is
    `/o/<naddr>` before the manifests are read. Before, Peek said it could not
    open a link it had written itself.
  */
  /*
    THEJ-1 (Miky, 30 November): every app shows a highlight, as it shows a conversation, so a Journal entry's link
    opens here — the Desk's Open on a mention under one goes through this. A type no app here opens has its plain page
    (fb6e45f8); a file that names no type, or two, is malformed and has none.
  */
  it('a Journal entry opens in Peek, and so does a type no app here opens; a file naming no one type does not', async () => {
    const address = `30852:${AUTHOR}:${FILE_D}`
    const named = (k: string) => ({ ...bareFile([['d', FILE_D], ['k', k], ['h', FOLDER]]), kind: 30852 })
    queryRelay.mockResolvedValueOnce({ ok: true, events: [named('osnova.highlight')] })
    expect(await resolve(`nostr:${addrToNaddr(address, [])}`)).toEqual({ folder: FOLDER, file: address })
    queryRelay.mockResolvedValueOnce({ ok: true, events: [named('acme.invoice')] })
    expect(await resolve(`nostr:${addrToNaddr(address, [])}`)).toEqual({ folder: FOLDER, file: address })
    for (const types of [[], [['k', 'acme.invoice'], ['k', 'acme.receipt']]]) {
      const malformed = { ...bareFile([['d', FILE_D], ...types, ['h', FOLDER]]), kind: 30852 }
      queryRelay.mockResolvedValueOnce({ ok: true, events: [malformed] })
      expect(await resolve(`nostr:${addrToNaddr(address, [])}`), `${types.length} type names`).toBeNull()
    }
  })

  // 6d75ae75 (Miky, 16 December): an Artifact opens as a Leaf page does, Peek's page with Open in Leaf, never "cannot open".
  it('an Artifact opens in Peek, beside its team, as a Leaf page does', async () => {
    const address = `30852:${AUTHOR}:${FILE_D}`
    queryRelay.mockResolvedValueOnce({ ok: true, events: [{ ...bareFile([['d', FILE_D], ['k', 'osnova.artifact'], ['h', FOLDER]]), kind: 30852 }] })
    expect(await resolve(`nostr:${addrToNaddr(address, [])}`)).toEqual({ folder: FOLDER, file: address })
  })

  it.each([30842, 30850, 30851])('a file of kind %i opens too', async (kind) => {
    const address = `${kind}:${AUTHOR}:${FILE_D}`
    queryRelay.mockResolvedValueOnce({ ok: true, events: [{ ...bareFile([['d', FILE_D], ['h', FOLDER]]), kind }] })
    expect(await resolve(`nostr:${addrToNaddr(address, [])}`)).toEqual({ folder: FOLDER, file: address })
  })

  /*
    ATO-4: a To-do's link, in a message from before it became an issue, opens the issue (§6.15: an address of any
    form names the file, and it opens as what it is now). Turned back, the same link opens the To-do again.
  */
  describe('a link to a file that changed type opens what it is now', () => {
    const TODO = `30852:${AUTHOR}:${FILE_D}`
    const ISSUE = `30851:${AUTHOR}:${FILE_D}`
    const todo = { ...bareFile([['d', FILE_D], ['k', 'osnova.highlight'], ['h', FOLDER], ['set', 'word', 'todo']]), id: '1'.repeat(64), kind: 30852 }
    const issue = { ...bareFile([['d', FILE_D], ['h', FOLDER]]), id: '2'.repeat(64), kind: 30851, created_at: 2 }
    const change = (id: string, from: string, to: string, prev: string, at: number) => ({
      id, kind: 1851, pubkey: AUTHOR, content: '', created_at: at, sig: '',
      tags: [['a', from], ['O', FILE_D], ['set', 'form', to, prev], ['h', FOLDER], ['ts', String(at * 1000)]],
    })
    const convert = change('3'.repeat(64), TODO, ISSUE, todo.id, 3)

    it('the To-do\u2019s link opens the issue it became', async () => {
      queryRelay.mockResolvedValueOnce({ ok: true, events: [todo, issue, convert] })
      expect(await resolve(`nostr:${addrToNaddr(TODO, [])}`)).toEqual({ folder: FOLDER, file: ISSUE })
    })

    it('turned back, the issue\u2019s link opens the To-do', async () => {
      queryRelay.mockResolvedValueOnce({ ok: true, events: [todo, issue, convert, change('4'.repeat(64), ISSUE, TODO, convert.id, 4)] })
      expect(await resolve(`nostr:${addrToNaddr(ISSUE, [])}`)).toEqual({ folder: FOLDER, file: TODO })
    })
  })
})

describe('a comment on a file opens the file, with its thread (FOL-36)', () => {
  /*
    A `kind:1111`'s `h` is the team's channel — the Folder the file sits in —
    so landing by `h` put a link to a file comment on the team's general chat,
    where the comment is not. The file is the NIP-22 scope tag and the thread
    is `rootOf`, and both go back with the message.
  */
  const FILE = `30840:${AUTHOR}:0f7d2c1e-2b0a-4a25-9a2a-1a2b3c4d5e6f`
  const ROOT_ID = 'a'.repeat(64)
  const commentEvent = (id: string, tags: string[][]) => ({ id, kind: 1111, pubkey: AUTHOR, tags, content: 'hi', created_at: 1, sig: '' })

  it('a root comment: the file off `A`, the thread is itself', async () => {
    queryRelay.mockResolvedValueOnce({
      ok: true,
      events: [commentEvent(ROOT_ID, [['A', FILE], ['K', '30840'], ['a', FILE], ['k', '30840'], ['h', FOLDER]])],
    })
    expect(await resolve(ROOT_ID)).toEqual({ folder: FOLDER, file: FILE, message: ROOT_ID, thread: ROOT_ID })
  })

  it('a reply: the file off `A` (a reply carries no `a`), the thread off `e`', async () => {
    // What `replyToCommentAsViewer` writes: the uppercase trio unchanged, the lowercase one at the parent.
    queryRelay.mockResolvedValueOnce({
      ok: true,
      events: [commentEvent(MESSAGE_ID, [['A', FILE], ['K', '30840'], ['e', ROOT_ID], ['k', '1111'], ['h', FOLDER]])],
    })
    expect(await resolve(MESSAGE_ID)).toEqual({ folder: FOLDER, file: FILE, message: MESSAGE_ID, thread: ROOT_ID })
  })

  it('a root written before the uppercase trio, with `a` alone, still names its file', async () => {
    queryRelay.mockResolvedValueOnce({ ok: true, events: [commentEvent(ROOT_ID, [['a', FILE], ['h', FOLDER]])] })
    expect(await resolve(ROOT_ID)).toEqual({ folder: FOLDER, file: FILE, message: ROOT_ID, thread: ROOT_ID })
  })

  it('a comment scoped to an event rather than a file is a message in its Folder, as before', async () => {
    queryRelay.mockResolvedValueOnce({ ok: true, events: [commentEvent(MESSAGE_ID, [['E', ROOT_ID], ['e', ROOT_ID], ['h', FOLDER]])] })
    expect(await resolve(MESSAGE_ID)).toEqual({ folder: FOLDER, message: MESSAGE_ID })
  })
})

describe('nonsense is nonsense', () => {
  it('returns null rather than throwing into the route', async () => {
    expect(await resolve('nostr:not-a-reference')).toBeNull()
    expect(await resolve('')).toBeNull()
  })
})
