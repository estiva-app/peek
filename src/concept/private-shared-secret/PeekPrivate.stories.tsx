import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { MemoryRouter } from 'react-router-dom'
import { Extension } from '@tiptap/core'
import { IconFileText, IconMessage, IconNote, IconNotes, IconPlus } from '@tabler/icons-react'
import { Avatar, ConversationCard, ConversationHeading, ConversationLayout, KindIcon, MenuItem, NavItem, Tabs } from '@estiva-app/ui'
import { SectionHeader } from '@/components/ui/SectionHeader'
import { ConceptPrivateScreen } from '@/components/NavRail'
import { PeekFrame } from '@/layouts/PeekFrame'
import { RailListColumn } from '@/layouts/RailListColumn'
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

/** An emoji drawn as a picture, for the avatar's place: the kit's avatar shows a picture as an image. */
function emojiPicture(emoji: string): string {
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><text x="16" y="17" dominant-baseline="middle" text-anchor="middle" font-size="22">${emoji}</text></svg>`)}`
}

/** Who a private note's card names: "Private note" with 🔒 for a face, as in Leaf, so its words line up with a message's. */
const NOTE_AUTHOR = { name: 'Private note', picture: emojiPicture('🔒') }

/** One message or note in the conversation. */
interface Line {
  id: string
  who: string
  bot?: boolean
  minutes: number
  text: string
  note?: boolean
  /** A private note left elsewhere: where it is about, drawn in your DM with yourself. */
  about?: string
  /** What it is about is a DM, not a file. */
  inDm?: boolean
  /** What it is about is one of your private topics. */
  inTopic?: boolean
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
    const post = () => setLines((was) => was.map((l) => (l.id === line.id ? { ...l, note: false, about: undefined } : l)))
    // Where a note in your DM with yourself is about: the conversation's own heading, above its note.
    const about = line.about ? <ConversationHeading icon={line.inDm ? <IconMessage size={14} stroke={1.5} /> : line.inTopic ? <KindIcon kind="topic" tone="inherit" /> : <IconFileText size={14} stroke={1.5} />} name={line.about} /> : undefined
    if (line.note)
      return {
        id: line.id,
        card: (
          <div className="flex flex-col gap-1">
            {about}
            <NoteSurface>
              <ConversationCard author={NOTE_AUTHOR} time={ago(line.minutes)} own menu={<MenuItem label={line.about ? 'Post as comment there' : 'Post as reply'} leading={<IconMessage size={16} stroke={1.5} />} onClick={post} />}>
                {line.text}
              </ConversationCard>
            </NoteSurface>
          </div>
        ),
      }
    return {
      id: line.id,
      card: (
        <ConversationCard author={{ name: line.who, ...(line.bot ? { bot: true } : {}) }} time={ago(line.minutes)} own={line.who === 'Ana Duarte'}>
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

/** Your private topics, on the Private screen: each a place of your own for notes on one thing. */
const PRIVATE_TOPICS = [
  { id: 'q1', name: 'Q1 thinking' },
  { id: 'career', name: 'Career' },
  { id: 'leaf-ideas', name: 'Ideas for Leaf' },
]

/** Every private note you have, wherever it was left, each saying where: the review. */
const ALL_NOTES: Line[] = [
  { id: 'a1', who: 'Ana Duarte', minutes: 1500, text: 'Bet one: the Desk is the front door. Bet two: Leaf pages people want to send. Bet three: still open.', note: true, about: 'Q1 thinking', inTopic: true },
  { id: 'a2', who: 'Ana Duarte', minutes: 600, text: 'The card form ships behind a flag; Greg owns the rollout. Ask him for the date.', note: true, about: 'Payments v2 · Engineering' },
  { id: 'a3', who: 'Ana Duarte', minutes: 240, text: 'Five items is too many. Cut to three before the review? Check with Mia first.', note: true, about: 'Launch plan · Product' },
  { id: 'a4', who: 'Ana Duarte', minutes: 15, text: 'Reply to Juan, sleep on it: yes to Thursday, but only if the press list is final.', note: true, about: 'Juan Foley', inDm: true },
]

/** Notes in the private topic "Q1 thinking". */
const Q1_NOTES: Line[] = [
  { id: 'q1', who: 'Ana Duarte', minutes: 2900, text: 'What would make Q1 a good quarter for the team, not only for the roadmap?', note: true },
  { id: 'q2', who: 'Ana Duarte', minutes: 1500, text: 'Bet one: the Desk is the front door. Bet two: Leaf pages people want to send. Bet three: still open.', note: true },
]

/** Your chat with your own bot: only the two of you read it, and it can read your private notes. */
const BOT_LINES: Line[] = [
  { id: 'b1', who: 'Ana Duarte', minutes: 40, text: 'What did I note this week that I have not acted on?' },
  { id: 'b2', who: 'Claude', bot: true, minutes: 39, text: 'Two: ask Greg for the Payments v2 rollout date, and check with Mia before cutting the launch plan to three items. Want me to draft the message to Greg?' },
  { id: 'b3', who: 'Ana Duarte', minutes: 38, text: 'Yes, short. I will send it myself.' },
]

/**
 * Peek's fifth screen, apart from Teams and DMs (Miky, 2 December): every private note you have in one place to review,
 * your chat with your bot, and private topics of your own. Drawn with Peek's frame and list column, as the DMs screen is.
 */
function PrivateScreen({ open, called }: { open: 'all' | 'bot' | 'q1'; called: 'Private' | 'Mine' }) {
  return (
    <PeekFrame
      leftPanel={
        <RailListColumn title={called} rememberAs="private">
          <NavItem href="#" label="All your private notes" icon={<IconNotes size={16} stroke={1.5} />} active={open === 'all'} />
          <NavItem href="#" label="Claude" icon={<Avatar name="Claude" bot size={16} />} active={open === 'bot'} />
          <SectionHeader title="Topics" hover="none" showActions="always" actions={[{ icon: <IconPlus size={16} stroke={1.5} />, tooltip: 'New private topic', onClick: noop }]} />
          {PRIVATE_TOPICS.map((topic) => (
            <NavItem key={topic.id} href="#" label={topic.name} icon={<KindIcon kind="topic" tone="inherit" />} active={open === topic.id} />
          ))}
        </RailListColumn>
      }
      rightPanel={
        open === 'all' ? (
          <Dm key="all" title="All your private notes" placeholder="Note to self…" notesOnly lines={ALL_NOTES} />
        ) : open === 'bot' ? (
          <Dm key="bot" title="Claude" placeholder="Ask Claude…" lines={BOT_LINES} />
        ) : (
          <Dm key="q1" title="Q1 thinking" placeholder="A note in Q1 thinking…" notesOnly lines={Q1_NOTES} />
        )
      }
    />
  )
}

/** Peek's People page with the DM open, or the fifth screen, by the name it is given. */
function PeekPrivate({ open, startNote, called = 'Private' }: { open: 'me' | 'juan' | 'private-all' | 'private-bot' | 'private-q1'; startNote?: boolean; called?: 'Private' | 'Mine' }) {
  if (open.startsWith('private-')) return <PrivateScreen open={open.slice(8) as 'all' | 'bot' | 'q1'} called={called} />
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
    (Story, { args }) => {
      const onPrivate = args.open.startsWith('private')
      return (
        <ConceptPrivateScreen.Provider value={onPrivate && (args.called ?? 'Private')}>
          <MemoryRouter initialEntries={[onPrivate ? '/app/private' : `/app/dms/${args.open}`]}>
            <DebugProvider>
              <PeekDataProvider>
                <LastSelectionProvider>
                  <Story />
                </LastSelectionProvider>
              </PeekDataProvider>
            </DebugProvider>
          </MemoryRouter>
        </ConceptPrivateScreen.Provider>
      )
    },
  ],
} satisfies Meta<typeof PeekPrivate>

export default meta
type Story = StoryObj<typeof meta>

/**
 * Your DM with yourself, at the top of Starred: notes to self, and every private note you left anywhere else, each
 * saying where it is about. ⋯ on one: post it there. Only you and your agent read this.
 */
export const OnlyMe: Story = { name: 'Not chosen: your DM with yourself', args: { open: 'me' } }

/**
 * Chosen (Miky, 2 December): Private is Peek's fifth screen, apart from Teams and DMs. "All your private notes" is the
 * review: every note you left anywhere, each saying where, newest last, with ⋯ to post it there. Then your bot, then
 * your private topics. Your DM with yourself is gone from DMs.
 */
export const PrivateScreenAll: Story = { name: 'Private screen: all your notes', args: { open: 'private-all' } }

/** Your chat with your bot, on the Private screen (Miky, 2 December): only you and it, and it reads your private notes. */
export const PrivateScreenBot: Story = { name: 'Private screen: chat with your bot', args: { open: 'private-bot' } }

/** A private topic of your own, "Q1 thinking": notes on one thing, only you. + beside Topics makes another. */
export const PrivateScreenTopic: Story = { name: 'Private screen: a private topic', args: { open: 'private-q1' } }

/** The same screen called Mine (Miky, 2 December: "maybe … something like Mine"), with a person in the rail for its icon. */
export const MineScreen: Story = { name: 'Named Mine: all your notes', args: { open: 'private-all', called: 'Mine' } }

/** A private note under Juan's message, which only you see, to sleep on: 🔒 Private note, lined up with the messages. ⋯: Post as reply. */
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
