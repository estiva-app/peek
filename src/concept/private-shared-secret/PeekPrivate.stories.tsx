import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { MemoryRouter } from 'react-router-dom'
import { Extension } from '@tiptap/core'
import { IconFileText, IconMessage, IconNote, IconNotes, IconPlus, IconUserPlus } from '@tabler/icons-react'
import { DeskPageView, type DeskRow } from '@/pages/DeskPage'
import { Avatar, CollapsibleSection, ConversationCard, ConversationHeading, ConversationLayout, KindIcon, MenuItem, NavItem, ReplyCard, Tabs, Thread } from '@estiva-app/ui'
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

/** A note shared with one person besides you: 👥 for a face, and who it is with in the name's place. */
const sharedNoteAuthor = (person: string) => ({ name: `Note · you and ${person}`, picture: emojiPicture('👥') })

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
  /** The one reply in its thread: your bot's, or the person a note is shared with. */
  answer?: { who: string; bot?: boolean; text: string }
  /** A note only: the one person it is shared with besides you (Miky, 2 December). */
  sharedWith?: string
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
function Dm({ title, lines: start, placeholder, notesOnly = false, startNote = false, startOpen }: { title: ReactNode; lines: Line[]; placeholder: string; notesOnly?: boolean; startNote?: boolean; startOpen?: string }) {
  const [lines, setLines] = useState(start)
  const [note, setNote] = useState(startNote)
  const [open, setOpen] = useState(startOpen)
  const [extensions] = useState(() => [dollarNote(() => setNote(true))])
  const items = lines.map((line) => {
    const post = () => setLines((was) => was.map((l) => (l.id === line.id ? { ...l, note: false, about: undefined } : l)))
    // Where a note in your DM with yourself is about: the conversation's own heading, above its note.
    const about = line.about ? <ConversationHeading icon={line.inDm ? <IconMessage size={14} stroke={1.5} /> : line.inTopic ? <KindIcon kind="topic" tone="inherit" /> : <IconFileText size={14} stroke={1.5} />} name={line.about} /> : undefined
    // An answer is a reply, in the thread as any other (Miky, 2 December); under a note, the thread is only for who the note is for.
    const { answer } = line
    const replies = answer ? { count: 1, faces: [{ name: answer.who, ...(answer.bot ? { bot: true } : {}) }], last: ago(line.minutes - 1) } : undefined
    const reply = answer && (
      <ReplyCard author={{ name: answer.who, ...(answer.bot ? { bot: true } : {}) }} time={ago(line.minutes - 1)}>
        {answer.text}
      </ReplyCard>
    )
    const forWhom = line.sharedWith ? `only you and ${line.sharedWith}` : answer?.bot ? `only you and ${answer.who}` : 'only you'
    const thread = (
      <Thread
        place="beside"
        title={line.note ? `${line.sharedWith ? 'Note' : 'Private note'} · ${forWhom}` : undefined}
        onClose={() => setOpen(undefined)}
        box={<CommentBox label="Reply…" placeholder="Reply…" people={[]} send={async () => ({ accepted: true })} />}
      >
        {line.note && reply ? <NoteSurface>{reply}</NoteSurface> : reply}
      </Thread>
    )
    if (line.note)
      return {
        id: line.id,
        thread,
        card: (
          <div className="flex flex-col gap-1">
            {about}
            <NoteSurface>
              <ConversationCard
                author={line.sharedWith ? sharedNoteAuthor(line.sharedWith) : NOTE_AUTHOR}
                time={ago(line.minutes)}
                own
                replies={replies}
                menu={
                  <>
                    <MenuItem label={line.about ? 'Post as comment there' : 'Post as reply'} leading={<IconMessage size={16} stroke={1.5} />} onClick={post} />
                    {!line.sharedWith && <MenuItem label="Share with…" leading={<IconUserPlus size={16} stroke={1.5} />} onClick={noop} />}
                  </>
                }
              >
                {line.text}
              </ConversationCard>
            </NoteSurface>
          </div>
        ),
      }
    return {
      id: line.id,
      thread,
      card: (
        <ConversationCard author={{ name: line.who, ...(line.bot ? { bot: true } : {}) }} time={ago(line.minutes)} own={line.who === 'Ana Duarte'} replies={replies}>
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
      open={open}
      onOpenChange={setOpen}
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

/**
 * An initiative's or a team topic's conversation where your bot answers (Miky, 2 December): you ask it in front of
 * everyone, and it answers there; you leave a private note, and it answers under the note, for you alone.
 */
const BOT_ON_PAGE: Line[] = [
  { id: 'p1', who: 'Juan Foley', minutes: 180, text: 'Press list is final. The post can go out Thursday at nine.' },
  {
    id: 'p2',
    who: 'Ana Duarte',
    minutes: 60,
    text: '@Claude what is still open before Thursday?',
    answer: { who: 'Claude', bot: true, text: 'Two things: Greg has not confirmed the Payments v2 rollout date, and the launch plan still lists five menu items where the review asked for three.' },
  },
  {
    id: 'p4',
    who: 'Ana Duarte',
    minutes: 20,
    text: 'Juan keeps moving the date. Is this the third time?',
    note: true,
    answer: { who: 'Claude', bot: true, text: 'The fourth: 12 Nov, 19 Nov, 26 Nov and now Thursday. Each time the press list was the reason.' },
  },
  {
    id: 'p5',
    who: 'Ana Duarte',
    minutes: 10,
    text: 'Should we tell Juan the date is final this time, whatever the press list says?',
    note: true,
    sharedWith: 'Mia Chen',
    answer: { who: 'Mia Chen', text: 'Yes. I will say it in Thursday’s stand-up, so it comes from both of us.' },
  },
]

/** The Initiatives screen with one open, or a team's topic under Teams: its list, and its conversation. */
function PageWithBot({ where, thread }: { where: 'initiative' | 'topic'; thread?: string }) {
  const initiative = where === 'initiative'
  return (
    <PeekFrame
      leftPanel={
        <RailListColumn title={initiative ? 'Initiatives' : 'Teams'} rememberAs={initiative ? 'topics' : 'folders'}>
          {initiative ? (
            <>
              <NavItem href="#" label="Launch v2" icon={<KindIcon kind="topic" tone="inherit" />} active />
              <NavItem href="#" label="Pricing" icon={<KindIcon kind="topic" tone="inherit" />} />
              <NavItem href="#" label="Hiring Q1" icon={<KindIcon kind="topic" tone="inherit" />} />
            </>
          ) : (
            <>
              <SectionHeader title="Product" hover="none" />
              <NavItem href="#" label="Launch" icon={<KindIcon kind="topic" tone="inherit" />} active />
              <NavItem href="#" label="Roadmap" icon={<KindIcon kind="topic" tone="inherit" />} />
            </>
          )}
        </RailListColumn>
      }
      rightPanel={<Dm key={where} title={initiative ? 'Launch v2' : 'Launch'} placeholder={initiative ? 'Message Launch v2…' : 'Message Launch…'} lines={BOT_ON_PAGE} startOpen={thread} />}
    />
  )
}

/** Mine's rows, as a section of the Desk (Miky, 2 December: the Desk is yours, and you organize it). */
function MineOnDesk({ open }: { open: DeskOpen }) {
  return (
    <CollapsibleSection title="Mine" storageKey="concept.desk.mine" showActions="always" actions={[{ icon: <IconPlus size={16} stroke={1.5} />, tooltip: 'New private topic', onClick: noop }]}>
      <NavItem href="#" label="All your private notes" icon={<IconNotes size={16} stroke={1.5} />} active={open === 'all'} />
      <NavItem href="#" label="Claude" icon={<Avatar name="Claude" bot size={16} />} active={open === 'bot'} />
      {PRIVATE_TOPICS.map((topic) => (
        <NavItem key={topic.id} href="#" label={topic.name} icon={<KindIcon kind="topic" tone="inherit" />} active={open === topic.id} />
      ))}
    </CollapsibleSection>
  )
}

/** A Desk row, as the live Desk gives it. */
const deskRow = (id: string, kind: DeskRow['kind'], name: string, extra: Partial<DeskRow> = {}): DeskRow => ({ id, kind, name, href: '#', isUnread: false, isSelected: false, onClick: noop, ...extra })

/** What Mine on the Desk opens beside the lists: all your notes, your bot, or a private topic. */
type DeskOpen = 'all' | 'bot' | 'q1'

/** The Desk as it ships, with Mine as its last section and what it opens beside it. */
function DeskWithMine({ open }: { open: DeskOpen }) {
  return (
    <DeskPageView
      loading={false}
      screener={[]}
      onOpenScreener={noop}
      onDismissScreener={noop}
      onLaterScreener={noop}
      urgent={[deskRow('u1', 'dm', 'Hallie Pratt', { isUnread: true, isUrgent: true })]}
      openWork={[deskRow('o1', 'file', 'Launch plan', { glyph: 'topic', isUnread: true }), deskRow('o2', 'file', 'Pricing page')]}
      starred={[deskRow('s1', 'dm', 'Juan Foley')]}
      mine={<MineOnDesk open={open} />}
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

type Open = 'me' | 'juan' | 'private-all' | 'private-bot' | 'private-q1' | 'desk-mine' | 'desk-bot' | 'desk-q1' | 'initiative' | 'topic'

/** Where each story opens, for the rail to light the right screen. */
const ROUTE: Record<Open, string> = {
  me: '/app/dms/me',
  juan: '/app/dms/juan',
  'private-all': '/app/private',
  'private-bot': '/app/private',
  'private-q1': '/app/private',
  'desk-mine': '/app/desk',
  'desk-bot': '/app/desk',
  'desk-q1': '/app/desk',
  initiative: '/app/initiatives',
  topic: '/app/teams',
}

/** Peek's People page with the DM open, the fifth screen by the name it is given, the Desk with Mine, or a page your bot answers on. */
function PeekPrivate({ open, startNote, called = 'Mine', thread }: { open: Open; startNote?: boolean; called?: 'Private' | 'Mine'; thread?: string }) {
  if (open.startsWith('private-')) return <PrivateScreen open={open.slice(8) as 'all' | 'bot' | 'q1'} called={called} />
  if (open.startsWith('desk-')) return <DeskWithMine open={open === 'desk-mine' ? 'all' : (open.slice(5) as DeskOpen)} />
  if (open === 'initiative' || open === 'topic') return <PageWithBot where={open} thread={thread} />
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
        <ConceptPrivateScreen.Provider value={onPrivate && (args.called ?? 'Mine')}>
          <MemoryRouter initialEntries={[ROUTE[args.open]]}>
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
 * Chosen (Miky, 2 December): Mine is a section of the Desk, since the Desk is yours and you organize it ("Mine" over
 * "Private", which also names a private team). Below Starred: "All your private notes", the review of every note you
 * left anywhere, each saying where, with ⋯ to post it there; then your bot; then your private topics, + for a new one.
 * Four in the rail; your DM with yourself is gone from DMs.
 */
export const MineOnTheDesk: Story = { name: 'Mine on the Desk: all your notes', args: { open: 'desk-mine' } }

/** Your chat with your bot, from Mine on the Desk: only you and it, and it reads your private notes. */
export const MineDeskBot: Story = { name: 'Mine on the Desk: chat with your bot', args: { open: 'desk-bot' } }

/** A private topic of your own, "Q1 thinking", from Mine on the Desk: notes on one thing, only you. */
export const MineDeskTopic: Story = { name: 'Mine on the Desk: a private topic', args: { open: 'desk-q1' } }

/** Not chosen (Miky, 2 December): Mine as a fifth screen in the rail, apart from the Desk. */
export const PrivateScreenAll: Story = { name: 'Not chosen: Mine as a fifth screen', args: { open: 'private-all' } }

/**
 * An initiative: you ask your bot in front of everyone, and its answer is a reply in the thread, as any other
 * (Miky, 2 December). The thread is open beside the conversation.
 */
export const BotOnInitiative: Story = { name: 'Initiative: your bot answers in the thread', args: { open: 'initiative', thread: 'p2' } }

/** A team's topic: your private note's thread open, your bot's answer in it; the thread says it is only you and Claude. */
export const BotOnTopic: Story = { name: 'Team topic: your bot answers your private note', args: { open: 'topic', thread: 'p4' } }

/**
 * A note shared with one person (Miky, 2 December): 👥 and "Note · you and Mia Chen" in the face's and the name's place,
 * still in the note's colour; Mia's answer in its thread, which only the two of you read. ⋯ on a private note: Share with….
 */
export const NoteShared: Story = { name: 'Initiative: a note shared with Mia', args: { open: 'initiative', thread: 'p5' } }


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
