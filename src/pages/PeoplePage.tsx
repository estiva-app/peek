import { useEffect, useMemo, type ReactNode } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { COULD_NOT_LOAD } from '@estiva-app/conversation'
import { ConversationLayout, EmptyState, SkeletonList, type UnreadDotTone } from '@estiva-app/ui'
import { PeekFrame } from '@/layouts/PeekFrame'
import { RailListColumn } from '@/layouts/RailListColumn'
import { PersonItem } from '@/components/ui/PersonItem'
import { Divider } from '@/components/ui/Divider'
import { useReportFailure } from '@/lib/failureReports'
import { useStillLoading } from '@/lib/stillLoading'
import { StarredSection, type StarredItem } from '@/components/ui/StarredSection'
import { useDmConversationView } from '@/components/views/useDmConversationView'
import {
  hasRelay,
  isPersonKey,
  useDmChannels,
  useDmVisibility,
  useOpenWorkDms,
  usePeopleRetry,
  useStarred,
  useUnread,
  useWorkspacePeople,
  type RowNewsItem,
} from '@/api'
import { useDebug } from '@/lib/debug'
import { useLastSelection } from '@/lib/lastSelection'
import { rememberRecent } from '@/lib/recents'
import { useTabTitle } from '@/lib/useTabTitle'
import { useHiddenDmsComeBack } from './useHiddenDmsComeBack'

/**
 * The People page: starred people and everyone in the workspace on the left,
 * and the direct message with the chosen person beside them.
 */
export function PeoplePage() {
  const { dmHasUnread, dmIsUrgent, dmNews, dmTone } = useUnread()
  const navigate = useNavigate()
  const { dmId: lastDmId, setLastDmId } = useLastSelection()
  const { id: routeId } = useParams<{ id: string }>()
  const { entries: starredEntries, isLoading: starredLoading, failed: starredFailed, retry: retryStarred } = useStarred()
  const retryPeople = usePeopleRetry()
  const { isDmHidden, canHideDm, hideDm: hideDmRemote, refreshHidden } = useDmVisibility()
  const { partners } = useDmChannels()
  useHiddenDmsComeBack(partners, isDmHidden, dmHasUnread, dmNews, refreshHidden)
  const { state: debug } = useDebug()
  const showUnreads = debug.unreads.people

  // Everyone in the workspace appears in the DM list (ruling 2026-07-08), read
  // from the relay: the roster, named by profiles, humans only (REM-3). A DM's
  // id IS the partner's pubkey (§2.4) — the same for every viewer and every
  // app, so two people always address the same conversation. People with no
  // conversation yet simply start empty; anyone the viewer already has a DM
  // with stays listed after leaving the roster. undefined = still loading.
  // (Teams are hidden until they're a real feature — user ruling 2026-07-15.)
  const people = useWorkspacePeople(partners)
  const DMS = useMemo(() => people?.map((p) => ({ id: p.id, name: p.name, avatarSrc: p.avatarSrc })), [people])
  const ALL_ITEMS = useMemo(() => DMS ?? [], [DMS])
  const DM_IDS = useMemo(() => new Set((DMS ?? []).map((d) => d.id)), [DMS])

  // URL is the source of truth — derive selection from routeId.
  const selectedId: string | null = routeId ?? lastDmId ?? null
  // The person whose conversation is open, once the roster names them; "DMs" with none open (People until 16 November).
  useTabTitle(selectedId ? DMS?.find((dm) => dm.id === selectedId)?.name || undefined : 'DMs')

  const starredDmItems: StarredItem[] = starredEntries
    .filter((e) => e.kind === 'dm')
    .map<StarredItem>((e) => {
      const urgent = showUnreads && dmIsUrgent(e.dmId)
      return {
        id: e.dmId,
        name: e.name,
        avatarSrc: e.avatarSrc,
        isUnread: (showUnreads && dmHasUnread(e.dmId)) || urgent,
        isUrgent: urgent,
        news: showUnreads ? dmNews(e.dmId) : undefined,
        tone: dmTone(e.dmId),
      }
    })
    .sort((a, b) => Number(b.isUnread) - Number(a.isUnread))

  const starredDmIds = new Set(starredDmItems.map((s) => s.id))
  // Sort: unread first when toggle on, otherwise input order. Then drop starred
  // DMs, and the ones the viewer has hidden (DMS-6). Hidden is the relay's
  // per-viewer set, so it never touches the Starred section: a star is an
  // explicit ask to keep something in front of you, and the two lists are
  // curated separately. A hidden DM comes back by being opened — from the
  // launcher, the Desk or a star — so nothing here is a way to lose one.
  const sortedDms = showUnreads
    ? [...(DMS ?? [])].sort((a, b) => Number(dmHasUnread(b.id)) - Number(dmHasUnread(a.id)))
    : DMS ?? []
  const visibleDms = sortedDms.filter((dm) => !starredDmIds.has(dm.id) && !isDmHidden(dm.id))

  const hideDm = (dmId: string) => {
    void hideDmRemote(dmId)
    // Hiding what you're looking at → back to the bare list, no stale URL
    // (also drop the remembered selection or the redirect brings it back —
    // and reopening it would undo the hide).
    if (selectedId === dmId) {
      setLastDmId(null)
      navigate('/app/dms', { replace: true })
    }
  }

  useEffect(() => {
    /*
      A link from before REM-3 names a Convex id or `seedKey`. Nothing but
      Convex can say whose, so it lands on the list rather than on somebody's
      conversation by guess; stars and open work carried the pubkey and were
      moved, and every link Peek draws now is a pubkey.
    */
    if (routeId && hasRelay && !isPersonKey(routeId)) {
      if (lastDmId === routeId) setLastDmId(null)
      navigate('/app/dms', { replace: true })
      return
    }
    if (routeId && DM_IDS.has(routeId)) {
      setLastDmId(routeId)
      // The launcher's Recent group (UIG-29, C3).
      rememberRecent({ kind: 'person', id: routeId })
    } else if (!routeId && lastDmId != null) {
      // Returning to /app/dms with no id — restore last selection in URL.
      navigate(`/app/dms/${lastDmId}`, { replace: true })
    }
  }, [routeId, lastDmId, navigate, setLastDmId, DM_IDS])

  const selectedItem = selectedId ? ALL_ITEMS.find((i) => i.id === selectedId) : null
  const isDm = selectedId != null && DM_IDS.has(selectedId)

  // Open work from a person's ⋮, as from their DM's header (Katerina, 30 October).
  const openWorkDms = useOpenWorkDms()

  const dmView = useDmConversationView({
    dmId: isDm ? selectedId : null,
    dmName: isDm ? selectedItem?.name : undefined,
    onHideDm: isDm && canHideDm(selectedId) ? () => hideDm(selectedId) : undefined,
  })

  // Nobody to draw, and the read of them failed. With the names from the copy on the device, the list is drawn.
  const peopleFailed = DMS === undefined && retryPeople !== undefined

  return (
    <PeoplePageView
      loading={DMS === undefined || starredLoading}
      onRetry={
        peopleFailed || starredFailed
          ? () => {
              if (peopleFailed) retryPeople?.()
              if (starredFailed) retryStarred()
            }
          : undefined
      }
      starred={starredDmItems}
      people={visibleDms.map((dm) => {
        const urgent = showUnreads && dmIsUrgent(dm.id)
        return {
          id: dm.id,
          name: dm.name,
          avatarSrc: dm.avatarSrc,
          isUnread: (showUnreads && dmHasUnread(dm.id)) || urgent,
          isUrgent: urgent,
          news: showUnreads ? dmNews(dm.id) : undefined,
          tone: dmTone(dm.id),
          canHide: canHideDm(dm.id),
        }
      })}
      selectedId={selectedId}
      onHideDm={hideDm}
      openWorkActionFor={openWorkDms ? (id) => (openWorkDms.has(id) ? 'remove' : 'add') : undefined}
      onToggleOpenWork={openWorkDms ? (id) => (openWorkDms.has(id) ? openWorkDms.remove(id) : openWorkDms.add(id)) : undefined}
      rightPanel={
        DMS === undefined
          ? // The roster is still in: the conversation that is coming, as the kit draws it loading (Katerina, 2 November).
            selectedId && !peopleFailed
            ? <ConversationLayout threads="beside" items={[]} loading />
            : <div className="flex-1 h-full" />
          : dmView.rightPanel
      }
    />
  )
}

/** One row in the people list, with everything it needs already decided. */
export interface PeopleListItem {
  id: string
  name: string
  /** The profile's picture; absent falls back to the name-keyed registry. */
  avatarSrc?: string
  isUnread: boolean
  isUrgent: boolean
  news?: readonly RowNewsItem[]
  /** The dot's colour (ACT-7): orange when reactions to you are all that is new. */
  tone?: UnreadDotTone
  /** Hiding is offered only where it can succeed (DMS-6). */
  canHide: boolean
}

/**
 * The People page's body, handed everything it draws — the half a story can
 * show (UIG-17).
 *
 * `PeoplePage` above reads, sorts and routes; this one only draws, so a story
 * can put it in the shell with a fixture and show an empty workspace, a long
 * list or a first read still in flight — none of which the live page could
 * ever be made to show.
 */
export function PeoplePageView({
  loading,
  onRetry,
  starred,
  people,
  selectedId,
  onHideDm,
  openWorkActionFor,
  onToggleOpenWork,
  rightPanel,
}: {
  /** The first read, still in flight. Not the same as an empty workspace. */
  loading: boolean
  /** Given when the list could not be read and there is none to draw: says so, and asks again. */
  onRetry?: () => void
  starred: StarredItem[]
  /** Already sorted, already filtered of starred and hidden. */
  people: PeopleListItem[]
  selectedId: string | null
  onHideDm: (id: string) => void
  /** A person's Open work item on their ⋮: add or remove; undefined offers none (Katerina, 30 October). */
  openWorkActionFor?: (id: string) => 'add' | 'remove' | undefined
  onToggleOpenWork?: (id: string) => void
  /** The open DM: its header, its conversation and its open thread beside, all the kit's ConversationLayout. */
  rightPanel?: ReactNode
}) {
  useStillLoading(loading && !onRetry)
  useReportFailure(onRetry ? 'not-loaded' : undefined)
  return (
    <PeekFrame
      leftPanel={
        /* No Sort by and no New conversation until they do something: only what can succeed is offered (Katerina, 2 November). */
        <RailListColumn title="DMs" rememberAs="dms">
          {onRetry ? (
            <EmptyState scope="section" message={COULD_NOT_LOAD} action={{ label: 'Try again', onClick: onRetry }} />
          ) : loading ? (
            <SkeletonList rows={8} />
          ) : (
            <>
              <StarredSection
                items={starred}
                selectedId={selectedId}
                openWorkActionFor={openWorkActionFor}
                onToggleOpenWork={onToggleOpenWork}
              />

              {/* Divider only when there are people below it — no dangling
                  line when the workspace has no one else yet (issue #2). */}
              {people.length > 0 && <Divider className="my-2" />}

              {people.map((dm) => (
                <PersonItem
                  key={dm.id}
                  id={dm.id}
                  name={dm.name}
                  avatarSrc={dm.avatarSrc}
                  unread={dm.isUnread}
                  urgent={dm.isUrgent}
                  news={dm.news}
                  unreadTone={dm.tone}
                  active={selectedId === dm.id}
                  onHide={dm.canHide ? () => onHideDm(dm.id) : undefined}
                  openWorkAction={openWorkActionFor?.(dm.id)}
                  onToggleOpenWork={onToggleOpenWork ? () => onToggleOpenWork(dm.id) : undefined}
                />
              ))}
            </>
          )}
        </RailListColumn>
      }
      rightPanel={rightPanel}
    />
  )
}

