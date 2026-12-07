import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, userEvent, within } from 'storybook/test'
import { MemoryRouter } from 'react-router-dom'
import { Extension } from '@tiptap/core'
import { CreateFolderDialog } from '@/components/CreateFolderDialog'
import { StartTopicDialog } from '@/components/StartTopicDialog'
import { Checkbox, MembersDialog } from '@estiva-app/ui'
import { IconUsers } from '@tabler/icons-react'
import { IconAlertTriangle, IconEyeOff, IconFileText, IconHash, IconLock, IconMessage, IconNotes, IconPlus, IconUserPlus } from '@tabler/icons-react'
import { DeskPageView, type DeskRow } from '@/pages/DeskPage'
import { Avatar, CollapsibleSection, ConversationCard, ConversationHeading, ConversationLayout, KindIcon, MenuItem, NavItem, ReplyCard, Thread } from '@estiva-app/ui'
import { SectionHeader } from '@/components/ui/SectionHeader'
import { ConceptPrivateScreen } from '@/components/NavRail'
import { PeekFrame } from '@/layouts/PeekFrame'
import { RailListColumn } from '@/layouts/RailListColumn'
import { CommentBox } from '@estiva-app/ui/editor'
import { DebugProvider } from '@/lib/debug'
import { PeekDataProvider } from '@/api'
import { ActivityLine, MenuSection, WithTooltip } from '@estiva-app/ui'
import { IconArrowBackUp } from '@tabler/icons-react'
import { Chip, CommandPalette, CommandPaletteSearch, LinkCard, PinnedComment, ToastProvider, useToast } from '@estiva-app/ui'
import { createPortal } from 'react-dom'
import { useLayoutEffect, useRef } from 'react'
import { NOTE_BOX, SendAs } from './SendAs'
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
  // Mia answered the note you shared with her: her DM's dot says so (Miky, 2 December).
  { id: 'mia', name: 'Mia Chen', isUnread: true, isUrgent: false, canHide: true },
  { id: 'group', name: 'Mia Chen, Ravi Mehta', isUnread: false, isUrgent: false, canHide: true },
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

/**
 * A private highlight's word, as the Insights, Journal and Risks prototype agreed it (Miky 16 Nov, Katerina 29 Nov): the
 * kit's small Chip in the word's tint with its icon, in the card's head row after the time. The note around it stays a
 * normal private note (Miky, 2 December).
 */
function HighlightWord({ type }: { type: 'concern' | 'decision' }) {
  if (type === 'decision') return <Chip size="small" type="info" label="Decision" />
  return <Chip size="small" type="error" label="Concern" leadingIcon={<IconAlertTriangle size={10} stroke={2} />} />
}

/** Concept only: puts a chip into the kit card's head row, after the time, as the Insights, Journal and Risks prototype does. */
function InHeader({ label, children }: { label: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const head = ref.current?.querySelector('[data-head]')
    if (!head || !label) return
    const el = document.createElement('span')
    el.style.display = 'flex'
    el.style.flexShrink = '0'
    head.appendChild(el)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- concept only: the host exists only once the card has drawn.
    setHost(el)
    return () => el.remove()
  }, [label])
  // @estiva-escape(no-rebuilt-behaviour): concept only, as in the Insights, Journal and Risks prototype: the kit card has no slot for a highlight's word yet
  const placed = host && label ? createPortal(label, host) : null
  return (
    <div ref={ref}>
      {children}
      {placed}
    </div>
  )
}

/** One message or note in the conversation. */
/** A reply in a thread: someone's, your bot's, or your own private note among them. */
interface Reply {
  who: string
  bot?: boolean
  minutes: number
  text: string
  note?: boolean
  /** Your bot's answer: where it comes from. In public, only what everyone there can read (Miky, 2 December). */
  from?: string
}

/** A message's words, and under a bot's answer the quiet line naming where it comes from. */
function Said({ text, from }: { text: string; from?: string }) {
  return (
    <>
      {text}
      {from && <span className="mt-1 block text-caption text-text-muted">From: {from}</span>}
    </>
  )
}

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
  answer?: { who: string; bot?: boolean; text: string; from?: string }
  /** A longer thread: its replies in order, one of them perhaps your private note. */
  thread?: Reply[]
  /** Its highlight word: on a note, a private highlight, "Concern" (the brainstorm's 3A: a note with a word); on a message, the team's. */
  word?: 'concern' | 'decision'
  /** Your bot's own words: where they come from. */
  from?: string
  /** It carries a link to a private page, which the reader can't open. */
  privateLink?: boolean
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
function Dm({ title, lines: start, placeholder, notesOnly = false, startNote = false, startOpen, top, people = [], boxTop }: { title: ReactNode; lines: Line[]; placeholder: string; notesOnly?: boolean; startNote?: boolean; startOpen?: string; top?: ReactNode; people?: { id: string; name: string }[]; boxTop?: ReactNode }) {
  const [lines, setLines] = useState(start)
  const [note, setNote] = useState(startNote)
  const [open, setOpen] = useState(startOpen)
  const { showToast } = useToast()
  const [extensions] = useState(() => [dollarNote(() => setNote(true))])
  const items = lines.map((line) => {
    const post = () => setLines((was) => was.map((l) => (l.id === line.id ? { ...l, note: false, about: undefined } : l)))
    // Where a note in your DM with yourself is about: the conversation's own heading, above its note.
    const about = line.about ? <ConversationHeading icon={line.inDm ? <IconMessage size={14} stroke={1.5} /> : line.inTopic ? <KindIcon kind="topic" tone="inherit" /> : <IconFileText size={14} stroke={1.5} />} name={line.about} /> : undefined
    // An answer is a reply, in the thread as any other (Miky, 2 December); under a note, the thread is only for who the note is for.
    const { answer } = line
    const said: Reply[] = line.thread ?? (answer ? [{ ...answer, minutes: line.minutes - 1 }] : [])
    // The replies row: everyone else's replies, as any thread's; your own private note in it is yours, and not counted.
    const shown = said.filter((r) => !r.note)
    const faces = [...new Map(shown.map((r) => [r.who, { name: r.who, ...(r.bot ? { bot: true } : {}) }])).values()]
    const replies = shown.length ? { count: shown.length, faces, last: ago(shown.at(-1)!.minutes) } : undefined
    const cards = said.map((r, i) =>
      r.note ? (
        <NoteSurface key={i}>
          <ReplyCard author={NOTE_AUTHOR} time={ago(r.minutes)} own>
            <Said text={r.text} from={r.from} />
          </ReplyCard>
        </NoteSurface>
      ) : (
        <ReplyCard key={i} author={{ name: r.who, ...(r.bot ? { bot: true } : {}) }} time={ago(r.minutes)} own={r.who === 'Ana Duarte'}>
          <Said text={r.text} from={r.from} />
        </ReplyCard>
      ),
    )
    const bot = said.find((r) => r.bot)
    const forWhom = line.sharedWith ? `only you and ${line.sharedWith}` : bot ? `only you and ${bot.who}` : 'only you'
    const thread = (
      <Thread
        place="beside"
        title={line.note ? `${line.sharedWith ? 'Note' : 'Private note'} · ${forWhom}` : undefined}
        onClose={() => setOpen(undefined)}
        box={<CommentBox label="Reply…" placeholder="Reply…" people={[]} className={line.note ? NOTE_BOX : undefined} send={async () => ({ accepted: true })} />}
      >
        {line.note ? <NoteSurface>{cards}</NoteSurface> : cards}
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
              <InHeader label={line.word && <HighlightWord type={line.word} />}>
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
                <Said text={line.text} from={line.from} />
              </ConversationCard>
              </InHeader>
            </NoteSurface>
          </div>
        ),
      }
    return {
      id: line.id,
      thread,
      card: (
        <InHeader label={line.word && <HighlightWord type={line.word} />}>
          <ConversationCard
            author={{ name: line.who, ...(line.bot ? { bot: true } : {}) }}
            time={ago(line.minutes)}
            own={line.who === 'Ana Duarte'}
            replies={replies}
            // Your own words stay yours to edit or delete, inside a team you are not in too (Journal, 7 December).
            {...(line.who === 'Ana Duarte' ? { menu: <><MenuItem label="Edit" onClick={noop} /><MenuItem label="Delete" onClick={noop} /></> } : {})}
          >
            <Said text={line.text} from={line.from} />
            {/* What Mia sees of Ana's private page: the kit's card for a link she can't open, and nothing of the page. */}
            {line.privateLink && <LinkCard link={{ state: 'unavailable', kind: 'page', noun: 'page' }} />}
          </ConversationCard>
        </InHeader>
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
      top={top}
      box={(() => {
        const box = (
          <CommentBox
            key={note ? 'note' : 'message'}
            label={note || notesOnly ? 'A private note only you see…' : placeholder}
            placeholder={note || notesOnly ? 'A private note only you see…' : placeholder}
            people={people}
            {...(boxTop ? { top: boxTop } : {})}
            extensions={extensions}
            className={note || notesOnly ? NOTE_BOX : undefined}
            send={async (body) => {
              const text = JSON.stringify(body).match(/"text":"([^"]*)"/g)?.map((t) => t.slice(8, -1)).join(' ') ?? ''
              const id = `new-${lines.length}`
              setLines((was) => [...was, { id, who: 'Ana Duarte', minutes: 0, text, note: note || notesOnly }])
              // Undo for a few seconds after any send (Miky, 2 December): the catch for the wrong kind, message or note.
              showToast({ label: note || notesOnly ? 'Private note saved' : 'Sent', actionLabel: 'Undo', durationMs: 5000, onAction: () => setLines((was) => was.filter((l) => l.id !== id)) })
              setNote(false)
              return { accepted: true }
            }}
          />
        )
        // Where everything is a note (Mine), there is nothing to switch to.
        return notesOnly ? box : (
          <SendAs note={note} onNote={setNote}>
            {box}
          </SendAs>
        )
      })()}
    />
  )
}

/** Your private topics, on the Private screen: each a place of your own for notes on one thing. */
const PRIVATE_TOPICS = [
  { id: 'q1', name: 'Q1 thinking' },
  { id: 'career', name: 'Career' },
  { id: 'leaf-ideas', name: 'Ideas for Leaf' },
]

/** Mine on the Desk: your private initiatives, work of your own with an end. */
const MINE_INITIATIVES = [
  { id: 'q1', name: 'Q1 thinking' },
  { id: 'career', name: 'Career move' },
]

/** Mine on the Desk: your private topics, places you keep coming back to. */
const MINE_TOPICS = [
  { id: 'leaf-ideas', name: 'Ideas for Leaf' },
  { id: 'reading', name: 'Reading list' },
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
    // A public answer uses only what everyone here can read (Miky, 2 December), and says where it comes from.
    answer: { who: 'Claude', bot: true, text: 'Two things: Greg has not confirmed the Payments v2 rollout date, and the launch plan still lists five menu items where the review asked for three.', from: 'Launch plan · #payments' },
  },
  {
    id: 'p4',
    who: 'Ana Duarte',
    minutes: 20,
    text: 'Juan keeps moving the date. Is this the third time?',
    note: true,
    answer: { who: 'Claude', bot: true, text: 'The fourth: 12 Nov, 19 Nov, 26 Nov and now Thursday. Each time the press list was the reason.', from: 'this initiative · your notes 🔒' },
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

/**
 * A real day on an initiative (Miky, 2 December): the conversation is the team's, and your private notes are rare. One
 * on the initiative itself, and one among the seven replies of a thread about the launch date.
 */
const A_REAL_DAY: Line[] = [
  { id: 'd1', who: 'Juan Foley', minutes: 300, text: 'Morning. Press list v3 is in the shared folder, 42 outlets, 6 under embargo.' },
  { id: 'd2', who: 'Greg Bothman', minutes: 280, text: 'Payments v2 is behind the flag on staging. Rolling out to 10% Wednesday if the error rate holds.' },
  { id: 'd3', who: 'Hallie Pratt', minutes: 260, text: 'Screenshots for the post are done. Light and dark, desktop and phone.' },
  {
    id: 'd4',
    who: 'Juan Foley',
    minutes: 240,
    text: 'Can we move the post from Thursday to Friday? Two of the embargoed outlets asked for one more day.',
    thread: [
      { who: 'Ana Duarte', minutes: 235, text: 'Friday is the day before the holiday weekend. Nobody reads anything then.' },
      { who: 'Juan Foley', minutes: 230, text: 'Fair. But losing those two would hurt, they are the biggest on the list.' },
      { who: 'Mia Chen', minutes: 225, text: 'What if they get it Wednesday under embargo, and we keep Thursday for everyone?' },
      { who: 'Ana Duarte', minutes: 222, text: 'This is the fourth time the date moves for the press list. Check with Mia whether we hold it this time.', note: true },
      { who: 'Juan Foley', minutes: 220, text: 'That could work. I will ask them this morning.' },
      { who: 'Greg Bothman', minutes: 210, text: 'Thursday also suits the rollout better: 10% Wednesday, everyone Thursday.' },
      { who: 'Hallie Pratt', minutes: 200, text: 'Then I will schedule the post for Thursday at nine, and hold it if Juan says otherwise.' },
      { who: 'Juan Foley', minutes: 150, text: 'Both said yes to Wednesday under embargo. Thursday it is.' },
    ],
  },
  { id: 'd5', who: 'Mia Chen', minutes: 140, text: 'Review of the launch plan moved to 3pm. Same room.' },
  { id: 'd6', who: 'Ana Duarte', minutes: 120, text: 'Thanks all. I will update the plan with Thursday and the embargo.' },
  {
    id: 'd7',
    who: 'Ana Duarte',
    minutes: 90,
    text: '10% for one day may be too little to see a problem before everyone gets it Thursday.',
    note: true,
    word: 'concern',
    // Your Concern, later: when a Decision lands on what you flagged, your bot says so in the note's own thread, not
    // as a note of its own (Miky, 3 December: "the later message from Claude should be in the thread for that note").
    thread: [
      { who: 'Claude', bot: true, minutes: 89, text: 'Kept with your concerns. Payments v1 showed its first errors on day two at 10%. Want me to bring it up with Greg before the 3pm review, or leave it to you?', from: 'Payments v1 · your notes 🔒' },
      { who: 'Claude', bot: true, minutes: 44, text: 'Greg just posted the Decision: 10% Wednesday, everyone Thursday. Staging had no real traffic, so flat errors there say little. Raise it before Thursday?', from: 'Greg’s Decision · your Concern 🔒' },
    ],
  },
  { id: 'd8', who: 'Greg Bothman', minutes: 45, text: 'Payments v2: 10% Wednesday, everyone Thursday. Error rate on staging is flat for 24 hours.', word: 'decision' },
  { id: 'd9', who: 'Hallie Pratt', minutes: 10, text: 'Post is scheduled: Thursday 9:00.' },
]

/** The cheatsheet you keep on the initiative: your private note, pinned at the top for you alone (Miky, 2 December). */
const PINNED_FOR_YOU = (
  <NoteSurface>
    <PinnedComment author={NOTE_AUTHOR} time="Pinned for you" words="Greg owns the rollout, behind the card-form flag. Juan has the press list. Review is Thursdays at 3pm." />
  </NoteSurface>
)

/**
 * Where a Teams story stands: Leadership (private) from outside, its members from outside, as a company admin when it
 * has no owner, with nothing shared yet, as a member, a member mentioning someone outside; Board (secret); #launch as Mia.
 */
const TEAMS_AT = ['outside', 'members', 'admin', 'nothing-shared', 'inside', 'mention', 'board', 'link-mia', 'link-inside'] as const
type TeamsAt = (typeof TEAMS_AT)[number]

/** Ask Leadership, the topic the whole company reads and writes in. Ana is outside Leadership; her own message is hers to edit. */
const ASK_LEADERSHIP: Line[] = [
  { id: 'h1', who: 'Ravi Mehta', minutes: 300, text: 'Will the January all-hands be in person this time?' },
  { id: 'h2', who: 'Mia Chen', minutes: 280, text: 'Yes, in the office, the 14th. Details next week.' },
  { id: 'h3', who: 'Ana Duarte', minutes: 60, text: 'Can new hires get a laptop on day one? They wait about a week now.' },
]
const BUDGET: Line[] = [
  { id: 'i1', who: 'Mia Chen', minutes: 200, text: 'Budget 2027 draft is in. Platform gets the biggest share.' },
  { id: 'i2', who: 'Tom Reyes', minutes: 120, text: 'Read it. Hiring line looks low for Q2.' },
]
const TEAM_CHANGES: Line[] = [
  { id: 'l1', who: 'Mia Chen', minutes: 400, text: 'Draft of the January team changes is in the doc. Nothing goes out before the all-hands.' },
  { id: 'l2', who: 'Ana Duarte', minutes: 90, text: 'Read it. The platform move makes sense; Greg should hear it from me first.' },
]
/** #launch as Mia: Ana pastes a link to her private draft, and Mia's card says only that she can't open it. */
const LINK_AS_MIA: Line[] = [
  { id: 'k1', who: 'Juan Foley', minutes: 120, text: 'Post is booked for Thursday at nine.' },
  { id: 'k2', who: 'Ana Duarte', minutes: 30, text: 'My notes on the plan are in my draft, I will publish it after the review:', privateLink: true },
]

/** #launch as Ana, outside Leadership: Mia pastes a link to a Leadership-only topic; Ana's card says only that she can't open it. */
const LINK_TO_INSIDE: Line[] = [
  { id: 'n1', who: 'Juan Foley', minutes: 120, text: 'Post is booked for Thursday at nine.' },
  { id: 'n2', who: 'Mia Chen', minutes: 30, text: 'The launch budget is settled, see:', privateLink: true },
]

/** Who reads a private team's topic, in the words every app uses (Private teams kickoff, 7 December). */
const readsLabel = (front: boolean) => (front ? 'Whole company reads' : 'Leadership only')

/** Leadership's members, as anyone in the company sees them. */
const LEADERSHIP_MEMBERS = [
  { id: 'mia', name: 'Mia Chen', caption: 'Owner' },
  { id: 'tom', name: 'Tom Reyes' },
]

/**
 * Peek's Teams with a private and a secret team (Miky, 2 December; Private teams, 7 December). Leadership is private:
 * from outside you see its lock, the topic it shares (Ask Leadership, which anyone writes in) and its members, whom you
 * ask to be added (no Ask to join: Journal, 7 December); as a member, its inside too, each topic with who reads it.
 * Board is secret: only its members see it at all. The box says who reads what you write.
 */
function TeamsWithPrivate({ at }: { at: TeamsAt }) {
  const member = at === 'inside' || at === 'mention'
  const [membersOpen, setMembersOpen] = useState(at === 'members' || at === 'admin')
  const [creating, setCreating] = useState(false)
  const open = {
    outside: { title: 'Ask Leadership', lines: ASK_LEADERSHIP, front: true },
    members: { title: 'Ask Leadership', lines: ASK_LEADERSHIP, front: true },
    admin: { title: 'Ask Leadership', lines: ASK_LEADERSHIP, front: true },
    'nothing-shared': { title: 'Launch', lines: LINK_AS_MIA.slice(0, 1), front: undefined },
    inside: { title: 'Budget 2027', lines: BUDGET, front: false },
    mention: { title: 'Budget 2027', lines: BUDGET, front: false },
    board: { title: 'Team changes', lines: TEAM_CHANGES, front: undefined },
    'link-mia': { title: 'Launch', lines: LINK_AS_MIA, front: undefined },
    'link-inside': { title: 'Launch', lines: LINK_TO_INSIDE, front: undefined },
  }[at]
  const placeholder = open.front === undefined ? `Message ${open.title}…` : `Message ${open.title} · ${readsLabel(open.front)}`
  const hash = <IconHash size={16} stroke={1.5} />
  const topic = (label: string, front: boolean, active = false) => (
    <NavItem href="#" label={label} icon={hash} active={active} hint={<Chip size="small" label={readsLabel(front)} />} tooltip={readsLabel(front)} />
  )
  return (
    <>
      {membersOpen && (
        <MembersDialog
          members={at === 'admin' ? LEADERSHIP_MEMBERS.map(({ caption: _, ...m }) => m) : LEADERSHIP_MEMBERS}
          {...(at === 'admin'
            ? { candidates: [{ id: 'ana', label: 'Ana Duarte' }, { id: 'juan', label: 'Juan Foley' }], onAdd: () => true, note: 'Leadership has no owner. As a company admin, you can add one; you stay outside it.' }
            : { note: 'Only a member adds someone to Leadership. Ask one of them.' })}
          onClose={() => setMembersOpen(false)}
        />
      )}
      {creating && <NewPrivateTopic onClose={() => setCreating(false)} />}
      <PeekFrame
        leftPanel={
          <RailListColumn title="Teams" rememberAs="folders">
            <SectionHeader title="Product" hover="none" />
            <NavItem href="#" label="Launch" icon={hash} active={at === 'link-mia' || at === 'link-inside' || at === 'nothing-shared'} />
            {/* The lock says what it means, in the same words in every app (Katerina asked, 7 December). */}
            <SectionHeader
              title="Leadership"
              icon={
                <WithTooltip inline label="Private team: everyone sees the team and what it shares; only members see the rest">
                  <IconLock size={14} stroke={1.5} aria-label="Private team" />
                </WithTooltip>
              }
              hover="none"
              {...(member ? { actions: [{ icon: <IconPlus size={16} stroke={1.5} />, tooltip: 'New topic', onClick: () => setCreating(true) }] } : {})}
            />
            {at !== 'nothing-shared' && topic('Ask Leadership', true, open.title === 'Ask Leadership')}
            {member ? (
              <>
                {topic('Budget 2027', false, true)}
                {topic('Hiring plan', false)}
              </>
            ) : (
              // From outside: who is in it, to know whom to ask; no Join, no Add (Journal, 7 December).
              <NavItem href="#" label="Members · 2" icon={<IconUsers size={16} stroke={1.5} />} onClick={() => setMembersOpen(true)} />
            )}
            {at === 'nothing-shared' && <p className="px-3 py-1 text-caption text-text-muted">Leadership shares nothing with the company yet.</p>}
            {/* A secret team: only its members have it in their list, and it is never offered in a mention. */}
            {at === 'board' && (
              <>
                <SectionHeader title="Board" icon={<IconEyeOff size={14} stroke={1.5} />} hover="none" />
                <NavItem href="#" label="Team changes" icon={hash} active />
              </>
            )}
          </RailListColumn>
        }
        rightPanel={
          <Dm
            key={at}
            title={open.title}
            placeholder={placeholder}
            lines={open.lines}
            {...(at === 'mention'
              ? {
                  people: [{ id: 'tom', name: 'Tom Reyes' }, { id: 'juan', name: 'Juan Foley' }],
                  boxTop: <p className="px-3 pt-2 text-caption text-text-secondary">Juan Foley can't read this: Budget 2027 is Leadership only. They'll be told, and see "no access".</p>,
                }
              : {})}
          />
        }
      />
    </>
  )
}

/** New topic in Leadership: "Whole company reads" shows only for a private team, off by default (Journal, 7 December). */
function NewPrivateTopic({ onClose, fails = false }: { onClose: () => void; fails?: boolean }) {
  const [front, setFront] = useState(false)
  const { showToast } = useToast()
  return (
    <StartTopicDialog
      folderName="Leadership"
      onClose={onClose}
      onCreate={async (title) => {
        if (fails) {
          showToast({ label: `Couldn't start ${title || 'the topic'}: the server didn't answer. Try again.`, type: 'error' })
          return false
        }
        return true
      }}
      conceptFields={() => (
        <>
          <Checkbox label="Whole company reads" checked={front} onChange={setFront} />
          {front && <p className="text-body-2 text-text-secondary">Anyone in the company reads it and writes in it; only Leadership renames or archives it.</p>}
        </>
      )}
    />
  )
}

/** New team: Private is a checkbox under the name; the line says what it means. */
function NewPrivateTeam({ fails = false }: { fails?: boolean }) {
  const [privateTeam, setPrivate] = useState(true)
  const { showToast } = useToast()
  return (
    <CreateFolderDialog
      onClose={noop}
      onCreate={async (name) => {
        showToast(fails ? { label: `Couldn't create ${name}: the server didn't answer. Try again.`, type: 'error' } : { label: `Created ${name}` })
        return !fails
      }}
      conceptFields={
        <>
          <Checkbox label="Private" checked={privateTeam} onChange={setPrivate} />
          {/* Off by default (most teams are open); drawn ticked to show what it says. */}
          {privateTeam && <p className="text-body-2 text-text-secondary">Everyone sees the team, who is in it and what it shares. Only members read the rest.</p>}
        </>
      }
    />
  )
}

/** The Initiatives screen with one open, or a team's topic under Teams: its list, and its conversation. */
function PageWithBot({ where, thread, lines = BOT_ON_PAGE }: { where: 'initiative' | 'topic'; thread?: string; lines?: Line[] }) {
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
              <NavItem href="#" label="Launch" icon={<IconHash size={16} stroke={1.5} />} active />
              <NavItem href="#" label="Roadmap" icon={<IconHash size={16} stroke={1.5} />} />
            </>
          )}
        </RailListColumn>
      }
      rightPanel={<Dm key={where} title={initiative ? 'Launch v2' : 'Launch'} placeholder={initiative ? 'Message Launch v2…' : 'Message Launch…'} lines={lines} startOpen={thread} top={initiative && lines === A_REAL_DAY ? PINNED_FOR_YOU : undefined} />}
    />
  )
}

/**
 * Activity for a private note (Miky, 3 December: "the same rules as any other conversations"): your bot's reply in your
 * Concern's thread lights Launch v2 on the Desk as any reply in your conversation would, and its line in the row's card
 * says so in the same words, in the note's colour. Only you ever see that line. The kit's MenuSection and ActivityLine,
 * as Peek's RowNewsCard draws them; drawn here because that card reads its names from the relay.
 */
function LaunchNews() {
  const mark = <IconArrowBackUp size={16} stroke={1.5} aria-hidden />
  return (
    <div className="p-1">
      <MenuSection label="New">
        <ActivityLine person={{ name: 'Greg Bothman' }} did="wrote" time="45 min ago" words="Payments v2: 10% Wednesday, everyone Thursday. Error rate on staging is flat for 24 hours." />
        <div className="rounded-lg bg-accent-muted">
          <ActivityLine mark={mark} person={{ name: 'Claude', bot: true }} did="replied in your conversation" time="44 min ago" where="Private note · only you" words="Greg just posted the Decision: 10% Wednesday, everyone Thursday. Raise it before Thursday?" />
        </div>
        <ActivityLine person={{ name: 'Hallie Pratt' }} did="wrote" time="10 min ago" words="Post is scheduled: Thursday 9:00." />
      </MenuSection>
    </div>
  )
}

/** Mine's rows, as a section of the Desk (Miky, 2 December: the Desk is yours, and you organize it). */
function MineOnDesk({ open }: { open: DeskOpen }) {
  return (
    <CollapsibleSection
      title="Mine"
      storageKey="concept.desk.mine"
      showActions="always"
      actions={[{ icon: <IconPlus size={16} stroke={1.5} />, tooltip: 'New', menu: [<MenuItem key="i" label="Private initiative" leading={<KindIcon kind="topic" tone="inherit" />} onClick={noop} />, <MenuItem key="t" label="Private topic" leading={<IconHash size={16} stroke={1.5} />} onClick={noop} />] }]}
    >
      <NavItem href="#" label="All your private notes" icon={<IconNotes size={16} stroke={1.5} />} active={open === 'all'} />
      <NavItem href="#" label="Claude" icon={<Avatar name="Claude" bot size={16} />} active={open === 'bot'} />
      {/* Miky, 2 December: one or two private initiatives (◎), then one or two private topics (#), each in the icon it wears everywhere. */}
      {MINE_INITIATIVES.map((one) => (
        <NavItem key={one.id} href="#" label={one.name} icon={<KindIcon kind="topic" tone="inherit" />} active={open === one.id} />
      ))}
      {MINE_TOPICS.map((one) => (
        <NavItem key={one.id} href="#" label={one.name} icon={<IconHash size={16} stroke={1.5} />} />
      ))}
    </CollapsibleSection>
  )
}

/** A Desk row, as the live Desk gives it. */
const deskRow = (id: string, kind: DeskRow['kind'], name: string, extra: Partial<DeskRow> = {}): DeskRow => ({ id, kind, name, href: '#', isUnread: false, isSelected: false, onClick: noop, ...extra })

/** What Mine on the Desk opens beside the lists: all your notes, your bot, or a private topic. */
type DeskOpen = 'all' | 'bot' | 'q1'

/** The Desk as it ships, with Mine as its last section and what it opens beside it. */
function DeskWithMine({ open, news = false }: { open: DeskOpen; news?: boolean }) {
  return (
    <DeskPageView
      loading={false}
      screener={[]}
      onOpenScreener={noop}
      onDismissScreener={noop}
      onLaterScreener={noop}
      urgent={[deskRow('u1', 'dm', 'Hallie Pratt', { isUnread: true, isUrgent: true })]}
      openWork={[
        deskRow('o1', 'file', news ? 'Launch v2' : 'Launch plan', { glyph: 'topic', isUnread: true, ...(news ? { preview: <LaunchNews /> } : {}) }),
        deskRow('o2', 'file', 'Pricing page'),
      ]}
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

type Open = 'me' | 'juan' | 'mia' | 'group' | 'desk-news' | 'private-all' | 'private-bot' | 'private-q1' | 'desk-mine' | 'desk-bot' | 'desk-q1' | 'initiative' | 'topic' | TeamsAt | 'new-team' | 'new-team-fails' | 'new-topic' | 'new-topic-fails' | 'search-you' | 'search-mia'

/**
 * What another person doesn't see (Miky, 2 December): the same search, ⌘K, as you and as Mia. You find your private
 * note, marked Only you; Mia finds the team's messages and nothing of your notes.
 */
function SearchAs({ who }: { who: 'you' | 'mia' }) {
  const [q, setQ] = useState('Thursday')
  const groups =
    who === 'you'
      ? [
          { label: 'Messages', rows: [{ id: 'm1', label: 'Can we move the launch post to Thursday? The press list is still changing.', description: 'Juan Foley · DM', icon: (<IconMessage size={16} stroke={1.5} />), onSelect: noop }] },
          { label: 'Your private notes', rows: [{ id: 'n1', label: 'Reply, sleep on it: yes to Thursday, but only if the press list is final.', description: 'Only you · on Juan’s message', icon: (<IconLock size={16} stroke={1.5} />), onSelect: noop }] },
        ]
      : [{ label: 'Messages', rows: [{ id: 'k1', label: 'Post is booked for Thursday at nine.', description: 'Juan Foley · #launch', icon: (<IconHash size={16} stroke={1.5} />), onSelect: noop }] }]
  return (
    <CommandPalette open onOpenChange={noop} label="Peek" where={who === 'you' ? 'Searching as you' : 'Searching as Mia Chen'}>
      <CommandPaletteSearch query={q} onQueryChange={setQ} placeholder="Search Peek…" groups={groups} />
    </CommandPalette>
  )
}

/** Your DM with Mia: the note you shared with her shows here too, as a reference to where it is (Miky, 2 December). */
const WITH_MIA: Line[] = [
  { id: 'a1', who: 'Mia Chen', minutes: 2000, text: 'Lunch Thursday?' },
  { id: 'a2', who: 'Ana Duarte', minutes: 1990, text: 'Yes, 12:30 downstairs.' },
  { ...BOT_ON_PAGE.find((l) => l.id === 'p5')!, id: 'a3', about: 'Launch v2', inTopic: true },
]

/** A group DM that holds a page (Shared, lean 1B): the three of you read it, nobody else. */
const WITH_MIA_AND_RAVI: Line[] = [
  { id: 'g1', who: 'Ana Duarte', minutes: 300, text: 'The onboarding copy draft is in here. Only the three of us can read it until I publish it.' },
  { id: 'g2', who: 'Ravi Mehta', minutes: 200, text: 'Read it. The second screen says “workspace”; we say team everywhere else.' },
]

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
  mia: '/app/dms/mia',
  'desk-news': '/app/desk',
  group: '/app/dms/group',
  outside: '/app/teams',
  members: '/app/teams',
  admin: '/app/teams',
  'nothing-shared': '/app/teams',
  inside: '/app/teams',
  mention: '/app/teams',
  board: '/app/teams',
  'link-mia': '/app/teams',
  'link-inside': '/app/teams',
  'new-team': '/app/teams',
  'new-team-fails': '/app/teams',
  'new-topic': '/app/teams',
  'new-topic-fails': '/app/teams',
  'search-you': '/app/dms/juan',
  'search-mia': '/app/teams',
}

/** Peek's People page with the DM open, the fifth screen by the name it is given, the Desk with Mine, or a page your bot answers on. */
function PeekPrivate({ open, startNote, called = 'Mine', thread, day }: { open: Open; startNote?: boolean; called?: 'Private' | 'Mine'; thread?: string; day?: boolean }) {
  if (open.startsWith('private-')) return <PrivateScreen open={open.slice(8) as 'all' | 'bot' | 'q1'} called={called} />
  if (open === 'desk-news') return <DeskWithMine open="all" news />
  if (open.startsWith('desk-')) return <DeskWithMine open={open === 'desk-mine' ? 'all' : (open.slice(5) as DeskOpen)} />
  if (open === 'initiative' || open === 'topic') return <PageWithBot where={open} thread={thread} {...(day ? { lines: A_REAL_DAY } : {})} />
  if (TEAMS_AT.includes(open as TeamsAt)) return <TeamsWithPrivate at={open as TeamsAt} />
  if (open === 'new-team' || open === 'new-team-fails')
    return (
      <>
        <TeamsWithPrivate at="link-mia" />
        <NewPrivateTeam fails={open === 'new-team-fails'} />
      </>
    )
  if (open === 'new-topic' || open === 'new-topic-fails')
    return (
      <>
        <TeamsWithPrivate at="inside" />
        <NewPrivateTopic onClose={noop} fails={open === 'new-topic-fails'} />
      </>
    )
  if (open === 'search-mia')
    return (
      <>
        <TeamsWithPrivate at="link-mia" />
        <SearchAs who="mia" />
      </>
    )
  if (open === 'search-you')
    return (
      <>
        <PeekPrivate open="juan" />
        <SearchAs who="you" />
      </>
    )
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
        ) : open === 'mia' ? (
          <Dm title="Mia Chen" placeholder="Message Mia…" lines={WITH_MIA} />
        ) : open === 'group' ? (
          <Dm
            title="Mia Chen, Ravi Mehta"
            placeholder="Message Mia and Ravi…"
            lines={WITH_MIA_AND_RAVI}
            top={<ConversationHeading icon={<IconFileText size={14} stroke={1.5} />} name="Onboarding copy · a page the three of you share" />}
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
                  <ToastProvider>
                    <Story />
                  </ToastProvider>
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
export const MineDeskTopic: Story = { name: 'Mine on the Desk: a private initiative', args: { open: 'desk-q1' } }

/** Not chosen (Miky, 2 December): Mine as a fifth screen in the rail, apart from the Desk. */
export const PrivateScreenAll: Story = { name: 'Not chosen: Mine as a fifth screen', args: { open: 'private-all' } }

/**
 * A real day on an initiative (Miky, 2 December): nine messages from the team, one private note of yours on the
 * initiative itself, and the thread about the launch date: seven replies, and your private note among them, in its own
 * colour. The replies row counts the seven; your note is not counted for anyone.
 */
export const RealDay: Story = { name: 'Initiative: a real day, notes are rare', args: { open: 'initiative', day: true } }

/**
 * A private highlight (the brainstorm: "a worry you flag for your agent is a note with a word"): your Concern about the
 * 10% rollout, in the note's colour, "Concern · private" with ⚠️; its thread is you and your bot, which keeps it with
 * your concerns and offers to raise it. Written as a note is, then `!` then Enter picks its word.
 */
export const PrivateConcern: Story = { name: 'Initiative: a private highlight, Concern', args: { open: 'initiative', day: true, thread: 'd7' } }

/** The same day with the launch-date thread open: seven replies, and your private note between Mia's and Juan's. */
export const RealDayThread: Story = { name: 'Initiative: a real day, the thread open', args: { open: 'initiative', day: true, thread: 'd4' } }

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

/** `$` then Enter in the box: the box takes the note's colour and writes a private note; Send ▾ switches back to Message. */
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

/** Activity: your bot's reply in your Concern's thread lights Launch v2 on the Desk, as any reply in your conversation would; its line in the card is in the note's colour. */
export const ActivityOnDesk: Story = {
  name: 'Desk: Activity for your private note',
  args: { open: 'desk-news' },
  play: async ({ canvasElement }) => {
    await userEvent.hover(await within(canvasElement).findByRole('link', { name: /Launch v2/ }))
    await expect(await within(document.body).findByText(/Private note · only you/)).toBeVisible()
  },
}

/** Undo for a few seconds after any send, message or note (Miky, 2 December): the catch for sending the wrong kind. */
export const SendUndo: Story = {
  name: 'DM: Sent · Undo',
  args: { open: 'juan' },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('textbox', { name: 'Message Juan…' }))
    await userEvent.keyboard('Thursday works.{Enter}')
    await expect(await within(document.body).findByText('Sent')).toBeVisible()
  },
}

/** Your Concern, later: Greg's Decision lands on what you flagged, and your bot says so in your Concern's own thread, privately. The cheatsheet is pinned for you at the top. */
export const ConcernLater: Story = { name: 'Initiative: your Concern, later; pinned for you', args: { open: 'initiative', day: true, thread: 'd7' } }

/** The note you shared with Mia shows in your DM with her too, under where it is; her answer lights the DM's dot. */
export const SharedNoteInDm: Story = { name: 'DM: the note you shared with Mia', args: { open: 'mia' } }

/** Shared is a group (lean 1B): your group DM with Mia and Ravi holds the page the three of you read. */
export const GroupDmWithPage: Story = { name: 'DM: a group that holds a page', args: { open: 'group' } }

/** Creating a private team: New team takes Private, with one line on what it means. */
export const NewPrivateTeamStory: Story = { name: 'Teams: creating a private team', args: { open: 'new-team' } }

/** The create did not go through: the dialog stays open with the name, and the toast says so. */
export const NewPrivateTeamFails: Story = {
  name: 'Teams: creating a private team, it fails',
  args: { open: 'new-team-fails' },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.type(await body.findByPlaceholderText('What is it for?'), 'Leadership')
    await userEvent.click(await body.findByRole('button', { name: 'Create' }))
    await expect(await body.findByText(/Couldn't create Leadership/)).toBeVisible()
  },
}

/** A new topic in Leadership: "Whole company reads", off by default, so it is Leadership only unless its maker says. */
export const NewPrivateTopicStory: Story = { name: 'Teams: choosing who reads a new topic', args: { open: 'new-topic' } }

/** Starting the topic did not go through. */
export const NewPrivateTopicFails: Story = {
  name: 'Teams: a new topic, it fails',
  args: { open: 'new-topic-fails' },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.type(await body.findByPlaceholderText('What is it about?'), 'Offsite')
    await userEvent.click(await body.findByRole('button', { name: /Start|Create/ }))
    await expect(await body.findByText(/Couldn't start Offsite/)).toBeVisible()
  },
}

/** Leadership from outside: its lock, Ask Leadership (the whole company reads and writes in it), and its members. Your own message is yours to edit or delete; nobody else's is. */
export const PrivateFromOutside: Story = { name: 'Teams: Leadership, private, from outside', args: { open: 'outside' } }

/** Its members, from outside: a list, no Join and no Add. You ask one of them. */
export const PrivateMembers: Story = { name: 'Teams: Leadership, its members from outside', args: { open: 'members' } }

/** A company admin who is not a member, on a team with no owner: they add an owner, and stay outside it. */
export const PrivateAdmin: Story = { name: 'Teams: Leadership, a company admin with no owner there', args: { open: 'admin' } }

/** A private team that shares nothing yet, from outside: its lock and its members only. */
export const PrivateNothingShared: Story = { name: 'Teams: Leadership shares nothing yet, from outside', args: { open: 'nothing-shared' } }

/** Leadership as a member: each topic says who reads it, and so does the box. */
export const PrivateInside: Story = { name: 'Teams: Leadership, private, as a member', args: { open: 'inside' } }

/** A member mentions someone outside in a Leadership-only topic: allowed, and the box warns they can't read it (Journal, 7 December). */
export const PrivateMention: Story = { name: 'Teams: mentioning someone outside, inside Leadership', args: { open: 'mention' } }

/** A link to a Leadership-only topic, seen from outside: the kit's card for something you can't open, and nothing of it. */
export const PrivateLinkFromOutside: Story = { name: 'Teams: a link to inside Leadership, from outside', args: { open: 'link-inside' } }

/** A secret team, as a member: Board is in your list only because you are in it. */
export const BoardSecret: Story = { name: 'Teams: Board, secret, as a member', args: { open: 'board' } }

/** What Mia sees of a link to your private draft: the kit's card for a page she can't open, and nothing of it. */
export const LinkAsMia: Story = { name: 'As Mia: a link to your private page', args: { open: 'link-mia' } }

/** The same search as you: your private note is found, marked Only you. */
export const SearchAsYou: Story = { name: 'Search as you: your note is found', args: { open: 'search-you' } }

/** The same search as Mia: the team's message, and nothing of your notes. */
export const SearchAsMia: Story = { name: 'Search as Mia: no trace of your note', args: { open: 'search-mia' } }

/** Send ▾ beside Send: Message or Private note, the other way to switch (Miky, 2 December). */
export const SendMenu: Story = {
  name: 'DM: Send ▾ to switch',
  args: { open: 'juan' },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name: 'Send as' }))
    await expect(await within(document.body).findByRole('menuitem', { name: /Private note/ })).toBeVisible()
  },
}
