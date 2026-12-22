/**
 * What you send while a room's first read is out, against that read landing (PEE-111): the cases where something
 * happens in the middle of it, which a rendered room cannot be stopped in. The real stores and fold, over a relay
 * that answers when it is told to.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignedEvent } from '@estiva-app/protocol'
import { signed } from '@/test/wireRelay'
import { matchesFilter } from '@/platform/conversationStore'
import { readConversation } from '@/nostr/conversationCatchUp'
import { conversationKey, resetConversationsForTests, viewerConversations } from './conversations'
import { confirmOwn, drawOwn, holdRead, withdrawOwn, type ConversationAt } from './ownEvents'

const ME = 'c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2'
const FOLDER = '05bebd5b-1b6e-4f47-9d3e-6b7a1c2d3e4f'
/** Each case its own owner: an owner's manifest is asked once and kept. */
let owner = ''
let address = ''
let cases = 0
let onRelay: SignedEvent[] = []
/** Every filter asked, and what holds the answers back. */
let asked: Record<string, unknown>[] = []
let gate: Promise<void> = Promise.resolve()

const comment = (body: string, at: number, author = ME) =>
  signed(
    { kind: 1111, created_at: at, content: body, tags: [['A', address], ['K', '30840'], ['P', owner], ['a', address], ['k', '30840'], ['p', owner], ['h', FOLDER]] },
    author,
  )
const place = (): ConversationAt => ({
  viewer: viewerConversations('https://relay.test', ME),
  container: { kind: 'file', address, h: FOLDER },
  rootIds: [],
  query: async (filters) => {
    asked.push(...filters)
    await gate
    return onRelay.filter((event) => filters.some((filter) => matchesFilter(event, filter)))
  },
})
const NOTHING = { roots: [], replies: {}, decorations: { byId: {}, reactionTargetsOmitted: 0, reactionEventsCut: false, editEventsCut: false }, threads: {} }
const heldBodies = (at: ConversationAt) => at.viewer.store.value(conversationKey(at.container))?.roots.map((root) => root.body)

beforeEach(() => {
  resetConversationsForTests()
  owner = String(++cases).padStart(64, 'a')
  address = `30840:${owner}:room`
  asked = []
  gate = Promise.resolve()
  onRelay = [
    signed({ kind: 31990, tags: [['d', 'bare-file'], ['k', '30840']], content: JSON.stringify({ name: 'File', actions: [{ id: 'comment', label: 'Comment', appliesTo: '30840', emits: { kind: 1111, scope: 'address' }, input: { type: 'string' } }] }) }, owner),
  ]
})

describe('your own messages while a whole read lands (PEE-111)', () => {
  it('one sent, and one refused, in the middle of it: the room has the first and not the second', async () => {
    const at = place()
    const theirs = comment('From Cath', 1_700_000_000, owner)
    const refused = comment('Refused', 1_700_000_010)
    const sent = comment('Sent', 1_700_000_020)
    let open = () => {}
    gate = new Promise((resolve) => (open = resolve))
    const first = drawOwn(at, refused)
    // The read is in; folding your message over it waits on the relay for how the file's owner writes a comment.
    const landing = holdRead(at, { value: NOTHING, events: [theirs] }, 0)
    await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0))
    const meanwhile = [drawOwn(at, sent), withdrawOwn(at, refused.id)]
    open()
    await Promise.all([first, landing, ...meanwhile])
    expect(heldBodies(at)).toEqual(['From Cath', 'Sent'])
  })

  it('one the relay took, deleted there before the room is read again, is not brought back', async () => {
    const at = place()
    const mine = comment('Deleted since', 1_700_000_010)
    await drawOwn(at, mine)
    confirmOwn(at, mine.id)
    // The first read failed; an admin deleted the message; the room is opened again.
    const read = await readConversation(at.container, [], at.query)
    await holdRead(at, read, Date.now() + 1)
    expect(heldBodies(at)).toEqual([])
  })

  it('one the relay took and still has is in the room, though the read did not ask for it', async () => {
    const at = place()
    const mine = comment('Still there', 1_700_000_010)
    await drawOwn(at, mine)
    confirmOwn(at, mine.id)
    const read = await readConversation(at.container, [], at.query)
    onRelay.push(mine)
    await holdRead(at, read, Date.now() + 1)
    expect(heldBodies(at)).toEqual(['Still there'])
  })
})
