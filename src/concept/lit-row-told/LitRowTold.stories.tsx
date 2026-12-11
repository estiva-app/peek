import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { MemoryRouter } from 'react-router-dom'
import { userEvent, within } from 'storybook/test'
import { IconSparkles, IconTrash } from '@tabler/icons-react'
import { ActivityLine, DeletedNotice, EmptyState, MenuSection, Panel, QuotedLine } from '@estiva-app/ui'
import { DebugProvider } from '@/lib/debug'
import { PeekDataProvider } from '@/api'
import { LastSelectionProvider } from '@/lib/lastSelection'
import { DeskPageView, type DeskRow } from '@/pages/DeskPage'

/*
  Prototype, HIGH-9 with HIGH-12 (project "Signals marked in a Leaf document"), drawn on Peek as it ships
  (origin/main bb7d9f14). No Activity list of its own (Miky, 11 Dec): what was done to you lights the row of the page
  it happened on, wherever that page has a row for you, as a reaction to your message lights a row today.
  - Katerina deleted a Concern you marked on the 7 December meeting page (HIGH-9): the page's row lights; its card
    says so; the line opens the Concern as it was, with the kit's DeletedNotice and Restore.
  - Katerina's Claude marked a page you made (HIGH-12): one line per run; it opens the page.
  The card is RowNewsCard's: "New" over the kit's ActivityLine. The dot is the reaction's (orange): something was done
  to your thing, not said to you — a lean for Katerina to settle.
*/

const noop = () => {}
const MARK = { size: 16, stroke: 1.5 } as const

interface Line {
  id: string
  who: string
  agent?: string
  did: string
  time: string
  words: string
  mark: ReactNode
  opens: 'signal' | 'page'
  page: string
}

const DELETED: Line = {
  id: 'deleted',
  who: 'Katerina',
  did: 'deleted your Concern',
  time: '12 min',
  words: 'The relay may not hold a thousand teams on one box',
  mark: <IconTrash {...MARK} />,
  opens: 'signal',
  page: '7 December meeting',
}
const MARKED: Line = {
  id: 'marked',
  who: 'Katerina',
  agent: 'Katerina',
  did: 'marked 4 passages in your page',
  time: '2h',
  words: '2 Decisions, a Question, a To-do',
  mark: <IconSparkles {...MARK} />,
  opens: 'page',
  page: 'Leaf launch plan',
}

/** A lit row's card, as RowNewsCard draws one: "New" over the lines. */
function Card({ line, open }: { line: Line; open: (line: Line) => void }) {
  return (
    <div className="p-1">
      <MenuSection label="New">
        <ActivityLine
          person={{ name: line.who, ...(line.agent ? { agent: { name: `Claude (steered by ${line.agent})` } } : {}) }}
          did={line.did}
          time={line.time}
          mark={line.mark}
          words={line.words}
          onClick={() => open(line)}
        />
      </MenuSection>
    </div>
  )
}

/** The deleted signal, opened from its line: as it was, who deleted it and Restore (the kit's DeletedNotice). */
function SignalPanel({ line, restored, onRestore }: { line: Line; restored: boolean; onRestore: () => void }) {
  return (
    <Panel title={line.did.replace(/^deleted your /, '')}>
      <div className="flex flex-col gap-4 p-4">
        {!restored && <DeletedNotice by={line.who} when="Today" onRestore={onRestore} />}
        <div className="flex flex-col gap-2">
          <span className="text-body-2-strong text-text-primary">{line.words}</span>
          <QuotedLine words="…we may not hold a thousand teams on one box before the spring…" href="https://leaf.estiva.app" external />
          <span className="text-caption text-text-muted">{`Marked by you in ${line.page} · Mon`}</span>
        </div>
      </div>
    </Panel>
  )
}

function PagePanel({ line }: { line: Line }) {
  return (
    <Panel title={line.page}>
      <div className="p-4">
        <EmptyState scope="section" message={`${line.page} opens here as any page does, with Claude's 4 marks on it.`} />
      </div>
    </Panel>
  )
}

const row = (id: string, name: string, extra: Partial<DeskRow> = {}): DeskRow => ({
  id,
  kind: 'file',
  name,
  href: `/app/desk?open=${id}`,
  isUnread: false,
  isSelected: false,
  onClick: noop,
  ...extra,
})

function Desk({ lit, startOpen, restored: startRestored = false }: { lit: Line[]; startOpen?: Line; restored?: boolean }) {
  const [open, setOpen] = useState<Line | undefined>(startOpen)
  const [seen, setSeen] = useState<Set<string>>(new Set(startOpen ? [startOpen.id] : []))
  const [restored, setRestored] = useState(startRestored)
  const show = (line: Line) => {
    setSeen((s) => new Set(s).add(line.id))
    setOpen(line)
  }
  const pageRow = (id: string, page: string) => {
    const line = lit.find((l) => l.page === page && !seen.has(l.id))
    return row(id, page, {
      isSelected: open?.page === page,
      ...(line ? { isUnread: true, tone: 'reaction' as const, conceptPreview: <Card line={line} open={show} /> } : {}),
    })
  }
  const panel = open ? (
    open.opens === 'signal' ? <SignalPanel line={open} restored={restored} onRestore={() => setRestored(true)} /> : <PagePanel line={open} />
  ) : (
    <EmptyState message="No conversation selected" />
  )
  return (
    <DeskPageView
      loading={false}
      screener={[]}
      onOpenScreener={noop}
      onDismissScreener={noop}
      onLaterScreener={noop}
      urgent={[]}
      openWork={[pageRow('o1', 'Leaf launch plan'), pageRow('o2', '7 December meeting'), row('o3', 'Pricing call')]}
      starred={[]}
      rightPanel={panel}
    />
  )
}

const meta = {
  title: 'Prototype/Told on the page row (HIGH-9, HIGH-12)',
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

/** Hover the lit row: its card opens, as a real pointer opens it. */
const hoverRow = (name: string): Story['play'] => async ({ canvasElement }) => {
  await userEvent.hover(await within(canvasElement).findByText(name))
}

export const Deleted: Story = {
  name: 'Katerina deleted your Concern: the page lights',
  render: () => <Desk lit={[DELETED, MARKED]} />,
  play: hoverRow('7 December meeting'),
}
export const DeletedOpened: Story = { name: 'The Concern opened, with Restore', render: () => <Desk lit={[DELETED, MARKED]} startOpen={DELETED} /> }
export const DeletedRestored: Story = { name: 'Restored', render: () => <Desk lit={[DELETED, MARKED]} startOpen={DELETED} restored /> }
export const RunMarked: Story = {
  name: "Katerina's Claude marked your page (HIGH-12)",
  render: () => <Desk lit={[DELETED, MARKED]} />,
  play: hoverRow('Leaf launch plan'),
}
export const Nothing: Story = { name: 'Your own delete: nothing lights', render: () => <Desk lit={[]} /> }
