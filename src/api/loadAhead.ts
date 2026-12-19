/**
 * From Desk, Peek loads what you open next before you open it (PEE-5).
 *
 * Miky, 12 Oct: "when you first open Desk, then Topics should be fetched so
 * when you open it, it's there. Same thing maybe for DMs and Topics on Desk."
 * Decided at shaping, and the Screener added at PEE-4's kickoff: once Desk has
 * drawn, in this order —
 *
 * 0. what Initiatives and Teams draw their rows from, then the page the rail's
 *    Initiatives and Teams each go back to (PEE-109);
 * 1. Topics: the Folder listing, each Folder's files, and the Folders' streams;
 * 2. the {@link AHEAD_EACH} most recently active Open work topics;
 * 3. the {@link AHEAD_EACH} Starred people with the newest messages;
 * 4. the {@link AHEAD_EACH} newest Screener items;
 *
 * then nothing more until the next open of Peek.
 *
 * Each step reads what its click would read into the same caches — the Folder
 * listing and contents, the resolved file, the conversation store — so the
 * click draws from memory and asks only what changed since. The reads wait in
 * the socket pacer's `ahead` lane (`@estiva-app/platform`): only what a window
 * leaves over, never while a click waits; over HTTP only once the person's own
 * reads have been quiet for 2 s (`bridge.ts`). A press of a key or
 * a pointer moves the ones still waiting into the click lane, since the caches
 * hand a click the read already out for the same thing. The first refused or
 * failed read stops the loader for good; what loaded stays.
 *
 * Loading ahead marks nothing read: the read marker is the open view's.
 *
 * Steps 1 to 4 only on an open with no copy on the device (Miky, 29 Nov, THE-22
 * kickoff): what they load draws from the copy at once and catches up when you
 * open it, and loading it ahead asked about half a reopen's questions again (as
 * Miky: the relay quiet at 37 s with it, 17 s without), which Ship and Leaf wait
 * behind. Step 0 on every open (Miky, 18 Dec), before the rest: both screens
 * waited for the relay before their first row, copy or not — 2 to 15 s on his
 * workspace. From the copy where it holds them, which asks the relay nothing;
 * else from the relay over HTTP, beside the connection Desk is still filling in
 * on, so it does not slow the Desk.
 *
 * `localStorage['peek.ahead'] = 'off'` turns it off, for the probe's comparison.
 */
import { useEffect, useRef, useState } from 'react'
import { loadAhead, type AheadOutcome, type AheadStep } from '@estiva-app/platform'
import { identifierFromRef, type FolderSummary, type ForeignObject } from '@estiva-app/interop'
import type { SignedEvent } from '@estiva-app/protocol'
import type { StoredToken } from '@/auth/estivaId'
import { getSocketReader, whenClickReadsQuiet } from '@/nostr/bridge'
import { copyKeptBeforeOpen } from '@/nostr/deviceCopy'
import { RelayReadError } from '@/nostr/relayRead'
import { streamMessagesByFolder, type StreamMessage } from '@/nostr/channelStreams'
import type { ChannelStore } from '@/platform/channelStore'
import { placeStreams, teamHasMemberStream, unlistedFiles } from './teamUnread'
import { loadFileParentsAhead } from './useFileParents'
import { idOfAddress } from '@/lib/listing'
import { fileRouteFromPath } from '@/lib/objectUrl'
import { readRailMemory } from '@/lib/railMemory'
import { useRelayViewer } from './foreign'
import { useDeskItems, useScreenerItems } from './desk'
import { useStarred } from './internal/starred'
import { useDmChannels } from './internal/dms'
import { useMembership } from './internal/membership'
import { channelsAskedFor, trackAhead, useHeldChannelEvents, useTabChannelStoreForAhead } from './useChannelStreams'
import { loadFoldersAhead } from './useFolderContents'
import { loadFileAddressAhead, loadForeignObjectAhead } from './useForeignConversation'
import { holdInitiativesFromCopy, loadInitiativesAhead } from './useTopicsColumn'
import { loadConversationAhead } from './useFileConversation'

/** How many of each group are loaded ahead (Miky, 12 Oct). */
export const AHEAD_EACH = 5

/** What the loader did this page load, for the first-load probe (`window.__loadAhead`). */
interface AheadRecord {
  startedAt: number
  steps: { label: string; ms: number }[]
  outcome?: { loaded: string[]; stoppedBy?: string }
  /** A reopen from the copy: only Initiatives, Teams and the pages they go back to. */
  reopen: boolean
}

/** Once per page load: "then stop until the next open". */
let started = false

/**
 * Topics' streams wait until no click read has been open for this long, at most
 * the second figure: tracking 50 Folders at the moment a click 1 s after Desk
 * was finishing made it ~500 ms slower (PEE-5).
 */
const CLICK_QUIET_MS = 1_000
const CLICK_QUIET_AT_MOST_MS = 5_000

/**
 * A step waits at most this long for what it judges by to be known: a DM's step
 * for the relay to say which channels this person has, Topics for which files
 * they are a member of. On a browser with nothing stored either can land after
 * the step starts, and a DM step that found no channel loaded nothing (QA-1's
 * Starred DM, 6 runs of 7); Topics judged before membership opens no Folder, a
 * rule `useTeamUnread` keeps too.
 */
const KNOWN_AT_MOST_MS = 10_000

/**
 * Settles once the browser has painted Desk and has nothing to do, at most 2 s later (PEE-109). Desk says it has drawn
 * before its rows are on the screen: what the loader did at that moment, in the same stretch of work, held them back by
 * about 30 ms in a reopened tab.
 */
const deskPainted = () =>
  new Promise<void>((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 2_000 })
    else setTimeout(resolve, 0)
  })

/** Settles the first time `ready` is true. */
function useOnceTrue(ready: boolean): Promise<void> {
  const [once] = useState(() => {
    let settle = () => {}
    const promise = new Promise<void>((resolve) => (settle = resolve))
    return { promise, settle }
  })
  useEffect(() => {
    if (ready) once.settle()
  }, [ready, once])
  return once.promise
}

const knownOrLater = (known: Promise<void>) => Promise.race([known, new Promise((resolve) => setTimeout(resolve, KNOWN_AT_MOST_MS))])

/**
 * A step that failed for a passing reason — the socket paused after a quota
 * refusal, a REQ never ended, the connection dropped, the relay's own load — is
 * run again a window later, at most this many times; what it had already read
 * is held, so only the rest is asked. Stopping on the first such failure left
 * Topics unloaded for a whole page load (QA-1, 16 s to open).
 */
const AHEAD_RETRIES = 2
const AHEAD_RETRY_MS = 6_000
const PASSING = /socket paused|not live|no EOSE|rate-limited|quota exceeded|reconnecting|connecting|too many concurrent|database error|did not answer/i

function passing(error: unknown): boolean {
  if (error instanceof RelayReadError && (error.kind === 'rate_limited' || error.kind === 'busy' || error.kind === 'unreachable' || error.kind === 'silent')) return true
  return PASSING.test(String(error))
}

/** `localStorage['peek.ahead'] = 'off'` turns it off, for the probe's comparison (a URL's query does not survive sign-in). */
const aheadOff = (() => {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem('peek.ahead') === 'off'
  } catch {
    return false
  }
})()

/** The newest `created_at` among `events` each key matches, by key. */
function newestBy(events: readonly SignedEvent[], keyOf: (event: SignedEvent) => string[]): Map<string, number> {
  const newest = new Map<string, number>()
  for (const event of events) {
    for (const key of keyOf(event)) newest.set(key, Math.max(newest.get(key) ?? 0, event.created_at))
  }
  return newest
}

/** The most recent first, by `at`; equal ones keep their order. */
function mostRecent<T>(items: readonly T[], at: (item: T) => number): T[] {
  return items
    .map((item, index) => ({ item, index, at: at(item) }))
    .sort((a, b) => b.at - a.at || a.index - b.index)
    .slice(0, AHEAD_EACH)
    .map(({ item }) => item)
}

/** The conversation a file's page draws in Peek's own view, or null for one it shows read-only (`useFileView`). */
function containerOf(file: ForeignObject | null) {
  const canComment = !!file?.naddr && (file.actions ?? []).some((action) => action.id === 'comment')
  return canComment && file?.address && file.folder ? { kind: 'file' as const, address: file.address, h: file.folder } : null
}

/**
 * The Folders Topics opens by default, the person's own, by `useTeamUnread`'s
 * rule: a Folder whose streams hold talk in a file they are a member of, or
 * whose state lists such a file or the parent of a joined file no state lists
 * (an issue, under its project), and every Folder that lists one of those.
 * The parents are read on the `ahead` lane into Topics' own cache.
 */
async function foldersTopicsOpens(
  folders: readonly FolderSummary[],
  store: ChannelStore,
  membership: { isMember: (address: string) => boolean; memberFiles: readonly string[] },
  at: { relayUrl: string; token: StoredToken },
): Promise<FolderSummary[]> {
  const held: Record<string, StreamMessage[]> = {}
  for (const folder of folders) {
    const events = store.events(folder.id)
    if (events) held[folder.id] = streamMessagesByFolder(events, [folder.id], at.token.pubkey)[folder.id] ?? []
  }
  // A list names a file by its address or by its id (SHI-64).
  const listed = new Set(folders.flatMap((folder) => (folder.hasState ? [...(folder.addresses ?? []), ...(folder.ids ?? [])] : [])))
  const joinedUnlisted = membership.memberFiles.filter((address) => !listed.has(address) && !listed.has(idOfAddress(address) ?? address))
  const parents = Object.fromEntries(await loadFileParentsAhead([...unlistedFiles(held, folders), ...joinedUnlisted], at))
  const placed = placeStreams(held, folders, parents)
  const holdsJoined = new Set(joinedUnlisted.map((address) => parents[address]).filter((parent): parent is string => !!parent))
  return mineOf(folders, placed.streams, holdsJoined, membership)
}

/**
 * Of `folders`, the person's own: one whose streams hold talk in a file they are a member of, or whose state lists
 * such a file, or a parent that holds one (`holdsJoined`), by its address or by its id (a moved file, SHI-64), and
 * every Folder that lists one of those.
 */
export function mineOf(
  folders: readonly FolderSummary[],
  streams: Readonly<Record<string, StreamMessage[]>>,
  holdsJoined: ReadonlySet<string>,
  membership: { isMember: (address: string) => boolean; memberFiles: readonly string[] },
): FolderSummary[] {
  // The same files by id, for a list that names them so.
  const heldIds = new Set([...holdsJoined, ...membership.memberFiles].map(idOfAddress).filter((id): id is string => id !== undefined))
  const mine = new Set<string>()
  for (const folder of folders) {
    if (teamHasMemberStream(streams[folder.id] ?? [], membership.isMember)) mine.add(folder.id)
    if (folder.hasState && folder.addresses?.some((address) => holdsJoined.has(address) || membership.isMember(address))) mine.add(folder.id)
    if (folder.hasState && folder.ids?.some((id) => heldIds.has(id))) mine.add(folder.id)
  }
  for (const folder of folders) if (mine.has(folder.id)) for (const container of folder.listedIn ?? []) mine.add(container)
  return folders.filter((folder) => mine.has(folder.id))
}

/**
 * Start loading ahead once Desk has drawn (`drawn`), the first time on this
 * page load. Desk's lists as they are at that moment decide what is loaded.
 */
export function useLoadAhead(drawn: boolean): void {
  const viewer = useRelayViewer()
  const { openWork } = useDeskItems()
  const { entries: starred } = useStarred()
  const screener = useScreenerItems()
  const { channelOf, state: channelsState } = useDmChannels()
  const held = useHeldChannelEvents()
  const store = useTabChannelStoreForAhead()
  const membership = useMembership()

  const channelsKnown = useOnceTrue(channelsState === 'present')
  const membershipKnown = useOnceTrue(membership.state !== 'unknown')

  // Desk's lists are read when Desk has drawn, not on every change after it; a DM's channel when its step runs.
  const latest = useRef({ openWork, starred, screener, channelOf, held, store, membership })
  useEffect(() => {
    latest.current = { openWork, starred, screener, channelOf, held, store, membership }
  })

  useEffect(() => {
    if (!drawn || started || aheadOff) return
    // A reopen from the copy: the copy holds what an open with none would load ahead, but not Initiatives' and Teams' rows.
    const reopen = copyKeptBeforeOpen()
    const at = viewer()
    // The store arrives once the socket is live, which can be after Desk draws from the copy: it is a dependency.
    const { openWork, starred, held } = latest.current
    if (!at || !store) return
    started = true
    const channelOf = (dmId: string) => latest.current.channelOf(dmId)

    const conversationOf = async (address: string) => {
      const file = await loadForeignObjectAhead(address, at)
      const container = containerOf(file)
      if (container) await loadConversationAhead(container, (file?.comments ?? []).map((comment) => comment.id), at)
    }
    const dmOf = async (dmId: string) => {
      if (!channelOf(dmId)) {
        await knownOrLater(channelsKnown)
      }
      // No channel yet with someone never written to: nothing to load, and no reason to stop the rest.
      const h = channelOf(dmId)
      const how = h ? await loadConversationAhead({ kind: 'channel', h }, [], at) : null
      if (how && how !== 'read') record.steps.push({ label: `DM ${dmId.slice(0, 8)} was ${how}`, ms: Math.round(performance.now() - record.startedAt) })
      if (!h) record.steps.push({ label: `no DM channel for ${dmId.slice(0, 8)}`, ms: Math.round(performance.now() - record.startedAt) })
    }

    const byFile = newestBy(held, (event) =>
      event.tags.filter((tag) => (tag[0] === 'A' || tag[0] === 'a') && tag[1]).map((tag) => tag[1]),
    )
    const byChannel = newestBy(held, (event) => (event.kind === 9 ? event.tags.filter((tag) => tag[0] === 'h').map((tag) => tag[1]) : []))
    const topics = mostRecent(
      openWork.flatMap((item) => (item.kind === 'file' ? [item] : [])),
      (item) => byFile.get(item.address) ?? 0,
    )
    const people = mostRecent(starred, (entry) => byChannel.get(channelOf(entry.dmId) ?? '') ?? 0)

    // The file the rail's item goes back to; none when it goes back to the list alone, or to a page that is no file's.
    const pageOf = async (path: string) => {
      const route = fileRouteFromPath(path.split(/[?#]/)[0]!)
      const identifier = route ? identifierFromRef(route.ref) : null
      const address = route && identifier ? await loadFileAddressAhead(route.word, identifier, at) : null
      // On a reopen the page draws from the copy, as any page read before does.
      if (address && !reopen) await conversationOf(address)
    }
    const { topicsPath, foldersPath } = readRailMemory()
    // Asked of the copy once: a second try after the relay refused goes on with the relay, from what is held.
    let copyAsked = false
    const sections: AheadStep[] = [
      {
        label: 'Initiatives and Teams',
        run: async () => {
          await knownOrLater(membershipKnown)
          const askCopy = reopen && !copyAsked
          copyAsked = true
          if (askCopy && (await holdInitiativesFromCopy(at, () => latest.current.membership))) return
          await loadInitiativesAhead(at, () => latest.current.membership)
        },
      },
      ...[...new Set([topicsPath, foldersPath])].flatMap((path) =>
        path ? [{ label: `Goes back to: ${path}`, run: () => pageOf(path) }] : [],
      ),
    ]

    let releaseFolders: (() => void) | null = null
    const steps: AheadStep[] = reopen ? [] : [
      {
        label: 'Topics',
        run: async () => {
          const began = performance.now()
          let opened = 0
          const lap = (label: string) => record.steps.push({ label: `Topics: ${label}`, ms: Math.round(performance.now() - began) })
          const folders = await loadFoldersAhead(at, async (folders) => {
            lap('listing')
            // Tracking opens the Folders' live watches, whose frames share the window: a click under way finishes first.
            await whenClickReadsQuiet(CLICK_QUIET_MS, CLICK_QUIET_AT_MOST_MS)
            lap('quiet')
            // The streams Topics judges its dots and its "yours" by; held five minutes after the loader lets go.
            // A retried step tracks again: let go of the first hold, or it is never released.
            ;(releaseFolders as (() => void) | null)?.()
            releaseFolders = trackAhead(store, folders.map((folder) => folder.id))
            await store.sync('track')
            lap('streams')
            await knownOrLater(membershipKnown)
            const mine = await foldersTopicsOpens(folders, store, latest.current.membership, at)
            lap('parents')
            opened = mine.length
            return mine
          })
          record.steps.push({ label: `Topics: ${folders.length} Folders, ${opened} opened`, ms: Math.round(performance.now() - began) })
        },
      },
      ...topics.map((item) => ({ label: `Open work: ${item.title}`, run: () => conversationOf(item.address) })),
      ...people.map((entry) => ({ label: `Starred: ${entry.name}`, run: () => dmOf(entry.dmId) })),
      // Each Screener item is read when its step runs, not when Desk draws: the DM rows fold from the channel store
      // once the socket is live, and on a browser with nothing stored that is after Desk has drawn — the list the
      // loader took then was empty. One step per item, so each keeps the loader's order, retries and stop.
      ...Array.from({ length: AHEAD_EACH }, (_, i) => ({
        label: `Screener ${i + 1}`,
        run: async () => {
          await knownOrLater(channelsKnown)
          const item = latest.current.screener[i]
          if (!item) return
          await (item.kind === 'file' ? conversationOf(item.address) : dmOf(item.dmId))
          record.steps.push({ label: `Screener: ${item.kind === 'file' ? item.title : item.authorName}`, ms: Math.round(performance.now() - record.startedAt) })
        },
      })),
    ]

    const record: AheadRecord = { startedAt: performance.now(), steps: [], reopen }
    ;(window as unknown as { __loadAhead?: AheadRecord }).__loadAhead = record
    const timed = (step: AheadStep): AheadStep => ({
      label: step.label,
      run: async () => {
        const began = performance.now()
        for (let attempt = 1; ; attempt++) {
          try {
            await step.run()
            break
          } catch (error) {
            if (attempt > AHEAD_RETRIES || !passing(error)) {
              record.steps.push({ label: `${step.label}: stopped by ${String(error).slice(0, 80)}`, ms: Math.round(performance.now() - began) })
              throw error
            }
            record.steps.push({ label: `${step.label}: again after ${String(error).slice(0, 80)}`, ms: Math.round(performance.now() - began) })
            await new Promise((resolve) => setTimeout(resolve, AHEAD_RETRY_MS))
          }
        }
        record.steps.push({ label: step.label, ms: Math.round(performance.now() - began) })
      },
    })

    // A click goes first, including a click on what the loader has already asked for.
    const promote = () => {
      getSocketReader()?.promoteAhead?.()
      channelsAskedFor()
    }
    // @estiva-escape(no-rebuilt-behaviour): not a UI behaviour — any press means a click's reads may be on the way, so the loader's waiting reads stop holding them up; nothing is closed or taken
    window.addEventListener('pointerdown', promote, true)
    // @estiva-escape(no-rebuilt-behaviour): as above, for a key that opens something; the key goes on to its target untouched
    window.addEventListener('keydown', promote, true)

    // Initiatives, Teams and their pages first, one at a time: what they are stopped by does not stop the rest.
    const all = async (): Promise<AheadOutcome> => {
      await deskPainted()
      const first = await loadAhead(sections.map(timed), { concurrency: 1 }).done
      const rest = await loadAhead(steps.map(timed)).done
      return { loaded: [...first.loaded, ...rest.loaded], stoppedBy: first.stoppedBy ?? rest.stoppedBy }
    }
    void all().then((outcome) => {
      window.removeEventListener('pointerdown', promote, true)
      window.removeEventListener('keydown', promote, true)
      ;(releaseFolders as (() => void) | null)?.()
      // Done loading ahead: a later read of what it tracked is the person's, in the click lane (and over HTTP when it must).
      channelsAskedFor()
      const stoppedBy = outcome.stoppedBy === 'stopped' ? 'stopped' : outcome.stoppedBy ? `${outcome.stoppedBy.label}: ${String(outcome.stoppedBy.error)}` : undefined
      record.outcome = { loaded: outcome.loaded, stoppedBy }
      if (stoppedBy) console.warn('[loadAhead] stopped:', stoppedBy)
    })
  }, [drawn, viewer, store, channelsKnown, membershipKnown])
}
