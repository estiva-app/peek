import { useState, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { MemoryRouter } from 'react-router-dom'
import { IconAt, IconMessage, IconMessageCircle } from '@tabler/icons-react'
import {
  ActivityLine,
  AgentStar,
  Card,
  ConversationCard,
  ConversationLayout,
  KindIcon,
  NavItem,
  ReplyCard,
  Thread,
  TooltipProvider,
  type AgentOf,
  type ConversationPerson,
} from '@estiva-app/ui'
import { CommentBox } from '@estiva-app/ui/editor'
import { DebugProvider } from '@/lib/debug'
import { PeekDataProvider } from '@/api'
import { LastSelectionProvider } from '@/lib/lastSelection'
import { PeekFrame } from '@/layouts/PeekFrame'
import { RailListColumn } from '@/layouts/RailListColumn'
import { SectionHeader } from '@/components/ui/SectionHeader'
import { ScreenerItem } from '@/components/ScreenerItem'
import { TopicActivity } from '@/components/TopicActivity'
import { REACTION_OPTIONS } from '@/lib/reactions'

/*
  Prototype: concept/agent-as-its-person (issue 7d1eccd7, 9 December). Everything a person's Claude wrote is drawn as
  that person: their face with the agent mark on its corner, their name with a ✦. Pointing at either names the agent.
  Drawn with Peek's frame and the kit's conversation parts Peek's own cards pass through; the Screener row and a topic's
  activity list are Peek's own components, given the agent.
*/

const noop = () => {}

/** Two portraits, inline, so the stories need nothing from anywhere. */
const portrait = (ground: string, hair: string, shirt: string) =>
  `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="%23${ground}"/><circle cx="20" cy="16" r="7" fill="%23f1d3bd"/><path d="M6 40c2-9 8-13 14-13s12 4 14 13z" fill="%23${shirt}"/><path d="M12 15c0-6 4-9 8-9s8 3 8 9c-2-3-5-4-8-4s-6 1-8 4z" fill="%23${hair}"/></svg>`
const MIKY_PICTURE = portrait('ffc94d', '2b2118', '1f3a5f')
const KATERINA_PICTURE = portrait('b18cff', '6b3a1f', '3d2b4f')

const MIKYS_CLAUDE: AgentOf = { name: 'Claude (steered by Miky)' }
const KATERINAS_CLAUDE: AgentOf = { name: 'Claude (steered by Katerina)' }

const MIKY: ConversationPerson = { name: 'Miky', picture: MIKY_PICTURE }
const KATERINA: ConversationPerson = { name: 'Katerina Kelepouri', picture: KATERINA_PICTURE }
const by = (person: ConversationPerson, agent?: AgentOf): ConversationPerson => (agent ? { ...person, agent } : person)

/** Who reacted, as the tooltip names them: an agent's reaction reads as its person with the ✦. */
const NAMES: Record<string, string> = { miky: 'Miky', katerina: 'Katerina Kelepouri', 'mikys-claude': 'Miky ✦' }
const nameOf = (id: string) => NAMES[id] ?? 'Someone'

interface Line {
  id: string
  who: ConversationPerson
  minutes: number
  text: string
  reactions?: { emoji: string; by: string[] }[]
  replies?: { who: ConversationPerson; minutes: number; text: string }[]
}

const ago = (minutes: number) => (minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 60)}h`)

const LINES: Line[] = [
  { id: 'k1', who: KATERINA, minutes: 52, text: 'Can we see the mark at the smallest size before we decide?' },
  { id: 'm1', who: MIKY, minutes: 41, text: 'Yes. Claude, draw it at every size the apps use.' },
  {
    id: 'c1',
    who: by(MIKY, MIKYS_CLAUDE),
    minutes: 38,
    text: 'Drawn from 16 to 36 px, in three looks, on Peek, Ship and Leaf. Below 20 px the robot becomes a plain disc.',
    reactions: [{ emoji: REACTION_OPTIONS[0].emoji, by: ['katerina', 'miky'] }],
    replies: [
      { who: KATERINA, minutes: 30, text: 'Which one is the default?' },
      { who: by(MIKY, MIKYS_CLAUDE), minutes: 29, text: 'The robot disc, A. The other two are there to compare.' },
      { who: MIKY, minutes: 12, text: 'Let’s judge it on the links.' },
    ],
  },
  { id: 'c2', who: by(MIKY, MIKYS_CLAUDE), minutes: 37, text: 'The preview links are in the Read me.', reactions: [{ emoji: REACTION_OPTIONS[0].emoji, by: ['mikys-claude'] }] },
  { id: 'k2', who: KATERINA, minutes: 9, text: 'At 16 px the disc reads like an online dot to me.' },
  { id: 'kc1', who: by(KATERINA, KATERINAS_CLAUDE), minutes: 4, text: 'Katerina’s note, filed on the prototype issue: the 16 px disc reads as presence.' },
]

function Said({ text }: { text: string }) {
  return <p className="whitespace-pre-wrap">{text}</p>
}

/** Miky and his Claude in a row, as one group: one head, and the Claude's lines carry the ✦ in the face's column. */
function OneGroup({ lines }: { lines: Line[] }) {
  return (
    <ConversationCard author={lines[0].who} time={ago(lines[0].minutes)}>
      <div className="flex flex-col gap-2">
        {lines.map((line) => (
          <div key={line.id} className="relative">
            {line.who.agent && (
              <span className="absolute -left-8 top-0 flex w-6 justify-center">
                <AgentStar agent={line.who.agent} />
              </span>
            )}
            <Said text={line.text} />
          </div>
        ))}
      </div>
    </ConversationCard>
  )
}

function Topic({ grouping, startOpen }: { grouping: 'two' | 'one'; startOpen?: string }) {
  const [open, setOpen] = useState<string | undefined>(startOpen)
  const box = (label: string) => <CommentBox label={label} placeholder={label} people={[]} send={async () => ({ accepted: true })} />
  const visible = grouping === 'one' ? LINES.filter((l) => l.id !== 'c1' && l.id !== 'c2') : LINES
  const items = visible.map((line) => {
    const card =
      grouping === 'one' && line.id === 'm1' ? (
        <OneGroup lines={LINES.filter((l) => ['m1', 'c1', 'c2'].includes(l.id))} />
      ) : (
        <ConversationCard
          author={line.who}
          time={ago(line.minutes)}
          {...(line.reactions ? { reactions: { reactions: line.reactions, options: REACTION_OPTIONS, nameOf, viewer: 'miky' } } : {})}
          {...(line.replies
            ? { replies: { count: line.replies.length, faces: line.replies.map((r) => r.who), last: ago(line.replies[line.replies.length - 1].minutes) } }
            : {})}
          onReply={line.replies ? () => setOpen(line.id) : undefined}
        >
          <Said text={line.text} />
        </ConversationCard>
      )
    return {
      id: line.id,
      card,
      thread: line.replies ? (
        <Thread place="beside" onClose={() => setOpen(undefined)} box={box('Reply…')}>
          {line.replies.map((reply, i) => (
            <ReplyCard key={i} author={reply.who} time={ago(reply.minutes)}>
              <Said text={reply.text} />
            </ReplyCard>
          ))}
        </Thread>
      ) : undefined,
    }
  })
  return (
    <PeekFrame
      leftPanel={
        <RailListColumn title="Design" rememberAs="agent-concept">
          <SectionHeader title="Topics" hover="none" />
          <NavItem href="#" label="Agent mark on faces" icon={<KindIcon kind="topic" tone="inherit" />} active />
          <NavItem href="#" label="Q1 brand refresh" icon={<KindIcon kind="topic" tone="inherit" />} />
        </RailListColumn>
      }
      rightPanel={<ConversationLayout threads="beside" title="Agent mark on faces" items={items} open={open} onOpenChange={setOpen} box={box('Message Agent mark on faces…')} />}
    />
  )
}

/** A screen as Katerina sees it, framed and captioned, for the rows that are not a whole page. */
function Panel({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-caption text-text-muted">{caption}</span>
      <div className="max-w-[560px]">
        <Card>
          <div className="p-3">{children}</div>
        </Card>
      </div>
    </div>
  )
}

function Rows() {
  const hourAgo = Date.now() - 60 * 60 * 1000
  return (
    <div className="flex flex-col gap-6 p-6">
      <Panel caption="Katerina’s Screener: a row by Miky’s Claude">
        <ScreenerItem
          item={{
            id: 'sc_file_agent',
            kind: 'file',
            authorName: 'Miky',
            authorAgent: MIKYS_CLAUDE,
            at: hourAgo,
            address: '30851:0000:agent',
            fileKind: 30851,
            title: 'Prototype: the agent mark on a face',
            preview: 'Drawn from 16 to 36 px, in three looks, on Peek, Ship and Leaf.',
          }}
          onOpen={noop}
          onDismiss={noop}
        />
        <ScreenerItem
          item={{ id: 'sc_file_miky', kind: 'file', authorName: 'Miky', at: hourAgo, address: '30851:0000:miky', fileKind: 30851, title: 'Prototype: the agent mark on a face', preview: 'Let’s judge it on the links.' }}
          onOpen={noop}
          onDismiss={noop}
        />
      </Panel>
      <Panel caption="Katerina’s Activity: Miky’s Claude names her, then Miky himself">
        <ActivityLine
          href="#"
          mark={<IconAt size={14} stroke={1.75} className="text-accent-text" />}
          person={{ ...MIKY, agent: MIKYS_CLAUDE }}
          did="mentioned you"
          time="5m"
          where="Design › Agent mark on faces"
          words="@Katerina the three looks are in the Read me, A is the default."
        />
        <ActivityLine href="#" mark={<IconMessage size={14} stroke={1.75} />} person={MIKY} did="replied" time="12m" where="Design › Agent mark on faces" words="Let’s judge it on the links." seen />
      </Panel>
      <Panel caption="A direct-message row’s card: Katerina’s DM with Miky, where his Claude answered">
        <ActivityLine href="#" mark={<IconMessageCircle size={14} stroke={1.75} />} person={{ ...MIKY, agent: MIKYS_CLAUDE }} did="sent a message" time="2m" words="The draft is ready: three looks, sizes 16 to 36." />
      </Panel>
      <Panel caption="A topic’s activity: where a file was mentioned, by Miky’s Claude">
        <TopicActivity
          labelFor={new Map([['30851:0000:agent', 'Prototype: the agent mark on a face']])}
          items={[
            {
              conv: {
                id: 'ta1',
                authorName: 'Miky',
                authorAvatarSrc: MIKY_PICTURE,
                authorAgent: MIKYS_CLAUDE,
                timestamp: '9:14 AM',
                body: 'Filed the prototype’s three looks on the issue, with the sizes each one reads at.',
                replyCount: 2,
                replyAuthors: [{ name: 'Katerina Kelepouri', avatarSrc: KATERINA_PICTURE }, { name: 'Miky', avatarSrc: MIKY_PICTURE, agent: MIKYS_CLAUDE }],
                lastReplyTime: '9:40 AM',
              },
              about: '30851:0000:agent',
              href: '#',
            },
          ]}
        />
      </Panel>
    </div>
  )
}

function PeekAgent({ open, grouping = 'two', thread }: { open: 'topic' | 'rows'; grouping?: 'two' | 'one'; thread?: string }) {
  return open === 'topic' ? <Topic grouping={grouping} startOpen={thread} /> : <Rows />
}

const meta = {
  title: 'Prototype/Agent as its person/Peek',
  component: PeekAgent,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <MemoryRouter initialEntries={['/app/teams']}>
        <DebugProvider>
          <PeekDataProvider>
            <LastSelectionProvider>
              <TooltipProvider>
                <Story />
              </TooltipProvider>
            </LastSelectionProvider>
          </PeekDataProvider>
        </DebugProvider>
      </MemoryRouter>
    ),
  ],
} satisfies Meta<typeof PeekAgent>

export default meta
type Story = StoryObj<typeof meta>

/**
 * A topic where Miky and his Claude both write, each message its own card (as Peek draws every message today). His
 * Claude's read "Miky ✦" with his face and the mark; point at either to name the agent. Katerina's own Claude, last,
 * is drawn the same way with her face. The reaction under the second Claude message: point at it, "Miky ✦ reacted".
 */
export const Conversation: Story = { name: 'Topic: Miky and his Claude, two groups', args: { open: 'topic', grouping: 'two' } }

/** The other way to draw Miky then his Claude: one head, "Miky", and the Claude's lines with the ✦ in the face's column. */
export const ConversationOneGroup: Story = { name: 'Topic: Miky and his Claude, one group', args: { open: 'topic', grouping: 'one' } }

/** The thread open beside: a reply by Miky's Claude between Katerina's and Miky's, and the replies row's 18 px faces. */
export const ThreadOpen: Story = { name: 'Topic: the thread, a reply by his Claude', args: { open: 'topic', grouping: 'two', thread: 'c1' } }

/** As Katerina: her Screener, her Activity, a DM row's card, and a topic's activity list, each by Miky's Claude. */
export const SeenAsKaterina: Story = { name: 'Rows: Screener, Activity, a DM, a topic’s activity', args: { open: 'rows' } }
