import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { MemoryRouter } from 'react-router-dom'
import { Extension } from '@tiptap/core'
import { IconDots, IconFileText, IconLock, IconMessage, IconNote } from '@tabler/icons-react'
import { Card, ConversationCard, ConversationHeading, ConversationLayout, Menu, MenuItem, MetaText, Tabs, Toolbar, ToolbarButton, WithTooltip } from '@estiva-app/ui'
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


/**
 * A private note's own background, the accent wash Leaf's notes have, so it never reads as a message (Miky, 2
 * December: "I would change the background completely"). The kit's card has no fill of its own, so this shows through it.
 */
function NoteSurface({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-accent-outline bg-accent-muted">{children}</div>
}

/**
 * How a note's card heads it, as in Leaf's prototype: none has your name or face, every note is yours (Miky, 2
 * December). `meta`: a quiet line above, a lock and when; `footer`: the words first, when under them; `bare`: the words
 * alone, a lock beside ⋯.
 */
type NoteLook = 'meta' | 'footer' | 'bare'

/** A private note's card: the words, with the head `look` picks, and ⋯ → Post as reply (or Post there). */
function NoteCard({ look, time, postLabel, onPost, children }: { look: NoteLook; time: string; postLabel: string; onPost: () => void; children: ReactNode }) {
  const more = (
    <Toolbar aria-label="Note actions" surface={false}>
      <Menu
        align="right"
        trigger={
          <ToolbarButton tooltip="More actions" aria-label="More actions">
            <IconDots size={16} stroke={1.5} />
          </ToolbarButton>
        }
      >
        <MenuItem label={postLabel} leading={<IconMessage size={16} stroke={1.5} />} onClick={onPost} />
      </Menu>
    </Toolbar>
  )
  const when = (
    <MetaText>
      <span className="inline-flex items-center gap-1">
        <IconLock size={12} stroke={1.5} aria-hidden />
        {time}
      </span>
    </MetaText>
  )
  return (
    <Card fill="none" hover="fill" quietUntilHover>
      <div className="flex flex-col gap-1 px-3 py-2 text-body-2 text-text-primary">
        {look === 'meta' && (
          <div className="flex items-center justify-between gap-2">
            {when}
            {more}
          </div>
        )}
        {look === 'bare' ? (
          <div className="flex items-start gap-2">
            <p className="min-w-0 flex-1">{children}</p>
            <WithTooltip label={`Only you · ${time}`}>
              <span className="mt-1 text-text-muted">
                <IconLock size={14} stroke={1.5} aria-label="Only you" />
              </span>
            </WithTooltip>
            {more}
          </div>
        ) : (
          <p>{children}</p>
        )}
        {look === 'footer' && (
          <div className="flex items-center justify-between gap-2">
            {when}
            {more}
          </div>
        )}
      </div>
    </Card>
  )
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
function Dm({ title, lines: start, placeholder, notesOnly = false, startNote = false, look }: { title: ReactNode; lines: Line[]; placeholder: string; notesOnly?: boolean; startNote?: boolean; look: NoteLook }) {
  const [lines, setLines] = useState(start)
  const [note, setNote] = useState(startNote)
  const [extensions] = useState(() => [dollarNote(() => setNote(true))])
  const items = lines.map((line) => {
    const post = () => setLines((was) => was.map((l) => (l.id === line.id ? { ...l, note: false, about: undefined } : l)))
    // Where a note in your DM with yourself is about: the conversation's own heading, above its note.
    const about = line.about ? <ConversationHeading icon={line.inDm ? <IconMessage size={14} stroke={1.5} /> : <IconFileText size={14} stroke={1.5} />} name={line.about} /> : undefined
    if (line.note)
      return {
        id: line.id,
        card: (
          <div className="flex flex-col gap-1">
            {about}
            <NoteSurface>
              <NoteCard look={look} time={ago(line.minutes)} postLabel={line.about ? 'Post as comment there' : 'Post as reply'} onPost={post}>
                {line.text}
              </NoteCard>
            </NoteSurface>
          </div>
        ),
      }
    return {
      id: line.id,
      card: (
        <ConversationCard author={{ name: line.who }} time={ago(line.minutes)} own={line.who === 'Ana Duarte'}>
          {line.text}
        </ConversationCard>
      ),
    }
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
function PeekPrivate({ open, startNote, noteLook = 'meta' }: { open: 'me' | 'juan'; startNote?: boolean; noteLook?: NoteLook }) {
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
            look={noteLook}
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
            look={noteLook}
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

/** A private note under Juan's message, which only you see, to sleep on. ⋯: Post as reply. Note head A: a quiet line above. */
export const NoteInDm: Story = { name: 'DM: your private note (head A, a quiet line)', args: { open: 'juan', noteLook: 'meta' } }

/** Note head B: the words first, when under them. */
export const NoteHeadB: Story = { name: 'DM: your private note (head B, words first)', args: { open: 'juan', noteLook: 'footer' } }

/** Note head C: the words alone, a lock beside ⋯. */
export const NoteHeadC: Story = { name: 'DM: your private note (head C, words alone)', args: { open: 'juan', noteLook: 'bare' } }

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
