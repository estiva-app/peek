/**
 * Every Add list in Peek offers people, never a person's agent: the relay
 * refuses an agent as a member of a file, a place or a team (CLAU-7, Miky 9 Dec).
 * The place's list is in PlaceFollow.test.tsx; these are the file's Members,
 * the team's Members, and ⌘K Create topic's Members field.
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Members } from './Members'
import { TeamMembersDialog } from './views/TeamMembersDialog'
import { PersonChipInput } from './ui/PersonChipInput'

const ME = 'c'.repeat(64)
const ANA = 'a'.repeat(64)
const AGENT = 'e'.repeat(64)

const roster = [
  { id: ANA, pubkey: ANA, name: 'Ana Duarte', avatarSrc: undefined },
  { id: AGENT, pubkey: AGENT, name: 'Ana Claude', avatarSrc: undefined, bot: true },
]
// The shared question itself is real (NOA-5): whose agent a key is comes from the same profiles.
vi.mock('@/api', async () => {
  const { personOfFrom } = await vi.importActual<typeof import('@estiva-app/conversation')>('@estiva-app/conversation')
  const { personOfProfiles } = await vi.importActual<typeof import('@/nostr/agentOwners')>('@/nostr/agentOwners')
  return {
    usePeople: () => roster,
    useMentionNames: () => roster.map((p) => ({ pubkey: p.pubkey, name: p.name, bot: p.bot })),
    usePersonOf: () => personOfFrom(roster),
    personOfProfiles,
    useMembership: () => ({ me: ME }),
    usePeekActions: () => ({ addToTeam: vi.fn(async () => ({ ok: true })) }),
  }
})
vi.mock('@/lib/toast', () => ({ useToast: () => ({ showToast: () => {} }) }))

/** The names the picker offers for what was typed. An option's text is its avatar's initials, then the name. */
async function offeredFor(typed: string) {
  await userEvent.type(await screen.findByPlaceholderText('Search people...'), typed)
  return screen.queryAllByRole('option').map((option) => option.textContent ?? '')
}

describe("Add offers people, never a person's agent (CLAU-7)", () => {
  it("a file's Add members", async () => {
    render(
      <Members
        members={new Map([[ME, {} as never]])}
        me={ME}
        directory={{ [ANA]: { displayName: 'Ana Duarte' }, [AGENT]: { displayName: 'Ana Claude', bot: true as const } }}
        roles={[]}
        onSetMine={() => {}}
        onAdd={async () => true}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: /member/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Add members' }))
    const offered = await offeredFor('Ana')
    expect(offered.some((text) => text.endsWith('Ana Duarte'))).toBe(true)
    expect(offered.some((text) => text.endsWith('Ana Claude'))).toBe(false)
  })

  it("a team's Add", async () => {
    const team = { id: 't', name: 'Brief', members: [{ pubkey: ME }], admins: [ME], isMember: true, archived: false, private: false }
    render(<TeamMembersDialog team={team as never} initialView="add" onClose={() => {}} />)
    const offered = await offeredFor('Ana')
    expect(offered.some((text) => text.endsWith('Ana Duarte'))).toBe(true)
    expect(offered.some((text) => text.endsWith('Ana Claude'))).toBe(false)
  })

  it("⌘K Create topic's Members field, while an assignee may still be an agent", async () => {
    const { unmount } = render(<PersonChipInput value={[]} onChange={() => {}} />)
    let offered = await offeredFor('Ana')
    expect(offered.some((text) => text.includes('Ana Duarte'))).toBe(true)
    expect(offered.some((text) => text.includes('Ana Claude'))).toBe(false)
    unmount()
    render(<PersonChipInput value={[]} onChange={() => {}} single />)
    offered = await offeredFor('Ana')
    expect(offered.some((text) => text.includes('Ana Claude'))).toBe(true)
  })
})
