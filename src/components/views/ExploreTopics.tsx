import { useMemo, useState } from 'react'
import { ExploreList, KindIcon, exploreWords, type AvatarGroupMember, type ExploreLists, type ExploreRow as ListRow } from '@estiva-app/ui'
import type { ForeignObject } from '@estiva-app/interop'
import { formatActive, useExploreTopics, useFaceOf, type ExploreRow, type ExploreState, type ExploreTab } from '@/api'
import { rememberOpenedFrom } from '@/lib/openedFrom'
import type { FileControl } from '@/components/views/useFileControls'
import { useStillLoading } from '@/lib/stillLoading'
import { useReportFailure } from '@/lib/failureReports'

/** Nobody Peek can name: a dash, as the team page draws them. */
const NO_FACE = (): AvatarGroupMember => ({ name: '—' })

/** Every word the page says about what it lists: the kit's for an initiative, as Ship's and Leaf's Explore say them, so its story shows what people see (review of 23 November, E1). */
const WORDS = exploreWords({ one: 'initiative', many: 'initiatives', a: 'an' })

/** Each row's ◎, the kit's KindIcon, the icon of the Initiatives column beside it (Katerina, 16 November, I-11; review of 23 November, C7). */
const ICON = <KindIcon kind="topic" tone="inherit" />

/**
 * **Explore topics** (TOPI-6): the page Peek's Topics column ends in, in place
 * of its Other topics and Archived sections (Miky, 3 Nov: "one button like
 * 'Explore topics' that would open dedicated page where you can see all the
 * topics and even find the archived one", like Slack's browse channels).
 * It is the kit's `ExploreList`, as Ship's and Leaf's are (PEE-130): the tabs
 * and the search stay while the list scrolls, and are there while it loads.
 * It opens on All (Miky, 10 Nov).
 */
export function ExploreTopics({ onControl }: { onControl: (control: FileControl, file: ForeignObject) => void }) {
  // Opens on All, as the approved story and Slack's browse channels do (Miky, 10 Nov, at /land): the column beside it already lists yours.
  const [tab, setTab] = useState<ExploreTab>('all')
  const { state, retry } = useExploreTopics(tab)
  useReportFailure(typeof state === 'object' && 'failed' in state ? 'not-loaded' : undefined)
  // Active counts back from when the page opened, as Ship's and Leaf's do.
  const [now] = useState(() => Date.now())
  const faceOf = useFaceOf()
  // Join is Peek's own (its toast says what happened); the row turns yours at once, and back if the relay refuses.
  return (
    <ExploreTopicsView
      state={state}
      tab={tab}
      onTab={setTab}
      onRetry={retry}
      onJoin={(topic) => onControl('join', topic)}
      now={now}
      faceOf={faceOf}
    />
  )
}

/**
 * One topic as the kit's Explore row: its name and summary, its team, who is
 * in it, and when anything last happened in it. It opens the topic's page with
 * the Topics column beside it, an archived one read-only.
 */
function listRow(row: ExploreRow, now: number, faceOf: (pubkey: string) => AvatarGroupMember): ListRow {
  return {
    id: row.address,
    label: row.title,
    href: row.href,
    ...(row.summary ? { description: row.summary } : {}),
    ...(row.team !== undefined ? { team: row.team } : {}),
    ...(row.members !== undefined ? { members: { faces: (row.people ?? []).slice(0, 3).map(faceOf), count: row.members } } : {}),
    ...(row.active ? { active: formatActive(row.active * 1000, now) } : {}),
    yours: row.yours,
    archived: row.archived,
    onClick: () => rememberOpenedFrom(row.address, 'topics'),
  }
}

/** `ExploreTopics` handed what it draws — the half a story can show. */
export function ExploreTopicsView({
  state,
  tab,
  onTab,
  onRetry,
  onJoin,
  now,
  faceOf = NO_FACE,
}: {
  state: ExploreState
  tab: ExploreTab
  onTab: (tab: ExploreTab) => void
  onRetry: () => void
  onJoin: (topic: ForeignObject) => void
  /** What Active counts back from, in ms: when the page opened. */
  now: number
  /** A person's face by their key, for each row's members pill. Default a dash: the number alone tells. */
  faceOf?: (pubkey: string) => AvatarGroupMember
}) {
  useStillLoading(state === 'loading')
  const lists = useMemo((): ExploreLists => {
    if (typeof state === 'string') return state
    if ('failed' in state) return 'failed'
    const rows = (tab: ExploreTab) => state[tab].map((row) => listRow(row, now, faceOf))
    return { all: rows('all'), yours: rows('yours'), others: rows('others'), archived: rows('archived') }
  }, [state, now, faceOf])
  const join = ({ id }: ListRow) => {
    // Join is only on a live topic you are not in, and All lists every live one.
    const row = typeof state === 'object' && 'all' in state ? state.all.find((one) => one.address === id) : undefined
    if (row) onJoin(row.topic)
  }
  return <ExploreList lists={lists} tab={tab} onTab={onTab} onRetry={onRetry} onJoin={join} words={WORDS} icon={ICON} />
}
