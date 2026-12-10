/**
 * An agent's face (Katerina, 1 November): the kit's robot where a person's initials would be, on Peek's message and
 * reply cards and in the faces of the replies row. The profile says it is an agent (NIP-24 `bot`), never its name: a
 * person whose name reads like an agent's keeps their initials.
 */
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { DebugProvider } from '@/lib/debug'
import { PeekDataProvider } from '@/api'
import { ConversationCard } from './ConversationCard'
import { ReplyCard } from './ReplyCard'

const AGENT = 'Claude (steered by Katerina Kelepouri)'

function draw(node: React.ReactElement) {
  return render(
    <MemoryRouter>
      <DebugProvider>
        <PeekDataProvider>{node}</PeekDataProvider>
      </DebugProvider>
    </MemoryRouter>,
  ).container
}

/** The kit's robot is one drawing (Remix's robot-2-fill); this is the start of its path. */
const robots = (container: HTMLElement) => container.querySelectorAll('svg path[d^="M13.5 2C13.5 2.44425"]').length

describe('an agent on a message card', () => {
  it('is the robot', () => {
    const c = draw(<ConversationCard authorName={AGENT} authorBot timestamp="11:08 AM" body="Done." />)
    expect(robots(c)).toBe(1)
  })

  it('a person with an agent-like name is no robot', () => {
    const c = draw(<ConversationCard authorName={AGENT} timestamp="11:08 AM" body="Done." />)
    expect(robots(c)).toBe(0)
  })

  it('is the robot among the replies row faces', () => {
    const c = draw(
      <ConversationCard
        authorName="Ana Duarte"
        timestamp="11:08 AM"
        body="Who checks this?"
        replyCount={2}
        replyAuthors={[{ name: 'Ana Duarte' }, { name: AGENT, bot: true }]}
        lastReplyTime="11:20 AM"
      />,
    )
    expect(robots(c)).toBe(1)
  })
})

describe('an agent on a reply card', () => {
  it('is the robot', () => {
    const c = draw(<ReplyCard authorName={AGENT} authorBot timestamp="11:08 AM" body="Done." />)
    expect(robots(c)).toBe(1)
  })
})

/** A person's agent is drawn as its person: their name, and the agent named on the mark (WHA-4). */
const MIKYS_CLAUDE = { name: 'Claude (steered by Miky)' }
const namesAgent = (container: HTMLElement) => (container.textContent ?? '').includes(MIKYS_CLAUDE.name)

describe("a person's agent", () => {
  it('on a message card reads as the person, names the agent, and is no robot', () => {
    const c = draw(<ConversationCard authorName="Miky" authorAgent={MIKYS_CLAUDE} timestamp="11:08 AM" body="Summary." />)
    expect(c.textContent).toContain('Miky')
    expect(namesAgent(c)).toBe(true)
    expect(robots(c)).toBe(0)
  })

  it('on a reply card reads as the person and names the agent', () => {
    const c = draw(<ReplyCard authorName="Miky" authorAgent={MIKYS_CLAUDE} timestamp="11:08 AM" body="Done." />)
    expect(namesAgent(c)).toBe(true)
  })

  it("in the replies row is a second face, the person's, named as by their agent", () => {
    const c = draw(
      <ConversationCard
        authorName="Ana Duarte"
        timestamp="11:08 AM"
        body="Who checks this?"
        replyCount={2}
        replyAuthors={[{ name: 'Miky' }, { name: 'Miky', agent: MIKYS_CLAUDE }]}
        lastReplyTime="11:20 AM"
      />,
    )
    const faces = within(c).getAllByRole('img').map((face) => face.getAttribute('aria-label'))
    expect(faces).toEqual(expect.arrayContaining(['Miky', 'Miky, by Claude (steered by Miky)']))
  })

  it("Miky's own message names no agent", () => {
    const c = draw(<ConversationCard authorName="Miky" timestamp="11:08 AM" body="Can you summarise?" />)
    expect(namesAgent(c)).toBe(false)
  })

  it("a reaction by the person's agent names the person with the sparkles, and the agent to a screen reader", async () => {
    const user = userEvent.setup()
    const reactions = [{ emoji: '👍', by: ['k-claude', 'You'], names: { 'k-claude': 'Katerina' }, agents: { 'k-claude': { name: AGENT } } }]
    draw(<ConversationCard authorName="Miky" timestamp="11:08 AM" body="Can you summarise?" reactions={reactions} />)
    await user.hover(screen.getByRole('button', { name: /, 2$/ }))
    const tip = await screen.findByRole('tooltip')
    expect(tip.textContent).toBe(`Katerina, by ${AGENT} and you reacted with Makes sense`)
    expect(tip.querySelectorAll('svg')).toHaveLength(1)
  })
})
