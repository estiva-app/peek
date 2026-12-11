/**
 * What tells you (HIGH-9; SPEC §6.1, §11.8): one source per tab, which every page row reads from, so a delete of your
 * signal is found once however many rows draw its page.
 *
 * What it asks the relay, and nothing else:
 *
 * - **one stored read**, `toldFilter(you)` = `{kinds:[1851,30852], "#p":[you], "#t":["told"]}`, the newest
 *   {@link TOLD_READ}, asked again when the tab comes back into focus or view. The word keeps it to what tells you: the
 *   same read without it returned 313 Journal acceptances for Miky (11 Dec) and no delete;
 * - **one read of the signals they name** (their first records and their changes, by `#d` and by `#a`), asked again
 *   with the stored read, since a restore names nobody and is found only there;
 * - **one request kept open**: the same filter from the stored read on, so a delete lights its page's row as it is made.
 *
 * Which of them still tell you, and on which page, is `toldDeletes`.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-change-that-tells-someone-carries-the-word-told.md
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { relayNamesTeams } from '@estiva-app/interop'
import { toldFilter, type SignedEvent } from '@estiva-app/protocol'
import { heldToken } from '@/auth/heldSession'
import { viewerQuery } from '@/nostr/foreign'
import { getLiveClient } from '@/nostr/liveTopics'
import { peekRelay } from '@/nostr/relayInfo'
import { useRefreshTriggers } from '@/lib/useRefreshTriggers'
import { useWorkspaceProfiles } from './people'
import { listedSignals, toldAdds, toldDeletes, type ToldDelete } from './toldNews'
import { heldFolderIds } from './useFolderContents'
import { RELAY_URL, hasRelay } from './relayUrl'

/** How many told events a cold open reads: the newest 100. Why: load cost — the read must not grow with every delete ever. */
export const TOLD_READ = 100

const READ_AGAIN_AFTER_MS = 10_000

interface Held {
  pubkey: string | null
  told: Map<string, SignedEvent>
  roots: Map<string, SignedEvent>
  changes: Map<string, SignedEvent>
  ready: boolean
  readAt: number
}

/** What the tab knows: the told events and the signals they name, raw; `useToldMe` judges them. */
interface Snapshot {
  ready: boolean
  pubkey: string | null
  told: readonly SignedEvent[]
  roots: readonly SignedEvent[]
  changes: readonly SignedEvent[]
}

const EMPTY: Snapshot = { ready: false, pubkey: null, told: [], roots: [], changes: [] }
const fresh = (pubkey: string | null): Held => ({ pubkey, told: new Map(), roots: new Map(), changes: new Map(), ready: false, readAt: 0 })

let held: Held = fresh(null)
let snapshot: Snapshot = EMPTY
const listeners = new Set<() => void>()
let users = 0
let reading: Promise<void> | null = null
let live: { pubkey: string; close: () => void } | null = null

function viewer(): { relayUrl: string; token: NonNullable<ReturnType<typeof heldToken>> } | null {
  const token = heldToken()
  if (!hasRelay || !RELAY_URL || !token) return null
  return { relayUrl: RELAY_URL, token }
}

function publish(): void {
  snapshot = { ready: held.ready, pubkey: held.pubkey, told: [...held.told.values()], roots: [...held.roots.values()], changes: [...held.changes.values()] }
  for (const listener of listeners) listener()
}

const signalsOf = (events: Iterable<SignedEvent>) =>
  [...new Set([...events].flatMap((event) => (event.kind === 1851 ? event.tags.filter((tag) => tag[0] === 'a' && tag[1]?.startsWith('30852:')).map((tag) => tag[1]) : [])))]

const LIST_ADDRESS = /^3085[01]:[0-9a-f]{64}:[^:]+$/

/** The files told adds list a signal on (a project, an issue; §6.14), and the signal ids they list. */
function addsOf(events: Iterable<SignedEvent>): { lists: string[]; ds: string[] } {
  const lists = new Set<string>()
  const ds = new Set<string>()
  for (const event of events) {
    const listed = event.kind === 1851 ? listedSignals(event) : []
    const list = event.tags.find((tag) => tag[0] === 'a')?.[1]
    // Only a file's address is asked for: one malformed `a` must not spoil the one request every told line waits on.
    if (listed.length === 0 || !list || !LIST_ADDRESS.test(list)) continue
    lists.add(list)
    for (const d of listed) ds.add(d)
  }
  return { lists: [...lists], ds: [...ds] }
}

/**
 * What the told events name, in two reads side by side (the list read apart: the relay refuses a read whose filters
 * ask different `fields`): for a delete, the signal's first record and every change on it; for an
 * add (HIGH-8), the signals it lists (by id: the entry names no marker) and their changes, every entry naming them on
 * those files (to know it is still the newest), and the files' first records with their newest changes (the list
 * read, for each one's team and title).
 */
async function readSignals(at: NonNullable<ReturnType<typeof viewer>>, mine: Held): Promise<void> {
  const signals = signalsOf(mine.told.values())
  const adds = addsOf(mine.told.values())
  if (signals.length === 0 && adds.ds.length === 0) return
  const filters: Record<string, unknown>[] = []
  // The lists' own records go in a read of their own: the relay refuses a read whose filters ask different `fields`
  // (SPEC §6.13), and Peek's copy answered them only on a second read, so a cold Desk lost every add (HIGH-8).
  const listReads: Record<string, unknown>[] = []
  if (signals.length > 0) {
    const authors = [...new Set(signals.map((signal) => signal.split(':')[1]))]
    const ds = [...new Set(signals.map((signal) => signal.split(':')[2]))]
    filters.push({ kinds: [30852], authors, '#d': ds, limit: signals.length * 2 }, { kinds: [1851], '#a': signals, limit: 500 })
  }
  if (adds.ds.length > 0) {
    filters.push(
      { kinds: [30852], '#d': adds.ds, limit: adds.ds.length * 4 },
      { kinds: [1851], '#O': adds.ds, limit: 500 },
      { kinds: [1851], '#a': adds.lists, '#o': adds.ds, limit: 500 },
    )
    const byKindAuthor = new Map<string, { kind: number; pubkey: string; ds: string[] }>()
    for (const list of adds.lists) {
      const [kind, pubkey, d] = list.split(':')
      const group = byKindAuthor.get(`${kind}:${pubkey}`) ?? { kind: Number(kind), pubkey, ds: [] }
      group.ds.push(d)
      byKindAuthor.set(`${kind}:${pubkey}`, group)
    }
    for (const { kind, pubkey, ds } of byKindAuthor.values()) listReads.push({ kinds: [kind], authors: [pubkey], '#d': ds, limit: ds.length, fields: 'newest' })
  }
  const query = viewerQuery(at.relayUrl, at.token)
  const [named, lists] = await Promise.allSettled([query(filters), listReads.length ? query(listReads) : Promise.resolve([])])
  if (named.status === 'rejected') throw named.reason
  if (held !== mine) return
  // A refused list read keeps the lists already held, so a busy relay does not drop the deletes the other read found.
  const kept = lists.status === 'fulfilled' ? [] : [...mine.roots.values()].filter((event) => LIST_KINDS.has(event.kind))
  if (lists.status === 'rejected') console.warn('[told] could not read the lists your signals are on:', lists.reason)
  // Each read asks for everything the told events name, so it replaces the last: a project or issue deleted since (the
  // list read leaves it out) or no longer readable stops naming anything (§6.14).
  mine.roots.clear()
  mine.changes.clear()
  for (const event of [...named.value, ...(lists.status === 'fulfilled' ? lists.value : kept)]) (event.kind === 1851 ? mine.changes : mine.roots).set(event.id, event)
}

/** The files a signal is listed on: a project or an issue (§6.14). */
const LIST_KINDS = new Set([30850, 30851])

/** An add heard live is read again a little later: Ship titles an issue made from a To-do just after it lists it. */
const ADD_REREAD_MS = 5_000

function read(): Promise<void> {
  const at = viewer()
  if (!at) return Promise.resolve()
  if (held.pubkey !== at.token.pubkey) {
    live?.close()
    live = null
    held = fresh(at.token.pubkey)
    reading = null
  }
  if (reading) return reading
  const mine = held
  mine.readAt = Date.now()
  reading = (async () => {
    try {
      const events = await viewerQuery(at.relayUrl, at.token)([{ ...toldFilter(at.token.pubkey), limit: TOLD_READ }])
      if (held !== mine) return
      for (const event of events) mine.told.set(event.id, event)
      await readSignals(at, mine)
      if (held !== mine) return
      mine.ready = true
      publish()
    } catch (error) {
      console.warn('[told] could not read what tells you:', error)
    } finally {
      if (held === mine) reading = null
    }
  })()
  return reading
}

/** The told filter kept open from the stored read on: a delete heard is followed by a read of its signal. */
async function watchLive(): Promise<void> {
  const at = viewer()
  if (!at || users === 0) return
  const pubkey = at.token.pubkey
  if (live?.pubkey === pubkey) return
  const client = getLiveClient(at.relayUrl)
  if (!client) return
  // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-request-kept-open-hears-what-asking-again-would-return.md
  const namesTeams = await relayNamesTeams(peekRelay()).catch(() => true)
  if (held.pubkey !== pubkey || users === 0 || live?.pubkey === pubkey) return
  const filter: Record<string, unknown> = { ...toldFilter(pubkey), since: Math.floor((held.readAt || Date.now()) / 1000) }
  if (namesTeams) {
    const teams = heldFolderIds()
    if (teams.length === 0) return
    filter['#h'] = [...teams].sort()
  }
  const mine = held
  const sub = client.relay.subscribe([filter], (event) => {
    if (held !== mine || mine.told.has(event.id)) return
    mine.told.set(event.id, event)
    const now = viewer()
    if (now) void readSignals(now, mine).then(publish, () => publish())
    if (addsOf([event]).ds.length > 0) {
      setTimeout(() => {
        const later = viewer()
        if (later && held === mine) void readSignals(later, mine).then(publish, () => publish())
      }, ADD_REREAD_MS)
    }
  })
  live = { pubkey, close: () => sub.close() }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const current = () => snapshot

function start(): () => void {
  users += 1
  if (users === 1) void read().then(() => void watchLive())
  return () => {
    users -= 1
    if (users > 0) return
    live?.close()
    live = null
  }
}

function refresh(): void {
  if (users === 0 || Date.now() - held.readAt < READ_AGAIN_AFTER_MS) return
  void read().then(() => void watchLive())
}

const noSubscribe = () => () => {}
const nothing = () => EMPTY
const NONE: readonly ToldDelete[] = []

/**
 * Your signals someone else deleted that are still deleted, and those someone else added to a project or made into an
 * issue (HIGH-8), newest first, each with the page it was marked on. Not `enabled`, it reads nothing.
 */
export function useToldMe(enabled = true): readonly ToldDelete[] {
  useEffect(() => (enabled ? start() : undefined), [enabled])
  useRefreshTriggers(refresh, { enabled: hasRelay && enabled, interval: false })
  const source = useSyncExternalStore(enabled ? subscribe : noSubscribe, enabled ? current : nothing, enabled ? current : nothing)
  const profiles = useWorkspaceProfiles()
  return useMemo(() => {
    const me = source.pubkey
    if (!source.ready || !me || source.told.length === 0) return NONE
    // You marked it, or your agent did: its profile names you as its owner.
    const ownerOf = new Map((profiles ?? []).map((profile) => [profile.pubkey, profile.owner] as const))
    const isMine = (pubkey: string) => pubkey === me || ownerOf.get(pubkey) === me
    return [...toldDeletes(source.told, source.roots, source.changes, me, isMine), ...toldAdds(source.told, source.roots, source.changes, me, isMine)].sort(
      (a, b) => b.at - a.at,
    )
  }, [source, profiles])
}

/** Test seam: forget everything held and close what is open. */
export function resetToldMeForTests(): void {
  live?.close()
  live = null
  held = fresh(null)
  snapshot = EMPTY
  reading = null
  users = 0
}
