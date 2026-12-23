import { describe, it, expect, vi } from 'vitest'
import { addrToNaddr, encodeNpub, type SignedEvent } from '@estiva-app/protocol'
import { THREAD_RULE_FROM } from '@estiva-app/conversation'
import {
  CHANNEL_STREAM_LIMIT,
  channelStreamFilters,
  isUrgentContent,
  isUrgentFor,
  readChannelStreams,
  streamMessagesByFolder,
} from './channelStreams'

const FOLDER_A = '11111111-1111-4111-8111-111111111111'
const FOLDER_B = '22222222-2222-4222-8222-222222222222'
const PK = 'a'.repeat(64)
const ISSUE = `30851:${PK}:one`
const PROJECT = `30850:${PK}:two`
const ADA = 'b'.repeat(64)
const BEA = 'c'.repeat(64)

const event = (id: string, tags: string[][], over: Partial<SignedEvent> = {}): SignedEvent => ({
  id: id.padEnd(64, '0'),
  kind: 1111,
  pubkey: PK,
  created_at: 1_000,
  tags,
  content: '',
  sig: '',
  ...over,
})

describe('channelStreamFilters — one filter per Folder, both message kinds', () => {
  it('asks for kind:9 and kind:1111 in each Folder since the horizon', () => {
    expect(channelStreamFilters([FOLDER_A, FOLDER_B], 500)).toEqual([
      { kinds: [9, 1111], '#h': [FOLDER_A], since: 500, limit: CHANNEL_STREAM_LIMIT },
      { kinds: [9, 1111], '#h': [FOLDER_B], since: 500, limit: CHANNEL_STREAM_LIMIT },
    ])
  })
})

describe('streamMessagesByFolder — which Folder, which streams, which thread', () => {
  it('groups by `h` and reads every `a` as a stream the message is in', () => {
    const grouped = streamMessagesByFolder(
      [
        event('1', [['h', FOLDER_A], ['a', ISSUE]]),
        event('2', [['h', FOLDER_B]], { kind: 9 }),
        event('3', [['h', FOLDER_A], ['a', ISSUE], ['a', PROJECT]]),
      ],
      [FOLDER_A, FOLDER_B],
    )
    expect(grouped[FOLDER_A].map((m) => m.about)).toEqual([[ISSUE], [ISSUE, PROJECT]])
    expect(grouped[FOLDER_B].map((m) => m.about)).toEqual([[]])
  })

  it('keeps a chat message whose text links the file in the general stream: a mention, not talk about it (§6.4, KIN-9)', () => {
    const naddr = 'naddr1qqjrgvfn8qengcee95mrwdtx956xvdfs95ukzv3c94snyvrzv33x2dt9vv6kxq3q7w3clfjxm675zc'
    const DOCUMENT = `30842:${'f3a38fa646debd4162125e0aed87b6d2393fb1ed9702b6875dcbc0c6529d64d1'}:4138f8c9-6c57-4f5d-8a28-a20bdd2e5e65`
    // The body's link must decode to the tagged address for it to be a mention; built from the address so it does.
    const linked = `nostr:${addrToNaddr(DOCUMENT)}`
    const grouped = streamMessagesByFolder(
      [
        event('1', [['h', FOLDER_A], ['a', DOCUMENT]], { kind: 9, content: linked }),
        // Only the tag, with nothing in the text: talk about the file, as before.
        event('2', [['h', FOLDER_A], ['a', DOCUMENT]], { kind: 9, content: 'Looks right to me.' }),
        // A link to another file does not make the tagged one a mention.
        event('3', [['h', FOLDER_A], ['a', ISSUE]], { kind: 9, content: `nostr:${naddr}` }),
        // A comment (kind:1111) that links its own file is still talk about it: the rule is a chat message's alone.
        event('4', [['h', FOLDER_A], ['A', DOCUMENT], ['a', DOCUMENT]], { content: linked }),
      ],
      [FOLDER_A],
    )
    expect(grouped[FOLDER_A].map((m) => m.about)).toEqual([[], [DOCUMENT], [ISSUE], [DOCUMENT]])
  })

  it("puts a NIP-22 reply in its file's stream by its `A` (CON-34)", () => {
    // The shape Peek writes: the file only in `A`, the parent comment in `e`.
    const replyTags = [['A', ISSUE], ['K', '30851'], ['e', '1'.padEnd(64, '0')], ['k', '1111'], ['h', FOLDER_A]]
    const after = event('2', replyTags, { created_at: THREAD_RULE_FROM })
    // One from before the cut-over stays where it always was: no list ever showed it.
    const before = event('3', replyTags, { created_at: THREAD_RULE_FROM - 1 })
    // An `a` on a reply is a mention (§6.4): the thread stays the file's alone (§11.1).
    const naming = event('4', [...replyTags, ['a', PROJECT]], { created_at: THREAD_RULE_FROM })
    const grouped = streamMessagesByFolder([event('1', [['h', FOLDER_A], ['A', ISSUE], ['a', ISSUE]]), after, before, naming], [FOLDER_A])
    expect(grouped[FOLDER_A].map((m) => m.about)).toEqual([[ISSUE], [ISSUE], [], [ISSUE]])
  })

  it('keeps a quiet Folder as [] and an unasked Folder absent', () => {
    const grouped = streamMessagesByFolder([event('1', [['h', FOLDER_B]])], [FOLDER_A])
    expect(grouped[FOLDER_A]).toEqual([])
    expect(FOLDER_B in grouped).toBe(false)
  })

  it('reads the thread from E, else the first e, else the message is a root', () => {
    const grouped = streamMessagesByFolder(
      [
        event('1', [['h', FOLDER_A]]),
        event('2', [['h', FOLDER_A], ['e', 'a'.repeat(64), '', 'reply']]),
        event('3', [['h', FOLDER_A], ['e', 'a'.repeat(64), '', 'root'], ['e', 'b'.repeat(64), '', 'reply']]),
        event('4', [['h', FOLDER_A], ['E', 'c'.repeat(64)], ['e', 'a'.repeat(64)]]),
      ],
      [FOLDER_A],
    )
    expect(grouped[FOLDER_A].map((m) => m.root)).toEqual([
      '1'.padEnd(64, '0'),
      'a'.repeat(64),
      'a'.repeat(64),
      'c'.repeat(64),
    ])
  })

  it.each(['zzz', 'constructor', '__proto__'])('a chat message answering %s is a root, as it is drawn, so reading the chat clears its dot (SAPOCW-5)', (parent) => {
    const odd = event('1', [['h', FOLDER_A], ['e', parent, '', 'reply']], { kind: 9 })
    expect(streamMessagesByFolder([odd], [FOLDER_A])[FOLDER_A][0].root).toBe(odd.id)
  })

  it('a reply beside an e that names no event is in the thread it names (SAPOCW-5)', () => {
    const mixed = event('1', [['h', FOLDER_A], ['e', 'zzz'], ['e', 'A'.repeat(64), '', 'root']], { kind: 9 })
    expect(streamMessagesByFolder([mixed], [FOLDER_A])[FOLDER_A][0].root).toBe('a'.repeat(64))
  })

  it('drops a duplicate the relay answered twice', () => {
    const twice = event('1', [['h', FOLDER_A]])
    expect(streamMessagesByFolder([twice, twice], [FOLDER_A])[FOLDER_A]).toHaveLength(1)
  })

  it('reads the urgent marker off the content (SHR-5)', () => {
    const events = [
      event('1', [['h', FOLDER_A]], { content: 'need a hand here' }),
      event('2', [['h', FOLDER_A]], { content: '!@Ada the build is down' }),
      // `!` is only the urgent form immediately before an `@` — the grammar
      // `textParsing.ts` documents, and the reason this is not `startsWith`.
      event('3', [['h', FOLDER_A]], { content: 'wow! @Ada look at this' }),
    ]
    expect(streamMessagesByFolder(events, [FOLDER_A])[FOLDER_A].map((m) => m.urgent)).toEqual([
      false,
      true,
      false,
    ])
  })

  it('reads the urgent tag for the viewer it is given (CON-17)', () => {
    const events = [event('1', [['h', FOLDER_A], ['p', ADA], ['urgent', ADA]], { content: `now nostr:${encodeNpub(ADA)}` })]
    expect(streamMessagesByFolder(events, [FOLDER_A], ADA)[FOLDER_A][0].urgent).toBe(true)
    expect(streamMessagesByFolder(events, [FOLDER_A], BEA)[FOLDER_A][0].urgent).toBe(false)
    expect(streamMessagesByFolder(events, [FOLDER_A])[FOLDER_A][0].urgent).toBe(false)
  })
})

describe('isUrgentFor — SPEC §13.1’s urgent tag (CON-17)', () => {
  const named = `the build is down nostr:${encodeNpub(ADA)}`
  it('is urgent for the person the tag names when the body names them', () => {
    expect(isUrgentFor({ content: named, tags: [['p', ADA], ['urgent', ADA]] }, ADA)).toBe(true)
  })
  it('is not urgent for anybody else the message names', () => {
    const both = `${named} cc nostr:${encodeNpub(BEA)}`
    expect(isUrgentFor({ content: both, tags: [['p', ADA], ['p', BEA], ['urgent', ADA]] }, BEA)).toBe(false)
  })
  it('a tag whose person the body does not name pages nobody', () => {
    expect(isUrgentFor({ content: 'the build is down', tags: [['p', ADA], ['urgent', ADA]] }, ADA)).toBe(false)
  })
  it('a plain mention is not urgent, and no viewer reads only the old text', () => {
    expect(isUrgentFor({ content: named, tags: [['p', ADA]] }, ADA)).toBe(false)
    expect(isUrgentFor({ content: named, tags: [['urgent', ADA]] }, undefined)).toBe(false)
    expect(isUrgentFor({ content: '!@Ada help', tags: [] }, undefined)).toBe(true)
  })
})

describe('isUrgentContent', () => {
  it('finds the marker anywhere in the body, and only the marker', () => {
    expect(isUrgentContent('!@Ada')).toBe(true)
    expect(isUrgentContent('mid-sentence !@Ada still counts')).toBe(true)
    expect(isUrgentContent('@Ada')).toBe(false)
    expect(isUrgentContent('wow! @Ada')).toBe(false)
    expect(isUrgentContent('')).toBe(false)
    expect(isUrgentContent(undefined)).toBe(false)
  })
})

describe('readChannelStreams — as few POSTs as the relay allows', () => {
  it('sends one POST for up to 128 Folders and a second for the rest', async () => {
    const folders = Array.from({ length: 130 }, (_, i) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`)
    const query = vi.fn<(filters: Record<string, unknown>[]) => Promise<SignedEvent[]>>(async () => [])
    const grouped = await readChannelStreams(folders, 500, query)
    expect(query).toHaveBeenCalledTimes(2)
    expect(query.mock.calls[0][0]).toHaveLength(128)
    expect(query.mock.calls[1][0]).toHaveLength(2)
    expect(Object.keys(grouped)).toHaveLength(130)
  })
})
