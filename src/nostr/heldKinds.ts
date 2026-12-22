/**
 * What a held conversation is made of, and how a read keeps it. Its own module, beside `conversationCatchUp`, so that
 * the copy's read and a long file's first page (PEE-111) keep their events as the whole read does.
 */
import { KIND, type SignedEvent } from '@estiva-app/protocol'
import type { QueryFn } from '@estiva-app/interop'
import type { FileConversation } from './fileConversation'

/** NIP-29's moderation delete: a Folder admin removes a message. It carries the Folder's `h`. */
export const KIND_ADMIN_DELETION = 9005

/** What a conversation is made of: the kinds the store holds and answers. */
export const HELD_KINDS: ReadonlySet<number> = new Set([
  KIND.COMMENT,
  KIND.STREAM_MESSAGE,
  KIND.DELETION,
  KIND_ADMIN_DELETION,
  KIND.REACTION,
  KIND.MESSAGE_EDIT,
  KIND.ASSERTION,
])

/** A conversation as a read folded it, with every event of a held kind the read's answers carried. */
export interface ReadConversation {
  value: FileConversation
  events: SignedEvent[]
}

/** Run a conversation's read over `query`, keeping what it was made of. */
export async function keepingEvents(query: QueryFn, read: (query: QueryFn) => Promise<FileConversation>): Promise<ReadConversation> {
  const events: SignedEvent[] = []
  const value = await read(async (filters) => {
    const answer = await query(filters)
    for (const event of answer) if (HELD_KINDS.has(event.kind)) events.push(event)
    return answer
  })
  return { value, events }
}
