/**
 * Your own message, reply, reaction, edit or delete, drawn the moment you make it — also in a conversation that is
 * still being read (PEE-111).
 *
 * `showOwnEvent` draws into a held conversation. Until a first read has landed none is held, yet the conversation is
 * on screen with its composer ready: as the device kept it (PEE-4), or a long file's newest comments (PEE-7). What was
 * sent then reached the relay and was drawn only after the whole read, tens of seconds later on a busy connection.
 *
 * So what is drawn meanwhile is held too, apart (`ViewerConversations.drawn`), and your events are folded into it. With
 * nothing drawn yet, a message you send is drawn alone, more still coming (`earlier`). They are also kept here, by
 * conversation, until a whole read lands: it is given the ones it lacks before it takes the place of what is drawn.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-refused-action-is-undone-and-your-text-comes-back.md
 */
import type { QueryFn } from '@estiva-app/interop'
import { KIND, type SignedEvent } from '@estiva-app/protocol'
import type { ConversationStore } from '@/platform/conversationStore'
import { confirmOwnEvent, showOwnEvent, withdrawOwnEvent } from '@/nostr/conversationCatchUp'
import type { ConversationContainer, FileConversation } from '@/nostr/fileConversation'
import type { ReadConversation } from '@/nostr/heldKinds'
import { conversationKey, createHeldConversations, viewerConversations, type OwnEvent, type ViewerConversations } from './conversations'

/** Where a conversation is read, and how. */
export interface ConversationAt {
  /** The viewer's, as they were when the read or the send began. */
  viewer: ViewerConversations
  container: ConversationContainer
  rootIds: readonly string[]
  query: QueryFn
}

/** The conversation as it is on screen: the held one, or what is drawn while it is read. */
export function conversationShown(relayUrl: string, pubkey: string, key: string): FileConversation | undefined {
  const { store, drawn } = viewerConversations(relayUrl, pubkey)
  return store.value(key) ?? drawn.value(key)
}

/** The store that holds `key` now: the conversations, or what is drawn while it is read. */
function storeOf({ viewer }: ConversationAt, key: string): ConversationStore<FileConversation> {
  return viewer.store.since(key) === undefined ? viewer.drawn : viewer.store
}

/** Nothing read yet, and more coming: what a message sent over the placeholder is drawn into. */
const NOTHING_READ: ReadConversation = {
  value: { roots: [], replies: {}, decorations: { byId: {}, reactionTargetsOmitted: 0, reactionEventsCut: false, editEventsCut: false }, threads: {}, earlier: { messages: 0 } },
  events: [],
}

/** Whether all that is drawn is what the viewer sent: the conversation itself is still to come. */
export const onlySent = (conversation: FileConversation | null | undefined): boolean => conversation?.earlier?.messages === 0

/**
 * Draw your own event. `false` when it could not be: a delete of somebody else's, or a change to a conversation not
 * drawn yet — then the event is in what is drawn first.
 */
export async function drawOwn(at: ConversationAt, event: SignedEvent): Promise<boolean> {
  const key = conversationKey(at.container)
  const store = storeOf(at, key)
  // Kept before anything is awaited: the whole read may land while this one is folded.
  if (store !== at.viewer.store) {
    const own = at.viewer.waiting.get(key) ?? new Map<string, OwnEvent>()
    at.viewer.waiting.set(key, own.set(event.id, { event }))
  }
  if (store.since(key) === undefined && (event.kind === KIND.COMMENT || event.kind === KIND.STREAM_MESSAGE)) {
    await withOwn(at, NOTHING_READ, Date.now(), ({ value, events }) => {
      // A read that landed meanwhile has it already.
      if (value.roots.length > 0 && storeOf(at, key).since(key) === undefined) at.viewer.drawn.replace(key, value, events, Date.now())
    })
    return storeOf(at, key).ids(key).includes(event.id)
  }
  const shown = await showOwnEvent(store, key, at.container, at.rootIds, event, at.query)
  // Somebody else's message is the relay's to delete: never applied to the whole read either.
  if (!shown && event.kind === KIND.DELETION) forget(at, key, event.id)
  return shown
}

/** The relay took it. */
export function confirmOwn(at: ConversationAt, id: string): void {
  const own = at.viewer.waiting.get(conversationKey(at.container))?.get(id)
  if (own) own.acceptedAt = Date.now()
  confirmOwnEvent(id)
}

/** The relay refused it, or it is replaced by another: it is taken out of what is drawn. */
export async function withdrawOwn(at: ConversationAt, id: string): Promise<void> {
  const key = conversationKey(at.container)
  forget(at, key, id)
  const store = storeOf(at, key)
  // Nothing is drawn of it, or it was all there was: the placeholder is what is left.
  if (store.since(key) === undefined || (onlySent(store.value(key)) && !at.viewer.waiting.has(key))) {
    confirmOwnEvent(id)
    store.drop(key)
    return
  }
  await withdrawOwnEvent(store, key, at.container, at.rootIds, id, at.query)
}

function forget({ viewer }: ConversationAt, key: string, id: string): void {
  const own = viewer.waiting.get(key)
  own?.delete(id)
  if (own?.size === 0) viewer.waiting.delete(key)
}

/**
 * `read` with your waiting events folded in, given to `put` in the same step as the check that none was sent or
 * refused while they were folded. One that cannot be folded leaves the read as it is: the catch-up after the send
 * finds it.
 */
async function withOwn(at: ConversationAt, read: ReadConversation, startedAt: number, put: (read: ReadConversation) => void): Promise<void> {
  const key = conversationKey(at.container)
  const now = () => [...(at.viewer.waiting.get(key)?.values() ?? [])]
  for (;;) {
    const own = now()
    const folded = own.length ? await foldOwn(at, key, read, startedAt, own) : read
    const after = now()
    if (!folded || (after.length === own.length && after.every((one, i) => one === own[i]))) return put(folded ?? read)
  }
}

async function foldOwn(at: ConversationAt, key: string, read: ReadConversation, startedAt: number, own: readonly OwnEvent[]): Promise<ReadConversation | null> {
  // Apart from what is drawn, so the read is never on screen without them.
  const apart = createHeldConversations()
  apart.replace(key, read.value, read.events, startedAt)
  try {
    for (const { event } of own) await showOwnEvent(apart, key, at.container, at.rootIds, event, at.query)
  } catch (error) {
    console.warn('[nostr] drawing your own events over a read failed:', error)
    return null
  }
  const events = await apart.query(key)([{}])
  // One accepted already is not on its way, though drawing it again said so.
  for (const one of own) if (one.acceptedAt !== undefined) confirmOwnEvent(one.event.id)
  return { value: apart.value(key) ?? read.value, events }
}

/**
 * Forget the waiting events the relay took before a read began and no longer has: the read lacks them because somebody
 * deleted them, not because it began too early. Only after a first read that failed; the read of an ordinary open
 * began before anything was sent.
 */
async function forgetGone(at: ConversationAt, read: ReadConversation, startedAt: number): Promise<void> {
  const key = conversationKey(at.container)
  const have = new Set(read.events.map((event) => event.id))
  const ids = [...(at.viewer.waiting.get(key)?.values() ?? [])]
    .filter((one) => one.acceptedAt !== undefined && one.acceptedAt <= startedAt && !have.has(one.event.id))
    .map((one) => one.event.id)
  if (ids.length === 0) return
  // Unanswered, they are left out: a catch-up brings back what is still there, and nothing would take out what is not.
  const still = await at.query([{ ids, limit: ids.length }]).then(
    (answer) => new Set(answer.map((event) => event.id)),
    () => new Set<string>(),
  )
  for (const id of ids) if (!still.has(id)) forget(at, key, id)
}

/** Draw `read` while the whole conversation is read, unless that landed first or `still` says no. */
export function drawMeanwhile(at: ConversationAt, read: ReadConversation, startedAt: number, still: () => boolean): Promise<void> {
  const key = conversationKey(at.container)
  return withOwn(at, read, startedAt, (drawn) => {
    if (!still() || at.viewer.store.value(key) !== undefined) return
    at.viewer.drawn.replace(key, drawn.value, drawn.events, startedAt)
  })
}

/**
 * Hold the whole read, with your events it began too early to have, in place of what was drawn meanwhile. Not when
 * `still` says no: what is held by then is newer.
 */
export async function holdRead(at: ConversationAt, read: ReadConversation, startedAt: number, still: () => boolean = () => true): Promise<void> {
  const key = conversationKey(at.container)
  await forgetGone(at, read, startedAt)
  return withOwn(at, read, startedAt, (whole) => {
    if (!still()) return
    at.viewer.store.replace(key, whole.value, whole.events, startedAt)
    at.viewer.waiting.delete(key)
    at.viewer.drawn.drop(key)
  })
}

/** The conversation is no longer the viewer's to read: nothing of it stays drawn or waiting. */
export function dropConversation({ viewer }: ConversationAt, key: string): void {
  viewer.store.drop(key)
  viewer.drawn.drop(key)
  viewer.waiting.delete(key)
}
