import { useMemo, useState } from 'react'
import { IconListSearch, IconPlus } from '@tabler/icons-react'
import { EmptyState, ListColumn, NavItem, NavTree, SkeletonList, Toolbar, ToolbarButton, type UnreadDotTone } from '@estiva-app/ui'
import type { ForeignObject } from '@estiva-app/interop'
import { initiativesOf, ListedFillsProvider, listHolding, listingOf, useConversationBadges, useFolders, useListedNews, usePeekActions, useTeams, useTopicsColumn, type RowNewsItem, type TopicsColumnState } from '@/api'
import { useToast } from '@/lib/toast'
import { TreeRow } from '@/components/views/FileTreeView'

type SpaceToggle = { action: 'mark' | 'unmark'; onToggle: () => void }
import { HeaderStartTopic } from '@/components/views/HeaderStartTopic'
import { TreeColumn } from '@/lib/openedFrom'
import type { FileControl } from '@/components/views/useFileControls'
import { useRailClosed } from '@/layouts/railClosed'
import { useReportFailure } from '@/lib/failureReports'
import { useStillLoading } from '@/lib/stillLoading'

/** Where Explore initiatives is (TOPI-6). */
export const EXPLORE_TOPICS_PATH = '/app/initiatives/explore'

/**
 * **Initiatives** (Katerina, 16 November: the navigation prototype; the decisions' step 7): today's Topics column in the
 * new word, an initiative being today's topic that no team marks as its space (Q-01 A). Its rows wear ◎; its + is New
 * initiative; its last row is Explore initiatives, with the list-and-magnifier icon (her pick, A of seven). No Archived
 * fold: archived initiatives are on Explore's Archived tab (Q-44).
 *
 * Today's column, kept: **Peek's Topics column** (TOP-4, TOPI-10): the topics you are a member of,
 * one flat list, the one where something just happened on top, re-sorted live
 * (Miky, 3 and 6 Nov: "sort the topics … based on recent activity", "remove
 * the subfiles from topics so it's plain list"). A topic's files, its archived
 * ones included, are in its Overview. Then one "Explore topics" row, which
 * opens the page of every topic you can read, archived ones too (TOPI-6), in
 * place of the "Other topics" and "Archived" sections. Its header has New
 * topic, as Folders' has (Miky, 2 Nov, TOP-9).
 * Built from the approved prototype (peek `concept/topics-level-up`,
 * `TopicsColumn.tsx`; Miky, 6 Nov).
 *
 * A row is the Folder tree's own (`TreeRow`): a link that opens its file
 * beside this column, with the same menu and dot.
 */
export function TopicsColumn({ selectedRef, exploring = false, onControl }: {
  /** `ref` of the open file, whose row is current. */
  selectedRef?: string
  /** Explore topics is open beside the column: its row is current. */
  exploring?: boolean
  onControl?: (control: FileControl, file: ForeignObject) => void
}) {
  // Initiatives only: a space is a team's topic now, under its team in Teams. The teams read is the one the Teams column shares.
  const { state: topics, signedOut } = useTopicsColumn()
  const { teams, failed: teamsFailed } = useTeams()
  const state = useMemo(() => initiativesOf(topics, teams, teamsFailed), [topics, teams, teamsFailed])
  const railClosed = useRailClosed()
  // Your topics carry the dot, as the Folder tree's rows do; the others are not yours to hear about.
  // A topic also lights for news on a file it lists, and for what names you one level under one, from what the column already holds (TOPI-3, ACT-2).
  const listed = useListedNews()
  // A reaction to your message turns a topic orange (ACT-7).
  const { unread, news, fills, tones } = useConversationBadges(typeof state === 'object' && 'mine' in state ? state.mine : undefined, { listed, reactions: true })
  const [starting, setStarting] = useState(false)
  /*
    An initiative's row offers Make it a topic (today's Make it a space) to a member of its team, as the Teams column does (TEA-5, TOPI-7). The teams
    read is the one a topic's page and the Teams column share, kept for the tab; Leave names the topic's team from it too.
  */
  const { markSpace } = usePeekActions()
  const { showToast } = useToast()
  const spaceOf = (topic: ForeignObject): SpaceToggle | undefined => {
    const listing = listingOf(teams, topic.address ?? undefined)
    if (!listing || !listing.team.isMember || listing.team.archived || !topic.address) return undefined
    return {
      action: listing.space ? 'unmark' : 'mark',
      onToggle: () =>
        void markSpace(listHolding(listing.team, topic), topic.address!, !listing.space).then((result) => {
          if (!result.ok) showToast({ label: result.reason, type: 'error', failure: 'not-saved' })
        }),
    }
  }
  // An archived team's topics are read-only (§3.2): their rows offer no Leave, as their page's switch cannot change.
  const leaves = (topic: ForeignObject): boolean => {
    const team = listingOf(teams, topic.address ?? undefined)?.team ?? teams?.find((candidate) => candidate.id === topic.folder)
    return !team?.archived
  }
  // The Folder list New topic chooses from, read with the column (one shared read per tab), so its dialog opens on the press.
  useFolders()
  // The open file's Folder is chosen first, as the open Folder is in Folders.
  const openFolder =
    typeof state === 'object' && 'mine' in state ? [...state.mine, ...state.others].find((file) => file.ref === selectedRef)?.folder : undefined
  return (
    // A lit topic's card reads the rest of its listed files' new comments while it is open (383a4d3b).
    <ListedFillsProvider value={fills}>
      <TopicsColumnView
        state={state}
        signedOut={signedOut}
        railClosed={railClosed}
        unread={unread}
        news={news}
        tones={tones}
        selectedRef={selectedRef}
        exploring={exploring}
        onControl={onControl}
        onNewTopic={() => setStarting(true)}
        spaceOf={spaceOf}
        leavesOf={leaves}
      />
      {starting && <HeaderStartTopic column="topics" defaultFolder={openFolder} onClose={() => setStarting(false)} />}
    </ListedFillsProvider>
  )
}

/** `TopicsColumn` handed what it draws — the half a story can show. */
export function TopicsColumnView({
  state,
  signedOut = false,
  railClosed = false,
  unread = {},
  news,
  tones,
  selectedRef,
  exploring = false,
  onControl,
  onNewTopic,
  spaceOf,
  leavesOf,
}: {
  state: TopicsColumnState
  signedOut?: boolean
  railClosed?: boolean
  unread?: Record<string, boolean>
  /** What lit each lit row (ACT-3), for its card. */
  news?: Record<string, readonly RowNewsItem[]>
  /** Each lit row's dot colour (ACT-7). */
  tones?: Record<string, UnreadDotTone>
  selectedRef?: string
  exploring?: boolean
  onControl?: (control: FileControl, file: ForeignObject) => void
  /** A topic's Make it a space, for a member of its team (TEA-5, TOPI-7). */
  spaceOf?: (topic: ForeignObject) => SpaceToggle | undefined
  /** Whether a topic's row offers Leave: not in an archived team. Every row does when absent. */
  leavesOf?: (topic: ForeignObject) => boolean
  /** The header's New initiative (TOP-9's New topic, in the new word); none signed out, since starting one acts as somebody. */
  onNewTopic?: () => void
}) {
  return (
    <ListColumn
      // Drawn again on another page (a team's, a topic's, a file's), it opens where it was left (Katerina, 17 November).
      rememberAs="initiatives"
      title="Initiatives"
      collapsed={railClosed}
      actions={
        !signedOut &&
        onNewTopic && (
          <Toolbar aria-label="Initiative list actions" surface={false}>
            {/* A plus, as the prototype draws it (I-04): it opens today's Start a topic, as Start an initiative. */}
            <ToolbarButton tooltip="New initiative" aria-label="New initiative" onClick={onNewTopic}>
              <IconPlus size={16} stroke={1.5} />
            </ToolbarButton>
          </Toolbar>
        )
      }
    >
      {/* A row clicked here opens its file with this column beside it. */}
      <TreeColumn.Provider value="topics">
        <TopicsBody state={state} signedOut={signedOut} unread={unread} news={news} tones={tones} selectedRef={selectedRef} exploring={exploring} onControl={onControl} spaceOf={spaceOf} leavesOf={leavesOf} />
      </TreeColumn.Provider>
    </ListColumn>
  )
}

function TopicsBody({
  state,
  signedOut,
  unread,
  news,
  tones,
  selectedRef,
  exploring,
  onControl,
  spaceOf,
  leavesOf,
}: {
  state: TopicsColumnState
  signedOut: boolean
  unread: Record<string, boolean>
  news?: Record<string, readonly RowNewsItem[]>
  tones?: Record<string, UnreadDotTone>
  selectedRef?: string
  exploring: boolean
  onControl?: (control: FileControl, file: ForeignObject) => void
  spaceOf?: (topic: ForeignObject) => SpaceToggle | undefined
  /** Whether a topic's row offers Leave: not in an archived team. Every row does when absent. */
  leavesOf?: (topic: ForeignObject) => boolean
}) {
  useReportFailure(!signedOut && typeof state === 'object' && 'failed' in state ? 'not-loaded' : undefined)
  useStillLoading(!signedOut && state === 'loading')
  if (signedOut) return <EmptyState scope="section" message="Sign in to see initiatives." />
  if (state === 'loading') return <SkeletonList />
  if ('failed' in state) return <EmptyState scope="section" message="Couldn’t load your initiatives. Reload to try again." />
  return (
    <NavTree selected={selectedRef}>
      {/* The approved story's empty line (Miky, 6 Nov), in the new word (Q-43), above Explore initiatives, where every other one is. */}
      {state.mine.length === 0 && <EmptyState scope="section" message="You’re in no initiatives yet." />}
      {state.mine.map((topic) => (
        <TreeRow key={topic.ref} file={topic} unread={unread} news={news} tones={tones} selectedRef={selectedRef} onControl={onControl} space={spaceOf?.(topic)} leaves={leavesOf?.(topic) ?? true} nested place="initiative" />
      ))}
      {/* Where every other initiative is, archived ones too, in place of Other and Archived sections (Miky, 6 Nov; Katerina, 16 November, Q-44). */}
      <ExploreRow exploring={exploring} />
    </NavTree>
  )
}

/**
 * The last row: Explore initiatives, a link the kit's router follows, current while its page is open. Its icon a list with
 * a magnifier (Katerina, 16 November: her pick, A of seven).
 */
function ExploreRow({ exploring }: { exploring: boolean }) {
  return <NavItem href={EXPLORE_TOPICS_PATH} label="Explore initiatives" icon={<IconListSearch size={16} stroke={1.5} aria-hidden />} active={exploring} />
}

/** The column while the file's page has not yet decided which it shows: a skeleton, under no title. */
export function PendingColumn() {
  const railClosed = useRailClosed()
  return (
    <ListColumn title="" collapsed={railClosed}>
      <SkeletonList />
    </ListColumn>
  )
}
