/**
 * Which teams a column header's New topic offers (PEE-122). A team's topic (#) is its members' to start: the relay
 * refuses the add from anyone else, so a team you only follow is not offered from Teams. An initiative carries no mark,
 * so from Initiatives any open team is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { FolderSummary } from '@estiva-app/interop'
import { Menu } from '@estiva-app/ui'

const MINE = '11111111-1111-4111-8111-111111111111'
const FOLLOWED = '22222222-2222-4222-8222-222222222222'
const PRIVATE = '33333333-3333-4333-8333-333333333333'

const folders: FolderSummary[] = [
  { id: FOLLOWED, name: 'Sales', hasState: true },
  { id: MINE, name: 'Design', hasState: true },
  { id: PRIVATE, name: 'Leadership', hasState: true, private: true },
]
const everyTeam = [
  { id: FOLLOWED, isMember: false, isFollowing: true, private: false },
  { id: MINE, isMember: true, private: false },
  { id: PRIVATE, isMember: false, private: true },
]

/** The teams this tab holds: null until the first read lands, or when it failed. */
const held: { teams: typeof everyTeam | null; failed: boolean } = { teams: everyTeam, failed: false }

vi.mock('@/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/api')),
  useForeignObjects: () => ({ createTopic: vi.fn() }),
  useFolders: () => ({ folders }),
  useTeams: () => ({ teams: held.teams, failed: held.failed, reload: async () => {} }),
  useCurrentUser: () => ({ id: 'a'.repeat(64) }),
}))
vi.mock('@/lib/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))

const { HeaderStartTopic } = await import('./HeaderStartTopic')
const { useFolderActions } = await import('./useFolderActions')

const dialog = (column: 'folders' | 'topics', defaultFolder?: string) => (
  <MemoryRouter>
    <HeaderStartTopic column={column} defaultFolder={defaultFolder} onClose={() => {}} />
  </MemoryRouter>
)
/** What the open dialog has chosen, and every team it offers. */
const choices = async () => {
  // The team's name, without the kit's arrow and tick.
  const nameIn = (element: HTMLElement) => element.textContent?.replace(/[^\w ]/g, '').trim()
  const chosen = nameIn(screen.getByRole('combobox', { name: 'Team' }))
  await userEvent.click(screen.getByRole('combobox', { name: 'Team' }))
  return { chosen, options: screen.getAllByRole('option').map(nameIn) }
}

const offered = (column: 'folders' | 'topics', defaultFolder?: string) => {
  render(dialog(column, defaultFolder))
  return choices()
}

afterEach(() => {
  held.teams = everyTeam
  held.failed = false
})

describe('New topic from a column header', () => {
  it('from Teams offers only the teams you are a member of, even with a team you follow open', async () => {
    expect(await offered('folders', FOLLOWED)).toEqual({ chosen: 'Design', options: ['Design'] })
  })

  it('with a team you only follow open and several of your own, chooses none, and starts nothing until you do', async () => {
    held.teams = everyTeam.map((team) => (team.id === PRIVATE ? { ...team, isMember: true } : team))
    render(dialog('folders', FOLLOWED))
    await userEvent.type(screen.getByPlaceholderText('What is it about?'), 'Pricing')
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled()
    expect(await choices()).toEqual({ chosen: 'Choose a team', options: ['Design', 'Leadership'] })
    await userEvent.click(screen.getByRole('option', { name: /Design/ }))
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled()
  })

  it('opened before your teams are read, waits for them rather than choose a team you only follow', async () => {
    held.teams = null
    const { rerender } = render(dialog('folders', FOLLOWED))
    expect(screen.queryByRole('combobox', { name: 'Team' })).toBeNull()
    held.teams = everyTeam
    rerender(dialog('folders', FOLLOWED))
    expect(await choices()).toEqual({ chosen: 'Design', options: ['Design'] })
  })

  it('when your teams could not be read, still opens and offers every team, for the relay to answer', async () => {
    held.teams = null
    held.failed = true
    expect(await offered('folders', MINE)).toEqual({ chosen: 'Design', options: ['Sales', 'Design', 'Leadership'] })
  })

  it('from Initiatives offers any open team, and no private one you are outside of', async () => {
    expect(await offered('topics', FOLLOWED)).toEqual({ chosen: 'Sales', options: ['Sales', 'Design'] })
  })
})

describe('Start a topic in a team’s menu', () => {
  // Rename is there for an admin either way, so an empty menu is never what hides Start a topic.
  const TeamMenu = ({ folder }: { folder: FolderSummary }) => (
    <Menu trigger={<button type="button">More</button>}>{useFolderActions().menuFor({ ...folder, admins: ['a'.repeat(64)] })}</Menu>
  )
  const itemsOf = async (folder: FolderSummary) => {
    const { unmount } = render(<TeamMenu folder={folder} />)
    await userEvent.click(screen.getByRole('button', { name: 'More' }))
    const items = (await screen.findAllByRole('menuitem')).map((item) => item.textContent)
    unmount()
    return items
  }

  it('is offered to a member, and not to someone who only follows the team', async () => {
    expect(await itemsOf(folders[1])).toEqual(['Start a topic', 'Rename'])
    expect(await itemsOf(folders[0])).toEqual(['Rename'])
  })
})
