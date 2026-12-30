/**
 * Reading and acting on another app's objects, from the browser (PEEK-106).
 *
 * This replaces `convex/nostr/foreign.ts` and `convex/nostr/act.ts` outright.
 * Neither had any business being on the backend: `foreign.ts` said so in its own
 * header — *"All the logic lives in `projection.ts`, which takes a query
 * function and knows nothing about Convex. This file supplies the authenticated
 * bridge and nothing else."* Once the browser can supply that bridge, the file
 * has nothing left to do, and `act.ts` is the same story with a publish on the
 * end.
 *
 * Nothing is persisted by any of this. A resolved widget is drawn and forgotten,
 * so there was never a Convex row involved — only a relay read that happened to
 * be made from the wrong place.
 *
 * **Everything here reads and signs as the signed-in viewer**, which is not a
 * preference. The relay is NIP-98 gated on every route and answers a non-member
 * with `403 relay_membership_required`, so the person looking at the object is
 * the only identity guaranteed to see it. There is no fallback: Peek holds no
 * keys, and a service credential would be a member of nothing.
 */
import type { ReadLane } from '@estiva-app/platform'
import type { StoredToken } from '@/auth/estivaId'
import { fallbackKinds, rememberRouteWords, routeWordsOf, type RouteWords } from '@/lib/objectUrl'
import { DELETED_FIELD } from '@/lib/fileControls'
import { listsFile } from '@/lib/listing'
import { isStartConversation, type CreatableKindRead } from '@/lib/liveAction'
import { BLOCK_ANCHOR_TAG, KIND, highlightChangeEvent, parseProfile, QUOTE_TAG, type SignedEvent } from '@estiva-app/protocol'

/** NIP-29 channel metadata — Peek's Topic. Its `d` is the channel uuid. */
export const KIND_TOPIC = 39000
/** NIP-29 channel message — what a Peek message is on the wire. */
const KIND_MESSAGE = 9
import { publishSigned, queryRelay, queryRelayTimes, queryRelayWithMatches, signViaEstivaId, type AskLane } from './bridge'
import { readFromCopy } from './deviceCopy'
import { readFrom, type ReadSource } from './readFrom'
import { allOrEach, MAX_FILTERS_PER_REQ } from '@estiva-app/platform'
import { RelayReadError, waitingOut } from './relayRead'
import { rootOf } from './channelStreams'
import { dmChannelFilters, dmChannelsOf, dmConversationsOf, dmPeopleOf, KIND_CHANNEL_MEMBERS, unnamedDmsOf } from './dms'
import { profilesOf } from './workspacePeople'
import { folderDeletableOf, type FolderDeletable } from './folderDeletable'
import {
  decodeNevent,
  pointerToAddress,
  referenceToPointer,
  type AddressPointer,
  type UnsignedEvent,
  RELAY_BUSY_MESSAGE,
  toRenderTree,
  FILE_KINDS,
} from '@estiva-app/protocol'
import { SignRefused, SignerNoAnswer, SignerTokenExpired } from '@estiva-app/identity'
import {
  ARCHIVED_FIELD,
  SUMMARY_FIELD,
  KIND_BARE_FILE,
  KIND_NAMED_FILE,
  KIND_CHANNEL_METADATA,
  linkReader,
  urlPatternsOf,
  blockUrlOf,
  actionAppliesTo,
  buildActionEvents,
  KIND_FOLDER_STATE,
  folderOf,
  createPeopleCache,
  createProjectionCache,
  resolveFolderProject,
  resolveFolderContents,
  listFolders,
  resolveForeignEvent,
  resolveForeignObject,
  resolveForeignObjects,
  resolveManifest,
  readAllManifests,
  followManifests,
  type ManifestFollower,
  ADDED_APPS_FILTER,
  fromAddedApps,
  projectEvents,
  resolveActingManifest,
  resolveParents,
  topLevelFolders,
  type FolderContents,
  type FolderSummary,
  type FolderProject,
  type ForeignObject,
  type People,
  type PeopleFn,
  type ResolvedAction,
  type QueryFn,
  type ConversationMessage,
  type UnsignedActionEvent,
  conversationsOf,
  threadsOf,
  type Threads,
  planCreateFolder,
  planDeleteFolder,
  type MovableFile,
  planMoveFromFolders,
  readMoveRefusal,
  listedBeneath,
  planRenameFolder,
  planUnlistFile,
  planArchiveFolder,
  planListInTopic,
  planRemoveFromTopic,
  topicList,
  topicLists,
  writeArrangement,
  type ArrangedFile,
  type WriteArrangementArgs,
  type ListedFile,
  type ActivityFile,
  type ActivityTopic,
  type TopicActivity,
  readTopicActivity,
  archiveImpact,
  createLoadQuery,
  withTimes,
  catchingUpLists,
  type TimesFn,
  type ArchiveImpact,
  type ArchiveReadOptions,
  type FolderRef,
  fileCandidates,
  resolveForeignRoots,
  searchFileReferences,
  type LinkReader,
  type OwnPlace,
  openFile,
  listsField,
  prevOf,
  writeChange,
  createFile,
  TEXT_FIELD,
} from '@estiva-app/interop'
import { sayAppsChanged } from '@/platform/appsChanged'
import { getLiveClient } from './liveTopics'
import { DOCUMENT_KIND, ISSUE_KIND, PROJECT_KIND, searchedKinds, searchedNamedTypes, TOPIC_KIND } from './projectFields'
import { refusalReason, type ReferenceCandidate } from '@estiva-app/conversation'

export interface ActResult {
  ok: boolean
  reason?: string
}

const fail = (reason: string): ActResult => ({ ok: false, reason })

/** Relay reads as the viewer. Their pubkey comes off the stored token, so no
 *  JWT parsing is needed here — the backend had to do that only because it was
 *  handed a bare string.
 *
 *  **Throws on a failed read rather than returning `[]`** (PEE-10). This line
 *  used to be `(await queryRelay(…)).events`, discarding `ok` and `reason` — so
 *  a refused read arrived at the caller as an empty array, indistinguishable
 *  from a successful read that found nothing. Every "empty panel that actually
 *  means refused" in this app started here, one layer below where it was
 *  visible. Callers that must degrade quietly catch it explicitly, which is
 *  better than the information never existing. */
/**
 * {@link viewerQuery} for what a screen draws first (ALO-14): a read that fits one REQ goes in the first-page lane
 * (PEE-7), past the pacer and into the room the shaper keeps; a wider one — a Folder listing's archive reads grow with
 * the Folders — takes a click's slot, since a first-page read takes none and the slots are what keep the relay's
 * per-connection queue from filling.
 */
export function firstReadQuery(relayUrl: string, token: StoredToken): QueryFn {
  const first = viewerQuery(relayUrl, token, 'first')
  const click = viewerQuery(relayUrl, token)
  return withTimes((filters) => (filters.length <= MAX_FILTERS_PER_REQ ? first : click)(filters), timesAsViewer(relayUrl, token))
}

/**
 * The relay's times read (SPEC §6.13, `"fields": "times"`) as this viewer. It rides on every query Peek hands interop
 * (`withTimes`), so a file the list read leaves out, a deleted one, is read by its current changes and still says who
 * deleted it, never by every change it ever had (aa0ddf0c).
 */
/** Whether somebody waits on the read: what is loaded ahead is nobody's, until the person joins it (a lane that now answers `click`). */
const waitedOn = (lane: AskLane | (() => AskLane)) => {
  const now = typeof lane === 'function' ? lane() : lane
  return now !== 'ahead' && now !== 'post'
}

function timesAsViewer(relayUrl: string, token: StoredToken, lane: AskLane | (() => AskLane) = 'click'): TimesFn {
  const waits = () => waitedOn(lane)
  return (filters) => waitingOut(() => queryRelayTimes(relayUrl, filters, token.accessToken, token.pubkey, lane), { waits })
}

export function viewerQuery(relayUrl: string, token: StoredToken, lane: AskLane | (() => AskLane) = 'click'): QueryFn {
  const asked = () => waitedOn(lane)
  // A list read asked again is caught up from the copy (`queryRelay`, platform 0.14), so a Folder finds its projects in
  // the workspace project list rather than by the relay's own `#buzz-channel` tag (THE-11, SPEC §6.13).
  return catchingUpLists(
    withTimes(
      (filters) =>
        waitingOut(
          async () => {
            const result = await queryRelay(relayUrl, filters, token.accessToken, token.pubkey, lane)
            if (!result.ok) throw new RelayReadError(result.reason ?? 'unknown')
            return result.events
          },
          { waits: asked },
        ),
      timesAsViewer(relayUrl, token, lane),
    ),
  )
}

/** The pacer lane a read from `source` waits in: `ahead` for Desk's loader (PEE-5), every other relay read a click's. */
const laneOf = (source: ReadSource): ReadLane => (source === 'ahead' ? 'ahead' : 'click')

/**
 * One load of Folder reads (APP-2): a Folder listing and the Folders' contents
 * read through the same one ask the relay for each file's changes once between
 * them, and join a read already in flight. Make one per load — the Desk's
 * listing and the Folders it reads ahead, a write's read-back of the Folders on
 * screen, a dialog's listings — and drop it, so the next load reads afresh.
 * Never held past the load: it never sees a change made after its read.
 */
export function folderLoadAsViewer(relayUrl: string, token: StoredToken, source: ReadSource = 'relay'): QueryFn {
  return createLoadQuery(viewerQuery(relayUrl, token, laneOf(source)))
}

/**
 * {@link viewerQuery} against the copy on the device (PEE-2). A read the copy
 * cannot answer throws, as a refused one does: the copy is a head start, and
 * what it does not hold the relay answers.
 */
export function copyQuery(relayUrl: string, token: StoredToken): QueryFn {
  // No times read: the copy paints without a round trip, offline too. A deleted file or parent reads as not the
  // copy's there, and the relay read that follows it answers it by its current changes (aa0ddf0c). Marked as the relay
  // query is, so a listing asks the same reads of both (THE-11). A list read (`fields`) the copy holds is answered by
  // its last answer, so a reopen's listing, and the teams read after it, start from the copy (THE-13).
  return catchingUpLists(async (filters) => {
    const result = await readFrom('copy', relayUrl, filters, token.accessToken, token.pubkey)
    if (!result.ok) throw new RelayReadError(result.reason ?? 'unknown')
    return result.events
  })
}

/** The relay, in the lane a read waits in, or the copy on the device. */
export type ReadFrom = 'copy' | AskLane | (() => AskLane)
const queryFrom = (from: ReadFrom, relayUrl: string, token: StoredToken): QueryFn =>
  from === 'copy' ? copyQuery(relayUrl, token) : viewerQuery(relayUrl, token, from)

/**
 * Profiles already looked up this session (FEE-1), now from the runtime.
 *
 * A topic with ten reference widgets resolves ten times, each asking who the
 * same handful of people are. Module scope rather than per-call, so the sidebar
 * and every widget in the conversation share one answer — and so the store
 * outlives `viewerQuery`, which is rebuilt per call because it carries the
 * viewer's token.
 *
 * The implementation was here and is now `@estiva-app/interop`'s (SHA-16),
 * unchanged: one batched lookup for the whole unknown set, and a miss expiring
 * much sooner than a hit — a hit is a name and names change rarely, a miss is
 * somebody who has not finished setting up their Estiva ID, which is precisely
 * the person whose name is about to arrive (PEE-3). Ship needed the same
 * behaviour, and a second consumer is what moves something out of one app
 * rather than duplicating it. Its tests moved with it.
 */
const profiles = createPeopleCache()

const cachedPeople = (query: QueryFn): PeopleFn => profiles.viaRelay(query)

/**
 * Manifests already resolved this session — interop's `ProjectionCache`, owned
 * here because interop refuses to own it ("invisible global state"), and at
 * module scope for the reason `profiles` is: the tree, the listing and every
 * widget in a conversation ask about the same three apps.
 *
 * Nothing in Peek passed one until FOL-21 measured the Folder tree against
 * production: opening a fold cost 13 `POST /query` and expanding a project row
 * 8, cold and warm identical, because every resolve re-fetched each app's
 * manifest — two POSTs per app, per call — against a meter of 300 a minute
 * (`scripts/probe-fol21-tree-cost.ts`). With this, the same fold is 3 and the
 * same row 2. Only the manifest is remembered: the object, its changes, its
 * comments and its children are what a refresh exists to notice.
 *
 * For an hour, not interop's five minutes (PER-11): a changed manifest is heard
 * on the live socket and put here (`followAppsAsViewer`, ANE-4), so the age
 * matters only to what is not a manifest. At five minutes it cost an idle Desk 12 of its 28 requests
 * every five minutes, measured on production after PER-10: the recommendation
 * and the manifest, for each of six apps, every window. At an hour that is the
 * same 12 once an hour.
 */
const manifests = createProjectionCache(60 * 60_000)

/**
 * Resolve a `nostr:naddr…` into a renderable widget.
 *
 * `null` when it cannot be resolved — a broken reference in a message degrades
 * to plain text rather than breaking the message.
 *
 * That includes a relay read that failed, which is why the catch is here and
 * explicit: `viewerQuery` now throws so the *sidebar* can tell a refusal from
 * an empty Folder, and this path deliberately does not want to know. A
 * reference widget is inline in somebody's sentence; the worst thing it can do
 * is turn a message into an error.
 */
/**
 * Every app's published manifest, read once for the session: the URL shapes
 * the link reader matches a pasted link against, and the route words Peek
 * draws its own links with.
 *
 * One query answers it for the whole ecosystem — `kind:31990` is global, so
 * this is the registry, and there is no service to keep alive (RFC 0.5 §7.5).
 * Kept because a conversation full of links would otherwise ask once per
 * link, and the answer changes only when an app does, which the tab hears
 * (`followAppsAsViewer`).
 */
let manifestsRead: Promise<SignedEvent[]> | null = null

/** The one link reader, for the viewer it reads as (PEEKM-7): its answers are what that viewer can read. */
let links: { viewer: string; token: StoredToken; reader: LinkReader } | null = null

/** Forget the cached manifests and the link reader. Only tests call it today. */
export function forgetUrlShapes(): void {
  manifestsRead = null
  links = null
  manifests.clear()
}

function urlManifests(query: QueryFn): Promise<SignedEvent[]> {
  if (manifestsRead) return manifestsRead
  // The same sweep every resolve reads its manifests from (`manifests`, THE-4): one question for the session where
  // a reopen asked it five times.
  const read = readAllManifests(query, manifests).then((answer) => {
    const found = [...answer]
    // The same read answers which words Peek writes and routes (FOL-39, LIN-3);
    // `filePath` reads the registry in render, where it cannot await this. An
    // empty read is asked again (below), so it is not remembered as the words.
    // Nor is one that was still out when the apps changed: what was heard since is newer.
    if (found.length > 0 && manifestsRead === read) {
      rememberRouteWords(routeWordsOf(found))
      follower?.heard(found)
    }
    return found
  })
  manifestsRead = read
  // A failed read must not poison the session, nor an empty one (a relay still
  // starting, a read that raced sign-in): the next link asks again, as
  // interop's reader does with its own read. Kept, `[]` would leave every app
  // link a plain link until a reload.
  read.then(
    (found) => {
      if (found.length === 0 && manifestsRead === read) manifestsRead = null
    },
    () => {
      if (manifestsRead === read) manifestsRead = null
    },
  )
  return read
}

let follower: ManifestFollower | null = null

/**
 * The first read of a page load may be the copy on the device with what is newer, which cannot see a manifest that was
 * taken back while the tab was closed. The same question asked again is compared in full, so it is, once the open is over.
 */
const RECHECK_MS = 30_000

/**
 * Follow the workspace's apps for as long as the tab is open (ANE-4; SPEC §2.1, §7): an app that is added, removed or
 * publishes again is drawn as it is now, with no reload. One request on the tab's own connection, so an idle tab asks
 * nothing. `viewer` answers the newest token, or null while there is none.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-app-counts-only-once-the-workspace-adds-it.md
 */
export function followAppsAsViewer(relayUrl: string, viewer: () => StoredToken | null): () => void {
  const client = getLiveClient(relayUrl)
  if (!client) return () => {}
  const mine = followManifests({
    subscribe: (filters, onEvent, options) => client.relay.subscribe(filters, onEvent, options),
    connected: () => client.state() === 'live',
    query: async (filters) => {
      const token = viewer()
      if (!token) throw new Error('Signed out: the apps are read when there is a viewer again.')
      return viewerQuery(relayUrl, token)(filters)
    },
    caches: [manifests],
    changed: (now) => {
      const found = [...now]
      manifestsRead = Promise.resolve(found)
      rememberRouteWords(routeWordsOf(found))
      links?.reader.askAgain(found)
      sayAppsChanged()
    },
  })
  follower?.stop()
  follower = mine
  manifestsRead?.then((found) => mine.heard(found)).catch(() => {})
  const recheck = setTimeout(() => void mine.check(), RECHECK_MS)
  return () => {
    clearTimeout(recheck)
    mine.stop()
    if (follower === mine) follower = null
  }
}

async function urlShapes(query: QueryFn) {
  return (await urlManifests(query)).flatMap((manifest) => urlPatternsOf(manifest))
}

/**
 * The viewer's link reader (PEEKM-7): what a pasted app link names, its chip,
 * its card and the `a`/`q`/`part` a send earns for it, the same in every app
 * (interop's `linkReader`). One per viewer, made again when the viewer
 * changes: an answer is what that viewer can read, so another sign-in starts
 * with none. A renewed token reads on in the same reader.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-edit-says-what-the-message-links-now.md
 */
export function linkReaderAsViewer(relayUrl: string, token: StoredToken): LinkReader {
  const viewer = `${relayUrl}|${token.pubkey}`
  if (links?.viewer === viewer) {
    links.token = token
    return links.reader
  }
  // Each read goes with the newest token handed in.
  const query: QueryFn = withTimes(
    (filters) => viewerQuery(relayUrl, current.token)(filters),
    (filters) => timesAsViewer(relayUrl, current.token)(filters),
  )
  // No retries of the reader's own: `askLinks` (src/api/foreign.ts) rests a failed link and says when to ask again.
  const current = { viewer, token, reader: linkReader({ query, manifests: () => urlManifests(query), retries: 0 }) }
  links = current
  return current.reader
}

/**
 * The route words the manifests declare — FOL-39. One read, cached with the
 * shapes; `App` asks once so links are the short form from the first render
 * after it. Throws for an outage the way every viewer read does.
 */
export async function routeWordsAsViewer(relayUrl: string, token: StoredToken): Promise<RouteWords> {
  return routeWordsOf(await urlManifests(viewerQuery(relayUrl, token)))
}

/**
 * The address of the file a `/<word>/<slug>-<d>` route names, or null —
 * FOL-37 for a bare file, FOL-39 for every declared shape.
 *
 * The short route carries only the `d`, and a NIP-33 address also needs the
 * author. This is the one `#d` query that recovers it, on the same footing as
 * the link reader's (`linkReaderAsViewer`): one `(kind, pubkey)` must hold the `d`
 * over the word's kinds, and two holders answer nothing. A word no manifest declares is resolved over every kind any of them
 * does and every file kind (§7.7 rule 4) — and never as a bare `#d`, because a Folder's 39000 and
 * its 30890 share one uuid (§7.4's correction) and a bare `#d` could answer
 * with either. The `d` is returned as given rather than read back off the
 * event, so the address the page then resolves is the one the link named.
 *
 * Throws a `RelayReadError` rather than answering null for an outage: the
 * page tells "nothing has this `d`" apart from "the relay could not be asked",
 * the way `useForeignConversation` does for the resolve that follows.
 */
export async function fileAddressAsViewer(
  word: string,
  identifier: string,
  relayUrl: string,
  token: StoredToken,
  lane: AskLane = 'click',
): Promise<string | null> {
  const query = viewerQuery(relayUrl, token, lane)
  const words = routeWordsOf(await urlManifests(query))
  const kinds = words.byWord[word.toLowerCase()] ?? fallbackKinds(words)
  // Asks for one more than one author can hold: a `d` two authors hold names nothing (§13.1, OPT-19), as the
  // pasted-link readers below — `limit: 1` would open whichever answered first, so a member who published the same
  // `(kind, d)` later could take the page a link opens (LTX-6 security review).
  return oneFileOf(await query([{ kinds: [...kinds], '#d': [identifier], limit: kinds.length + 1 }]), identifier, query)
}

/**
 * The address of the one file these records of a `d` are, or null when they name no one file: two authors hold it, or
 * kinds a file never changes between. One author's file that changed its form (a To-do that became an issue) holds its
 * `d` under both kinds, and is what it is now (§6.15).
 */
async function oneFileOf(found: readonly SignedEvent[], d: string, read: QueryFn): Promise<string | null> {
  const [first] = found
  if (!first || found.some((held) => held.pubkey !== first.pubkey)) return null
  if (found.every((held) => held.kind === first.kind)) return `${first.kind}:${first.pubkey}:${d}`
  if (found.some((held) => !FILE_KINDS.includes(held.kind) || held.kind === PROJECT_KIND)) return null
  return (await openFile(read, { kind: first.kind, pubkey: first.pubkey, d }, { text: false }))?.address ?? null
}

/**
 * A file the viewer is publishing, drawn as its resolve will answer once the
 * relay holds it (PEE-6): the same manifest and the same projection, from the
 * event in hand rather than from a read — so its title, Folder and actions are
 * there before the write is. The manifest is memoised, so this usually reads
 * nothing; with no comments, children or people, as `projectEvents` says.
 */
export async function projectOwnFileAsViewer(event: SignedEvent, relayUrl: string, token: StoredToken): Promise<ForeignObject | null> {
  const identifier = event.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''
  const manifest = await resolveManifest({ kind: event.kind, pubkey: event.pubkey, identifier, relays: [] }, viewerQuery(relayUrl, token), manifests)
  if (!manifest) return null
  return projectEvents([event], () => manifest)[0] ?? null
}

/**
 * The `a`, `q` and `part` tags a message's words earn for what they name
 * (SPEC §13.1, §13.6.1): every `nostr:` reference and every app link the
 * viewer's link reader answers, less the comment's own file (its `A`) and
 * the message it replies to (its `e`). A URL in code names nothing, and
 * `[A](B)` names B. A link not answered within the reader's wait earns
 * nothing; the body keeps it.
 *
 * An edit carries the same `a` and `q` set its new words earn, and no
 * `part`: it says what the message links now. A person is never here —
 * `p` and `urgent` stay as the send wrote them.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-edit-says-what-the-message-links-now.md
 */
export function linkTagsAsViewer(
  body: string,
  own: OwnPlace,
  relayUrl: string,
  token: StoredToken,
  options: { edit?: boolean; waitMs?: number } = {},
): Promise<string[][]> {
  // A file of a base type is named by its id as well (SPEC §6.4): a mention or a block link of a project.
  return linkReaderAsViewer(relayUrl, token).tagsFor(toRenderTree(body, 'marker'), own, options)
}

/**
 * The link that opens one block of an object in the app that owns it, from
 * that app's own `urls` shape — undefined until the app declares a `<block>`
 * fragment, when the caller links to the whole object instead.
 */
export async function blockLinkAsViewer(
  target: { address: string; title?: string; block: string },
  relayUrl: string,
  token: StoredToken,
): Promise<string | undefined> {
  const [kind, , d] = target.address.split(':')
  if (!d) return undefined
  try {
    const shapes = await urlShapes(viewerQuery(relayUrl, token))
    return blockUrlOf(shapes, { kind: Number(kind), d, title: target.title, block: target.block })
  } catch (error) {
    if (error instanceof RelayReadError) return undefined
    throw error
  }
}

export async function resolveObjectAsViewer(
  reference: string,
  relayUrl: string,
  token: StoredToken,
  /**
   * `archivedWith` for the page a link opens (FOL-46): it draws "Archived with
   * its project", which costs a read of the parent. Every widget and card
   * resolve leaves it off, so a refresh tick pays nothing new.
   */
  options?: ArchiveReadOptions,
  /**
   * `ahead` for Desk's loader (PEE-5). A refused read then throws rather than
   * answering `null`: held, a `null` would draw the click as "not found".
   */
  lane: ReadLane = 'click',
  /**
   * `throw` for a file's own page (PRI-15): a read the relay never answered (`unreachable`, `silent`) throws, so the
   * page says it could not be read and reports it, and only a refusal or nothing found answers `null`, which the page
   * draws as a file you cannot open. A widget keeps `null` for both.
   */
  outages: 'null' | 'throw' = 'null',
): Promise<ForeignObject | null> {
  const query = viewerQuery(relayUrl, token, lane)
  try {
    /*
      A pasted app URL is a reference too (PRO-15).

      Taken here rather than at each call site so every surface that already
      renders an `naddr` — a message, a thread reply, a comment — renders a
      pasted link with no further wiring. The viewer's link reader answers
      null for a URL no manifest claims, and null is what the widget draws
      nothing for, so an ordinary link is unaffected. A URL that names an
      event — a message, a thread's root comment — takes the event path below
      (FOL-38); before that, its id was put to a `#d` query and found nothing.
    */
    if (/^https?:\/\//i.test(reference)) {
      // The reader rejects with a plain Error while no manifest has been read
      // (it asks again later); here that is a link that names nothing yet, so
      // an ordinary link, as before PEEKM-7. A refused read keeps its lane's
      // meaning below.
      const value = await linkReaderAsViewer(relayUrl, token)
        .answerOf(reference)
        .then(
          (found) => found.value,
          (error: unknown) => {
            if (error instanceof RelayReadError) throw error
            return null
          },
        )
      if (!value) return null
      if (!value.includes(':')) return await resolveForeignEvent(value, query, cachedPeople(query), manifests)
      return await resolveForeignObject(value, query, cachedPeople(query), 0, manifests, options)
    }
    /*
      A message is an event, not an address (RIC-11).

      `resolveForeignObject` takes an `naddr` or a `<kind>:<pubkey>:<d>` and
      nothing else — a `kind:9` has no `d`, so it cannot be spelled that way and
      `referenceToPointer` throws on its `nevent`. PRO-11 built the counterpart
      for exactly this case and nothing called it: a mention of a message in a
      body reached this function, threw, was caught below and drew as its own
      shortened URI, which is the "never blank" rule doing its job over a gap
      rather than a resolution. Dispatched by form, so every surface that
      already resolves a reference resolves a message with no further wiring.
    */
    if (isEventReference(reference)) {
      return await resolveForeignEvent(reference, query, cachedPeople(query), manifests)
    }
    // A file is opened by the relay's open read: its current fields and text, not its history (ALO-6, ALO-13).
    // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/opening-a-file-reads-its-current-text-not-its-history.md
    return await resolveForeignObject(reference, query, cachedPeople(query), 0, manifests, options)
  } catch (error) {
    // A busy server or the limit is not "nothing there": it goes on, so a file opened then says to wait, not that it
    // could not be read, and draws by itself once a read answers (Miky, 8 Dec; Ship issue 37b768b1).
    const unanswered = error instanceof RelayReadError && (error.kind === 'unreachable' || error.kind === 'silent')
    if (outages === 'throw' && unanswered) throw error
    if (error instanceof RelayReadError && lane !== 'ahead' && error.kind !== 'busy' && error.kind !== 'rate_limited') return null
    throw error
  }
}

/**
 * The objects drawn from the copy on the device, until the relay's answer
 * replaces them. Marked by identity: every consumer passes the object as it was
 * resolved, and one rebuilt from it is no longer known to come from the copy.
 */
const drawnFromCopy = new WeakSet<ForeignObject>()

/** Whether this object came from the copy on the device rather than from the relay (PEE-4). */
export function isFromCopy(object: ForeignObject): boolean {
  return drawnFromCopy.has(object)
}

/**
 * Nothing publishes over the copy (PEE-2): an edit started from it would write
 * its older value over a newer one. Until the relay's answer replaces it, an
 * object from the copy offers a comment, which overwrites nothing, and its
 * pickers — a status, an assignee — so its card can be used at once. A pick
 * there is one value, and the card sends it only once the relay has answered,
 * and only if the field still holds what the card showed; otherwise it is
 * undone with a note (Miky, 2026-10-16, kickoff of "A Ship issue's card drawn
 * from the copy has its controls at once"). Text, a move and an archive still
 * wait for the relay.
 */
function drawOnly(object: ForeignObject | null): ForeignObject | null {
  if (!object) return null
  const pick = (action: ResolvedAction) =>
    (action.control === 'select' || action.control === 'pubkey') &&
    !!action.field &&
    !action.format &&
    action.field !== ARCHIVED_FIELD &&
    // A delete declared as a change of `deleted` (ALO-6) waits for the relay, as an archive does.
    action.field !== DELETED_FIELD &&
    action.field !== object.parentField
  const drawn = { ...object, actions: (object.actions ?? []).filter((action) => action.id === 'comment' || pick(action)) }
  drawnFromCopy.add(drawn)
  return drawn
}

/**
 * The query a read from the copy on the device runs on, with people and
 * manifest caches of its own: what the copy lacks must not be held as a miss or
 * a failure the relay's answer would then wait out (PEE-2).
 */
function fromCopy(relayUrl: string, token: StoredToken) {
  const query = copyQuery(relayUrl, token)
  return { query, people: createPeopleCache().viaRelay(query), cache: createProjectionCache(0) }
}

/**
 * {@link resolveObjectAsViewer} for a file or a message, answered by the copy
 * on the device (PEE-4) — the same reads, so what the relay resolved before
 * resolves the same way. Undefined when the copy cannot answer it: a link, or
 * what it does not hold whole, which only the relay can call missing.
 */
export async function resolveObjectFromCopy(
  reference: string,
  relayUrl: string,
  token: StoredToken,
  options?: ArchiveReadOptions,
): Promise<ForeignObject | undefined> {
  if (/^https?:\/\//i.test(reference)) return undefined
  const { query, people, cache } = fromCopy(relayUrl, token)
  try {
    if (isEventReference(reference)) return drawOnly(await resolveForeignEvent(reference, query, people, cache)) ?? undefined
    return drawOnly(await resolveForeignObject(reference, query, people, 0, cache, options)) ?? undefined
  } catch {
    return undefined
  }
}

/**
 * `[`'s search tier (PEE-21): the files whose current title holds `text`, as
 * this viewer can read them. Waits out the relay's per-minute limit, as every
 * read a person asks for does (`viewerQuery`): refused and given up on, it left
 * ⌘K with no file and no word why (PEE-129). Rejects on any other refusal,
 * which the search answers as no hits for a while.
 */
export async function searchFileReferencesAsViewer(text: string, relayUrl: string, token: StoredToken): Promise<ReferenceCandidate[]> {
  /*
    Files are read by the list read and found by a word in their current fields, as Ship's and Leaf's `[` find them;
    a deleted one is in no answer. A page by a word of its current title, summary or text.
    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/search-finds-a-file-by-the-words-of-its-current-fields.md
  */
  // `types`: highlights and Artifacts, each asked by its `#k`, as Leaf's ⌘K asks them (6d75ae75).
  const [searched, types] = await Promise.all([searchedKinds(), searchedNamedTypes()])
  const byFields = searched.length
    ? { kinds: [...searched], types, query: (filters: Record<string, unknown>[]) => waitingOut(() => queryRelayWithMatches(relayUrl, filters, token.accessToken, token.pubkey)) }
    : undefined
  return searchFileReferences(text, viewerQuery(relayUrl, token), { cache: manifests, ...(byFields ? { byFields } : {}) })
}

/**
 * `[`'s rows for files already in hand — a Folder's listing — or known only by
 * address — the files read recently, `at` each one's read marker (PEE-21).
 * Addresses are read as roots and changes alone: what a file is called now,
 * never its conversation.
 */
export async function fileCandidatesAsViewer(
  files: readonly ForeignObject[] | { addresses: readonly string[]; at: ReadonlyMap<string, number> },
  tier: number,
  relayUrl: string,
  token: StoredToken,
): Promise<ReferenceCandidate[]> {
  const query = viewerQuery(relayUrl, token)
  // Files are read by the list read: a deleted one is in no list. A card picked from here names its file by its id.
  // A deleted file is offered nowhere (SPEC §6.5).
  if (!('addresses' in files)) return fileCandidates(files.filter(live), tier, query, { cache: manifests })
  const objects = await resolveForeignRoots(files.addresses, query, manifests)
  return fileCandidates(objects.filter(live), tier, query, { cache: manifests, at: files.at })
}

/**
 * A set of references in one read — PER-10.
 *
 * `resolveObjectAsViewer` is a request per reference, and the sets Peek keeps
 * live re-read on every refresh: the Screener asked once per followed file,
 * every minute, and that was 144 of an idle Desk's 194 requests in five
 * minutes against a meter of 300 a minute that every tab shares. The addresses
 * here go to interop's `resolveForeignObjects` together — one POST for the set
 * and one people lookup. A pasted URL or an event reference has no address to
 * pool, so each keeps the single path, where a failure loses only its own
 * answer.
 *
 * **Throws `RelayReadError` when the pooled read is refused**, where the single
 * form answers null. A set re-read on a timer must be able to keep what it held
 * rather than blank every row at once; a caller that wants null catches it.
 *
 * From the copy (`source: 'copy'`), a set answers the files and messages the
 * copy holds whole and leaves the rest out — no key, not null, since the copy
 * not holding one says nothing about whether it exists. Only a lone file it
 * lacks, asked alone, throws.
 */
export async function resolveObjectsAsViewer(
  references: readonly string[],
  relayUrl: string,
  token: StoredToken,
  source: ReadSource = 'relay',
  /** `archivedWith`: also mark a file archived with an archived file above it — the Screener's rows (PEE-68). */
  options?: ArchiveReadOptions,
): Promise<Record<string, ForeignObject | null>> {
  const single = (reference: string) => /^https?:\/\//i.test(reference) || isEventReference(reference)
  const addresses = references.filter((reference) => !single(reference))
  if (source === 'copy') {
    // From the copy, files and messages: a link is drawn from the relay as before.
    const messages = references.filter(isEventReference)
    if (!addresses.length && !messages.length) return {}
    const fromCopy = copyQuery(relayUrl, token)
    // Its own people and manifest caches: what the copy lacks must not be held
    // as a miss or a failure the relay's answer would then wait out.
    const people = createPeopleCache().viaRelay(fromCopy)
    const cache = createProjectionCache(0)
    // A message the copy holds whole draws, as one in a topic does (PEE-4); the rest wait for the relay.
    const drawn = await Promise.all(
      messages.map((reference) =>
        resolveForeignEvent(reference, fromCopy, people, cache).then(
          (object) => (object ? { [reference]: object } : {}),
          () => ({}),
        ),
      ),
    )
    const found: Record<string, ForeignObject | null> = Object.assign({}, ...drawn)
    const all = addresses.length ? { ...found, ...(await filesFromCopy(fromCopy, people, cache, messages.length > 0)) } : found
    return Object.fromEntries(Object.entries(all).map(([reference, object]) => [reference, drawOnly(object)]))
  }
  const query = viewerQuery(relayUrl, token)
  // Every card on the screen in one read still, each file by the open read.
  const [pooled, singles] = await Promise.all([
    addresses.length ? resolveForeignObjects(addresses, query, cachedPeople(query), manifests, options) : {},
    Promise.all(
      references
        .filter(single)
        .map(async (reference) => [reference, await resolveObjectAsViewer(reference, relayUrl, token).catch(() => null)] as const),
    ),
  ])
  return { ...pooled, ...Object.fromEntries(singles) }

  /** The files, from the copy; `quiet` when messages were asked too, so a lone file's miss is no answer rather than a throw. */
  async function filesFromCopy(
    fromCopy: QueryFn,
    people: ReturnType<ReturnType<typeof createPeopleCache>['viaRelay']>,
    cache: ReturnType<typeof createProjectionCache>,
    quiet: boolean,
  ): Promise<Record<string, ForeignObject | null>> {
    const missed = (error: unknown) => error instanceof RelayReadError
    try {
      // The set, or each file on its own when the copy lacks a part of it.
      return (await allOrEach(
        addresses,
        (each) => resolveForeignObjects(each, fromCopy, people, cache, options),
        missed,
      )) as Record<string, ForeignObject | null>
    } catch (error) {
      if (quiet && missed(error)) return {}
      throw error
    }
  }
}

/**
 * Files by address as their first records and current fields draw them — title,
 * summary, parent, own archive — without the comments and children
 * `resolveObjectsAsViewer` reads for each (ALO-14). For a list that names files
 * and opens none: Peek's Teams draws its topics from this, and the three
 * filters a topic cost in the full read (its last 200 comments, the files it
 * lists, the files moved into it) were 128-filter POSTs ahead of Teams' own.
 *
 * Every address asked is a key: `null` for one the relay did not hand back
 * (deleted, or in a Folder this viewer cannot read). From the copy, only the
 * files it holds — as `resolveObjectsAsViewer` answers from it — and a read the
 * copy cannot answer is no answer, not a throw.
 *
 * **Throws `RelayReadError` when the relay refuses the read.**
 */
export async function resolveRootsAsViewer(
  references: readonly string[],
  relayUrl: string,
  token: StoredToken,
  source: ReadSource = 'relay',
  options?: ArchiveReadOptions,
  lane: AskLane | (() => AskLane) = 'click',
): Promise<Record<string, ForeignObject | null>> {
  const addressOf = (reference: string) => {
    try {
      // A bare `naddr1…` parses only as a NIP-27 reference, as `src/api/foreign.ts` reads one.
      return pointerToAddress(referenceToPointer(/^(nostr:|\d+:)/.test(reference) ? reference : `nostr:${reference}`))
    } catch {
      return null
    }
  }
  const asked = references.flatMap((reference) => {
    const address = addressOf(reference)
    return address ? [[reference, address] as const] : []
  })
  if (!asked.length) return source === 'copy' ? {} : Object.fromEntries(references.map((reference) => [reference, null]))
  const addresses = asked.map(([, address]) => address)
  if (source === 'copy') {
    const objects = await resolveForeignRoots(addresses, copyQuery(relayUrl, token), createProjectionCache(0), options).catch(
      (missed: unknown) => {
        if (missed instanceof RelayReadError) return []
        throw missed
      },
    )
    const byAddress = new Map(objects.map((object) => [object.address, drawOnly(object)]))
    return Object.fromEntries(asked.flatMap(([reference, address]) => (byAddress.has(address) ? [[reference, byAddress.get(address)!]] : [])))
  }
  const objects = await resolveForeignRoots(addresses, viewerQuery(relayUrl, token, lane), manifests, options)
  const byAddress = new Map(objects.map((object) => [object.address, object]))
  return Object.fromEntries(references.map((reference) => [reference, byAddress.get(addressOf(reference) ?? '') ?? null]))
}

/**
 * The parent each file sits under, for a set — FOL-50.
 *
 * Interop's `resolveParents`: the roots, and the moves where a kind can be
 * moved, in one POST for the set once the manifests are cached — where
 * `resolveObjectsAsViewer` would read every file's comments and children too.
 * A parent's address, `null` at the top, and no key where nothing can be told.
 *
 * **Throws `RelayReadError` when the read is refused**, like the pooled object
 * read: an unanswered set is not a set of files at the top.
 */
export async function resolveParentsAsViewer(
  references: readonly string[],
  relayUrl: string,
  token: StoredToken,
  lane: ReadLane = 'click',
): Promise<Record<string, string | null>> {
  // Each file by the list read: its current values, not every change (ALO-15).
  return resolveParents(references, viewerQuery(relayUrl, token, lane), manifests)
}

/** `nostr:nevent1…`, `nostr:note1…`, or a bare 64-hex event id. */
export function isEventReference(reference: string): boolean {
  const bare = reference.replace(/^nostr:/i, '')
  return /^(?:nevent|note)1/i.test(bare) || /^[0-9a-f]{64}$/i.test(bare)
}

/**
 * The key the relay signs its channel records with — the `<pubkey>` in every
 * topic's address (RIC-11).
 *
 * A topic is `39000:<relay-pubkey>:<channel-uuid>` (RFC 0.4 §5.2), and Peek
 * holds the uuid on every topic row but has never held the key: no surface
 * needed to *write* a topic's address before a mention did. §5.3 measured the
 * key as one per deployment and non-rotating — every relay-signed event on
 * production has a single author, equal to NIP-11 `self` — so it is read off
 * any one channel record rather than fetched per topic, and read once.
 *
 * `null` when the relay serves no channel record this viewer can read, which
 * is a real answer: a mention then falls back to the bracket form, exactly as
 * a person with no key is still mentioned by name.
 *
 * Since the key never changes, a copy on the device that holds a channel record
 * answers it with no read (THE-6). On a reopen the read waited behind the
 * relay's request allowance for about six seconds, and the reactions to you
 * waited on it, so a Desk row's orange dot came last.
 */
export async function relaySigningKeyAsViewer(relayUrl: string, token: StoredToken): Promise<string | null> {
  const [held] = (await readFromCopy(relayUrl, [{ kinds: [KIND_TOPIC], limit: 1 }], token.pubkey).catch(() => null)) ?? []
  if (held?.kind === KIND_TOPIC && held.pubkey) return held.pubkey
  const query = viewerQuery(relayUrl, token)
  try {
    const [record] = await query([{ kinds: [KIND_TOPIC], limit: 1 }])
    return record?.pubkey ?? null
  } catch (error) {
    if (error instanceof RelayReadError) return null
    throw error
  }
}

const relayKeys = new Map<string, Promise<string | null>>()

/**
 * {@link relaySigningKeyAsViewer}, read once per relay and person and kept for
 * the session: the key is one per deployment. Callers at once share one read.
 * No key (no team record this person can read) is not kept, nor is a failed
 * read, so a team joined later still answers it.
 */
export function relaySigningKeyOnce(relayUrl: string, token: StoredToken): Promise<string | null> {
  const slot = `${relayUrl}|${token.pubkey}`
  const held = relayKeys.get(slot)
  if (held) return held
  const read = relaySigningKeyAsViewer(relayUrl, token)
  relayKeys.set(slot, read)
  read.then(
    (key) => {
      if (!key) relayKeys.delete(slot)
    },
    () => relayKeys.delete(slot),
  )
  return read
}

/**
 * The project in a Folder, for the topic sidebar.
 *
 * `null` means "no project here" — a normal state the sidebar draws as an empty
 * panel, not an error.
 *
 * **Throws {@link RelayReadError} when the read itself failed**, which is a
 * different thing and now says so. The sidebar draws the two differently:
 * before this, a refused read and an empty Folder both produced "No project
 * linked to this topic", which is the exact ambiguity PEE-10 exists to remove.
 */
export async function resolveFolderProjectAsViewer(
  folder: string,
  relayUrl: string,
  token: StoredToken,
): Promise<FolderProject | null> {
  const query = viewerQuery(relayUrl, token)
  return resolveFolderProject(folder, query, cachedPeople(query), 0, manifests)
}

/**
 * Create a Folder — a `kind:9007`, the same event that creates a channel.
 *
 * **A Folder *is* a Buzz channel** (RFC 0.4 §4.1), so there is no new kind to
 * publish and nothing to migrate: the container that has always carried access
 * and conversation is the container files now live in. The relay emits the
 * `kind:39000` whose `name` this list reads.
 *
 * **Then a `kind:1852`, so the Folder has state from birth** (PEE-31). Until
 * 2026-09-15 none was sent — an empty Folder had nothing to list and the name
 * was on the channel — and that left a person-made Folder indistinguishable
 * from a Ship record channel or a test topic, which are also bare channels.
 * The navigation lists only Folders with state (`topLevelFolders`), so a
 * Folder without one would be created and never seen. The command names the
 * Folder and lists nothing, which is what it holds; a `kind:1852` on a Folder
 * that already holds files by `h` is the case `renameFolderAsViewer` forbids,
 * and a channel this function just created holds none.
 *
 * Note what this is *not*: creating a Peek **topic**, which additionally
 * records a Convex row and publishes memberships (`publishTopicChannel`). Today
 * those two acts produce the same wire object, which is the conflation RFC 0.4
 * §11.1 exists to end.
 */
export async function createFolderAsViewer(
  name: string,
  relayUrl: string,
  token: StoredToken,
  /** `private` makes a private team (SPEC §3): the relay pairs it with its front on the `kind:1852` that follows. */
  visibility?: 'open' | 'private',
): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  const id = crypto.randomUUID()
  const plan = planCreateFolder(token.pubkey, Date.now(), { folder: id, name, ...(visibility === 'private' ? { visibility } : {}) })
  const result = await publishInOrder(plan, relayUrl, token)
  if (result.ok) return { ok: true, id }
  if (result.index === 0) return { ok: false, reason: teamNameRefusal(result.reason) ?? 'The server refused to create the team.' }
  // The channel exists and is reachable by its id; only the list will not show it.
  return { ok: false, reason: 'The team was created but the server refused to list it. Reload and rename it to try again.' }
}

/**
 * A team's name is unique among teams, private ones included (BUZ-3); the
 * relay refuses a taken one with `invalid: an open channel named "X" already
 * exists`. Say that in the words a person sees; any other reason stays as sent.
 */
export function teamNameRefusal(reason: string | undefined): string | undefined {
  const taken = reason?.match(/named "(.+)" already exists/)
  return taken ? `Another team is called ${taken[1]}. Try another name.` : reason
}

/**
 * Sign and publish a Folder plan in order, stopping at the first refusal.
 *
 * The plans are `@estiva-app/interop`'s (FOL-4): the events and their order are
 * shared with Ship, and each app keeps its own signing and its own words for a
 * refusal part-way through — which `index` is what lets the caller choose.
 */
const dOf = (event: SignedEvent) => event.tags.find((t) => t[0] === 'd')?.[1]

/**
 * The `kind:30890` states `filter` finds, keeping only those signed by the key
 * that signed their Folder's channel record (`kind:39000`, same `d`) — the
 * relay, which writes both. Two reads, each one filter; nothing when no state
 * matched.
 */
async function relayStates(query: QueryFn, filter: Record<string, unknown>): Promise<SignedEvent[]> {
  const states = await query([filter])
  const ids = [...new Set(states.map(dOf).filter((id): id is string => !!id))]
  if (ids.length === 0) return []
  const channels = await query([{ kinds: [KIND_CHANNEL_METADATA], '#d': ids, limit: ids.length * 2 }])
  const signers = new Set(channels.map((channel) => `${dOf(channel)}:${channel.pubkey}`))
  const kept = states.filter((state) => signers.has(`${dOf(state)}:${state.pubkey}`))
  // One per Folder: a replaceable state has one current version per signer.
  return [...new Map(kept.map((state) => [dOf(state)!, state])).values()]
}

async function publishInOrder(
  events: UnsignedEvent[],
  relayUrl: string,
  token: StoredToken,
  /**
   * Answer a throw from signing or the network as `failed` with its `index`, as
   * a refusal is answered, rather than throwing: an earlier event may have landed.
   */
  { caught = false }: { caught?: boolean } = {},
): Promise<{ ok: true } | { ok: false; index: number; reason?: string; failed?: unknown }> {
  for (const [index, unsigned] of events.entries()) {
    let result: Awaited<ReturnType<typeof publishSigned>>
    try {
      const signed = await signViaEstivaId(unsigned, token.accessToken, token.pubkey)
      result = await publishSigned(relayUrl, signed, token.accessToken, token.pubkey)
    } catch (error) {
      if (!caught) throw error
      return { ok: false, index, failed: error }
    }
    // Never the status code: the relay refuses as 200 with `accepted: false`.
    if (!result.ok) return { ok: false, index, ...(result.reason ? { reason: result.reason } : {}) }
  }
  return { ok: true }
}

/**
 * Rename a Folder: interop's `planRenameFolder`, the `kind:9002` alone (SPEC §3.3).
 *
 * A Folder's title is its channel's name and only that (§3.2), so there is one
 * home to write. The relay refuses it to anybody but the channel's owners and
 * admins, and that refusal is what a person reads.
 */
export async function renameFolderAsViewer(
  folder: string,
  name: string,
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const result = await publishInOrder(planRenameFolder(token.pubkey, Date.now(), { folder, name }), relayUrl, token)
  return result.ok ? { ok: true } : { ok: false, reason: teamNameRefusal(result.reason) ?? 'The server refused the rename.' }
}

/**
 * A topic's list of files (TOP-3) — interop's `topicList`, SPEC §6.14: its
 * entries filed in the topic's own Folder, each id resolved over the file
 * kinds. Only the resolved ones are returned, in the order they were added:
 * an id nobody the viewer can read holds, or two hold, is not drawn and not
 * counted (§3.2).
 *
 * **Throws {@link RelayReadError} when the read failed**, so a refused read is
 * never drawn as a topic that lists nothing.
 */
export async function topicFilesAsViewer(
  topic: string,
  relayUrl: string,
  token: StoredToken,
): Promise<Array<ListedFile & { address: string }>> {
  return (await topicListAsViewer(topic, relayUrl, token)).filter((entry): entry is ListedFile & { address: string } => entry.address !== null)
}

/**
 * The whole list, in the topic's order, each with its place and look (TOPI-5): interop sorts them, by the list read.
 * Files this viewer cannot read are in it, with no address: a move is planned on all of them, so a file only others
 * can see keeps its place.
 */
export async function topicListAsViewer(topic: string, relayUrl: string, token: StoredToken): Promise<ListedFile[]> {
  return topicList(viewerQuery(relayUrl, token), topic)
}

/**
 * Arrange a topic's files (TOPI-5; why:
 * https://github.com/estiva-app/estiva-docs/blob/main/decisions/each-file-on-a-topic-keeps-its-own-place-and-look.md):
 * a move or a look, planned on `files` by interop's planners. A `conflict:`
 * (somebody changed the same field since) is planned again on the topic as
 * read again, by interop's `writeArrangement`, never sent again as it was.
 * Any other refusal, or a throw on the way, is `ok: false`.
 */
export async function arrangeTopicAsViewer(
  args: { files: readonly ArrangedFile[]; read: () => Promise<readonly ArrangedFile[]>; plan: WriteArrangementArgs['plan'] },
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; refused?: string }> {
  try {
    const result = await writeArrangement({
      ...args,
      sign: (event) => signViaEstivaId(event, token.accessToken, token.pubkey),
      publish: (event) => publishSigned(relayUrl, event, token.accessToken, token.pubkey),
    })
    return result.ok ? { ok: true } : { ok: false, refused: result.refused }
  } catch (error) {
    console.warn('[nostr] arranging a topic failed:', error)
    return { ok: false }
  }
}

/**
 * The change Undo's listing follows (SPEC §6.14): the file's entry on the topic as the relay has it now, which is
 * the Remove being undone. `null` when it could not be read, and nothing is put back.
 */
export async function listsPrevAsViewer(topic: string, file: string, relayUrl: string, token: StoredToken): Promise<string | null> {
  return (await currentPrev(viewerQuery(relayUrl, token), pointerOf(topic), listsField(file))) ?? null
}

/** Put one change on the relay as the viewer, signed: Undo's listing again before its move (TOPI-5). */
export async function publishAsViewer(event: UnsignedEvent, relayUrl: string, token: StoredToken): Promise<{ ok: true } | { ok: false; refused?: string }> {
  const result = await publishInOrder([event], relayUrl, token, { caught: true })
  return result.ok ? { ok: true } : { ok: false, ...(result.reason ? { refused: result.reason } : {}) }
}

/**
 * Every topic the viewer can read, by address (TOP-4): the Topics screen's
 * rows, before membership and archive sort them. A topic is a bare file
 * (`kind:30840`); the relay answers only what this viewer may read. Each with
 * its root's time, Unix seconds: its time in the order of topics while
 * nothing has happened in it (interop's `ActivityTopic.createdAt`, TOPI-10).
 *
 * **Throws {@link RelayReadError} when the read failed.**
 */
export async function topicAddressesAsViewer(
  relayUrl: string,
  token: StoredToken,
  from: ReadFrom = 'click',
): Promise<Map<string, number>> {
  const events = await queryFrom(from, relayUrl, token)([{ kinds: [KIND_BARE_FILE], limit: 500 }])
  const topics = new Map<string, number>()
  for (const event of events) {
    const d = event.tags.find((tag) => tag[0] === 'd')?.[1]
    if (!d) continue
    const address = `${event.kind}:${event.pubkey}:${d}`
    topics.set(address, Math.min(topics.get(address) ?? event.created_at, event.created_at))
  }
  return topics
}

/**
 * Many topics' lists at once (TOP-4) — interop's `topicLists`, the rules of
 * {@link topicFilesAsViewer} for each, in three requests whatever the number
 * of topics: one per topic trips the relay's rate limit at a few dozen. Each
 * topic asked for maps to the files it lists that resolved, each with its
 * team from its root (what the order of topics needs to judge a change on it,
 * TOPI-10), in the order they were added.
 *
 * **Throws {@link RelayReadError} when the read failed.**
 */
export async function topicListsAsViewer(
  topics: readonly string[],
  relayUrl: string,
  token: StoredToken,
  from: ReadFrom = 'click',
): Promise<Map<string, ActivityFile[]>> {
  const lists = await topicLists(queryFrom(from, relayUrl, token), topics)
  return new Map([...lists].map(([topic, listed]) => [topic, listed.flatMap((entry) => (entry.address ? [{ address: entry.address, folder: entry.folder }] : []))]))
}

/**
 * Each topic's newest activity (TOPI-10): interop's `readTopicActivity`, the
 * one rule Peek, Ship and Leaf order topics by, read as the viewer.
 *
 * **Throws {@link RelayReadError} when the read failed.**
 */
export async function topicActivityAsViewer(
  topics: readonly ActivityTopic[],
  relayUrl: string,
  token: StoredToken,
  lane: AskLane | (() => AskLane) = 'click',
): Promise<TopicActivity> {
  // Listed files' changes and the files under them are learnt as times, not read whole.
  // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-relay-may-answer-when-a-file-changed-without-the-change.md
  return readTopicActivity(viewerQuery(relayUrl, token, lane), topics, { times: timesAsViewer(relayUrl, token, lane) })
}

/**
 * Put a file on a topic's list, or take it off (TOP-3): one `kind:1851` entry
 * on the topic, signed by the viewer, in the topic's Folder — `folder` is read
 * from the topic's root, never the Folder it was opened from (§6.2). The relay
 * takes it from anyone who may write in that Folder, and its refusal is what
 * the person reads.
 */
export async function setTopicFileAsViewer(
  args: { topic: string; folder: string; file: string; listed: boolean },
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const plan = args.listed ? planListInTopic : planRemoveFromTopic
  /*
    Topics are kept in order (SPEC §6.14): the entry follows the file's current entry on this topic, or the topic's
    first record for a file never listed, read now. Each file is its own field, so two people adding different files
    never clash, and a stale entry is written again after the newer one.
    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/every-file-type-is-kept-in-order-and-a-delete-only-marks-the-file.md
  */
  const query = viewerQuery(relayUrl, token)
  const pointer = pointerOf(args.topic)
  const field = listsField(args.file)
  const prev = await currentPrev(query, pointer, field)
  if (!prev) return { ok: false, reason: 'The topic could not be read just now, so nothing was changed. Try again.' }
  const written = await writeChange({
    field,
    value: args.listed ? 'true' : 'false',
    prev,
    build: (input) => plan(token.pubkey, input.createdAtMs, { topic: { address: args.topic, folder: args.folder }, file: args.file, prev: input.prev })[0]!,
    sign: (event) => signViaEstivaId(event, token.accessToken, token.pubkey),
    publish: (event) => publishSigned(relayUrl, event, token.accessToken, token.pubkey),
    query,
    current: async (asked) => (await openFile(query, pointer, { text: false }))?.fields[asked]?.event,
  }).catch((error: unknown) => ({ ok: false as const, refused: error instanceof Error ? error.message : String(error) }))
  if (written.ok) return { ok: true }
  return { ok: false, reason: 'refused' in written ? written.refused : 'The topic changed at the same time. Try again.' }
}

/**
 * Restore a deleted signal (HIGH-9): its `deleted` change set back to empty, after the field's current change, as Leaf
 * writes it (SPEC §6.1, §6.5). No app's manifest claims a signal, so there is no declared action to restore it with;
 * the foundation's builder is the shape every app writes. A restore names nobody: the line that told its marker is
 * read back from the signal itself.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-change-that-tells-someone-carries-the-word-told.md
 */
export async function restoreSignalAsViewer(
  args: { address: string; team: string; prev?: string },
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const query = viewerQuery(relayUrl, token)
  const pointer = pointerOf(args.address)
  // The delete as the pane read it, as Leaf restores (its `prevs`): a fresh open answers when the pane had none.
  const prev = args.prev ?? (await currentPrev(query, pointer, DELETED_FIELD))
  if (!prev) return { ok: false, reason: 'Couldn’t restore it. Try again.' }
  const written = await writeChange({
    field: DELETED_FIELD,
    value: '',
    prev,
    build: (input) => ({
      pubkey: token.pubkey,
      ...highlightChangeEvent({ address: args.address, d: pointer.d, team: args.team, field: DELETED_FIELD, value: input.value, prev: input.prev }, input.createdAtMs),
    }),
    sign: (event) => signViaEstivaId(event, token.accessToken, token.pubkey),
    publish: (event) => publishSigned(relayUrl, event, token.accessToken, token.pubkey),
    query,
    current: async (asked) => (await openFile(query, pointer, { text: false }))?.fields[asked]?.event,
  }).catch((error: unknown) => ({ ok: false as const, refused: error instanceof Error ? error.message : String(error) }))
  if (written.ok) return { ok: true }
  return { ok: false, reason: 'refused' in written ? written.refused : 'Couldn’t restore it. Try again.' }
}

/** `<kind>:<pubkey>:<d>` as the pointer interop opens a file by. */
function pointerOf(address: string): { kind: number; pubkey: string; d: string } {
  const [kind, author, ...d] = address.split(':')
  return { kind: Number(kind), pubkey: author!, d: d.join(':') }
}

/**
 * The change a new value of `field` follows (SPEC §6.13): the field's current change, or the file's first record
 * when it never changed, read now by the open read without the text. Undefined when the file cannot be read.
 */
async function currentPrev(query: QueryFn, pointer: { kind: number; pubkey: string; d: string }, field: string): Promise<string | undefined> {
  const opened = await openFile(query, pointer, { text: false }).catch(() => undefined)
  return opened ? (opened.fields[field]?.id ?? opened.root.id) : undefined
}

/** {@link folderDeletableOf} as the viewer — whether Delete may be offered (FOL-9). */
export async function folderDeletableAsViewer(folder: string, relayUrl: string, token: StoredToken): Promise<FolderDeletable> {
  return folderDeletableOf(viewerQuery(relayUrl, token), folder, token.pubkey)
}

/**
 * Delete a Folder.
 *
 * NIP-29 `kind:9008`. The relay soft-deletes the channel, sweeps its discovery
 * events and — since the fix in buzz#15 — its folder state too, which is what
 * makes the Folder actually leave `listFolders` rather than linger there named
 * and populated.
 *
 * **Everything carrying the Folder's `h` stops answering**, for everyone: its
 * messages, and any file or Ship issue filed in it. The rows stay in the
 * relay's database, but no read returns them and no app can bring them back.
 * So the same read that decides whether Peek offers Delete
 * ({@link folderDeletableAsViewer}) runs again here, immediately before
 * signing, and a Folder that fails it is refused with nothing sent.
 */
export async function deleteFolderAsViewer(
  folder: string,
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const deletable = await folderDeletableAsViewer(folder, relayUrl, token).catch(
    (): { ok: false; reason: string } => ({ ok: false, reason: 'This team could not be read, so it was not deleted.' }),
  )
  if (!deletable.ok) return deletable
  const result = await publishInOrder(planDeleteFolder(token.pubkey, Date.now(), { folder }), relayUrl, token)
  if (!result.ok) return { ok: false, reason: deleteRefusalWords(result.reason) }
  return { ok: true }
}

/**
 * The relay's refusal of a Folder delete, in a person's words. The relay names
 * the count — "folder holds 2 file(s) (0 filed in it, 2 placed by its state) …"
 * — and the rest of its sentence is the relay's own vocabulary.
 */
export function deleteRefusalWords(reason: string | undefined): string {
  const held = reason?.match(/holds (\d+) file/)
  if (!held) return reason ?? 'The server refused to delete the team.'
  const count = Number(held[1])
  return `This team still has ${count} ${count === 1 ? 'file' : 'files'}. Move or delete ${count === 1 ? 'it' : 'them'} first.`
}

/**
 * Move a file from one Folder to another.
 *
 * **One action per source.** Each `kind:1852 move` changes the source's and
 * the target's list together, or the relay refuses it and neither changes, so
 * a topic is never on no list (SPEC §3.3). A file two Folders list takes one
 * move from each, sent in order and stopping at the first refusal.
 *
 * A refusal after an earlier move is reported as a partial move rather than a
 * failure, because the file did arrive and saying "it failed" would send
 * somebody looking for it in the wrong place. Either way the person reads
 * Peek's words for why (`readMoveRefusal`), never the relay's text.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-topic-always-has-a-team-and-moves-in-one-action.md
 *
 * **Refused, before anything is sent, when either Folder has no state**
 * (FOL-10). An `add` to one emits state listing only the moved file and hides
 * everything else filed there; a `remove` from one emits state listing nothing.
 * So each side's `hasState` comes from a read, as a rename's does.
 *
 * **What is under the file moves with it** (FOL-45, SPEC §3.3). A sub-topic is
 * listed by its Folder's state beside its parent, so moving only the parent
 * would leave the sub-topic in the old Folder, drawn at its top. `listings` are
 * the source Folders' files, archived ones included; interop's
 * `planMoveFromFolders` moves the file and every file listed beneath it in each
 * of them as one move naming the set, so a refusal never splits it (SHI-37).
 *
 * **Refused into a private Folder** when a moved file lives in another channel:
 * a listing never changes who can read a file (§3.1).
 *
 * **A file no Folder lists is placed**, by the planner: an `add` to the target,
 * and for a topic only when the target is its home — the team it was started
 * in, or the company's Folder (§3.3). A Folder in `from` that lists none of it
 * is left out, because the relay refuses a move from it.
 */
export async function moveFileAsViewer(
  file: MovableFile & { parentKind?: number },
  /** Each source's files (`FolderContents.files`, archived included), by Folder id. */
  listings: ReadonlyMap<string, readonly MovableFile[]>,
  /** Every Folder that lists it now, each with `hasState` and `addresses` from a read. */
  from: readonly FolderRef[],
  to: FolderRef,
  relayUrl: string,
  token: StoredToken,
  /** The mover ticked "Keep it a space in <team>" (TEA-5): the target's entry carries the `space` role. */
  keepSpace = false,
): Promise<MoveOutcome> {
  const lists = (folder: FolderRef) => {
    const listing = listings.get(folder.id) ?? []
    return (
      (!!file.address && listsFile(folder, file.address)) ||
      listing.some((listed) => listed.ref === file.ref || (!!file.address && listed.address === file.address)) ||
      listedBeneath(listing, file).length > 0
    )
  }
  const sources = from.filter(lists)
  // An issue is listed by no Folder — its project is — so with nothing listed under it there is nothing to relist.
  if (file.parentKind !== undefined && !sources.length) return { ok: true }
  // Interop's planner, the one Ship and the agent move by: one move per source, each changing both lists or neither.
  const plan = planMoveFromFolders(token.pubkey, Date.now(), {
    file,
    from: sources,
    to,
    listings,
    ...(keepSpace ? { keepSpace } : {}),
  })
  if (!plan.ok) {
    return {
      ok: false,
      reason:
        plan.reason === 'source-has-no-state'
          ? 'Files can’t be moved out of this team yet: it has no list of its own, so moving one would hide the rest.'
          : plan.reason === 'target-is-private'
            ? 'Can’t move this into a private team: it would stay readable by everyone who can read it now.'
            : plan.reason === 'target-is-not-home'
              ? `This topic is ${NOT_HOME}`
              : 'That team has no list of its own yet, so moving a file into it would hide what is already there.',
    }
  }
  const published = await publishInOrder(plan.events, relayUrl, token, { caught: true })
  if (published.ok) return { ok: true }
  // Peek's own words for why, never the relay's text (TEA-3); Peek's own failure, signing or reaching the relay, as itself.
  const refusal = readMoveRefusal(plan.events, published.index, published.reason)
  const why =
    'failed' in published
      ? ownFailureWords(published.failed)
      : published.reason === RELAY_BUSY_MESSAGE
        ? refusalReason(RELAY_BUSY_MESSAGE) + '.'
        : refusal.why === 'team-archived'
          ? 'one of the teams is archived.'
          : refusal.why === 'not-a-member'
            ? 'you need to be a member of both teams to move this.'
            : refusal.why === 'changed-meanwhile'
              ? 'the teams changed since you opened this. Try again.'
              : refusal.why === 'not-home'
                ? `it is ${NOT_HOME}`
                : undefined
  // A code Peek does not know (and `leaves-by-moving`: Peek never removes a live topic) says only that nothing moved, never "Try again".
  const unexplained = why === undefined && refusal.why !== 'refused'
  if (refusal.nothingMoved) {
    const stillIn = plan.events.flatMap((event) => event.tags.filter((tag) => tag[0] === 'from').map((tag) => tag[1]!))
    const reason = why ? `Nothing was moved: ${why}` : unexplained ? 'Nothing was moved.' : 'Nothing was moved. Try again.'
    return { ok: false, reason, why, stillIn }
  }
  // The earlier moves did arrive: each Folder not yet moved from still lists it too, and the caller names them with why.
  return { ok: false, landed: true, why, stillIn: refusal.notMovedFrom, ...(unexplained ? { retry: false as const } : {}) }
}

/**
 * What `moveFileAsViewer` answers. Refused before anything was sent: `reason`
 * alone, the whole sentence. Sent and refused, or failed on the way: `why` in
 * Peek's words (none when there is none to give) and `stillIn`, the Folders
 * that still list the file besides the target — with `reason` when nothing
 * moved, and `landed` when an earlier move did arrive (`retry: false` when the
 * relay's reason code is one Peek has no words for, so it never says try again).
 */
export type MoveOutcome =
  | { ok: true }
  | { ok: false; reason: string; why?: string; stillIn?: string[] }
  | { ok: false; landed: true; reason?: undefined; why?: string; stillIn: string[]; retry?: false }

/** Where a topic no team lists may go (TEA-9's decided words), said the same whether Peek or the relay stops the move. */
const NOT_HOME = 'in no team yet, so it can go only to the team it was started in, or to the Company team.'

/** Peek's own failure on the way to the relay, in a person's words: the sign-in, Estiva ID, or the network. */
function ownFailureWords(error: unknown): string {
  if (error instanceof SignerTokenExpired) return 'your sign-in has ended. Sign in again.'
  if (error instanceof SignRefused) return 'Estiva ID would not sign it.'
  if (error instanceof SignerNoAnswer) return 'Estiva ID did not answer. Try again.'
  return 'the server could not be reached. Try again.'
}

/**
 * Everything in a Folder, whichever app owns it — RFC 0.4 §4 and §5.
 *
 * The sibling of {@link resolveFolderProjectAsViewer} and deliberately not a
 * replacement for it. That one answers *"which project is this topic paired
 * with, and what work is in motion"*, which is a Ship-shaped question the topic
 * sidebar asks. This one answers *"what files does this Folder hold"* and has
 * no opinion about which of them matters — a project, another topic and a
 * record from an app nobody wrote come back as peers in the order the Folder
 * lists them.
 *
 * **Throws {@link RelayReadError} when the read failed**, like its sibling, so
 * an empty Folder and an unreachable one stay different sentences.
 */
export async function resolveFolderContentsAsViewer(
  folder: string,
  relayUrl: string,
  token: StoredToken,
  /** `includeArchived` for the listings a move plans from: what is archived beneath a file moves with it. */
  options?: { includeArchived?: boolean },
  source: ReadSource = 'relay',
  /** The load this read is part of ({@link folderLoadAsViewer}); a load of its own when left out. Not for the copy. */
  read?: QueryFn,
): Promise<FolderContents> {
  if (source === 'copy') {
    // Throws when the copy has not seen every read the listing makes (PEE-4).
    const copy = fromCopy(relayUrl, token)
    const contents = await resolveFolderContents(folder, copy.query, copy.people, copy.cache, options)
    return { ...contents, files: contents.files.filter(live).map((file) => drawOnly(file)!) }
  }
  const query = read ?? folderLoadAsViewer(relayUrl, token, source)
  // Each file by the relay's list read: its current fields, not its history (ALO-6).
  // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-file-is-its-fields-each-kept-in-order-by-the-relay.md
  const contents = await resolveFolderContents(folder, query, cachedPeople(query), manifests, options)
  return contents.files.every(live) ? contents : { ...contents, files: contents.files.filter(live) }
}

/**
 * Every deleted project and issue the viewer can see, newest deleted first, each with its team, who deleted it and
 * when (SPEC §6.5, ALO-6, ISS-6; Miky, 6 Nov): Archive's Deleted tab, one list across teams. Both are stored
 * workspace-wide (§3.1), so two reads find them all, whatever the number of teams: every first record, and the relay's
 * list read, which leaves a deleted one out (§6.13). Only the files the second misses are read whole, and kept when
 * their `deleted` folds to set — a file whose changes this reader cannot read is missed too, and is not deleted.
 * Measured on production, 6 Nov, as QA-1: 160 projects, 214 KB + 403 KB, then 22 read whole for 147 KB; ~3 s.
 *
 * Issues, many times more, are found as Ship finds them (SPEC §6.5, "Finding a team's deleted files"): the times read
 * of issues, page by page, then only the issues a row says had their `deleted` field changed are read whole. Their
 * list read would cost every issue's current changes, about 5 MB as Miky on 19 Nov (ISS-6). Where the relay has no
 * times read, no issue is listed here.
 *
 * Topics and pages are found with the issues, in the same times read: each is deleted by the same field. One deleted
 * for good before every relay kept them in order (a NIP-09 delete) has no `deleted` change, and is offered nowhere.
 *
 * **Throws {@link RelayReadError} when a read failed.**
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-file-is-its-fields-each-kept-in-order-by-the-relay.md
 */
export async function deletedProjectsAsViewer(relayUrl: string, token: StoredToken): Promise<ForeignObject[]> {
  const query = folderLoadAsViewer(relayUrl, token, 'relay')
  const [roots, listed, issues] = await Promise.all([
    query([{ kinds: [PROJECT_KIND] }]),
    query([{ fields: 'newest', kinds: [PROJECT_KIND] }]),
    deletedFileCandidates(relayUrl, token),
  ])
  const addressOf = (e: { kind: number; pubkey: string; tags: string[][] }) =>
    `${e.kind}:${e.pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1] ?? ''}`
  const live = new Set(listed.filter((e) => e.kind === PROJECT_KIND).map(addressOf))
  const missed = [...new Set(roots.filter((e) => e.kind === PROJECT_KIND).map(addressOf)), ...issues].filter((address) => !live.has(address))
  if (!missed.length) return []
  const objects = await resolveForeignObjects(missed, query, cachedPeople(query), manifests)
  return missed
    .flatMap((address) => {
      const object = objects[address]
      return object && !object.unreachable && object.deleted ? [object] : []
    })
    .sort((a, b) => b.deleted!.at - a.deleted!.at)
}

/** A page of the times read: the relay answers at most this many rows, and the next page starts at the oldest one. */
const TIMES_PAGE = 500

/**
 * The addresses of the issues whose `deleted` field anyone ever changed, from the times read of every issue the viewer
 * can read, page by page until its cursor stops (SPEC §6.5, §6.13), as Ship's `deletedIssueEvents` finds them. A
 * restored issue is among them: reading it whole says it is not deleted. Topics and pages with them (ALL-5): deleted
 * by the same field, and found the same way.
 */
async function deletedFileCandidates(relayUrl: string, token: StoredToken): Promise<string[]> {
  const kinds = [ISSUE_KIND, TOPIC_KIND, DOCUMENT_KIND]
  const named = new Set<string>()
  let until: number | undefined
  for (;;) {
    const page = await waitingOut(() =>
      queryRelayTimes(
        relayUrl,
        [{ fields: 'times', kinds, limit: TIMES_PAGE, ...(until !== undefined ? { until } : {}) }],
        token.accessToken,
        token.pubkey,
      ),
    )
    for (const row of page) if (row.changes.some((change) => change.fields.includes(DELETED_FIELD))) named.add(row.a)
    const oldest = Math.min(...page.map((row) => row.created_at))
    if (page.length === 0 || oldest === until) break
    until = oldest
  }
  return [...named]
}

/**
 * Not deleted (SPEC §6.5): a deleted file stays listed in its Folder, and every reader hides it from lists and search
 * — the list read leaves it out, and a file read by its changes is folded with `deleted` set, so it is left out here. A
 * link or a card to it still opens, and says who deleted it.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-file-is-its-fields-each-kept-in-order-by-the-relay.md
 */
function live(file: ForeignObject | null | undefined): boolean {
  return !file?.deleted
}

/**
 * The files archived on their own under these live parents — an archived issue
 * of a live project (PEE-58). No Folder lists an issue, its project does, so
 * a Folder read with `includeArchived` never finds one: the Archive view asks
 * here for the parents its Folder holds. Interop's `archivedChildren`, in one
 * read for the set, on the Folder's own load when it is given one.
 *
 * **Throws {@link RelayReadError} when the read failed**, as the Folder read does.
 */
export async function archivedChildrenAsViewer(
  parents: readonly string[],
  relayUrl: string,
  token: StoredToken,
  /** The load this read is part of ({@link folderLoadAsViewer}); a load of its own when left out. */
  read?: QueryFn,
): Promise<ForeignObject[]> {
  if (parents.length === 0) return []
  const query = read ?? folderLoadAsViewer(relayUrl, token, 'relay')
  const objects = await resolveForeignObjects(parents, query, cachedPeople(query), manifests, { archivedChildren: true })
  return Object.values(objects).flatMap((parent) => parent?.children?.filter((child) => !!child.archived) ?? [])
}

/**
 * What each of these files' conversations holds — when, who, which thread.
 *
 * Separate from the folder read on purpose. `resolveFolderContents` is flat in
 * the number of files and stays that way; this is one more request, made only
 * where a badge is actually going to be drawn, and it is the caller's choice to
 * spend it. Bundling it in would have charged every surface that lists files —
 * the sidebar included — for a badge only the folder view shows.
 *
 * The messages rather than a count (FOL-16): a count says whether a file is
 * worth opening, and whether it is *new* needs each message's time, author and
 * thread against the person's read frontier. One request either way.
 *
 * With the replies under them (CON-34): a reply is judged by its thread
 * (SPEC §11.3), and a file whose only new message is a thread reply keeps its
 * dot until the thread is opened. A NIP-22 reply names the file only in its
 * `A`, so without them no row ever saw one. The messages are then comments and
 * replies, told apart by `root === id`.
 */
export async function conversationsAsViewer(
  files: ForeignObject[],
  relayUrl: string,
  token: StoredToken,
  source: ReadSource = 'relay',
): Promise<Record<string, ConversationMessage[]>> {
  // From the copy on the device with its own manifest cache, as `resolveObjectsAsViewer` does (PEE-2).
  if (source === 'copy') return conversationsOf(files, copyQuery(relayUrl, token), createProjectionCache(0), { replies: true })
  return conversationsOf(files, viewerQuery(relayUrl, token), manifests, { replies: true })
}

/** One message of a file's conversation, with enough of it to draw and to reply to. */
export interface FileComment {
  id: string
  author: string
  body: string
  createdAt: number
  /** Needed to reply: NIP-22's lowercase `k` names the *parent's* kind, and a
   *  root may be a `kind:1111` comment or one of Ship's `kind:9` messages. */
  kind: number
  /**
   * Where on the file a comment is: its own `block` and `quote` tags (SPEC
   * §13.6), absent when it is on the whole file. A reply to it copies them, so
   * its thread keeps its place once the comment is deleted.
   *
   * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-reply-on-a-page-keeps-its-threads-place.md
   */
  place?: string[][]
}

/** Every thread of one file's conversation, keyed by the comment it hangs from. */
export interface FileThreads {
  /** The root comments themselves — the only place their `kind` is reported. */
  roots: Record<string, FileComment>
  /** Direct replies, oldest first. A root with none is absent, not `[]`. */
  replies: Record<string, FileComment[]>
  /**
   * Comments deleted under their replies, oldest first (PER-24, PEE-40): each
   * is the id its replies still name and the time of its first reply, and the
   * replies are in `replies` under that id. Only the file pane's read asks.
   */
  deleted?: { id: string; createdAt: number; /** Not read, and nothing says it was deleted: "can't be shown" (SPEC §6.5, ONE-9). */ unseen?: true }[]
}

/**
 * The replies under a file's comments — the thread pane's read (FOL-19).
 *
 * interop's `threadsOf` as the viewer (PRO-20): the roots by id and their
 * direct replies by `#e`, every thread in one request, kinds off the owner's
 * manifest. A reply's lowercase tags name its parent comment, not the file, so
 * the `#a` read that brings the roots never brings a reply. The panel is flat
 * and writes flat, so the one level it reads is the one level it can produce.
 *
 * Throws `RelayReadError` on a refused read, like every read in this file: an
 * unreadable thread and an unanswered one must not be the same empty array.
 */
export async function threadsAsViewer(
  reference: string,
  rootIds: readonly string[],
  relayUrl: string,
  token: StoredToken,
): Promise<FileThreads> {
  const threads = await threadEventsAsViewer(reference, rootIds, relayUrl, token)
  return {
    roots: Object.fromEntries(Object.entries(threads.roots).map(([id, event]) => [id, fileCommentOf(event)])),
    replies: Object.fromEntries(Object.entries(threads.replies).map(([id, list]) => [id, list.map(fileCommentOf)])),
  }
}

/** {@link threadsAsViewer} with the events themselves, for a caller that needs their tags. */
export function threadEventsAsViewer(
  reference: string,
  rootIds: readonly string[],
  relayUrl: string,
  token: StoredToken,
): Promise<Threads> {
  return threadEventsWith(reference, rootIds, viewerQuery(relayUrl, token))
}

/** {@link threadEventsAsViewer} over any query — the conversation store's, to fold again from what it holds (OPT-3). */
export function threadEventsWith(reference: string, rootIds: readonly string[], query: QueryFn): Promise<Threads> {
  return threadsOf(reference, rootIds, query, manifests)
}

/** One event of a thread, as much of it as the pane draws and a reply needs. */
export const fileCommentOf = (event: SignedEvent): FileComment => {
  // A comment's place, from its own tags; a reply's is the copy of its thread's, so passing it on keeps the same place.
  const place = event.kind === KIND.COMMENT ? event.tags.filter((t) => t[0] === BLOCK_ANCHOR_TAG || t[0] === QUOTE_TAG) : []
  return {
    id: event.id,
    author: event.pubkey,
    body: event.content,
    createdAt: event.created_at,
    kind: event.kind,
    ...(place.length ? { place } : {}),
  }
}

/**
 * Reply to a comment on a file — the thread pane's write (FOL-19).
 *
 * The owner's comment action with `replyTo`, which interop turns into SPEC
 * §6.4's reply (PRO-20): uppercase `A`/`K`/`P` still the file, the lowercase
 * trio the comment answered. The consequence worth knowing: a reply carries no
 * lowercase `a`, so it is absent from the file's `#a` conversation read — it
 * does not raise the file's message count and does not light its unread dot.
 * That is NIP-22 as written, and the same gap Ship's `kind:9` replies have.
 */
export async function replyToCommentAsViewer(
  args: { reference: string; parent: FileComment; body: string },
  relayUrl: string,
  token: StoredToken,
): Promise<ActResult> {
  const { id, kind, author, place } = args.parent
  return applyActionAsViewer(
    { naddr: args.reference, actionId: 'comment', value: args.body, replyTo: { id, kind, author, ...(place ? { place } : {}) } },
    relayUrl,
    token,
  )
}

/**
 * Every Folder this viewer can see, for the navigation.
 *
 * Names only — no contents. A Folder's contents cost a resolve per Folder, and
 * a sidebar that paid that on every render would spend the relay's whole read
 * budget describing navigation nobody had clicked.
 */
export async function listFoldersAsViewer(
  relayUrl: string,
  token: StoredToken,
  source: ReadSource = 'relay',
  /** The load this read is part of ({@link folderLoadAsViewer}); a load of its own when left out. Not for the copy. */
  read?: QueryFn,
): Promise<FolderSummary[]> {
  // From the copy, it throws when the copy has not seen the listing's reads (PEE-4).
  if (source === 'copy') return listFolders(copyQuery(relayUrl, token))
  // The projects it names by the relay's list read (ALO-6).
  /*
    The navigation's own listing (no load given) is the first thing every screen draws, Teams' text waits on it, and
    its first reads are a REQ each: the first-page lane, rather than behind a second's twelve frames of other reads
    (ALO-14: they went out 1.0–1.4 s after they were asked). Its wider reads take a slot (`firstReadQuery`).
  */
  const query = read ?? (source === 'relay' ? createLoadQuery(firstReadQuery(relayUrl, token)) : folderLoadAsViewer(relayUrl, token, source))
  return listFolders(query)
}

/**
 * Where in Peek a `nostr:` reference opens — see {@link placeForReferenceAsViewer}.
 *
 * `folder` is always the Folder to land in. `file` is set when the reference
 * names a file *inside* that Folder rather than the Folder itself: the page
 * lands on the Folder and opens that file's conversation beside it.
 */
/** The file kinds `FilePage` draws, which a reference opens on: a topic, a page, a project, an issue, and a highlight. */
const PEEK_DRAWS: readonly number[] = [KIND_BARE_FILE, 30842, 30850, 30851, KIND_NAMED_FILE]

export type ReferencePlace = {
  folder: string
  file?: string
  /** The DM partner's pubkey when `folder` is the viewer's DM with them, not a Folder (PEE-36). */
  dm?: string
  /** The event id of the message the reference named, so the topic can land on it (RIC-16). */
  message?: string
  /**
   * The root of the thread `message` is in, when the message is a comment on
   * `file` (FOL-36): the file page opens that thread from `?thread=`, and
   * the comment is then on screen to scroll to.
   */
  thread?: string
}

/**
 * The place in Peek a `nostr:` reference points at, or null (PRO-11).
 *
 * This is what makes the manifest's `web` template true. NIP-89 lets an app say
 * *"open one of my objects at this URL"*, and Peek published one before it had
 * any route to serve it — a consumer holding a Topic or a Message resolved it,
 * offered "open in Peek", and landed the person on their desk.
 *
 * Three shapes, and only two of them need the relay:
 *
 * - **A Topic is an `naddr`,** and a Topic's `d` **is** the channel uuid —
 *   measured across all 50 production channels (RFC 0.4 §5.2). So the answer is
 *   in the pointer and no read is required.
 * - **A bare file is an `naddr` too** (SPEC §6.7) — a topic started since #194,
 *   or any ownerless file — and it is the one address Peek opens that is *not*
 *   its own kind: RFC 0.5 §10.7 makes Peek the app that renders every file's
 *   conversation, and interop hands a consumer this URL for exactly that
 *   reason (FOL-17). Its Folder is its `h`, which means fetching it; the place
 *   is that Folder with the file open, since the file is not a container and
 *   has no page of its own.
 * - **A Message is an `nevent`,** because a `kind:9` has no `d` at all, so
 *   nothing but its event id can name it. Its Folder is the `h` tag, which
 *   means fetching it.
 * - **A comment on a file is an `nevent` too** (FOL-36), and its `h` is the
 *   *team's* channel — the Folder the file sits in, not a container that has
 *   a page of its own. Landing by `h` put a link to a file comment on the
 *   team's general chat, where the comment is not. The file it is on is the
 *   NIP-22 scope tag — `A`, or `a` on a root written before the uppercase
 *   trio — and the thread it is in is `rootOf`, so the place is the file with
 *   that thread open and the comment to land on.
 *
 * A page, a project and an issue open the same way as a bare file (LIN-3):
 * `FilePage` draws them too.
 *
 * Returns null for anything else — a named file, which Peek's file view does
 * not draw, or another app's object that is not a file: a perfectly good
 * reference that Peek has nowhere to open, and saying so beats redirecting
 * somewhere arbitrary.
 */
export async function placeForReferenceAsViewer(
  reference: string,
  relayUrl: string,
  token: StoredToken,
): Promise<ReferencePlace | null> {
  const bare = reference.replace(/^nostr:/i, '')

  let pointer: AddressPointer | null = null
  try {
    pointer = referenceToPointer(bare)
  } catch {
    // Not an address — the event forms below.
  }
  if (pointer) {
    // Peek's own container kind answers from the pointer alone.
    if (pointer.kind === KIND_TOPIC) {
      return pointer.identifier ? { folder: pointer.identifier } : null
    }
    /*
      Every file Peek draws, not only a bare one (LIN-3): a page, a project and
      an issue have their page in Peek too (`FilePage`, at their word's link),
      and before the manifests are read their link is `/o/<naddr>` (SPEC §7.7
      rule 3). Of the named files (30852), a highlight is drawn here as every
      app draws it (THEJ-1), and an Artifact as a Leaf page is: its team, its
      threads and Open in Leaf, where the whole page is drawn (Miky, 16 Dec,
      6d75ae75). Any other named type has its page too: its own app's reading,
      or, when no app here opens it, its title and type (fb6e45f8).
      why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/every-app-shows-a-highlight-as-it-shows-a-conversation.md
      why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-artifact-is-shared-like-a-signal-and-the-document-app-draws-the-whole-page.md

      A link names any form the file has had and opens what it is now (§6.15,
      ATO-4): a To-do's link, once it became an issue, opens the issue.
    */
    if (PEEK_DRAWS.includes(pointer.kind) && pointer.identifier) {
      const opened = await openFile(viewerQuery(relayUrl, token), { kind: pointer.kind, pubkey: pointer.pubkey, d: pointer.identifier }, { text: false })
      const file = opened?.root
      // A named file names its one type; with none, or two, it is malformed and no page can say what it is (SPEC §6.1).
      const drawn = file && PEEK_DRAWS.includes(file.kind) && (file.kind !== KIND_NAMED_FILE || file.tags.filter((t) => t[0] === 'k' && t[1]).length === 1)
      const folder = drawn ? folderOf(file) : null
      return folder && opened ? { folder, file: opened.address } : null
    }
    // Another app's addressable object is not ours to open, however
    // well-formed its reference is.
    return null
  }

  let id: string
  try {
    id = /^[0-9a-f]{64}$/i.test(bare) ? bare.toLowerCase() : decodeNevent(bare).id
  } catch {
    return null
  }

  const query = viewerQuery(relayUrl, token)
  const [event] = await query([{ ids: [id], limit: 1 }])
  const folder = event?.tags.find((t) => t[0] === 'h')?.[1]
  if (!event || !folder) return null
  const file = event.kind === KIND.COMMENT ? commentedFileOf(event) : null
  if (file) return { folder, file, message: id, thread: rootOf(event) }
  /*
    A message in a DM is in a channel too, and its `h` is not a Folder
    (PEE-36): landing by `h` opened an empty page called "DM" that offered to
    delete the conversation. The channel's `39000` says which it is.
  */
  const dm = await dmChannelOf(query, folder, token.pubkey)
  if (dm === 'not-a-person') return null
  if (dm) return { folder, dm, message: id, thread: rootOf(event) }
  return { folder, message: id }
}

/**
 * Whether channel `uuid` is a DM, and with whom: the partner's pubkey for the
 * viewer's one-to-one DM, `'not-a-person'` for any other DM channel — a group
 * DM, an archived one — which People has no row for and which is not a Folder
 * either, and null for a channel that is not a DM.
 */
export type DmChannel = string | 'not-a-person' | null

/** {@link DmChannel} for one channel, as the viewer — the Folder page's guard (PEE-36). */
export async function dmForChannelAsViewer(uuid: string, relayUrl: string, token: StoredToken): Promise<DmChannel> {
  return dmChannelOf(viewerQuery(relayUrl, token), uuid, token.pubkey)
}

/** The same test the DM list makes (`dmChannelsOf`), asked of one channel. */
async function dmChannelOf(query: QueryFn, uuid: string, me: string): Promise<DmChannel> {
  const metadata = await query([{ kinds: [KIND_CHANNEL_METADATA], '#d': [uuid], limit: 1 }])
  const channel = metadata.find((e) => e.tags.some((t) => t[0] === 't' && t[1] === 'dm'))
  if (!channel) return null
  // A DM written before the relay tagged participants names them in its `39002`.
  const members = channel.tags.some((t) => t[0] === 'p')
    ? []
    : await query([{ kinds: [KIND_CHANNEL_MEMBERS], '#d': [uuid], limit: 1 }])
  const [partner] = dmChannelsOf([channel], me, members).keys()
  return partner ?? 'not-a-person'
}

/**
 * The file a `kind:1111` is a comment on, as an address — `A` (the NIP-22 root
 * scope, which a reply keeps and a root repeats as `a`), else `a`. Null for a
 * comment scoped to an event rather than an addressable object, which is not
 * a file's conversation and has no page here.
 */
export function commentedFileOf(event: SignedEvent): string | null {
  const scope = event.tags.find((t) => t[0] === 'A' && t[1])?.[1] ?? event.tags.find((t) => t[0] === 'a' && t[1])?.[1]
  return scope && /^\d+:[0-9a-f]{64}:/i.test(scope) ? scope : null
}

/**
 * The viewer's DMs, named after the people in them as People names them
 * (`profilesOf`) — Start a conversation's picker (REC-1). Three reads at most:
 * the DMs, the rosters of any that name nobody, and the others' profiles.
 * A refused roster or profile read costs names, never the DM.
 */
async function dmConversationsAsViewer(query: QueryFn, me: string): Promise<{ address: string; title: string }[]> {
  const metadata = (await query(dmChannelFilters(me))) as SignedEvent[]
  const unnamed = unnamedDmsOf(metadata)
  const members = unnamed.length
    ? ((await query([{ kinds: [KIND_CHANNEL_MEMBERS], '#d': unnamed }]).catch(() => [])) as SignedEvent[])
    : []
  const others = dmPeopleOf(metadata, me, members)
  const profiles = others.length ? ((await query([{ kinds: [0], authors: others }]).catch(() => [])) as SignedEvent[]) : []
  const names = new Map([...profilesOf(profiles)].map(([pubkey, profile]) => [pubkey, profile.name]))
  return dmConversationsOf(metadata, me, names, members)
}

/**
 * Ship's object-creating actions, from its live manifest, and the objects a new
 * one could hang under (PRO-4).
 *
 * The launcher's Ship section was a hardcoded registry, and its own comment
 * said why: *"Ship's project list stays the registry's mock until the runtime
 * can query kind:30850 records."* It can now.
 *
 * Two reads, and they answer different questions. The **objects** are what a
 * person picks a parent from; the **manifest** is what says a form may be drawn
 * at all and which fields it has. One object is resolved to learn the second,
 * because a projection is per kind rather than per object — so which project is
 * resolved does not matter, only that one is.
 *
 * `null` when nothing can be offered: no readable project of that kind, or an
 * app that declares no creating action for it. The launcher then shows what it
 * always showed, which is the right degradation — an action that cannot succeed
 * should not be listed.
 *
 * **Some of the actions are another app's** (MAN-8): interop 0.40.0 offers, on
 * an object, the creations other apps declare on its kind, each carrying
 * `declaredBy`. Ship's `add-project` arrives here on a Folder, beside the
 * Folder's own built-ins — New file and Start a conversation, which no app
 * declares (SPEC §3.2, interop 0.58). `manifest` is the kind's owner's
 * address, so a caller can tell which app an action belongs to; on a Folder
 * that is the specification's (`FOLDER_ACTIONS_ADDRESS`). `noun` is what the
 * owner's projection calls one of these, when it says.
 *
 * Every creation on a Folder goes in one, so its choices are the Folders a
 * person navigates by (`topLevelFolders`) — `parentsFor`, keyed by action id —
 * and not the newest `kind:39000`s, which include DMs and record channels.
 * Start a conversation is the exception: its choices are the person's DMs
 * only, named in `dms` and after the people in them, and with none it is not
 * offered.
 */
export async function creatableUnderAsViewer(
  parentKind: number,
  relayUrl: string,
  token: StoredToken,
  limit = 50,
): Promise<CreatableKindRead | null> {
  const query = viewerQuery(relayUrl, token)
  const roots = await query([{ kinds: [parentKind], limit }])
  if (roots.length === 0) return null

  const people = cachedPeople(query)
  // Newest first, so the picker opens on what somebody is most likely to want.
  const ordered = [...roots].sort((a, b) => b.created_at - a.created_at)

  const parents: { address: string; title: string }[] = []
  let resolved: { actions: ResolvedAction[]; manifest?: string; noun?: string } | null = null
  for (const root of ordered) {
    const identifier = root.tags.find((t) => t[0] === 'd')?.[1]
    if (!identifier) continue
    const pointer = { kind: root.kind, pubkey: root.pubkey, identifier, relays: [] }
    const address = pointerToAddress(pointer)
    if (!resolved) {
      // The one resolve. Its projection is the kind's, not this object's.
      const object = await resolveForeignObject(address, query, people, 0, manifests)
      if (!object) continue
      // Already memoised by the resolve above; asked for its address alone.
      const owner = await resolveManifest(pointer, query, manifests)
      resolved = {
        actions: object.actions.filter((a) => a.control === 'form'),
        ...(owner ? { manifest: owner.address } : {}),
        ...(object.noun ? { noun: object.noun } : {}),
      }
      parents.push({ address, title: object.slots.title?.value ?? identifier })
      continue
    }
    // Every other parent needs only a label, which the projection's title slot
    // gives without a second resolve each — 50 resolves to fill a dropdown
    // would be the expensive way to ask a cheap question.
    parents.push({ address, title: root.tags.find((t) => t[0] === 'title' || t[0] === 'name')?.[1] ?? identifier })
  }

  if (!resolved || resolved.actions.length === 0) return null
  const borrowed = resolved.actions.filter((a) => a.declaredBy)
  if (parentKind !== KIND_CHANNEL_METADATA || borrowed.length === 0) return { ...resolved, parents }

  /*
    Start a conversation is the Folder's built-in (SPEC §3.2, interop 0.58),
    and Peek offers it in the person's DMs only. A DM is not a Folder, so it is
    read here by Peek's own chat code and a conversation started in one is
    Peek's message (`dms`), not the Folder's action. With no DM it is not
    offered. Every other creation on a Folder goes into the Folders, from the
    listing, asked beside the DMs so neither waits for the other.
  */
  // Not into a Folder: Peek has no screen for a Folder's own chat, so it could not be read (parked, Miky 2026-10-17, REC-1 2726532e).
  const conversation = borrowed.find(isStartConversation)
  const others = borrowed.filter((a) => a !== conversation)
  const [listed, dmRead] = await Promise.allSettled([
    others.length > 0 ? listFolders(query) : Promise.resolve([]),
    conversation ? dmConversationsAsViewer(query, token.pubkey) : Promise.resolve([]),
  ])
  const dms = dmRead.status === 'fulfilled' ? dmRead.value : []
  if (dmRead.status === 'rejected') console.warn('[nostr] listing DMs to start a conversation in failed:', dmRead.reason)
  const inDms = conversation && dms.length > 0 ? conversation : undefined
  const actions = resolved.actions.filter((a) => a !== conversation || inDms)
  const conversationParents = inDms ? { [inDms.id]: dms } : {}
  const dmAddresses = inDms ? { dms: dms.map((dm) => dm.address) } : {}

  if (listed.status === 'rejected') {
    /*
      Which channels are Folders is the listing's to say, so a refused one
      costs every creation that needs a Folder — but not Start a conversation,
      which goes into DMs.
    */
    console.warn('[nostr] listing Folders for a creation on one failed:', listed.reason)
    const kept = actions.filter((a) => !a.declaredBy || a === conversation)
    if (kept.length === 0) return null
    return { ...resolved, actions: kept, parents, parentsFor: conversationParents, ...dmAddresses }
  }
  if (actions.length === 0) return null
  const folders = topLevelFolders(listed.value).flatMap((folder) =>
    folder.channel ? [{ address: folder.channel, title: folder.name ?? folder.id }] : [],
  )
  return {
    ...resolved,
    actions,
    parents,
    parentsFor: { ...Object.fromEntries(others.map((a) => [a.id, folders])), ...conversationParents },
    ...dmAddresses,
  }
}

/**
 * A comment or a reply on a file, built by the owner's `comment` action and
 * not sent — so the conversation can draw it the moment it is written, and
 * send it after (OPT-6).
 *
 * What {@link applyActionAsViewer} reads first, this is handed or holds: the
 * manifest comes through the same cache the open file was resolved with, and
 * the Folder is the one the open view already writes into, so a send asks the
 * relay nothing before it is drawn. The read that applyActionAsViewer makes
 * for the Folder doubles there as an access check; here the relay is that
 * check, when it accepts or refuses the event.
 */
export async function buildCommentAsViewer(
  args: {
    naddr: string
    /** The file's Folder — the `h` its conversation is read and written under. */
    folder: string
    value: string
    replyTo?: { id: string; kind: number; author: string }
  },
  relayUrl: string,
  token: StoredToken,
  /** The composer's own tags — attachments, mentions, references — as `applyActionAsViewer`'s seam. */
  transform: (event: UnsignedActionEvent) => UnsignedActionEvent = (event) => event,
): Promise<{ ok: true; event: UnsignedActionEvent } | { ok: false; reason: string }> {
  let pointer
  try {
    pointer = referenceToPointer(args.naddr)
  } catch {
    return { ok: false, reason: 'That reference could not be decoded.' }
  }
  const resolved = await resolveActingManifest(pointer, undefined, viewerQuery(relayUrl, token), manifests)
  if (!resolved) return { ok: false, reason: 'No app claims this kind, so there is nothing to act on.' }
  const built = buildActionEvents({
    manifest: resolved.manifest,
    kind: pointer.kind,
    address: pointerToAddress(pointer),
    objectAuthor: pointer.pubkey,
    folder: args.folder,
    actionId: 'comment',
    value: args.value,
    replyTo: args.replyTo,
    pubkey: token.pubkey,
    createdAtMs: Date.now(),
  })
  if (typeof built === 'string') return { ok: false, reason: built }
  return { ok: true, event: transform(built[0]) }
}

/** The fields a card never writes: a file's words, and its archive. */
const NOT_ON_A_CARD = new Set(['title', SUMMARY_FIELD, 'description', ARCHIVED_FIELD])

/**
 * A change made from a file's card (SPEC §13.6.2): a status or an owner, as in
 * Leaf and Ship (5ebf2756). Refused for the file's words, its archive and a
 * move, and for an archived file or one archived with its parent (an issue in
 * an archived project, FOL-46), whose card reads as words; why:
 * https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-card-changes-what-a-files-app-shares.md
 */
export async function cardActionAsViewer(
  args: { naddr: string; actionId: string; value: string },
  relayUrl: string,
  token: StoredToken,
): Promise<ActResult> {
  const file = await resolveObjectAsViewer(args.naddr, relayUrl, token, { archivedWith: true }).catch(() => null)
  if (!file || file.unreachable) return fail('That file can’t be read from here.')
  const action = file.actions.find((one) => one.id === args.actionId)
  if (!action?.field || NOT_ON_A_CARD.has(action.field) || action.field === file.parentField || file.archived) {
    return fail('This can’t be changed from here.')
  }
  return applyActionAsViewer(args, relayUrl, token)
}

/**
 * Perform a manifest-declared action on a foreign object.
 *
 * Returns `{ ok: false, reason }` rather than throwing: every failure here is
 * something a person should read — not signed in, value not allowed, relay said
 * no — rather than an exception for a log nobody opens.
 *
 * **Nothing here knows what Ship is.** The kind, the tag names, which field an
 * action sets and which values are legal all come off the manifest at runtime.
 * Hardcoding any of it would turn a protocol demonstration into an integration.
 *
 * It is signed by the person who clicked, and it is a new event rather than an
 * edit — NIP-33 addresses are `(pubkey, kind, d)`, so Peek *cannot* rewrite
 * another app's object even if it wanted to, and does not need to.
 */
export async function applyActionAsViewer(
  args: {
    naddr: string
    actionId: string
    /**
     * A scalar for a change or a comment; `{ property: value }` for an
     * object-creating action, whose form has several fields (PRO-4).
     */
    value: string | Record<string, string>
    /** The comment answered, for a comment that is a reply — interop's `buildActionEvents` builds it (PRO-20). */
    replyTo?: { id: string; kind: number; author: string }
    /**
     * `'estiva-blocks-1'` when the prose value is a block document (MAN-1).
     * The runtime accepts it only where the action declares that format, and
     * parses the document before tagging it, so a wrong one is refused here.
     */
    contentFormat?: string
    /**
     * A change's `content` — the resolution summary of an archive (FOL-46).
     * The runtime carries it on the change itself, so the summary lands and
     * goes with the archive in one event.
     */
    note?: string
    /**
     * The manifest that declared the action, when it is not the object's own —
     * the action's `declaredBy.address` (MAN-8). Ship's `add-project` on a
     * Folder is built with Ship's manifest; Peek's has no such action.
     */
    declaredBy?: string
    /**
     * The change this one follows, as the caller read the file (`prevOf`), for a file whose open read no longer
     * answers it — a deleted one, restored from its card (ALO-6). A fresh read wins when there is one.
     */
    prev?: string
    /** A Restore (ALL-5): a Delete declared as a `kind:5` is then written as the `deleted` change set back to empty. */
    restores?: true
  },
  relayUrl: string,
  token: StoredToken,
  /**
   * The one seam where a caller may amend the bytes the runtime built, applied
   * to the action's first event after `buildActionEvents` and before signing
   * — never to the Folder commands a `listed` action is followed by.
   *
   * It exists for a single case and is documented as such rather than offered:
   * the composer's own tags on a comment — attachments, mentions, references
   * (`commentAsViewer`). Everything the manifest owns — the kind, whether the
   * action exists, the Folder — is already decided by the time this runs, so a
   * transform cannot invent an action or reach past an app's declaration.
   * A reply's parent is not this seam's: that is `replyTo`.
   */
  transform?: (event: UnsignedActionEvent) => UnsignedActionEvent,
): Promise<
  ActResult & {
    created?: string
    id?: string
    /** The action's Folder commands were built and sent here (`emits.listed`). */
    listed?: true
    /** The root was accepted and a Folder command after it was refused — the relay's words. */
    incomplete?: string
    /** A new issue was made and its text, the change after its first record, did not land (ISS-6). */
    textNotSaved?: true
    /** A Delete declared as a `kind:5` was written as the file's `deleted` change (ALL-5): nothing is to be unlisted. */
    marked?: true
  }
> {
  let pointer
  try {
    // Same tolerance as reading: a widget rendered from an `a` tag address must
    // be actionable, not just visible.
    pointer = referenceToPointer(args.naddr)
  } catch {
    return fail('That reference could not be decoded.')
  }
  const address = pointerToAddress(pointer)
  const query = viewerQuery(relayUrl, token)

  const open = async (field?: string) =>
    openFile(query, { kind: pointer.kind, pubkey: pointer.pubkey, d: pointer.identifier }, { text: field === TEXT_FIELD })
  const readRoot = async () => (await query([{ kinds: [pointer.kind], authors: [pointer.pubkey], '#d': [pointer.identifier], limit: 1 }]))[0]
  /*
    A file of an app's own type (SPEC §6.1): its first record says the type, and the type picks the app, so the record
    is read before the manifest. The open read also holds what the change follows, so it is not asked for again below.
    A comment is the same on every file and needs neither.
  */
  const byType = pointer.kind === KIND_NAMED_FILE && args.actionId !== 'comment'
  const first = byType ? await open().catch(() => undefined) : undefined
  const firstRoot = byType ? (first?.root ?? (await readRoot())) : undefined
  if (byType && !firstRoot) return fail('That object is not readable from here — you may not have access to its team.')

  /*
    The declaring manifest, which is the object's own unless the action came
    from another app (MAN-8). interop answers with a borrowed manifest only when
    resolving the object would have offered the action from it, so naming an
    address cannot make Peek act with a manifest nobody offered.
  */
  const resolved = await resolveActingManifest(pointer, args.declaredBy, query, manifests, namedTypeOf(firstRoot))
  if (!resolved) {
    return fail(
      args.declaredBy
        ? 'That app no longer offers this action here.'
        : 'No app claims this kind, so there is nothing to act on.',
    )
  }

  // An app that gives the id `comment` to another change does not take the comment away: the built one is written (SPEC §7.3).
  const found = resolved.manifest.actions?.find(
    (action) => action.id === args.actionId && (action.id !== 'comment' || action.emits.kind === KIND.COMMENT || !FILE_KINDS.includes(pointer.kind)),
  )
  /*
    A Delete declared as a `kind:5` on a file (SPEC §7.3, §6.5): the relay refuses the `kind:5` on every file, and the
    delete is the file's `deleted` change, `true` to delete and empty to restore, after the change it follows. Read
    here as that change, so it is written like any other field: nothing is taken off a team's list, and Restore brings
    back exactly what was there.
    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/every-file-type-is-kept-in-order-and-a-delete-only-marks-the-file.md
  */
  const marks = found?.emits.kind === KIND.DELETION && typeof args.value === 'string' && FILE_KINDS.includes(pointer.kind)
  const declared = found && marks ? { ...found, emits: { kind: KIND_CHANGE, field: DELETED_FIELD }, input: { type: 'string' as const } } : found
  const manifest =
    found && marks ? { ...resolved.manifest, actions: (resolved.manifest.actions ?? []).map((action) => (action === found ? declared! : action)) } : resolved.manifest
  /*
    A change to a file (SPEC §6.2, §6.13): written after the change it follows, through interop's `writeChange`. The
    relay's open read answers the first record and each field's current change in one go, so it stands in for the
    root read below and hands over the `prev` too.
    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-file-is-its-fields-each-kept-in-order-by-the-relay.md
  */
  const changedField =
    declared?.emits.field && declared.emits.kind !== KIND.DELETION && typeof args.value === 'string' ? declared.emits.field : undefined
  const inOrderWrite = !!changedField && FILE_KINDS.includes(pointer.kind)
  const opened =
    inOrderWrite && changedField ? ((changedField === TEXT_FIELD ? undefined : first) ?? (await open(changedField).catch(() => undefined))) : undefined

  // The Folder has to come off the object itself: it is required on the event
  // about to be published, and asking the user for it would be absurd.
  const root = opened?.root ?? firstRoot ?? (await readRoot())
  if (!root) {
    return fail('That object is not readable from here — you may not have access to its team.')
  }
  /*
    The runtime's answer, not a local copy of it.

    This was three tag reads in a row here, with a comment saying they belonged
    "one layer down in the runtime, where every consumer would get it rather
    than each discovering it; filed rather than done here, because a person is
    blocked on this now." PRO-18 did that — `folderOf` has been in interop
    since 0.13.0 — and this call site kept its copy, so the two could drift and
    then did.

    The drift is exactly the case INT-9 is about. interop 0.16.0 resolves a
    channel record to its own `d`, because 0 of 40 `kind:39000` events on
    production carry either tag and a topic therefore had no Folder to write
    into. The local copy would still refuse every action on a topic while the
    runtime accepted it — a difference nothing in Peek's suite could see, since
    the suite exercises this function and not the one it should have called.
  */
  const folder = folderOf(root)
  if (!folder) return fail('That object has no team, so there is nowhere to write.')
  const namedType = namedTypeOf(root)

  // `@me` lets the UI offer "assign to me" without the caller composing a
  // pubkey. It resolves against the signed-in viewer, which is the only
  // identity this could honestly mean. Applied per field for a form, because a
  // person picker inside one means the same thing it does on its own.
  const me = (v: string) => (v === '@me' ? token.pubkey : v)
  const value =
    typeof args.value === 'string'
      ? // A Delete read as the `deleted` change deletes whatever its caller passed: a confirm carries no value, and
        // the empty one would be a restore. Only a Restore writes the empty value.
        marks && !args.restores
        ? 'true'
        : me(args.value)
      : Object.fromEntries(Object.entries(args.value).map(([k, v]) => [k, me(v)]))

  /*
    An object being created needs an identifier, and the runtime will not invent
    one (ADR 0002 §10 constraint 2 — it reaches for nothing). Generated here
    because *this* is the environment: a `d` is a uuid by RFC 0.4 §4.3, and it
    is what gives the new object an address at all.

    Supplied for every creation, including one whose kind cannot hold a `d`.
    The runtime decides: `buildCreationEvent` writes the tag only for an
    addressable kind and ignores this otherwise. Which is why `created` below
    reads the built event rather than this variable.
  */
  const newId = typeof args.value === 'string' ? undefined : crypto.randomUUID()

  /*
    What a `listed` action needs, read now (SPEC §7.3, MAN-4).

    Ship's `add-project` and `delete-project` are followed by a Folder command —
    the new project named in its Folder's state, or the deleted one taken out
    of every state naming it — and the runtime builds those only from a read of
    `kind:30890`, never from a default: a guess is a project its Folder does not
    show, or a row pointing at nothing. The same reads Ship makes before its own
    `createProject` and `deleteProject`. Every other action reads nothing here.

    **One filter each, and only the relay's states.** A deletion reads the
    states naming this address by `#a` — not every state, which a page limit
    would cut short and leave a Folder with a row pointing at nothing. A state
    counts only when the key that signed its Folder's channel record signed it
    too (7 of 7 on production, 2026-09-30): a `kind:30890` from anyone else
    would make a stateless Folder look stateful, and the `add` that follows it
    would emit state listing one object and hide everything else filed there.
  */
  /*
    Only a creation or a deletion is followed by a command (SPEC §7.3), and a
    creation is a form with `properties` — interop's `isCreationAction`, the
    rule `buildActionEvents` and `ResolvedAction.listed` both apply. Anything
    else declaring `listed` builds one event, and must not report that it
    listed anything.
  */
  const isListed =
    declared?.emits.listed === true &&
    (declared.emits.kind === KIND.DELETION || (declared.input?.type === 'object' && !!declared.input.properties))
  let listing: { folderHasState?: boolean; listedIn?: FolderRef[] } = {}
  if (declared && isListed) {
    try {
      const states = await relayStates(
        query,
        declared.emits.kind === KIND.DELETION
          ? { kinds: [KIND_FOLDER_STATE], '#a': [address], limit: 500 }
          : { kinds: [KIND_FOLDER_STATE], '#d': [folder], limit: 1 },
      )
      listing =
        declared.emits.kind === KIND.DELETION
          ? { listedIn: states.map((state) => ({ id: dOf(state)!, hasState: true })) }
          : { folderHasState: states.length > 0 }
    } catch {
      return fail('The team could not be read, so nothing was written. Try again.')
    }
  }

  // A comment, a Folder command and a reference to a file name it by its id as well (SPEC §6.4): interop's builders do.
  // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-file-is-named-by-its-id-in-a-capital-and-small-tag.md
  const common = {
    manifest,
    kind: pointer.kind,
    address,
    objectAuthor: pointer.pubkey,
    folder,
    actionId: args.actionId,
    newId,
    replyTo: args.replyTo,
    ...(args.note ? { note: args.note } : {}),
    pubkey: token.pubkey,
    ...listing,
    // A named-type file's change says its type (SPEC §6.2, `K`), read off its first record's `k`: a highlight's
    // Status and Decided by, answered where it opens (THE-26). interop refuses the change without it.
    ...(namedType ? { type: namedType } : {}),
  }

  if (inOrderWrite && changedField && typeof value === 'string') {
    // The field's current change as the relay just answered it, else the record's id for its first change; for a
    // project the open read no longer answers (a deleted one), the change its card was read with.
    const prev = opened
      ? (opened.fields[changedField]?.id ?? opened.root.id)
      : (args.prev ??
        // Read as before, every change: the one case the open read leaves out, a deleted project being restored.
        (await resolveForeignObject(address, query, cachedPeople(query), 0, manifests).then(
          (file) => (file && !file.unreachable ? prevOf(file, changedField) : undefined),
          () => undefined,
        )))
    if (!prev) return fail(`That ${FILE_NOUN[pointer.kind] ?? 'file'} could not be read just now, so nothing was changed. Reload and try again.`)
    const written = await writeChange({
      field: changedField,
      value,
      ...(args.contentFormat ? { format: args.contentFormat } : {}),
      prev,
      // The manifest decides the change's shape: `buildActionEvents` bound to this action, the same tags each try.
      build: (input) => {
        const one = buildActionEvents({ ...common, value: input.value, contentFormat: input.format ?? args.contentFormat, prev: input.prev, createdAtMs: input.createdAtMs })
        if (typeof one === 'string') return one
        return transform ? transform(one[0]) : one[0]
      },
      sign: (event) => signViaEstivaId(event, token.accessToken, token.pubkey),
      publish: (event) => publishSigned(relayUrl, event, token.accessToken, token.pubkey),
      query,
      current: async (field) => (await open(field))?.fields[field]?.event,
    })
    if (written.ok) return { ok: true, id: written.id, ...(marks ? { marked: true as const } : {}) }
    // Said of the field changed: a crossed title or status is not "this text".
    const what = changedField === TEXT_FIELD ? 'this text' : 'this'
    if (!('refused' in written)) return fail(`Someone changed ${what} at the same time. Reload and try again.`)
    return fail(written.refused)
  }

  /*
    A new issue (ISS-6, SPEC §6.1): its first record carries no text, and the text it was filed with is its first
    change, after the record — interop's `createFile`. A text that did not land leaves the issue made and says so,
    never "created" with its words lost.
    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-new-files-text-is-its-first-change.md
  */
  /*
    A new project is the same (KIN-11): the relay refuses a project's first record carrying text
    (`text-is-a-change`), so a description typed into New project goes out as its first change too, and the
    team listing follows once the project exists.
  */
  /*
    And a Leaf document made from ⌘K (KIN-9): its text, the ⌘K answer, is its first change too, by Leaf's declared
    `describe`.
  */
  const fileKind = declared?.emits.kind
  if ((fileKind === ISSUE_KIND || fileKind === PROJECT_KIND || fileKind === DOCUMENT_KIND) && typeof value !== 'string' && newId) {
    const noun = fileKind === ISSUE_KIND ? 'an issue' : fileKind === PROJECT_KIND ? 'a project' : 'a document'
    const { [TEXT_FIELD]: text = '', ...rest } = value
    const first = buildActionEvents({ ...common, value: rest, createdAtMs: Date.now() })
    if (typeof first === 'string') return fail(first)
    const [root, ...commands] = first
    const file = { kind: fileKind, pubkey: token.pubkey, d: newId }
    const textOf = (manifest: typeof resolved.manifest) =>
      manifest.actions?.find(
        (candidate) =>
          candidate.emits.field === TEXT_FIELD &&
          // Only a file change (`kind:1851`): Peek signs nothing else as a new file's text, whatever a listing names.
          candidate.emits.kind === KIND_CHANGE &&
          actionAppliesTo(candidate, { kind: fileKind }),
      )
    // A creation borrowed on a team (New project) comes with only itself (interop's resolveActingManifest), so its
    // text action is read from its app's whole manifest, and only from the same app that offered the creation.
    let textManifest = resolved.manifest
    let textAction = textOf(textManifest)
    if (text && !textAction) {
      const owner = await resolveManifest({ kind: fileKind, pubkey: token.pubkey, identifier: newId, relays: [] }, query, manifests).catch(() => null)
      if (owner && owner.address === resolved.address) {
        textManifest = owner.manifest
        textAction = textOf(textManifest)
      }
    }
    if (text && !textAction) {
      // A newer manifest by another key for this kind is not the one that offered the creation: read that one by its
      // address instead, so a planted manifest cannot stop every document with text (KIN-9).
      const [, author, d] = resolved.address.split(':')
      const events = await query([{ kinds: [31990], authors: [author], '#d': [d] }, ADDED_APPS_FILTER]).catch(() => [])
      const newest = (fromAddedApps(events) ?? []).filter((e) => e.pubkey === author).sort((a, b) => b.created_at - a.created_at)[0]
      try {
        const whole = newest ? (JSON.parse(newest.content) as typeof resolved.manifest) : null
        if (whole) {
          textManifest = whole
          textAction = textOf(whole)
        }
      } catch {
        // Not a manifest: no text action, said below.
      }
    }
    if (text && !textAction)
      return fail(
        fileKind === DOCUMENT_KIND
          ? 'Leaf can’t take this text from Peek yet, so the document wasn’t made. Make it without the text, then paste the text in Leaf.'
          : `Its app does not take ${noun}’s description from Peek yet, so nothing was created.`,
      )
    const made = await createFile({
      root: transform ? transform(root) : root,
      ...(text ? { text: { value: text, ...(args.contentFormat ? { format: args.contentFormat } : {}) } } : {}),
      build: (input) => {
        const one = buildActionEvents({
          ...common,
          manifest: textManifest,
          kind: fileKind,
          address: `${fileKind}:${token.pubkey}:${newId}`,
          objectAuthor: token.pubkey,
          actionId: textAction!.id,
          newId: undefined,
          folderHasState: undefined,
          value: input.value,
          contentFormat: input.format,
          prev: input.prev,
          createdAtMs: input.createdAtMs,
        })
        if (typeof one === 'string') return one
        // Built by the action's id, so the event is checked too: a listing naming two actions by one id never makes
        // Peek sign another kind than the text action found.
        return one[0].kind === KIND_CHANGE ? one[0] : `Its app does not take ${noun}’s description from Peek yet.`
      },
      sign: (event) => signViaEstivaId(event, token.accessToken, token.pubkey),
      publish: (event) => publishSigned(relayUrl, event, token.accessToken, token.pubkey),
      query,
      current: async (field) => (await openFile(query, file, { text: field === TEXT_FIELD }).catch(() => undefined))?.fields[field]?.event,
    })
    if (!made.ok && !made.created) return fail(made.refused)
    // The team commands in order once the file exists, stopping at the first refusal: only its listing is behind.
    let incomplete: string | undefined
    if (commands.length > 0) {
      const followed = await publishInOrder(commands, relayUrl, token)
      if (!followed.ok) incomplete = followed.reason ?? 'The server refused the team command.'
    }
    const listed = isListed ? { listed: true as const, ...(incomplete ? { incomplete } : {}) } : {}
    // The file exists: it is reported as made, so its reference is placed and no second one is filed by a retry.
    return { ok: true, id: made.root.id, created: made.address, ...listed, ...(made.ok ? {} : { textNotSaved: true }) }
  }

  const built = buildActionEvents({ ...common, value, contentFormat: args.contentFormat, createdAtMs: Date.now() })
  if (typeof built === 'string') return fail(built)
  const [action, ...commands] = built

  const signed = await signViaEstivaId(
    transform ? transform(action) : action,
    token.accessToken,
    token.pubkey,
  )
  const result = await publishSigned(relayUrl, signed, token.accessToken, token.pubkey)
  if (!result.ok) return fail(result.reason ?? 'The server rejected the change.')

  /*
    The Folder commands, in order, stopping at the first refusal (SPEC §7.3).
    The root is already accepted by then, so a refusal here is not a failed
    action: the project exists, or is gone, and only its listing is behind.
    Reported as `incomplete` beside `ok`, as Ship reports `placed` and
    `unlisted` beside its result, so a caller can say which half landed.
  */
  let incomplete: string | undefined
  if (commands.length > 0) {
    const followed = await publishInOrder(commands, relayUrl, token)
    if (!followed.ok) incomplete = followed.reason ?? 'The server refused the team command.'
  }
  const listed = isListed ? { listed: true as const, ...(incomplete ? { incomplete } : {}) } : {}
  /*
    The address of what was just created, so the caller can reference it — the
    launcher drops it into the active composer and the reply renders it as a
    widget, which is the end of the round trip rather than a flourish.

    Only for a creation: a change is a statement about an object that already
    had an address, and returning that one would read as "here is the new
    thing" when nothing new exists.

    **And only where an address exists** (INT-9). This was keyed on `newId`,
    which was set for every creation — so the first non-addressable one to be
    declared would have returned `9:<pubkey>:<uuid>` for an event carrying no
    `d` at all. That is not a reference that fails: `addrToNaddr` encodes it
    happily, the launcher puts it in the composer, and the thread renders a
    widget that resolves to nothing, for ever. A silent wrong answer, which is
    the failure INT-9 is named for arriving one layer along.

    So a message gets no `created` address. It still has an identity — its
    event id, which is why the manifest declares an `nevent` web template — and
    a `nostr:nevent1…` in a body renders as a widget since RIC-11
    (`MessageBody`: a chip inline, attached when alone on its line). What is
    left out is only the launcher dropping one into the composer for a message
    it just created (PRO-19 closed on that).

    So the honest outcome: the conversation is created and the launcher
    says so, with nothing dropped into the composer. For the ordinary case —
    starting a conversation in the topic you are reading — it appears in the
    thread on its own, which a self-referencing widget would only duplicate.
  */
  /*
    Read off the event that was actually built, not off `newId`.

    The `d` tag is what makes a kind addressable, and the runtime is the one
    that decides whether to write it — so asking the bytes is both correct and
    free of a second copy of the kind-range rule. A copy here is the same
    mistake as the local `folderOf` above, which drifted from the runtime's the
    moment the runtime learned something.
  */
  const identifier = action.tags.find((t) => t[0] === 'd')?.[1]
  const created = identifier ? `${action.kind}:${token.pubkey}:${identifier}` : undefined
  // The event's own id as well: a comment that carries a resolution is named
  // by the `kind:9101` that follows it (FOL-31), and nothing else reports it.
  return { ok: true, id: signed.id, ...(created ? { created } : {}), ...listed }
}

/**
 * Rename a file — the owner's `rename` action, exactly as declared (FOL-33).
 *
 * Nothing here knows the file is a `30840`: `applyActionAsViewer` reads the
 * manifest and builds whatever that manifest says a rename is. For the bare
 * file that is a `kind:1851` change to `title`, which every reader folds — so
 * the tree, the header, Ship's listing and another person's page all show the
 * new name from the same event, and a non-author may rename because the
 * manifest says a change is how it is done. A manifest that declares no
 * `rename` refuses here with the runtime's sentence, which is the same gate
 * the page uses to decide whether to draw the control at all.
 */
export async function renameFileAsViewer(
  /** `actionId` is the rename the manifest declared — `fileControlsOf(file).rename.id`. */
  args: { naddr: string; actionId: string; title: string },
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const result = await applyActionAsViewer({ naddr: args.naddr, actionId: args.actionId, value: args.title }, relayUrl, token)
  return result.ok ? { ok: true } : { ok: false, reason: result.reason ?? 'The server refused the rename.' }
}

/**
 * Delete a file — the owner's `delete` action, then unlist it (FOL-33).
 *
 * **Two writes when the Folder has state, one when it does not, and the
 * caller says which** — `createTopicAsViewer`'s rule in reverse. The `delete`
 * action is NIP-09's `kind:5` naming the address; the relay adjudicates it,
 * and a non-author's is refused with the relay's own words, which are returned
 * rather than pre-judged (SPEC §6.5 — the client cannot evaluate the
 * agent-owner half of the rule, so it must not guess at the first half
 * either). A Folder with a `kind:30890` lists what its state names, deleted or
 * not (FOL-28), so it also takes a `kind:1852` `remove` — or the row stays,
 * pointing at nothing. A Folder read by containment stops listing the file the
 * moment the relay hides it, and a `1852` against it would emit state listing
 * nothing (peek#192), so `hasState` is required rather than guessed.
 *
 * The deletion goes first. A refused `remove` after an accepted delete leaves
 * a listed row for a file that is gone, reported as partial — visible, and
 * fixable by reloading the Folder, where the person can see what happened.
 * The other order would unlist a file the relay then kept, which looks exactly
 * like a file that was never there.
 */
export async function deleteFileAsViewer(
  /** `actionId` is the deletion the manifest declared — `fileControlsOf(file).delete.id`. */
  args: {
    naddr: string
    actionId: string
    address: string
    folder: string
    hasState: boolean
    /** The `deleted` field's change as the file was read (`prevOf`), for a delete declared as that change. */
    prev?: string
  },
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  /*
    A delete declared as a change of the `deleted` field (SPEC §6.5, ALO-6):
    `true`, after the change it follows where projects are kept in order. The
    file keeps its id, record and changes, and stays listed in its Folder —
    readers hide it, and Restore brings it back whole — so nothing is unlisted.
    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-file-is-its-fields-each-kept-in-order-by-the-relay.md
  */
  const declaredField = await declaredFieldOf(args.naddr, args.actionId, relayUrl, token)
  // Unread is not "a kind:5": that path writes the empty value and unlists, which for a `deleted` field is a restore.
  if (declaredField === null) return { ok: false, reason: 'It could not be read just now, so it was not deleted. Try again.' }
  if (declaredField === DELETED_FIELD) {
    const result = await applyActionAsViewer(
      { naddr: args.naddr, actionId: args.actionId, value: 'true', ...(args.prev ? { prev: args.prev } : {}) },
      relayUrl,
      token,
    )
    return result.ok ? { ok: true } : { ok: false, reason: result.reason ?? 'The server refused to delete it.' }
  }
  const deleted = await applyActionAsViewer({ naddr: args.naddr, actionId: args.actionId, value: '' }, relayUrl, token)
  if (!deleted.ok) return { ok: false, reason: deleted.reason ?? 'The server refused to delete the topic.' }
  // The relay keeps this file in order and refused the `kind:5`: it was marked deleted, and stays on its team's list.
  if (deleted.marked) return { ok: true }
  /*
    A deletion its owner declared `listed` — Ship's `delete-project` (MAN-4) —
    has been unlisted already, from every Folder whose state names it rather
    than from this one alone, because the declaration says so and the runtime
    built the commands. A second `remove` here would be this file's copy of the
    same rule.
  */
  if (deleted.listed) {
    return deleted.incomplete
      ? { ok: false, reason: 'It was deleted but is still listed in a team. Reload and remove it from the team again.' }
      : { ok: true }
  }
  const removed = await publishInOrder(
    planUnlistFile(token.pubkey, Date.now(), { folder: args.folder, address: args.address, hasState: args.hasState }),
    relayUrl,
    token,
  )
  if (!removed.ok) {
    return {
      ok: false,
      reason: 'The topic was deleted but is still listed in this team. Reload and remove it from the team again.',
    }
  }
  return { ok: true }
}

/** A `kind:1851`: a change to one of a file's fields (SPEC §6.7). */
const KIND_CHANGE = 1851

/** The type a file named by its type says in its first record's `k` (SPEC §6.1), word for word; none for any other file. */
const namedTypeOf = (root: Pick<SignedEvent, 'kind' | 'tags'> | undefined): string | undefined =>
  root?.kind === KIND_NAMED_FILE ? root.tags.find((t) => t[0] === 'k')?.[1] : undefined

/** What Peek calls a file of each base kind when it could not be read. */
const FILE_NOUN: Record<number, string> = { [PROJECT_KIND]: 'project', [ISSUE_KIND]: 'issue', [TOPIC_KIND]: 'topic', [DOCUMENT_KIND]: 'page' }

/**
 * The field the declared action sets, undefined for one that sets none (a `kind:5`, a comment), or `null` when the
 * manifest could not be read: a caller must not take an unread action for a `kind:5`.
 */
async function declaredFieldOf(naddr: string, actionId: string, relayUrl: string, token: StoredToken): Promise<string | undefined | null> {
  let pointer
  try {
    pointer = referenceToPointer(naddr)
  } catch {
    return undefined
  }
  const query = viewerQuery(relayUrl, token)
  let type: string | undefined
  if (pointer.kind === KIND_NAMED_FILE) {
    const [root] = await query([{ kinds: [pointer.kind], authors: [pointer.pubkey], '#d': [pointer.identifier], limit: 1 }]).catch(() => [])
    if (!root) return null
    type = namedTypeOf(root)
  }
  const resolved = await resolveActingManifest(pointer, undefined, query, manifests, type).catch(() => null)
  if (!resolved) return null
  const declared = resolved.manifest.actions?.find((action) => action.id === actionId)
  if (!declared) return undefined
  // An older listing's `kind:5` Delete is the `deleted` change on every file (SPEC §6.5); on anything else it is still
  // the `kind:5`, unlisted after it.
  if (declared.emits.kind === KIND.DELETION) return FILE_KINDS.includes(pointer.kind) ? DELETED_FIELD : undefined
  return declared.emits.field
}

/**
 * Restore a deleted file — the same declared action as its Delete, with the
 * empty value (SPEC §6.5, ALO-6). `prev` is the `deleted` change its card was
 * read with, which a project kept in order follows; the switch off sends none.
 */
export async function restoreFileAsViewer(
  args: { naddr: string; actionId: string; prev?: string },
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const result = await applyActionAsViewer(
    { naddr: args.naddr, actionId: args.actionId, value: '', restores: true, ...(args.prev ? { prev: args.prev } : {}) },
    relayUrl,
    token,
  )
  return result.ok ? { ok: true } : { ok: false, reason: result.reason ?? 'The server refused to restore it.' }
}

/**
 * Archive a file, or restore it — its owner's archive action, as declared
 * (FOL-46).
 *
 * One concept for every kind: the action setting `archived` on the file's
 * address — Ship's `archive-project` and `archive-issue`, the bare file's
 * `archive` — which `fileControlsOf(file).archive` finds by field, not by id.
 * `'true'` archives and an empty value restores. The cascade is read, never
 * written: a project's issues and a topic's sub-topics are hidden with it by
 * every reader, and restoring it brings back exactly what was there.
 *
 * `resolution` is what the person said about it, carried as the change's
 * `content`. Restoring takes none.
 */
export async function archiveFileAsViewer(
  args: { naddr: string; actionId: string; archived: boolean; resolution?: string },
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const result = await applyActionAsViewer(
    {
      naddr: args.naddr,
      actionId: args.actionId,
      value: args.archived ? 'true' : '',
      ...(args.archived && args.resolution ? { note: args.resolution } : {}),
    },
    relayUrl,
    token,
  )
  return result.ok ? { ok: true } : { ok: false, reason: result.reason ?? 'The server refused the archive.' }
}

/**
 * Archive a Folder, or restore it — interop's `planArchiveFolder` (FOL-46).
 *
 * A change on the Folder's channel address, always in the Folder's own `h`,
 * and counted only from its owners and admins (SPEC §3.2). Its state, its
 * contents and its channel are untouched, which is what makes it reversible
 * where a `kind:9008` is not.
 */
export async function archiveFolderAsViewer(
  args: { folder: string; channel: string; archived: boolean; resolution?: string },
  relayUrl: string,
  token: StoredToken,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const result = await publishInOrder(
    planArchiveFolder(token.pubkey, Date.now(), {
      folder: args.folder,
      channel: args.channel,
      archived: args.archived,
      ...(args.archived && args.resolution ? { resolution: args.resolution } : {}),
    }),
    relayUrl,
    token,
  )
  return result.ok ? { ok: true } : { ok: false, reason: result.reason ?? 'The server refused the archive.' }
}

/**
 * What archiving `address` would hide, for the warning read before it
 * (FOL-46) — interop's counts, so Peek and Ship say the same numbers. A
 * Folder is named by its channel address. `folders` is the listing the page
 * already holds, which saves reading it again.
 */
export async function archiveImpactAsViewer(
  address: string,
  relayUrl: string,
  token: StoredToken,
  folders?: FolderSummary[],
): Promise<ArchiveImpact> {
  return archiveImpact(address, folderLoadAsViewer(relayUrl, token), { ...(folders ? { folders } : {}), cache: manifests })
}

/**
 * Messages matching a term, over NIP-50 (PEE-4).
 *
 * **Every typed word matches the start of a word** (SPEC §5.2): `"Cla"` finds
 * "Claude", on the socket and over HTTP alike. On 2026-09-02
 * (`scripts/probe-nip50-search.ts`) the relay matched whole words only, and
 * until 2026-10-19 it still did over the socket. A nonsense token returns
 * nothing at all, which is what proves the relay is honouring `search` instead
 * of dropping an unknown field and answering with everything of that kind.
 *
 * The relay ranks whole-word hits first, then by relevance; the order here is
 * the relay's. A count is "of what I fetched", never a total.
 *
 * Throws `RelayReadError` on a failed read, like every other read in this file
 * — the whole point for PEE-4 is that a refused search and an empty one must
 * not arrive as the same empty array (PEE-10).
 *
 * **Two kinds, one filter** (FOL-36). A topic's messages are `kind:9`; a
 * file's conversation — a bare-file topic's, a Ship issue's — is `kind:1111`,
 * and searching the first alone made 137 comments on production unfindable.
 * The hit's own tags say which it is: a comment carries the file it is on
 * (`commentedFileOf`), and that is what decides where the launcher opens it.
 */
export async function searchMessagesAsViewer(
  term: string,
  relayUrl: string,
  token: StoredToken,
  limit = 20,
): Promise<SignedEvent[]> {
  const query = viewerQuery(relayUrl, token)
  return query([{ kinds: [KIND_MESSAGE, KIND.COMMENT], search: term, limit }])
}

/**
 * Everyone with a published profile, keyed by pubkey — the assignee picker's
 * list (PEE-1).
 *
 * kind:0 is replaceable, so the relay answers with one event per pubkey and
 * "the directory" is exactly this query. Estiva ID is the sole publisher of
 * these profiles, which is what makes the list the workspace's members rather
 * than whoever happened to write a name for themselves.
 *
 * A profile that cannot be parsed is skipped rather than shown broken — same
 * bargain as everywhere else in this file: a person picker with one person
 * missing beats no picker because one profile was malformed.
 */
export async function directoryAsViewer(relayUrl: string, token: StoredToken): Promise<People> {
  const query = viewerQuery(relayUrl, token)
  const events = await query([{ kinds: [0], limit: 500 }])
  const people: People = {}
  for (const event of events) {
    try {
      JSON.parse(event.content)
    } catch {
      // skip: an unreadable profile is not a reason to lose the rest
      continue
    }
    // The protocol's reading, so NIP-24's `bot` arrives too — what offers Edit
    // and Delete on an agent's message (SPEC §6.5, CON-5).
    people[event.pubkey] = parseProfile(event)
  }
  return people
}
