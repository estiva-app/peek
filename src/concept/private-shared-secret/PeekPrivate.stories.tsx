import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { MemoryRouter } from 'react-router-dom'
import { Extension } from '@tiptap/core'
import { IconFileText, IconLock, IconMessage, IconNote } from '@tabler/icons-react'
import { Chip, ConversationCard, ConversationHeading, ConversationLayout, MenuItem, Tabs } from '@estiva-app/ui'
import { CommentBox } from '@estiva-app/ui/editor'
import { DebugProvider } from '@/lib/debug'
import { PeekDataProvider } from '@/api'
import { LastSelectionProvider } from '@/lib/lastSelection'
import { PeoplePageView, type PeopleListItem } from '@/pages/PeoplePage'

/*
  Private, Shared, Secret in Peek, drawn on Peek as it ships (origin/main c459ffe1): the People page is Peek's own
  PeoplePageView; the conversation in it is the kit's ConversationLayout, ConversationCard and CommentBox, as Peek's
  DMs draw it. What the brainstorm changes:
  - a DM with yourself, at the top of Starred: your notes to self, and every private note you left anywhere, each
    saying where it is about;
  - a private note under someone's message, which only you see, with Post as reply;
  - `$` then Enter in the box: it writes a private note, as `!` then Enter marks a highlight.
*/

const noop = () => {}
const ago = (minutes: number) => (minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`)

const PEOPLE: PeopleListItem[] = [
  { id: 'juan', name: 'Juan Foley', isUnread: true, isUrgent: false, canHide: true },
  { id: 'greg', name: 'Greg Bothman', isUnread: false, isUrgent: false, canHide: true },
  { id: 'hallie', name: 'Hallie Pratt', isUnread: false, isUrgent: false, canHide: false },
]

/** The line on a private note: it is yours alone. */
function OnlyYou() {
  return <Chip size="small" type="neutral" leadingIcon={<IconLock size={10} stroke={1.5} />} label="Private note · only you" />
}

/**
 * A private note's own background, a sticky note's, so it never reads as a message (Miky, 2 December: "I would change
 * the background completely"). The kit's card has no fill of its own, so this shows through it.
 */
function NoteSurface({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-warning-outline bg-warning-muted">{children}</div>
}

/** One message or note in the conversation. */
interface Line {
  id: string
  who: string
  minutes: number
  text: string
  note?: boolean
  /** A private note left elsewhere: where it is about, drawn in your DM with yourself. */
  about?: string
  /** What it is about is a DM, not a file. */
  inDm?: boolean
}

/** `$` then Enter, alone in the box: the box writes a private note. */
function dollarNote(onNote: () => void) {
  return Extension.create({
    name: 'conceptDollarNote',
    addKeyboardShortcuts() {
      return {
        Enter: ({ editor }) => {
          if (editor.getText().trim() !== '$') return false
          editor.commands.clearContent()
          onNote()
          return true
        },
      }
    },
  })
}

/** A DM drawn with the kit's parts: its messages and notes, and the box, which can write a private note. */
function Dm({ title, lines: start, placeholder, notesOnly = false, startNote = false }: { title: ReactNode; lines: Line[]; placeholder: string; notesOnly?: boolean; startNote?: boolean }) {
  const [lines, setLines] = useState(start)
  const [note, setNote] = useState(startNote)
  const [extensions] = useState(() => [dollarNote(() => setNote(true))])
  const items = lines.map((line) => {
    const card = (
      <ConversationCard
        author={{ name: line.who }}
        time={ago(line.minutes)}
        own={line.who === 'Ana Duarte'}
        heading={line.about ? <ConversationHeading icon={line.inDm ? <IconMessage size={14} stroke={1.5} /> : <IconFileText size={14} stroke={1.5} />} name={line.about} /> : line.note && !notesOnly ? <OnlyYou /> : undefined}
        menu={line.note ? <MenuItem label={line.about ? 'Post as comment there' : 'Post as reply'} leading={<IconMessage size={16} stroke={1.5} />} onClick={() => setLines((was) => was.map((l) => (l.id === line.id ? { ...l, note: false, about: undefined } : l)))} /> : undefined}
      >
        {line.text}
      </ConversationCard>
    )
    return { id: line.id, card: line.note ? <NoteSurface>{card}</NoteSurface> : card }
  })
  return (
    <ConversationLayout
      threads="beside"
      title={title}
      items={items}
      box={
        <CommentBox
          key={note ? 'note' : 'message'}
          label={note ? 'A private note only you see…' : placeholder}
          placeholder={note ? 'A private note only you see…' : placeholder}
          people={[]}
          extensions={extensions}
          top={
            note && !notesOnly ? (
              <Tabs
                size="small"
                aria-label="What you write"
                tabs={[
                  { id: 'message', label: 'Message', icon: <IconMessage size={14} stroke={1.5} /> },
                  { id: 'note', label: 'Private note', icon: <IconNote size={14} stroke={1.5} /> },
                ]}
                active="note"
                onChange={(id) => setNote(id === 'note')}
              />
            ) : undefined
          }
          send={async (body) => {
            const text = JSON.stringify(body).match(/"text":"([^"]*)"/g)?.map((t) => t.slice(8, -1)).join(' ') ?? ''
            setLines((was) => [...was, { id: `new-${was.length}`, who: 'Ana Duarte', minutes: 0, text, note: note || notesOnly }])
            setNote(false)
            return { accepted: true }
          }}
        />
      }
    />
  )
}

/** Peek's People page with the DM open. */
function PeekPrivate({ open, startNote }: { open: 'me' | 'juan'; startNote?: boolean }) {
  return (
    <PeoplePageView
      loading={false}
      starred={[{ id: 'me', name: 'Ana Duarte (you)' }, { id: 'hallie', name: 'Hallie Pratt' }]}
      people={PEOPLE.filter((p) => p.id !== 'hallie')}
      selectedId={open}
      onHideDm={noop}
      rightPanel={
        open === 'me' ? (
          <Dm
            title="Ana Duarte (you)"
            placeholder="Note to self…"
            notesOnly
            lines={[
              { id: 'n1', who: 'Ana Duarte', minutes: 600, text: 'Things to remember on Payments v2: the card form ships behind a flag; Greg owns the rollout.', note: true },
              { id: 'n2', who: 'Ana Duarte', minutes: 240, text: 'Five items is too many. Cut to three before the review? Check with Mia first.', note: true, about: 'Launch plan · Product' },
              { id: 'n3', who: 'Ana Duarte', minutes: 15, text: 'Reply to Juan, sleep on it: yes to Thursday, but only if the press list is final.', note: true, about: 'Juan Foley', inDm: true },
            ]}
          />
        ) : (
          <Dm
            title="Juan Foley"
            placeholder="Message Juan…"
            startNote={startNote}
            lines={[
              { id: 'm1', who: 'Juan Foley', minutes: 50, text: 'Can we move the launch post to Thursday? The press list is still changing.' },
              { id: 'm2', who: 'Ana Duarte', minutes: 15, text: 'Reply, sleep on it: yes to Thursday, but only if the press list is final.', note: true },
              { id: 'm3', who: 'Juan Foley', minutes: 5, text: 'No rush, tell me tomorrow.' },
            ]}
          />
        )
      }
    />
  )
}

const meta = {
  title: 'Prototype/Private, Shared, Secret/Peek',
  component: PeekPrivate,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story, { args }) => (
      <MemoryRouter initialEntries={[`/app/dms/${args.open}`]}>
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
} satisfies Meta<typeof PeekPrivate>

export default meta
type Story = StoryObj<typeof meta>

/**
 * Your DM with yourself, at the top of Starred: notes to self, and every private note you left anywhere else, each
 * saying where it is about. ⋯ on one: post it there. Only you and your agent read this.
 */
export const OnlyMe: Story = { name: 'Only me: your DM with yourself', args: { open: 'me' } }

/** A private note under Juan's message, which only you see, to sleep on. ⋯: Post as reply. */
export const NoteInDm: Story = { name: 'DM: your private note', args: { open: 'juan' } }

/** `$` then Enter in the box: it writes a private note, and Message is one tab away. */
export const DollarNote: Story = {
  name: 'DM: $ then Enter',
  args: { open: 'juan' },
  play: async ({ canvasElement }) => {
    const box = await within(canvasElement).findByRole('textbox', { name: 'Message Juan…' })
    await userEvent.click(box)
    await userEvent.keyboard('$')
    await userEvent.keyboard('{Enter}')
    await expect(await within(canvasElement).findByRole('textbox', { name: 'A private note only you see…' })).toBeVisible()
  },
}
