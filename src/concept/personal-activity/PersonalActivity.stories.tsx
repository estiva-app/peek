import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { MemoryRouter } from 'react-router-dom'
import { IconBell, IconSparkles, IconTrash } from '@tabler/icons-react'
import { ActivityLine, DeletedNotice, EmptyState, MenuSection, Panel, QuotedLine } from '@estiva-app/ui'
import { DebugProvider } from '@/lib/debug'
import { PeekDataProvider } from '@/api'
import { LastSelectionProvider } from '@/lib/lastSelection'
import { DeskPageView, type DeskRow } from '@/pages/DeskPage'
import { PeekFrame } from '@/layouts/PeekFrame'
import { RailListColumn } from '@/layouts/RailListColumn'
import { SectionHeader } from '@/components/ui/SectionHeader'
import { ConceptRailEntry } from './conceptRail'

/*
  Prototype, HIGH-9 with HIGH-12 (project "Signals marked in a Leaf document"), drawn on Peek as it ships
  (origin/main bb7d9f14). Your Activity: what was done to you, across apps. Two lines so far:
  - someone deleted a signal you marked (HIGH-9), opening it as it was, with the kit's DeletedNotice and Restore;
  - someone else's Claude marked a page you made (HIGH-12), one line per run, opening the page.
  Every line is the kit's ActivityLine, New then Earlier, as a row's hover card draws them today (RowNewsCard).
  Two places to judge: a section on the Desk (A), or its own entry in the rail (B).
*/

const noop = () => {}
const MARK = { size: 16, stroke: 1.5 } as const

interface Line {
  id: string
  who: string
  agent?: string
  did: string
  time: string
  where: string
  words: string
  mark: ReactNode
  opens: 'signal' | 'page'
}

const DELETED: Line = {
  id: 'deleted',
  who: 'Katerina',
  did: 'deleted your Concern',
  time: '12 min',
  where: '7 December meeting',
  words: 'The relay may not hold a thousand teams on one box',
  mark: <IconTrash {...MARK} />,
  opens: 'signal',
}
const MARKED: Line = {
  id: 'marked',
  who: 'Katerina',
  agent: 'Katerina',
  did: 'marked 4 passages in your page',
  time: '2h',
  where: 'Leaf launch plan',
  words: '2 Decisions, a Question, a To-do',
  mark: <IconSparkles {...MARK} />,
  opens: 'page',
}
const EARLIER: Line = {
  id: 'earlier',
  who: 'Katerina',
  did: 'deleted your Insight',
  time: 'Mon',
  where: 'Pricing call',
  words: 'Teams want to pay per seat, not per relay',
  mark: <IconTrash {...MARK} />,
  opens: 'signal',
}

function Lines({ lines, seen, open }: { lines: Line[]; seen: Set<string>; open: (line: Line) => void }) {
  return (
    <>
      {lines.map((line) => (
        <ActivityLine
          key={line.id}
          person={{ name: line.who, ...(line.agent ? { agent: { name: `Claude (steered by ${line.agent})` } } : {}) }}
          did={line.did}
          time={line.time}
          mark={line.mark}
          where={line.where}
          words={line.words}
          seen={seen.has(line.id)}
          onClick={() => open(line)}
        />
      ))}
    </>
  )
}

/** The list itself, New then Earlier: a line opened moves to Earlier. */
function ActivityList({ lines, earlier, seen, open }: { lines: Line[]; earlier: Line[]; seen: Set<string>; open: (line: Line) => void }) {
  const fresh = lines.filter((l) => !seen.has(l.id))
  const old = [...lines.filter((l) => seen.has(l.id)), ...earlier]
  return (
    <div className="flex flex-col gap-2">
      {fresh.length > 0 && (
        <MenuSection label="New">
          <Lines lines={fresh} seen={seen} open={open} />
        </MenuSection>
      )}
      {old.length > 0 && (
        <MenuSection label="Earlier">
          <Lines lines={old} seen={new Set(old.map((l) => l.id))} open={open} />
        </MenuSection>
      )}
    </div>
  )
}

/** The deleted signal, opened from its line: as it was, who deleted it and Restore (the kit's DeletedNotice). */
function SignalPanel({ line, restored, onRestore }: { line: Line; restored: boolean; onRestore: () => void }) {
  const word = line.did.replace(/^deleted your /, '')
  return (
    <Panel title={word}>
      <div className="flex flex-col gap-4 p-4">
        {!restored && <DeletedNotice by={line.who} when="Today" onRestore={onRestore} />}
        <div className="flex flex-col gap-2">
          <span className="text-body-2-strong text-text-primary">{line.words}</span>
          <QuotedLine words={`…we may not hold a thousand teams on one box before the spring…`} href="https://leaf.estiva.app" external />
          <span className="text-caption text-text-muted">{`Marked by you in ${line.where} · Mon`}</span>
        </div>
      </div>
    </Panel>
  )
}

function PagePanel({ line }: { line: Line }) {
  return (
    <Panel title={line.where}>
      <div className="p-4">
        <EmptyState scope="section" message={`${line.where} opens in Leaf, with Claude's 4 marks on it.`} />
      </div>
    </Panel>
  )
}

function useActivity(startOpen?: string, startRestored = false) {
  const [seen, setSeen] = useState<Set<string>>(new Set(startOpen ? [startOpen] : []))
  const [open, setOpen] = useState<Line | undefined>([DELETED, MARKED, EARLIER].find((l) => l.id === startOpen))
  const [restored, setRestored] = useState(startRestored)
  const openLine = (line: Line) => {
    setSeen((s) => new Set(s).add(line.id))
    setOpen(line)
  }
  const panel = open ? (
    open.opens === 'signal' ? (
      <SignalPanel line={open} restored={open.id === 'deleted' ? restored : false} onRestore={() => setRestored(true)} />
    ) : (
      <PagePanel line={open} />
    )
  ) : (
    <EmptyState message="No conversation selected" />
  )
  return { seen, openLine, panel }
}

const row = (id: string, kind: DeskRow['kind'], name: string, extra: Partial<DeskRow> = {}): DeskRow => ({
  id,
  kind,
  name,
  href: kind === 'file' ? `/app/desk?open=${id}` : `/app/dms/${name.split(' ')[0]!.toLowerCase()}`,
  isUnread: false,
  isSelected: false,
  onClick: noop,
  ...extra,
})
const OPEN_WORK: DeskRow[] = [
  row('o1', 'file', 'Leaf launch plan', { isUnread: true }),
  row('o2', 'file', '7 December meeting'),
  row('o3', 'file', 'Pricing call'),
]
const STARRED: DeskRow[] = [row('s1', 'dm', 'Katerina'), row('s2', 'dm', 'Juan Foley')]

/** A: what was done to you, a section on the Desk after Urgent; hidden when empty, as every Desk section is. */
function OnTheDesk({ lines = [DELETED, MARKED], startOpen, restored }: { lines?: Line[]; startOpen?: string; restored?: boolean }) {
  const { seen, openLine, panel } = useActivity(startOpen, restored)
  const activity =
    lines.length > 0 ? (
      <div className="flex flex-col">
        <SectionHeader title="Activity" hover="none" />
        <ActivityList lines={lines} earlier={[]} seen={seen} open={openLine} />
      </div>
    ) : undefined
  return (
    <DeskPageView
      loading={false}
      screener={[]}
      onOpenScreener={noop}
      onDismissScreener={noop}
      onLaterScreener={noop}
      urgent={[]}
      openWork={OPEN_WORK}
      starred={STARRED}
      activity={activity}
      rightPanel={panel}
    />
  )
}

/** B: its own screen in the rail, after DMs; the rail's entry lit while it is open. */
function InTheRail({ lines = [DELETED, MARKED], earlier = [EARLIER], startOpen, restored }: { lines?: Line[]; earlier?: Line[]; startOpen?: string; restored?: boolean }) {
  const { seen, openLine, panel } = useActivity(startOpen, restored)
  const empty = lines.length === 0 && earlier.length === 0
  return (
    <ConceptRailEntry.Provider value={{ label: 'Activity', icon: <IconBell {...MARK} />, active: true, onClick: noop }}>
      <PeekFrame
        leftPanel={
          <RailListColumn title="Activity" rememberAs="desk">
            {empty ? (
              <EmptyState scope="rows" message="When someone deletes a signal you marked, or their Claude marks your page, it shows here." />
            ) : (
              <ActivityList lines={lines} earlier={earlier} seen={seen} open={openLine} />
            )}
          </RailListColumn>
        }
        rightPanel={panel}
      />
    </ConceptRailEntry.Provider>
  )
}

const meta = {
  title: 'Prototype/Your Activity (HIGH-9, HIGH-12)',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <MemoryRouter initialEntries={['/app/desk']}>
        <DebugProvider>
          <PeekDataProvider>
            <LastSelectionProvider>
              <Story />
            </LastSelectionProvider>
          </PeekDataProvider>
        </DebugProvider>
      </MemoryRouter>
    ),
  ],
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

export const DeskNew: Story = { name: 'A · On the Desk: Katerina deleted your Concern', render: () => <OnTheDesk /> }
export const DeskOpened: Story = { name: 'A · On the Desk: the Concern opened, with Restore', render: () => <OnTheDesk startOpen="deleted" /> }
export const DeskRestored: Story = { name: 'A · On the Desk: restored', render: () => <OnTheDesk startOpen="deleted" restored /> }
export const DeskEmpty: Story = { name: 'A · On the Desk: nothing done to you (no section)', render: () => <OnTheDesk lines={[]} /> }
export const RailNew: Story = { name: 'B · In the rail: Katerina deleted your Concern', render: () => <InTheRail /> }
export const RailOpened: Story = { name: 'B · In the rail: the Concern opened, with Restore', render: () => <InTheRail startOpen="deleted" /> }
export const RailEmpty: Story = { name: 'B · In the rail: nothing done to you', render: () => <InTheRail lines={[]} earlier={[]} /> }
