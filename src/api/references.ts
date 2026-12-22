/**
 * What `[` offers in Peek (PEE-21): Files, then Messages (Katerina, 30 Oct),
 * ranked by `@estiva-app/conversation`'s `rankReferences` and put in that
 * order by its `referenceSectionsOf` — the order every app shares.
 *
 * - **Messages:** the open thread's, then its file's (`referenceConversations`).
 * - **Files:** this Folder's — published by the page that shows it
 *   ({@link useReferenceFolder}) — then the files you read recently (your read
 *   markers), then, once you type, every topic and initiative you can open, by
 *   its title, and relay search (PEE-118).
 *
 * The editor asks synchronously on every keystroke, so the tiers are held here
 * and kept fresh by the components that can read the relay; a search answer
 * landing tells the open list to draw again (`subscribeReferences`).
 */
import { createElement, Fragment, useEffect, useRef, useSyncExternalStore } from 'react'
import { IconHash } from '@tabler/icons-react'
import type { CaptionedItem, ReferenceTriggerOptions } from '@estiva-app/ui/editor'
import {
  FILE_TIER,
  MESSAGE_TIER,
  messageCandidate,
  rankReferences,
  referenceSearch,
  referenceSectionsOf,
  type ReferenceCandidate,
} from '@estiva-app/conversation'
import { urlRunsIn } from '@estiva-app/protocol'
import { KIND_BARE_FILE, type FolderContents, type ForeignObject } from '@estiva-app/interop'
import { referenceConversations, type ConversationMessage } from '@/lib/conversationRegistry'
import { rememberedFile, rememberRecent } from '@/lib/recents'
import { MESSAGE_KIND } from '@/nostr/manifest'
import { personByPubkey } from './mentions'
import { fileCandidatesAsViewer, searchFileReferencesAsViewer } from '@/nostr/foreign'
import { useReadFrontier } from '@/nostr/useReadStateSync'
import { askLinks, knownCardValue, onLinksChanged, useRelayViewer } from './foreign'
import type { FolderContentsState } from './useFolderContents'
import { spaceTeamOf, useTeams, type Team } from './useTeams'
import { useReadableTopics } from './useTopicsColumn'

type ReferenceSection = ReturnType<NonNullable<ReferenceTriggerOptions['sections']>>[number]

/** The section headings, by the package's names for them; the list's name is FILES_MENU_COPY's. */
const REFERENCE_COPY = { files: 'Files', messages: 'Messages' }

/** At most this many links in the offered messages are asked about: each is a read, and `[` asks on every key. */
const MAX_OFFERED_LINKS = 24

/** How many recently read files are looked up — a few more than the section shows. */
const RECENT_LIMIT = 12
const ADDRESS_RE = /^\d+:[0-9a-f]{64}:.+$/

let folderFiles: ReferenceCandidate[] = []
let recentFiles: ReferenceCandidate[] = []
/** Every topic and initiative you can open, whoever made it: found by title without waiting for relay search. */
let readableTopics: ReferenceCandidate[] = []
/** The teams, for which topics are theirs: those draw the #, an initiative its own icon (Katerina, 19 Dec). */
let teamsHeld: readonly Team[] | null = null
let openFile: string | null = null
/** The file you are in is left out until its name is typed: its messages are listed already (Miky, 3 Oct and 22 Dec, PEE-119). */
const leftOut = (typed: string): string[] => (openFile && !typed.trim() ? [openFile] : [])
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())

type Viewer = ReturnType<ReturnType<typeof useRelayViewer>>
let viewerNow: () => Viewer = () => null
/** Whose answers the tiers hold. Checked on every read, not left to a re-render. */
let heldFor: string | undefined

function forgetIfSomeoneElse() {
  const pubkey = viewerNow()?.token.pubkey
  if (pubkey === heldFor) return
  heldFor = pubkey
  search.reset()
  recentFiles = []
  readableTopics = []
  teamsHeld = null
}

const search = referenceSearch({
  search: async (text) => {
    const v = viewerNow()
    if (!v) return []
    const found = await searchFileReferencesAsViewer(text, v.relayUrl, v.token)
    // Read with someone else's token: never kept for whoever is signed in now.
    if (viewerNow()?.token.pubkey !== v.token.pubkey) throw new Error('signed-in person changed')
    return found
  },
})

/** How old the topics may be when `[`'s list opens before they are read again: one may have been archived since. */
const TOPICS_FRESH_MS = 5 * 60_000
/** When `[`'s list was opened and the topics and teams it offers were asked for; 0 until the first time in this tab. */
let topicsAskedAt = 0
const openedListeners = new Set<() => void>()
const onListOpened = (tell: () => void) => {
  openedListeners.add(tell)
  return () => void openedListeners.delete(tell)
}

/**
 * Called while `[`'s list is open; told when a tier or a search answer
 * changes, and when a link in an offered message comes back, so its caption
 * reads it as what it names.
 */
export function subscribeReferences(listener: () => void): () => void {
  listeners.add(listener)
  if (Date.now() - topicsAskedAt >= TOPICS_FRESH_MS) {
    topicsAskedAt = Date.now()
    openedListeners.forEach((tell) => tell())
  }
  const unsubscribe = search.subscribe(listener)
  const unlink = onLinksChanged(listener)
  return () => {
    listeners.delete(listener)
    unsubscribe()
    unlink()
  }
}

/*
  The package's row for a message, the same in every app: the author, the
  opening words with an app link read as what it names once it has come back
  (never the raw URL), and found by its own words, not the links in them
  (Katerina, 30 Oct). Built on each read: the caption names people, and the
  directory and the links' answers fill in late.
*/
const messagesOf = (messages: ConversationMessage[], tier: number) =>
  // Oldest first on screen: the position is the recency.
  messages.flatMap((message, at) =>
    message.eventId
      ? [
          messageCandidate(
            { id: message.eventId, kind: MESSAGE_KIND, author: message.author, body: message.body, at },
            tier,
            (pubkey) => personByPubkey(pubkey)?.name,
            { resolveLink: knownCardValue },
          ),
        ]
      : [],
  )

/** Ask what the app links in the offered messages name; a known one costs nothing, and an answer redraws the list. */
function askAboutLinksIn(messages: readonly ConversationMessage[]) {
  const urls = [...new Set(messages.flatMap((message) => urlRunsIn(message.body).map((run) => run.url)))].slice(0, MAX_OFFERED_LINKS)
  if (urls.length) askLinks(urls).catch(() => {})
}

function itemOf(candidate: ReferenceCandidate): CaptionedItem {
  if (candidate.type === 'message') {
    return { id: candidate.id, label: candidate.title, snippet: candidate.caption, uri: candidate.uri, search: candidate.search }
  }
  // The title alone: the row's icon says what it is (Katerina, 7 October), so "Topic:" before it said it twice.
  // A file's summary is the row's second line, and an issue's project moves up beside its title (SUM-7).
  return {
    id: candidate.id,
    label: candidate.title,
    snippet: '',
    uri: candidate.uri,
    description: candidate.caption || undefined,
    summary: candidate.summary,
    ...(spaceTeamOf(teamsHeld, candidate.id) ? { icon: createElement(IconHash, { size: 16, stroke: 1.5, 'aria-hidden': true }) } : {}),
  }
}

/** The two sections `[` draws for what was typed. */
export function referenceSections(query: string): ReferenceSection[] {
  forgetIfSomeoneElse()
  const { here, parent } = referenceConversations()
  askAboutLinksIn([...here, ...parent])
  const ranked = rankReferences({
    messages: [...messagesOf(here, MESSAGE_TIER.here), ...messagesOf(parent, MESSAGE_TIER.parent)],
    // Search before the topics held: its answer has the title a topic was renamed to since.
    files: [...folderFiles, ...recentFiles, ...search.hits(query), ...readableTopics],
    query,
    ownKinds: [KIND_BARE_FILE],
    exclude: leftOut(query),
  })
  return referenceSectionsOf(ranked).map(({ name, items }) => ({ label: REFERENCE_COPY[name], items: items.map(itemOf) }))
}

/**
 * What a topic's Add file offers (TOP-3): `[`'s Files, ranked the same way
 * from the same tiers, with no Messages and never a topic — a topic lists
 * Ship projects, issues and Leaf documents, not other topics (Miky,
 * 2026-11-01, TOP-3's kickoff). `exclude` is the addresses already listed.
 */
export function fileChoices(query: string, exclude: readonly string[]): ReferenceCandidate[] {
  forgetIfSomeoneElse()
  const ranked = rankReferences({
    messages: [],
    files: [...folderFiles, ...recentFiles, ...search.hits(query)].filter((candidate) => candidate.kind !== KIND_BARE_FILE),
    query,
    ownKinds: [KIND_BARE_FILE],
    exclude: [...exclude, ...(openFile ? [openFile] : [])],
  })
  return ranked.files
}

/**
 * Publishes the Folder on screen as `[`'s first Files tier, and takes it back
 * when the page goes — a DM has no Folder, so its Files start at recently read.
 * `address`, the file open on the page, is offered under Files only once its name is typed: its
 * messages already lead Messages (Miky, 2026-10-03).
 */
export function useReferenceFolder(contents: FolderContentsState | undefined, address: string | null) {
  const viewer = useRelayViewer()
  useEffect(() => {
    openFile = address
    return () => {
      openFile = null
    }
  }, [address])
  const files = contents && typeof contents === 'object' && 'files' in contents ? (contents as FolderContents).files : undefined
  useEffect(() => {
    const v = viewer()
    if (!files || !v) return
    let live = true
    fileCandidatesAsViewer(files, FILE_TIER.folder, v.relayUrl, v.token)
      .then((rows) => {
        if (!live) return
        folderFiles = rows
        notify()
      })
      .catch(() => {})
    return () => {
      live = false
      folderFiles = []
      notify()
    }
  }, [files, viewer])
}

/**
 * Keeps `[`'s recently-read tier in step with your read markers, and forgets
 * every answer when the signed-in person changes (checked again on each
 * read, since this sits above AuthGate). Draws nothing; mounted by
 * PeekDataProvider.
 */
export function ReferenceSourcesSync() {
  const viewer = useRelayViewer()
  const frontier = useReadFrontier()
  const pubkey = viewer()?.token.pubkey

  useEffect(() => {
    viewerNow = viewer
    forgetIfSomeoneElse()
  }, [viewer, pubkey])

  const recent = Object.entries(frontier.merged)
    .filter(([context]) => ADDRESS_RE.test(context))
    .sort((a, b) => b[1] - a[1])
    .slice(0, RECENT_LIMIT)
  const key = `${pubkey}\n${recent.map(([address]) => address).join('\n')}`

  useEffect(() => {
    const v = viewer()
    if (!v || !recent.length) {
      recentFiles = []
      notify()
      return
    }
    let live = true
    const at = new Map(recent)
    fileCandidatesAsViewer({ addresses: [...at.keys()], at }, FILE_TIER.recent, v.relayUrl, v.token)
      .then((rows) => {
        // Answered for whoever asked; dropped if someone else is signed in by now.
        if (!live || viewerNow()?.token.pubkey !== v.token.pubkey) return
        recentFiles = rows
        notify()
      })
      .catch(() => {})
    return () => {
      live = false
    }
    // `key` is who is reading and the addresses `recent` holds; the markers' times alone do not re-read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, viewer])

  const askedAt = useSyncExternalStore(onListOpened, () => topicsAskedAt)
  // A new key asks again: the topics, and which of them were archived.
  return createElement(Fragment, null, askedAt ? createElement(ReadableTopicsTier, { key: askedAt }) : null)
}

/**
 * Every topic and initiative you can open as a tier of `[`, and the teams that
 * say which of them draw the #. Both are what the Teams and Initiatives columns
 * hold for the tab, so a tab that drew either reads nothing more here.
 */
function ReadableTopicsTier() {
  const viewer = useRelayViewer()
  const pubkey = viewer()?.token.pubkey
  const { topics, loading } = useReadableTopics({ screen: false })
  const { teams } = useTeams()

  useEffect(() => {
    // Before anything is held for this person: ReferenceSourcesSync's own effect runs after these.
    viewerNow = viewer
    forgetIfSomeoneElse()
    if (teamsHeld === teams) return
    teamsHeld = teams
    notify()
  }, [teams, viewer, pubkey])
  useEffect(() => {
    const v = viewer()
    if (!v || !topics.length) {
      // None left to read, or access to the workspace ended: what is held is offered no more.
      // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/someone-you-remove-loses-access-at-once.md
      if (!loading && readableTopics.length) {
        readableTopics = []
        notify()
      }
      return
    }
    let live = true
    // The search tier: offered once something is typed, as relay search's own answers are.
    fileCandidatesAsViewer(topics, FILE_TIER.search, v.relayUrl, v.token)
      .then((rows) => {
        if (!live || viewerNow()?.token.pubkey !== v.token.pubkey) return
        readableTopics = rows
        notify()
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [topics, loading, viewer, pubkey])

  return null
}

/**
 * Puts the file on screen first in the launcher's Recent (FOL-36), with the
 * title the header shows, its summary, and an issue's project (SUM-7) — the
 * row `[` would draw for it, so the two read alike. An issue's project costs
 * one read, and only when the address, title or summary changed, never on a
 * refresh of the same file.
 *
 * The file goes first as soon as its title is known, with what was last
 * remembered for it, so leaving before the read answers still lists it. The
 * answer then brings the summary and project up to date while it is still
 * the file open; a file `[` does not offer is its title alone, as before, and
 * a read that fails keeps what was there and is asked again on the next refresh.
 */
export function useRememberFile(file: ForeignObject | null | undefined) {
  const viewer = useRelayViewer()
  const remembered = useRef('')
  useEffect(() => {
    const id = file?.address
    const title = file?.slots.title?.value
    if (!file || !id || !title) return
    const key = `${id}\n${title}\n${file.slots.subtitle?.value ?? ''}`
    if (remembered.current === key) return
    remembered.current = key
    const known = rememberedFile(id)
    const recent = (row: { summary?: string; caption?: string } | undefined) => ({
      kind: 'file' as const,
      id,
      title,
      ...(row?.summary ? { summary: row.summary } : {}),
      ...(row?.caption ? { caption: row.caption } : {}),
    })
    rememberRecent(recent(known))
    const v = viewer()
    if (!v) return
    fileCandidatesAsViewer([file], FILE_TIER.recent, v.relayUrl, v.token).then(
      ([row]) => {
        if (remembered.current === key) rememberRecent(recent(row))
      },
      () => {
        if (remembered.current === key) remembered.current = ''
      },
    )
  }, [file, viewer])
}
