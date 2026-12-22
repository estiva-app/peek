import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useRelayViewer } from './foreign'
import type { StoredToken } from '@/auth/estivaId'
import type { QueryFn } from '@estiva-app/interop'
import { viewerQuery } from '@/nostr/foreign'
import { conversationFromCopy } from '@/nostr/conversationFromCopy'
import {
  applyHeardEvents,
  applyLiveEvents,
  catchUpConversation,
  readConversation,
} from '@/nostr/conversationCatchUp'
import { keepingEvents, type ReadConversation } from '@/nostr/heldKinds'
import { announceFileNews, conversationKey, conversationsFor, viewerConversations } from './conversations'
import { confirmOwn, conversationShown, drawMeanwhile, drawOwn, dropConversation, holdRead, onlySent, withdrawOwn, type ConversationAt } from './ownEvents'
import { KIND, type Embed, type SignedEvent, type UnsignedEvent } from '@estiva-app/protocol'
import {
  composeCommentAsViewer,
  composeDeletion,
  composeEdit,
  composeReaction,
  eventIdOf,
  firstPageWith,
  FIRST_PAGE,
  publishConfirmed,
  resolveAsViewer,
  type ComposeArgs,
  type ConversationContainer,
  type ConversationEvent,
  type FileConversation,
  type OutgoingAttachment,
  type WriteResult,
} from '@/nostr/fileConversation'
import {
  RelayReadError,
  classifyRelayFailure,
  isOutage,
  type RelayFailureKind,
} from '@/nostr/relayRead'
import { recordReadFailure } from '@/nostr/freshness'
import { waitingOutAway } from '@/nostr/relayAway'
import { REFRESH_INTERVAL_MS, useRefreshTriggers } from '@/lib/useRefreshTriggers'
import { useLiveFile } from '@/nostr/useLiveFile'
import { TOPIC_NOT_CREATED, waitOnTopic } from './pendingTopics'

export type { ConversationContainer, ConversationEvent, FileConversation, OutgoingAttachment, WriteResult }
export { conversationKeyOf, isGone, relayAttachmentOf } from '@/nostr/fileConversation'

/** What a file's conversation is, once asked: the events, or why not. */
export type FileConversationState = FileConversation | 'loading' | { failed: RelayFailureKind }

/**
 * Everything a person can do to a file's conversation.
 *
 * A message, a reply (OPT-6), a reaction, an edit or a delete (OPT-8) is
 * drawn the moment it is made and sent after: it goes into the held
 * conversation under the id it will have, so the relay's acceptance changes
 * nothing on screen, and a refusal takes it out again — a refused delete puts
 * back what it took. Each promise settles with the relay's answer, as before,
 * so the caller still puts back what a refused write held and says so.
 *
 * A resolution is followed by a catch-up, and one that the relay refused
 * reports the refusal and asks nothing. Any write naming a message still being
 * sent waits for that send, and is refused with it (Miky, 7 Oct).
 */
export interface FileConversationActions {
  /** `urgent`: the people the body's urgent mentions name, by pubkey (CON-17). */
  /** `embeds`: the cards the author chose under it, one per value (SPEC §13.6.2, OPT-17). */
  comment: (body: string, files?: readonly OutgoingAttachment[], urgent?: readonly string[], embeds?: readonly Embed[]) => Promise<WriteResult>
  reply: (parent: ConversationEvent, body: string, files?: readonly OutgoingAttachment[], urgent?: readonly string[], embeds?: readonly Embed[]) => Promise<WriteResult>
  /**
   * `files` is the whole attachment set after the edit, every file it keeps, changed or not (§6.8): an edit is the
   * whole new message, so an empty set takes every file off.
   * `embeds`, when given, is the whole card set after it, `none` for each card taken away.
   */
  edit: (targetEventId: string, body: string, files: readonly OutgoingAttachment[], embeds?: readonly Embed[]) => Promise<WriteResult>
  remove: (targetEventId: string) => Promise<WriteResult>
  react: (targetEventId: string, emoji: string) => Promise<WriteResult>
  resolve: (
    targetEventId: string,
    action: 'resolved' | 'reopened',
    message?: string,
    supportingEventId?: string,
  ) => Promise<WriteResult>
}

const SIGNED_OUT: WriteResult = { ok: false, reason: 'Sign in to write to this conversation.' }

/**
 * Why a message or a change could not be built, in its own words: the box says them in the shared ones, so an edit
 * over the protocol's 64 KB ("content is … bytes, max …") says "it is too long", not "something went wrong" (ONE-4).
 */
const builtFailure = (error: unknown): string => (error instanceof Error ? error.message : String(error))

type Viewer = NonNullable<ReturnType<ReturnType<typeof useRelayViewer>>>

/** The comment a held reply answers, by id: an edit of the reply earns no `q` for it, as the reply's send did not. */
function parentIn(key: string, v: Viewer, id: string): string | undefined {
  const replies = conversationShown(v.relayUrl, v.token.pubkey, key)?.replies ?? {}
  return Object.keys(replies).find((root) => replies[root].some((reply) => reply.id === id))
}

/** A message the conversation holds, by id — a comment or a reply at any depth: whose a reaction to it names (ACT-6). */
function heldIn(key: string, v: Viewer, id: string): ConversationEvent | undefined {
  const held = conversationShown(v.relayUrl, v.token.pubkey, key)
  if (!held) return undefined
  return held.roots.find((root) => root.id === id) ?? Object.values(held.replies).flat().find((reply) => reply.id === id)
}

/** Why a reaction to a message that is not drawn was not sent: it could not name whose message it is. */
const REACTION_TARGET_NOT_HELD = 'This message is no longer here, so your reaction was not sent.'

/** The Folder of the thread `id` opens, as the shared fold read it: where its resolve is written (§6.4, C51). */
function folderIn(key: string, relayUrl: string, pubkey: string, id: string): string | undefined {
  return conversationShown(relayUrl, pubkey, key)?.threads[id]?.folder
}

/** Your own messages drawn and not yet answered by the relay, by id, with the answer to come. */
const sending = new Map<string, Promise<WriteResult>>()

/** Your own comments sent before their conversation's first read, by conversation: that read asks for them (OPT-9). */
const sentBeforeRead = new Map<string, string[]>()

/** Null once `id` is not being sent or was accepted; the refusal of what depends on it, when it was refused. */
async function afterSend(id: string): Promise<WriteResult | null> {
  const flight = sending.get(id)
  if (!flight) return null
  return (await flight).ok ? null : EARLIER_NOT_SENT
}

const EARLIER_NOT_SENT: WriteResult = { ok: false, reason: 'Your earlier message was not sent, so this was not either.' }

/**
 * One sync per conversation at a time. A sync asked for while one runs is
 * folded into a second pass after it, with the latest caller's inputs, rather
 * than run beside it: two catch-ups at once would ask the relay the same thing
 * twice.
 */
const syncs = new Map<string, { promise: Promise<void>; run: () => Promise<void>; again: boolean }>()

function coalesced(key: string, run: () => Promise<void>): Promise<void> {
  const flight = syncs.get(key)
  if (flight) {
    flight.run = run
    flight.again = true
    return flight.promise
  }
  const entry = { promise: Promise.resolve(), run, again: false }
  entry.promise = (async () => {
    try {
      do {
        entry.again = false
        await entry.run()
      } while (entry.again)
    } finally {
      syncs.delete(key)
    }
  })()
  syncs.set(key, entry)
  return entry.promise
}

/**
 * A conversation nobody has opened yet, read as its first open reads it but on
 * the `ahead` lane (PEE-5, Desk's loader), and held so that open draws it at
 * once and asks only what changed since. Nothing is held when the read fails;
 * it throws, which stops the loader.
 *
 * It runs as the conversation's sync (`coalesced`), so an open that arrives
 * meanwhile waits for it and then only catches up, rather than reading the
 * whole conversation a second time beside it; the press that opened it has
 * moved its waiting reads into the click lane. Not while a sync of it runs:
 * that one is the open's.
 */
export async function loadConversationAhead(
  container: ConversationContainer,
  rootIds: readonly string[],
  at: { relayUrl: string; token: StoredToken },
): Promise<'read' | 'held' | 'syncing'> {
  const held = viewerConversations(at.relayUrl, at.token.pubkey)
  const conversations = held.store
  const key = conversationKey(container)
  if (conversations.value(key) !== undefined) return 'held'
  if (syncs.has(key)) return 'syncing'
  // Kept, not thrown inside the sync: an open queued behind it must still run.
  let failed: { error: unknown } | undefined
  // Once an open has joined it, what is left of the read is that click's, and goes in its lane — including a read
  // already waiting to go over HTTP, which goes at once rather than waiting for the click's reads to go quiet.
  const query: QueryFn = viewerQuery(at.relayUrl, at.token, () => (syncs.get(key)?.again ? 'click' : 'ahead'))
  await coalesced(key, async () => {
    if (conversations.value(key) !== undefined) return
    try {
      const startedAt = Date.now()
      const read = await readConversation(container, [...rootIds], query)
      const where = { viewer: held, container, rootIds, query }
      await holdRead(where, read, startedAt, () => conversations.value(key) === undefined)
    } catch (error) {
      failed = { error }
    }
  })
  if (failed) throw failed.error
  return 'read'
}

/**
 * What a sync is asked to do, gathered while one runs: the events the socket
 * delivered, to apply, and whether anybody asked for a catch-up, which finds
 * those events too.
 */
const wanted = new Map<string, { events: SignedEvent[]; catchUp: boolean }>()

function want(key: string, event?: SignedEvent): void {
  let entry = wanted.get(key)
  if (!entry) wanted.set(key, (entry = { events: [], catchUp: false }))
  if (event) entry.events.push(event)
  else entry.catchUp = true
}

/** A channel's messages, and what is done to them that carries its `h` — an admin's delete too. A reaction carries none. */
const CHANNEL_LIVE_KINDS = [KIND.STREAM_MESSAGE, KIND.MESSAGE_EDIT, KIND.ASSERTION, 9005]

/**
 * How often an open conversation catches up while the socket is live: what no
 * `#h` filter delivers — another person's reaction, a deletion by its author —
 * arrives within this (Miky, OPT-5 kickoff). One request when nothing changed.
 */
export const LIVE_CATCH_UP_MS = 60_000

/**
 * The writes on one held conversation — {@link FileConversationActions} — for whoever holds it: a file's own pane
 * (`useFileConversation`), and a topic at All for each file it lists (TOPI-3), so a reply in a file's thread drawn in
 * the topic is that file's comment, drawn at once in the file's held conversation and sent as its own pane sends it.
 *
 * `ids` are the file's comment ids joined, null while the file resolves; `sync` catches the conversation up, or
 * applies one event the socket delivered.
 */
export function conversationActions({
  container,
  key,
  ids,
  viewer,
  sync,
}: {
  container: ConversationContainer | null
  key: string
  ids: string | null
  viewer: () => Viewer | null | undefined
  sync: (event?: SignedEvent) => Promise<void>
}): FileConversationActions {
  /*
    A resolution of a message waits for that message's own send, then
    catches up on success. The
    catch-up is awaited so a caller that puts the composer's text back on
    failure does so against the conversation as the relay now has it.
  */
  const write = async (target: string, run: (relayUrl: string, token: Viewer['token']) => Promise<WriteResult>) => {
    const blocked = await afterSend(target)
    if (blocked) return blocked
    const v = viewer()
    if (!v) return SIGNED_OUT
    const result = await run(v.relayUrl, v.token)
    if (result.ok) await sync()
    return result
  }

  /** Where your own events are drawn: this conversation, as this viewer reads it. */
  const placeOf = (v: Viewer, where: ConversationContainer): ConversationAt => ({
    viewer: viewerConversations(v.relayUrl, v.token.pubkey),
    container: where,
    rootIds: ids ? ids.split(',') : [],
    query: viewerQuery(v.relayUrl, v.token),
  })

  /*
    A message or a reply (OPT-6): built, drawn under the id it will have, then
    signed and sent. Nothing is read after it — the socket's echo of it is
    already held. Into a conversation still on its first read too (PEE-111,
    `drawOwn`), which a catch-up then follows once the relay has it.
  */
  const send = async (args: Omit<ComposeArgs, 'container'>): Promise<WriteResult> => {
    if (args.parent) {
      const blocked = await afterSend(args.parent.id)
      if (blocked) return blocked
    }
    const v = viewer()
    if (!v || !container || !key) return SIGNED_OUT
    let built: Awaited<ReturnType<typeof composeCommentAsViewer>>
    let id: string
    try {
      built = await composeCommentAsViewer({ container, ...args }, v.relayUrl, v.token)
      if (!built.ok) return built
      id = await eventIdOf(built.event)
    } catch (error) {
      // Reported, never thrown: the composer puts the text back only on an answer.
      console.warn('[nostr] building a message failed:', error)
      return { ok: false, reason: builtFailure(error) }
    }
    const refusal = container.kind === 'channel' ? 'The server refused the message.' : 'The server refused the comment.'
    const result = await publishOwn(v, built.event, id, refusal)
    /*
      Sent before the conversation's first read — the composer is there while
      the file resolves (OPT-9). The file's comment ids may predate it, and a
      catch-up asks only after that read began, so the read asks for it too.
    */
    if (result.ok && !args.parent && ids === null) {
      sentBeforeRead.set(key, [...(sentBeforeRead.get(key) ?? []), result.id])
    }
    return result
  }

  /*
    A reaction, an edit or a delete (OPT-8): built, drawn under the id it will
    have, then sent, exactly as a message is — waiting first for the message
    it names, when that is still being sent. An edit waits for what its links
    name (PEEKM-7), so its `draft` — the same edit from the answers in hand —
    is drawn first, and the signed one takes its place.
    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-refused-action-is-undone-and-your-text-comes-back.md
  */
  const change = async (
    target: string,
    build: (v: Viewer) => UnsignedEvent | Promise<UnsignedEvent>,
    refusal: string,
    draft?: (v: Viewer) => Promise<UnsignedEvent>,
  ): Promise<WriteResult> => {
    const blocked = await afterSend(target)
    if (blocked) return blocked
    const v = viewer()
    if (!v || !container || !key) return SIGNED_OUT
    const drafted = draft ? await drawDraft(v, draft) : undefined
    const finish = async (): Promise<WriteResult> => {
      if (!container || !key) return SIGNED_OUT
      let event: UnsignedEvent
      let id: string
      try {
        event = await build(v)
        id = await eventIdOf(event)
      } catch (error) {
        console.warn('[nostr] building a change failed:', error)
        if (drafted) {
          await withdrawOwn(placeOf(v, container), drafted).catch(
            (failure: unknown) => console.warn('[nostr] withdrawing your draft failed:', failure),
          )
        }
        return { ok: false, reason: builtFailure(error) }
      }
      return publishOwn(v, event, id, refusal, drafted)
    }
    if (!drafted) return finish()
    // A drawn draft can be acted on — a reaction taken back — before its signed one is sent: that waits for it.
    const flight = finish()
    if (!sending.has(drafted)) sending.set(drafted, flight)
    const settled = () => {
      if (sending.get(drafted) === flight) sending.delete(drafted)
    }
    flight.then(settled, settled)
    return flight
  }

  /** A change drawn before its signed event is built: its id when it was drawn. */
  const drawDraft = async (v: Viewer, draft: (v: Viewer) => Promise<UnsignedEvent>): Promise<string | undefined> => {
    if (!container || !key) return undefined
    const at = placeOf(v, container)
    let id: string | undefined
    try {
      const event = await draft(v)
      id = await eventIdOf(event)
      const shown = await drawOwn(at, { ...event, id, sig: '' })
      if (shown) return id
      // Not drawn, so nothing withdraws it later: it must not wait for the read either, beside the signed one.
      await withdrawOwn(at, id)
      return undefined
    } catch (error) {
      console.warn('[nostr] drawing your change failed:', error)
      // Withdrawn even so, as `publishOwn` does: the draw may have merged it before its fold threw.
      if (id) await withdrawOwn(at, id).catch((failure: unknown) => console.warn('[nostr] withdrawing your draft failed:', failure))
      return undefined
    }
  }

  /*
    Signed and sent while it is drawn; the relay's answer confirms it or takes
    it out again. Nothing is read after an accepted one — the socket's echo of
    it is already held — unless it could not be drawn, or the conversation is
    still on its first read. A draft drawn under
    another id is taken out once this one is in.
  */
  const publishOwn = async (v: Viewer, event: UnsignedEvent, id: string, refusal: string, drafted?: string): Promise<WriteResult> => {
    if (!container || !key) return SIGNED_OUT
    const at = placeOf(v, container)
    /*
      Into a topic just started (PEE-6): drawn now, sent once the topic is
      written, and not sent at all if it is refused — its text goes back to
      the topic's draft (Miky, PEE-6 kickoff).
    */
    const topic = container.kind === 'file' ? waitOnTopic(container.address) : undefined
    const flight = topic
      ? topic.then((outcome): Promise<WriteResult> | WriteResult =>
          outcome.ok ? publishConfirmed(event, v.relayUrl, v.token, refusal) : { ok: false, reason: TOPIC_NOT_CREATED },
        )
      : publishConfirmed(event, v.relayUrl, v.token, refusal)
    sending.set(id, flight)
    const drawn =
      drafted === id ||
      (await drawOwn(at, { ...event, id, sig: '' }).catch((error: unknown) => {
        console.warn('[nostr] drawing your own event failed:', error)
        return false
      }))
    if (drafted && drafted !== id) {
      await withdrawOwn(at, drafted).catch((error: unknown) =>
        console.warn('[nostr] withdrawing your draft failed:', error),
      )
    }
    const result = await flight
    sending.delete(id)
    if (result.ok && result.id === id) {
      confirmOwn(at, id)
      // Not held, or held by a read that lacks it: its first read may have failed, or landed without it.
      if (!drawn || !at.viewer.store.ids(key).includes(id)) void sync()
      return result
    }
    /*
      Refused, or signed as something other than what was drawn: what the
      relay holds is found by a catch-up. Withdrawn even when the draw
      failed, which may have merged it before its fold threw.
    */
    await withdrawOwn(at, id).catch((error: unknown) =>
      console.warn('[nostr] withdrawing your refused event failed:', error),
    )
    if (result.ok) void sync()
    return result
  }

  return {
    comment: (body, files, urgent, embeds) => send({ body, files, urgent, embeds }),
    reply: (parent, body, files, urgent, embeds) => send({ body, parent, files, urgent, embeds }),
    edit: (targetEventId, body, files, embeds) => {
      if (!container) return Promise.resolve(SIGNED_OUT)
      const at = Date.now()
      const compose = (v: Viewer, waitMs?: number) =>
        composeEdit({ container, targetEventId, parentId: parentIn(key, v, targetEventId), body, files, embeds }, v.relayUrl, v.token, { at, waitMs })
      return change(targetEventId, (v) => compose(v), 'The server refused the edit.', (v) => compose(v, 0))
    },
    /*
      Taking back what is still being sent waits for it, and deletes what was sent: a reaction drawn before the
      relay's key was read can go out under another id (ACT-6), which its send answers.
    */
    remove: async (targetEventId) => {
      const flight = sending.get(targetEventId)
      const sent = flight ? await flight : undefined
      if (sent && !sent.ok) return EARLIER_NOT_SENT
      const target = sent?.ok ? sent.id : targetEventId
      return change(target, (v) => composeDeletion(target, v.token.pubkey), 'The server refused the deletion.')
    },
    /*
      The reaction names whose message it is on (ACT-6), from the message as it is held — never sent without that
      name: a message that is not held, or a stand-in nobody wrote, is refused before anything is drawn. It is drawn
      at once, naming the signer, and only then is the relay's key read where the message needs it; the two share an
      `at`, so they are one event unless the relay signed the message for someone, whose reaction then takes the
      drawn one's place.
    */
    react: (targetEventId, emoji) => {
      const at = Date.now()
      const compose = (v: Viewer, readKey: boolean) => {
        const target = heldIn(key, v, targetEventId)
        if (!target?.author) throw new Error(REACTION_TARGET_NOT_HELD)
        return composeReaction({ target, emoji }, v.relayUrl, v.token, { at, readKey })
      }
      return change(targetEventId, (v) => compose(v, true), 'The server refused the reaction.', (v) => compose(v, false))
    },
    resolve: (targetEventId, action, message, supportingEventId) =>
      container
        ? write(targetEventId, (url, token) =>
            resolveAsViewer(
              { container, targetEventId, action, message, supportingEventId, folder: key ? folderIn(key, url, token.pubkey, targetEventId) : undefined },
              url,
              token,
            ),
          )
        : Promise.resolve(SIGNED_OUT),
  }
}

/**
 * A held conversation brought up to date as its own pane's sync does it, and with it (`want` and `coalesced`, so the
 * two never run beside each other): the events a watch or a re-read filed under it, applied with no read
 * (`applyHeardEvents`), or, with none, one catch-up. What a topic at All runs for each file it lists (TOPI-3). Failures are logged; what is
 * held stays, and nothing is drawn as failed.
 */
export function syncHeld(
  container: ConversationContainer,
  rootIds: readonly string[],
  at: { relayUrl: string; token: StoredToken },
  /** What a watch filed under it, or a re-read of the topic's files found for it (TOPI-3); none, a catch-up. */
  events?: SignedEvent | readonly SignedEvent[],
): Promise<void> {
  const conversations = conversationsFor(at.relayUrl, at.token.pubkey)
  const key = conversationKey(container)
  const query = viewerQuery(at.relayUrl, at.token)
  if (Array.isArray(events)) {
    if (events.length === 0) return Promise.resolve()
    for (const event of events) want(key, event)
  } else want(key, events as SignedEvent | undefined)
  return coalesced(key, async () => {
    const asked = wanted.get(key)
    wanted.delete(key)
    if (!asked) return
    try {
      if (asked.catchUp) await catchUpConversation(conversations, key, container, rootIds, query)
      else await applyHeardEvents(conversations, key, container, rootIds, asked.events, query)
    } catch (error) {
      const kind = error instanceof RelayReadError ? error.kind : classifyRelayFailure((error as Error)?.message ?? '')
      if (isOutage(kind)) recordReadFailure(kind)
      console.warn('[nostr] a listed file conversation could not be brought up to date:', error)
    }
  })
}

/**
 * A file's conversation as Peek's own view reads it — FOL-31.
 *
 * `useForeignConversation` is the read for a file Peek can only look at: the
 * comments off the object's `#a`, drawn by `ForeignConversationView`. This is
 * the read for a file the viewer can *write* to, and it asks for more because
 * the view draws more: the replies under each comment (by `#e`), every
 * comment's tags (attachments, references), and what has been done to each
 * one since — edits, reactions, resolutions — through
 * `@estiva-app/conversation`'s `decorationsOf`. Three round trips after the object's own, and the
 * view pays them once, whichever app owns the file.
 *
 * ## Parameterised by container, never by kind
 *
 * The caller says *where* (`{ kind: 'file', address, h }`) and this file says
 * nothing about which comment kind that means: `threadsAsViewer` reads the
 * kinds off the owning app's manifest, and the decorations are addressed by
 * event id. `{ kind: 'channel', h }` (REM-1) is a channel's `kind:9` talk —
 * a DM — and reads through here with no change to the view. A channel finds
 * its own messages, so `rootIds` is a file's only, and a new message is
 * re-read here rather than by the caller.
 *
 * ## Same shape as `useFileThreads`
 *
 * Re-read when the container or the root ids change, so a new comment re-asks
 * and a re-render does not; a failure kept apart from an empty conversation —
 * an unreadable conversation is not one nobody has written in. Refreshed on
 * focus and reconnect through `useRefreshTriggers`, the fallback for a read
 * Convex cannot make reactive.
 *
 * ## Keyed on the container alone (SID-1)
 *
 * `loading` until the first answer for *this container*, and never again for
 * it. The root ids are an input to the read, not part of the key: a new root —
 * yours after a send, someone else's live, or one the 30 s tick found — is a
 * re-read of the same conversation, like a reply, and the list stays on
 * screen until it lands. Keyed on the roots, each of those dropped the view
 * to the skeleton and remounted every card, losing the scroll and the open
 * replies.
 *
 * ## Held, and caught up (OPT-3)
 *
 * The first open reads the conversation and the tab's `conversations` store
 * holds it with the events it was made of. Going back draws what is held on
 * the first frame, and one catch-up asks the relay only what changed since
 * (`catchUpConversation`): one request when nothing did, two when something
 * did. A new root is found by that catch-up too, so the object need not be
 * read again for it; `onActivity` is called only when the file itself changed.
 *
 * ## Live, applied (FOL-32, OPT-5)
 *
 * `useLiveFile` watches the container's Folder on the tab's one socket and
 * hands over each event; `applyLiveEvents` keeps what is this conversation's
 * and folds again from memory, with no read. Another topic's talk in the same
 * Folder costs nothing. While the socket is live the catch-up runs once a
 * minute, for what the socket cannot deliver; when it is not, every 30 s.
 */
export function useFileConversation(
  container: ConversationContainer | null | undefined,
  /**
   * A file's comment ids, or null while the file is still resolving (OPT-9):
   * the view and its composer are drawn, and the read waits for them, since a
   * read without them would answer with an empty conversation.
   */
  rootIds: readonly string[] | null,
  {
    onActivity,
  }: {
    /** Something was said about the file on the relay: re-resolve the object. */
    onActivity?: () => void
  } = {},
): {
  state: FileConversationState
  reload: () => Promise<void>
  actions: FileConversationActions
  /** The viewer's pubkey, for "You" and for which reactions are theirs. Null when signed out. */
  viewerPubkey: string | null
} {
  const viewer = useRelayViewer()
  const v = viewer()
  const { store, drawn } = v ? viewerConversations(v.relayUrl, v.token.pubkey) : { store: null, drawn: null }
  // The conversation is the container's; the root ids are only what to read in it.
  const key = container ? conversationKey(container) : ''
  // The identity of the array changes every render; the comment ids do not.
  const ids = container?.kind === 'file' ? (rootIds?.join(',') ?? null) : ''

  const subscribe = useCallback(
    (listener: () => void) => (store && key ? store.subscribe(key, listener) : () => {}),
    [store, key],
  )
  const held = useSyncExternalStore(subscribe, () => (store && key ? store.value(key) : undefined))
  /*
    Why nothing is held, for this container. A failed catch-up keeps the
    conversation it has (FOL-40): one hiccup on the 30 s tick must not swap the
    list for an error and back. A first read still reports its failure; there
    is nothing to keep. Losing access is the exception — what was held is
    dropped and the view says so.
  */
  const [failure, setFailure] = useState<{ key: string; failed: RelayFailureKind }>()
  /*
    What is drawn while the first read from the relay is out, and held apart
    (`ViewerConversations.drawn`): the conversation as the copy on the device answers the same
    read (PEE-4), or else a long file's newest comments (PEE-7), with what you
    send meanwhile (PEE-111). Whichever is drawn first stays until the whole
    read lands. The store holds only the relay's whole answer, so the catch-ups
    after it start from the relay's word.
  */
  const subscribeDrawn = useCallback(
    (listener: () => void) => (drawn && key ? drawn.subscribe(key, listener) : () => {}),
    [drawn, key],
  )
  const meanwhile = useSyncExternalStore(subscribeDrawn, () => (drawn && key ? drawn.value(key) : undefined))

  // Written in an effect rather than during render; read from a socket frame or a timer.
  const latestActivity = useRef(onActivity)
  useEffect(() => {
    latestActivity.current = onActivity
  })

  /*
    The one read: the first open reads the conversation and holds what it was
    answered with; every later one — a return, a write, the refresh tick — asks
    only what changed since (`catchUpConversation`). An event from the socket
    is applied with no read at all (`applyLiveEvents`).
  */
  const sync = useCallback(async (event?: SignedEvent) => {
    const at = viewer()
    // Before the roots are known there is nothing to read; what the socket delivers meanwhile, the first read finds.
    if (!key || !container || !at || ids === null) return
    const held = viewerConversations(at.relayUrl, at.token.pubkey)
    const conversations = held.store
    const roots = ids ? ids.split(',') : []
    const query = viewerQuery(at.relayUrl, at.token)
    const where: ConversationAt = { viewer: held, container, rootIds: roots, query }
    want(key, event)
    await coalesced(key, async () => {
      const asked = wanted.get(key)
      wanted.delete(key)
      if (!asked) return
      // The first read's answer is in, or the conversation is not the viewer's: what was to be drawn meanwhile is not.
      let over = false
      try {
        const before = conversations.value(key)
        if (before === undefined) {
          // What the socket delivered before this read began, the read finds.
          const startedAt = Date.now()
          const idsToRead = () => [...new Set([...roots, ...(sentBeforeRead.get(key) ?? [])])]
          const toRead = idsToRead()
          let drawnFirst = false
          const drawFirst = (read: ReadConversation) => {
            if (drawnFirst || conversations.value(key) !== undefined) return
            drawnFirst = true
            void drawMeanwhile(where, read, startedAt, () => !over)
          }
          conversationFromCopy(container, roots, at.relayUrl, at.token)
            .then(drawFirst)
            .catch(() => {})
          /*
            A long file's newest comments first (PEE-7): asking replies and decorations over every comment is
            what kept a 200-message topic on its placeholder for 2–3 s. Its failure is left to the whole read.
            What the placeholder waits on goes ahead of every other read the page asks (`first`) — only a file's,
            whose first read is a page at most: a DM's or a channel's is never paged, and its whole history is
            too many REQs for a lane that waits on no room.
          */
          const first = viewerQuery(at.relayUrl, at.token, 'first')
          const paged = container.kind === 'file' && toRead.length > FIRST_PAGE
          if (paged) {
            await keepingEvents(first, (reading) => firstPageWith(container, toRead, reading))
              .then(drawFirst)
              .catch(() => {})
          }
          const whole = container.kind === 'file' && !paged ? first : query
          // Nothing is held yet: a relay that is restarting or busy is waited out (PEE-99). Each ask names what was
          // sent up to then: a message the relay took during the wait is in no other read.
          const read = await waitingOutAway(() => readConversation(container, idsToRead(), whole))
          sentBeforeRead.delete(key)
          // A catch-up that settled meanwhile is newer than this.
          await holdRead(where, read, startedAt, () => conversations.value(key) === before)
          over = true
          return
        }
        const found = asked.catchUp
          ? await catchUpConversation(conversations, key, container, roots, query)
          : await applyLiveEvents(conversations, key, container, roots, asked.events, query)
        if (found.lost) {
          // The Folder is no longer the viewer's: nothing held is drawn again, and the page reads what it may now see.
          dropConversation(where, key)
          const startedAt = Date.now()
          await holdRead(where, await readConversation(container, roots, query), startedAt)
          latestActivity.current?.()
          if (container.kind === 'file') announceFileNews(container.address, { object: true, mentions: true, authors: [] })
          return
        }
        if (found.object) latestActivity.current?.()
        if (container.kind === 'file' && (found.object || found.mentions || found.authors.length)) {
          announceFileNews(container.address, { object: found.object, mentions: found.mentions, authors: found.authors })
        }
      } catch (error) {
        const kind =
          error instanceof RelayReadError ? error.kind : classifyRelayFailure((error as Error)?.message ?? '')
        if (isOutage(kind)) recordReadFailure(kind)
        console.warn('[nostr] file conversation read failed:', error)
        if (kind === 'not_a_member') {
          over = true
          dropConversation(where, key)
        }
        if (kind === 'not_a_member' || conversations.value(key) === undefined) setFailure({ key, failed: kind })
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the container is `key`, by value
  }, [key, ids, viewer])

  useEffect(() => {
    if (!key) return
    store?.touch(key)
    void sync()
  }, [key, store, sync])

  const live = useLiveFile(
    container?.h,
    (event) => {
      if (key) void sync(event)
    },
    container?.kind === 'channel' ? CHANNEL_LIVE_KINDS : undefined,
  )

  useRefreshTriggers(
    () => {
      if (key) void sync()
    },
    { enabled: !!key, intervalMs: live.relayState === 'live' ? LIVE_CATCH_UP_MS : REFRESH_INTERVAL_MS },
  )

  // Never handed an argument: a caller's click event is not a relay event.
  const reload = useCallback(() => {
    // Read anew, so it draws as loading again; not for someone who may not read it.
    setFailure((was) => (was?.failed === 'not_a_member' ? was : undefined))
    return sync()
  }, [sync])

  const actions = conversationActions({ container: container ?? null, key, ids, viewer, sync })

  /*
    A first read that failed keeps the copy's conversation on screen, unless the Folder is no longer the viewer's.
    Not a long file's newest comments (PEE-7): they say more is coming, and nothing is — the failure is drawn.
  */
  const state: FileConversationState = !key
    ? 'loading'
    : held
      ? held
      : failure?.key === key && (failure.failed === 'not_a_member' || !meanwhile || meanwhile.earlier)
        ? { failed: failure.failed }
        : // What you sent over the placeholder, taken back again: the placeholder.
          !meanwhile || (onlySent(meanwhile) && meanwhile.roots.length === 0)
          ? 'loading'
          : meanwhile

  return { state, reload, actions, viewerPubkey: v?.token.pubkey ?? null }
}
