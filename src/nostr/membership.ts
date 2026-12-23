/**
 * Which files and Folders the viewer is told about — SPEC §11.8 (CON-19).
 *
 * **A person is told about a file's conversation when they are a member of
 * it.** It replaces following (FOL-30), a private list only Peek kept. The
 * rule, the three filters and their fold are `@estiva-app/conversation`'s
 * (`membershipQueries`, `foldMemberships`), shared with Ship since SHIPS-2 so
 * the two apps cannot disagree on a dot. This file is what only Peek adds:
 * the urgent mentions Desk shows (SPEC §13.1, CON-17), and the read itself.
 *
 * Membership the horizon hides lapses for this client alone and comes back
 * with the next event naming the person (§11.8 *The fold*). A Folder has
 * nothing to read (Miky, 2026-10-01): its own chat is judged by mentions alone.
 */
import type { SignedEvent } from '@estiva-app/protocol'
import { foldMemberships as foldShared, membershipQueries, type MembershipRead as SharedRead } from '@estiva-app/conversation'
import { readFrom, type ReadSource } from './readFrom'
import { RelayReadError } from './relayRead'
import { isTaggedUrgentFor } from './channelStreams'
import type { RelaySeam } from './stars'

/** What the relay says the viewer is a member of, and which mentions of them are urgent. */
export interface MembershipRead extends SharedRead {
  /** Ids of the mentions urgent for the viewer (SPEC §13.1, CON-17). */
  urgent: ReadonlySet<string>
  /**
   * The `kind:1851` changes naming the viewer, by the place they name: a
   * level, an Add, a join or a leave. What the shared `followingOf` folds for
   * a topic's or a space's dot (TEA-6), with no read of its own.
   */
  changes: ReadonlyMap<string, readonly SignedEvent[]>
  /**
   * The `kind:1111` comments that name the viewer, oldest first: the ones they wrote and the ones tagging them
   * (`p`). What a topic's dot judges on the files it lists, beside the comments the Topics column holds (ACT-2):
   * a mention of the viewer, or a reply in a conversation they are in, there.
   */
  named: readonly SignedEvent[]
}

const KIND_CHANGE = 1851
const KIND_COMMENT = 1111

/** Fold what the filters returned, with Peek's urgent set. Pure: the clock is `nowSeconds`; `agents` are the viewer's own (THEJ-2). */
export function foldMemberships(pubkey: string, events: readonly SignedEvent[], nowSeconds: number, agents?: ReadonlySet<string>): MembershipRead {
  const urgent = new Set<string>()
  const changes = new Map<string, SignedEvent[]>()
  const named = new Map<string, SignedEvent>()
  for (const event of events) {
    // A name of the viewer's own agent is a name of them, urgent included; what their agent wrote is theirs (NOA-4).
    const isViewer = (key: string) => key === pubkey || !!agents?.has(key)
    if (isTaggedUrgentFor(event, pubkey) || [...(agents ?? [])].some((agent) => isTaggedUrgentFor(event, agent))) urgent.add(event.id)
    if (event.kind === KIND_COMMENT && (isViewer(event.pubkey) || event.tags.some((t) => t[0] === 'p' && isViewer(t[1])))) named.set(event.id, event)
    if (event.kind !== KIND_CHANGE) continue
    const place = event.tags.find((t) => t[0] === 'a')?.[1]
    if (!place) continue
    const list = changes.get(place)
    if (list) list.push(event)
    else changes.set(place, [event])
  }
  const oldestFirst = [...named.values()].sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1))
  return { ...foldShared(pubkey, events, nowSeconds, agents), urgent, changes, named: oldestFirst }
}

/**
 * The membership read, or `undefined` when the relay did not answer — never an empty guess. With the viewer's own
 * `agents`, it also finds the comments on the files they created, which are the viewer's too (SPEC §11.8, THEJ-2).
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-agents-owner-is-a-member-of-the-files-their-agent-writes.md
 */
export async function fetchMembership(
  seam: RelaySeam,
  nowSeconds = Math.floor(Date.now() / 1000),
  source: ReadSource = 'relay',
  agents?: ReadonlySet<string>,
  held?: readonly SignedEvent[],
): Promise<(MembershipRead & { events: readonly SignedEvent[] }) | undefined> {
  // With a read already `held` (made at the same `nowSeconds`), only the filters `agents` add are asked: the profiles
  // that name the viewer's agents land after the first read, and the rest of it is not read twice.
  const queries = held ? agentFilesQueries(seam.pubkey, nowSeconds, agents) : membershipQueries(seam.pubkey, nowSeconds, undefined, agents)
  const { ok, events, reason } = await readFrom(source, seam.relayUrl, queries, seam.accessToken, seam.pubkey)
  // Thrown with what the relay said, so a first read can wait out a busy one (PEE-89).
  if (!ok && source === 'relay' && reason) throw new RelayReadError(reason)
  if (!ok) return undefined
  const all = held ? [...new Map([...held, ...events].map((e) => [e.id, e])).values()] : events
  return { ...foldMemberships(seam.pubkey, all, nowSeconds, agents), events: all }
}

/** The filters the viewer's own `agents` add to the membership read: the comments on the files they created. */
export function agentFilesQueries(pubkey: string, nowSeconds: number, agents?: ReadonlySet<string>): Record<string, unknown>[] {
  const without = new Set(membershipQueries(pubkey, nowSeconds).map((filter) => JSON.stringify(filter)))
  return membershipQueries(pubkey, nowSeconds, undefined, agents).filter((filter) => !without.has(JSON.stringify(filter)))
}
