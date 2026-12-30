import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { KIND_BARE_FILE, isArchived, type FolderContents, type FolderSummary, type ForeignObject, type QueryFn } from '@estiva-app/interop'
import { RETRY_FIRST_MS, RETRY_MAX_MS, createRetryingRead } from '@estiva-app/platform'
import { useForeignObjects } from '@/api'
import type { StoredToken } from '@/auth/estivaId'
import { folderLoadAsViewer, listFoldersAsViewer, resolveFolderContentsAsViewer } from '@/nostr/foreign'
import { writesSoFar } from '@/nostr/bridge'
import { heldToken } from '@/auth/heldSession'
import { folderLoad } from './foreign'
import {
  isOutage,
  relayFailureKind,
  withRateLimitRetry,
  type RelayFailureKind,
} from '@/nostr/relayRead'
import { recordReadFailure } from '@/nostr/freshness'
import { useRefreshTriggers } from '@/lib/useRefreshTriggers'
import { createListingCache, type ListingLoad } from '@/platform/listingCache'
import { useListing } from '@/platform/useListing'
import { onAppsChanged } from '@/platform/appsChanged'
import { listedNow, startedFilesIn, useStartedTopicsVersion } from './pendingTopics'
import { watchTeamNames } from './liveTeamNames'

/**
 * Navigation by Folder — RFC 0.4 §4 and §5.
 *
 * **Beside `useFolderProject`, not instead of it.** That hook answers the
 * topic sidebar's question: *which Ship project is this topic paired with, and
 * what work is in motion in it*. This one answers *what files does this Folder
 * hold*, with no opinion about which of them matters. They read the same
 * container and are different questions, and collapsing them would give the
 * sidebar panel a list it does not want and this view a project it does not
 * need.
 *
 * ## It knows nothing about Ship, or about Peek
 *
 * `resolveFolderContents` answers from published manifests at runtime, so a
 * Folder holding a project, another topic and a record from an app nobody has
 * written yet comes back as three peers. No kind number reaches this file.
 *
 * ## An action, not a query
 *
 * Same shape as `useFolderProject` and for the same reason: this reads a relay
 * over HTTP, which Convex's reactive layer cannot do, so it reflects the moment
 * it resolved. The refresh triggers re-read it. A socket signal used to as
 * well, but it came from the Convex live projection, which only ever watched a
 * topic's channel, and went with it in FOL-23.
 */
export type FolderContentsState =
  | FolderContents
  | 'loading'
  | { failed: RelayFailureKind }

/** Every Folder's contents this tab has read, by Folder id (SID-2). */
const folderContentsCache = createListingCache<FolderContents, RelayFailureKind>()
/** And what is archived in each, for the Archive view — a read of its own, kept apart from the lists. */
const archivedContentsCache = createListingCache<FolderContents, RelayFailureKind>()

type ResolveFolderContents = (folder: string, options?: { includeArchived?: boolean }, read?: QueryFn) => Promise<FolderContents>
type ArchivedChildren = (parents: readonly string[], read?: QueryFn) => Promise<ForeignObject[]>

/**
 * What is archived in a Folder (Katerina, 5 October: the Archive view): its
 * archived files and those hidden with an archived parent, or — for a Folder
 * that is itself archived — everything in it, which went with it.
 *
 * And the files archived on their own under a live file it holds (PEE-58): an
 * archived issue of a live project, which no Folder lists, so the Folder read
 * never finds it. Drawn as its own row in the Folder, as an archived sub-topic
 * of a live topic is. One more read, of the live parents whose children
 * another app declares, only when there are any.
 */
function loadArchivedContents(
  resolveFolderContents: ResolveFolderContents,
  archivedChildren: ArchivedChildren,
  folder: string,
  folderArchived: boolean,
  read?: QueryFn,
): Promise<ListingLoad<FolderContents, RelayFailureKind>> {
  return withRateLimitRetry(() => resolveFolderContents(folder, { includeArchived: true }, read))
    .then(async (contents) => {
      if (folderArchived) return { ok: true as const, value: contents }
      const archived = contents.files.filter((file) => isArchived(file))
      const parents = contents.files.flatMap((file) =>
        !isArchived(file) && file.address && file.listsChildren && file.kind !== KIND_BARE_FILE ? [file.address] : [],
      )
      const under = parents.length ? await withRateLimitRetry(() => archivedChildren(parents, read)) : []
      const held = new Set(archived.map((file) => file.ref))
      return { ok: true as const, value: { ...contents, files: [...archived, ...under.filter((file) => !held.has(file.ref))] } }
    })
    .catch((error: unknown) => {
      const kind = relayFailureKind(error)
      if (isOutage(kind)) recordReadFailure(kind)
      console.warn('[nostr] archived contents read failed:', error)
      return { ok: false as const, failure: kind as RelayFailureKind }
    })
}

function loadFolderContents(
  resolveFolderContents: ResolveFolderContents,
  folder: string,
  /** The load this read is part of (APP-2); a load of its own when left out. */
  read?: QueryFn,
): Promise<ListingLoad<FolderContents, RelayFailureKind>> {
  /*
    A quota refusal is waited out at the second the relay named rather than
    drawn as a failure (FOL-40). This read is one of the six that go out
    together when the sidebar and the Folder view both refresh, so it is
    among the first to be refused — and "This folder could not be read" for
    a relay that answered promptly and will answer again in eight seconds
    is the wrong sentence twice over.
  */
  const askedAt = Date.now()
  return withRateLimitRetry(() => resolveFolderContents(folder, undefined, read))
    .then((contents) => {
      listedIn.set(folder, contents.files)
      listedNow(folder, contents.files, askedAt)
      return { ok: true as const, value: contents }
    })
    .catch((error: unknown) => {
      // Swallowed, like the project read: nothing throws and the app keeps
      // working. What the failure buys is that the view can say *which*
      // empty state this is — an empty Folder and an unreadable one look
      // identical otherwise, which is the ambiguity PEE-10 exists to remove.
      const kind = relayFailureKind(error)
      if (isOutage(kind)) recordReadFailure(kind)
      console.warn('[nostr] folder contents read failed:', error)
      return { ok: false as const, failure: kind as RelayFailureKind }
    })
}

/**
 * A Folder's files as the copy on the device answers them (PEE-4), drawn while
 * the relay's read is out. The copy answers only a listing whose every read the
 * relay answered on this device before; anything less is no answer, and the
 * Folder waits for the relay as it always has.
 */
function seedFolderContents(fromDevice: (folder: string) => Promise<FolderContents | undefined>, folder: string): void {
  fromDevice(folder)
    .then((contents) => {
      // Not into `listedIn`: OPT-9 opens a file as its latest listing holds it, and the copy's may be older.
      if (!contents || folderContentsCache.peek(folder)?.value !== undefined) return
      folderContentsCache.seed(folder, contents)
    })
    .catch(() => {})
}

/**
 * The load the Folder listing is read in, kept while it is out and for {@link LISTING_LOAD_MS} after (THE-19, APP-2):
 * a page opened on a team reads the listing and that team's files at once, and both read the same projects. In one
 * load each project's changes are asked once; in two, twice. A Folder read made later is a read of its own.
 */
let listingLoad: { read: QueryFn; until: number; writes: number; viewer: string | undefined } | undefined
/** How long a Folder read joins the listing's load after the listing answered: the listing's own fresh time. */
const LISTING_LOAD_MS = 5_000
/**
 * The listing's load, unless it is done and old, or this tab wrote since it began (it may not hold the write), or
 * someone else is signed in now (it reads as whoever was).
 */
function listingLoadNow(): QueryFn | undefined {
  const usable = listingLoad && Date.now() < listingLoad.until && listingLoad.writes === writesSoFar() && listingLoad.viewer === heldToken()?.pubkey
  return usable ? listingLoad!.read : undefined
}

/** Each Folder's files as its last listing read them (OPT-9). */
const listedIn = new Map<string, readonly ForeignObject[]>()

/**
 * A file as the Folder listing it was clicked in already holds it (OPT-9):
 * its title, its Folder and what it allows, known before the file page's own
 * resolve answers. Only the latest listing of each Folder counts, so a file
 * removed from its Folder is not still offered from an older read.
 */
export function listedFile(address: string): ForeignObject | undefined {
  for (const files of listedIn.values()) {
    const file = files.find((f) => f.address === address)
    if (file) return file
  }
  return undefined
}

/**
 * Read a Folder's contents ahead of its fold opening (SID-2) — the hover or
 * focus on its header, so the first open draws rows rather than a skeleton.
 * One Folder, the one the pointer rests on, and only one this tab has never
 * read: once anything is held, opening the fold shows it and revalidates, so a
 * second prefetch would only spend the relay's minute on a pointer passing by.
 */
export function prefetchFolderContents(resolveFolderContents: ResolveFolderContents, folder: string): void {
  if (folderContentsCache.peek(folder)) return
  void folderContentsCache.read(folder, () => loadFolderContents(resolveFolderContents, folder))
}

/** At most this many Folders' contents are loaded ahead of Topics (PEE-5). */
export const FOLDERS_AHEAD = 10

/**
 * What Topics draws first — the listing, then the files of the Folders
 * `opens` picks from it — read on the `ahead` lane before Topics is opened
 * (PEE-5, Desk's loader). Only an answer is held: a refused read writes
 * nothing, so a later open reads for itself instead of drawing a failure
 * nobody was shown. Throws the first failure, which stops the loader.
 */
export async function loadFoldersAhead(
  at: { relayUrl: string; token: StoredToken },
  opens: (folders: readonly FolderSummary[]) => Promise<readonly FolderSummary[]>,
): Promise<FolderSummary[]> {
  // One load (APP-2): the listing and the Folders read after it ask for each file's changes once between them.
  const load = folderLoadAsViewer(at.relayUrl, at.token, 'ahead')
  let folders = folderListing.snapshot().value ?? undefined
  if (folders === undefined) {
    const read = await listFoldersAsViewer(at.relayUrl, at.token, 'ahead', load)
    folders = read
    if (folderListing.snapshot().value === undefined) await folderListing.ensure(async () => read)
  }
  // Asked together: the pacer serves the `ahead` lane in order, two REQs on the wire at a time.
  await Promise.all(
    (await opens(folders)).slice(0, FOLDERS_AHEAD).map(async (folder) => {
      const held = folderContentsCache.peek(folder.id)
      if ((held?.value !== undefined && !held.seeded) || held?.inflight) return
      const askedAt = Date.now()
      const contents = await resolveFolderContentsAsViewer(folder.id, at.relayUrl, at.token, undefined, 'ahead', load)
      if (folderContentsCache.peek(folder.id)?.inflight) return
      await folderContentsCache.read(folder.id, async () => {
        listedIn.set(folder.id, contents.files)
        listedNow(folder.id, contents.files, askedAt)
        return { ok: true, value: contents }
      })
    }),
  )
  return folders
}

/**
 * The Folders some component on screen is reading now, each with how to read
 * it — what a write re-reads (`reloadFoldersOnScreen`). Counted, since the
 * page and a section can read the same Folder.
 */
const onScreen = new Map<string, { count: number; load: (read?: QueryFn) => Promise<ListingLoad<FolderContents, RelayFailureKind>> }>()

/**
 * Read again every Folder on screen — after a row's rename, move, delete or
 * archive, when the page cannot know which open section drew the file (a
 * moved file leaves one and arrives in another). Bounded by what is open, and
 * one load (APP-2), so a file two of them list has its changes asked once.
 */
export function reloadFoldersOnScreen(): Promise<void> {
  const read = folderLoad()
  return Promise.all(
    [...onScreen].map(([key, { load }]) =>
      key.startsWith(ARCHIVED_KEY)
        ? archivedContentsCache.read(key.slice(ARCHIVED_KEY.length), () => load(read))
        : folderContentsCache.read(key, () => load(read)),
    ),
  ).then(() => undefined)
}

const ARCHIVED_KEY = 'archived:'

// An app changed (ANE-4): what each Folder on screen lists is read again, in one load; the others when they are next drawn.
onAppsChanged(() => {
  folderContentsCache.stale()
  archivedContentsCache.stale()
  const read = folderLoad()
  for (const [key, { load }] of onScreen)
    void (key.startsWith(ARCHIVED_KEY)
      ? archivedContentsCache.renew(key.slice(ARCHIVED_KEY.length), () => load(read))
      : folderContentsCache.renew(key, () => load(read)))
})

/**
 * One Folder's files — or, with `archived`, what is archived in it (the
 * Archive view; `folderArchived` when the Folder itself is, so all of it).
 */
export function useFolderContents(
  folder: string | null | undefined,
  { archived = false, folderArchived = false }: { archived?: boolean; folderArchived?: boolean } = {},
): {
  state: FolderContentsState
  reload: () => Promise<void>
} {
  const { resolveFolderContents, resolveFolderContentsFromDevice, archivedChildren } = useForeignObjects()
  const load = useCallback(
    (target: string, read?: QueryFn) =>
      archived
        ? loadArchivedContents(resolveFolderContents, archivedChildren, target, folderArchived, read)
        : loadFolderContents(resolveFolderContents, target, read),
    [resolveFolderContents, archivedChildren, archived, folderArchived],
  )
  const cache = archived ? archivedContentsCache : folderContentsCache
  const screenKey = folder ? (archived ? `${ARCHIVED_KEY}${folder}` : folder) : null

  /*
    Held past this component (SID-2): a Folder collapsed and opened again, or
    drawn again by the next page's sidebar, shows what it held at once and
    revalidates behind it — with no read at all when the answer is seconds
    old, which is the hand-over between the page's read and a section's.

    A failed *re*-read keeps what is on screen (FOL-40), which the cache does
    for every reader: a 30 s tick that hits a hiccup would otherwise replace a
    read Folder with "This folder could not be read", and the next tick would
    put it back. A first read for this Folder still says so, because there is
    then no answer to keep.
  */
  const entry = useListing(cache, folder ?? null)

  const reload = useCallback(async () => {
    if (folder) await cache.read(folder, () => load(folder))
  }, [folder, load, cache])

  useEffect(() => {
    if (!folder) return
    // Nothing held yet in this tab: the copy on the device draws it until the relay answers (PEE-4).
    if (!archived && !cache.peek(folder)?.value) seedFolderContents(resolveFolderContentsFromDevice, folder)
    // The page's first read joins the listing's load when it is going out with it (THE-19); a reload or refresh, made
    // because something may have changed since, reads in a load of its own.
    void cache.revalidate(folder, () => load(folder, archived ? undefined : listingLoadNow()))
  }, [folder, load, cache, archived, resolveFolderContentsFromDevice])

  useEffect(() => {
    if (!folder || !screenKey) return
    onScreen.set(screenKey, { count: (onScreen.get(screenKey)?.count ?? 0) + 1, load: (read) => load(folder, read) })
    return () => {
      const held = onScreen.get(screenKey)
      if (!held || held.count <= 1) onScreen.delete(screenKey)
      else onScreen.set(screenKey, { ...held, count: held.count - 1 })
    }
  }, [folder, screenKey, load])

  useRefreshTriggers(() => {
    if (folder) void reload()
  }, { enabled: !!folder })

  // Contents drawn from the copy give way to the relay refusing the Folder.
  const refused = entry?.seeded && entry.failure === 'not_a_member'
  const contents = !refused ? entry?.value : undefined
  /*
    A topic just started is listed from Start on (PEE-6), until a listing of
    its Folder holds it: drawn after what the Folder holds, as a new file is.
  */
  const started = useStartedTopicsVersion()
  const withStarted = useMemo(() => {
    if (!contents || archived || !folder) return contents
    const more = startedFilesIn(folder, contents.files)
    return more.length ? { ...contents, files: [...contents.files, ...more] } : contents
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `started` is the store's version: what it holds changed
  }, [contents, archived, folder, started])
  const state: FolderContentsState = withStarted || (entry?.failure ? { failed: entry.failure } : 'loading')

  return { state, reload }
}

/**
 * The Folders a person navigates by: the top of the tree (PEE-31) — a Folder
 * with state that nothing lists. The predicate now lives in
 * `@estiva-app/interop` (FOL-5), because Ship drew its sidebar from a copy of
 * it word for word, and the two apps showing the same sections is the point.
 */
export { topLevelFolders } from '@estiva-app/interop'

/** The first wait before reading a failed Folder listing again. The platform's, since FOL-5. */
export const FOLDERS_RETRY_FIRST_MS = RETRY_FIRST_MS
/** The longest wait between re-reads while the listing keeps failing. */
export const FOLDERS_RETRY_MAX_MS = RETRY_MAX_MS

/**
 * The one listing of every Folder the viewer can see (SID-2), held past the
 * component that asked: every page mounts its own sidebar, and each used to
 * start at `null` — the whole column a skeleton, on every page change, over
 * Folders the tab had just drawn.
 *
 * `refused` and `not_a_member` are not retried: they will answer the same way.
 * `freshMs` is the listing cache's, so a page change inside five seconds reads
 * nothing and one after it re-reads, as before.
 */
const folderListing = createRetryingRead<FolderSummary[] | null>({
  retryable: (error) => {
    const kind = relayFailureKind(error)
    // `silent` too: a read the relay took and never answered may well be answered next time (5cd7579f).
    // `busy` is retried as `unreachable` is (SHIPP-6: the Teams column said "No teams yet." until a page change).
    // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-busy-relay-says-it-is-busy.md
    return kind === 'unreachable' || kind === 'rate_limited' || kind === 'silent' || kind === 'busy'
  },
  freshMs: 5_000,
})

/** The listing as the copy on the device answered it, drawn only until `folderListing` holds the relay's (PEE-4). */
let listingFromCopy: FolderSummary[] | undefined
const listingFromCopyListeners = new Set<() => void>()
function setListingFromCopy(next: FolderSummary[] | undefined): void {
  listingFromCopy = next
  for (const listener of listingFromCopyListeners) listener()
}
function subscribeListingFromCopy(listener: () => void): () => void {
  listingFromCopyListeners.add(listener)
  return () => listingFromCopyListeners.delete(listener)
}
const listingFromCopySnapshot = () => listingFromCopy
/**
 * The copy's listing being read: asked once per tab, however many lists mount before it lands. A reopen mounts six,
 * and each walked every team's file lists through the copy on the page's first frames (THE-13: a 621 ms task).
 */
let readingListingFromCopy = false

/** The ids of the Folders this tab's listing holds now (the relay's, else the copy's), with no read: what a live watch names by `#h` on a relay that needs it. */
export function heldFolderIds(): string[] {
  return (folderListing.snapshot().value ?? listingFromCopy ?? []).map((folder) => folder.id)
}

/** Told when {@link heldFolderIds} may have changed: the relay's listing or the copy's answered. */
export function subscribeHeldFolderIds(listener: () => void): () => void {
  const fromRelay = folderListing.subscribe(listener)
  const fromCopy = subscribeListingFromCopy(listener)
  return () => {
    fromRelay()
    fromCopy()
  }
}

/** Empty the held listing — what `clearListingCaches` does for the others. Tests call it between cases. */
export function clearFolderListing(): void {
  folderListing.clear()
  setListingFromCopy(undefined)
  readingListingFromCopy = false
  listedIn.clear()
  listingLoad = undefined
}

/**
 * Every Folder this viewer can see, for the navigation.
 *
 * **Read once on mount, not on the refresh triggers.** A Folder's *name*
 * changes about as often as a channel is created, and this is a global query
 * across two kinds; putting it on the interval would spend the relay's read
 * budget re-learning a list nobody is looking at. The folder *view* re-reads
 * its own contents, which is where change actually shows up.
 *
 * **A failed read is read again, and never replaces a good one** (FOL-42).
 * Reading once made a single failure last the whole session, and on production
 * it did: the listing's second request — the records whose channels it places
 * under their teams — was refused on one page load, and a project's channel
 * stayed unplaced, its team's dot dark, until a reload. So a quota refusal is
 * waited out at the time the relay names (`withRateLimitRetry`), and any other
 * failure the relay may change its mind about is read again on a backoff, from
 * {@link FOLDERS_RETRY_FIRST_MS} doubling to {@link FOLDERS_RETRY_MAX_MS}, until
 * one succeeds. Those rules are `@estiva-app/platform`'s `createRetryingRead`
 * since FOL-5, which Ship's sidebar takes too.
 *
 * The first failure is still an empty list rather than an error: the rest of
 * the navigation is unaffected, and "no folders" is what a signed-out viewer
 * legitimately sees. A failure after a good read keeps the good one.
 */
export function useFolders({ read: reads = true }: {
  /**
   * Off: only the listing this tab holds, never a read of its own — for a row (THE-19). A team's rows mount when its
   * files draw, often more than five seconds after the listing answered, and each mount read the listing again.
   */
  read?: boolean
} = {}): {
  /** `null` while the first read is in flight, or when signed out. */
  folders: FolderSummary[] | null
  signedOut: boolean
  /** The first read failed, so `folders` is `[]` without the relay having said so (PEE-42). */
  failed: boolean
  /** A read that failed is to be read again: a `failed` listing is not yet an answer (SHIPP-6). */
  retrying: boolean
  reload: () => Promise<void>
} {
  const { listFolders, listFoldersFromDevice } = useForeignObjects()

  const load = useCallback(async (): Promise<FolderSummary[] | null> => {
    // The Folder reads the page mounts meanwhile join this load (THE-19).
    const read = folderLoad()
    if (read) listingLoad = { read, until: Infinity, writes: writesSoFar(), viewer: heldToken()?.pubkey }
    try {
      // `null` is the seam saying "no viewer", which is not an empty workspace.
      return await withRateLimitRetry(() => listFolders(read))
    } catch (error: unknown) {
      const kind = relayFailureKind(error)
      if (isOutage(kind)) recordReadFailure(kind)
      console.warn('[nostr] folder listing read failed:', error)
      throw error
    } finally {
      if (read && listingLoad?.read === read) listingLoad = { ...listingLoad, until: Date.now() + LISTING_LOAD_MS }
    }
  }, [listFolders])

  const snapshot = useSyncExternalStore(folderListing.subscribe, folderListing.snapshot, folderListing.snapshot)
  const seeded = useSyncExternalStore(subscribeListingFromCopy, listingFromCopySnapshot, listingFromCopySnapshot)
  const reload = useCallback(() => folderListing.reload(load), [load])

  useEffect(() => {
    if (!reads) return
    // Nothing held yet in this tab: the copy on the device draws the listing until the relay answers (PEE-4).
    if (folderListing.snapshot().value === undefined && listingFromCopy === undefined && !readingListingFromCopy) {
      readingListingFromCopy = true
      listFoldersFromDevice()
        .then((folders) => {
          // No viewer yet: the next list to mount asks again, as whoever signs in.
          if (!folders) readingListingFromCopy = false
          else if (folderListing.snapshot().value === undefined) setListingFromCopy(folders)
        })
        // Not in the copy yet, or the copy still opening: the next list to mount asks again.
        .catch(() => {
          readingListingFromCopy = false
        })
    }
    void folderListing.ensure(load)
  }, [load, listFoldersFromDevice, reads])

  // The relay's answer, once there is one; until then, the copy's — unless the relay refused the person outright.
  const refused = snapshot.error !== undefined && ['not_a_member', 'refused'].includes(relayFailureKind(snapshot.error))
  const held = snapshot.value !== undefined ? snapshot.value : refused ? undefined : seeded
  // Another person's rename comes in live (BUZ-3): only the relay's listing is watched, never the copy's.
  const listed = reads ? snapshot.value : undefined
  useEffect(() => (listed ? watchTeamNames(listed, reload) : undefined), [listed, reload])
  // A first read that failed draws as an empty workspace, as it always has; a signed-out answer is `null`.
  const folders = held !== undefined ? held : snapshot.error !== undefined ? [] : null
  return { folders, signedOut: held === null, failed: held === undefined && snapshot.error !== undefined, retrying: snapshot.retrying, reload }
}
