import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { FolderSummary } from '@estiva-app/interop'

/**
 * A private team's + → Start a topic (PRI-6): "<team> only" writes the topic inside the team, Everyone writes it on the
 * team's front, where the whole company reads it. The h the create carries is the room it is stored in.
 */
const TEAM = '33333333-3333-4333-8333-333333333333'
const FRONT = '44444444-4444-4444-8444-444444444444'
const createTopic = vi.fn(async (_args: { folder: string; hasState: boolean }) => ({ ok: false as const, reason: 'refused' }))

vi.mock('@/api', () => ({
  useForeignObjects: () => ({ createTopic, renameFolder: vi.fn(), archiveFolder: vi.fn(), archiveImpact: vi.fn(() => new Promise(() => {})) }),
  showStartedTopicWhenWritten: vi.fn(),
}))
vi.mock('@/lib/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))

const { FolderActionDialog } = await import('./FolderActionDialog')
const leadership: FolderSummary = { id: TEAM, name: 'Leadership', hasState: true, private: true, front: FRONT }

const start = async (choose?: string) => {
  createTopic.mockClear()
  const { unmount } = render(
    <MemoryRouter>
      <FolderActionDialog action={{ kind: 'topic', folder: leadership }} folders={[leadership]} reload={async () => {}} onClose={() => {}} />
    </MemoryRouter>,
  )
  await userEvent.type(screen.getByPlaceholderText('What is it about?'), 'Offsite')
  if (choose) await userEvent.click(screen.getByRole('radio', { name: new RegExp(choose) }))
  await userEvent.click(screen.getByRole('button', { name: 'Start' }))
  unmount()
  return createTopic.mock.calls[0]?.[0]
}

describe('Start a topic from a private team (PRI-6)', () => {
  it('writes an Everyone topic on the team’s front, with state', async () => {
    expect(await start('Everyone')).toMatchObject({ folder: FRONT, hasState: true })
  })

  it('writes a "<team> only" topic inside the team', async () => {
    expect(await start()).toMatchObject({ folder: TEAM })
  })
})

/**
 * Archiving a private team: everyone in the company reads that it is archived, and the resolution with it (record
 * whether-a-private-team-is-archived-is-read-by-the-whole-company), so the dialog says so; an open team's does not.
 */
describe('Archive a private team', () => {
  const archive = (folder: FolderSummary) =>
    render(
      <MemoryRouter>
        <FolderActionDialog action={{ kind: 'archive', folder }} folders={[folder]} reload={async () => {}} onClose={() => {}} />
      </MemoryRouter>,
    )
  const everyone = /Anyone can see it's archived, and the resolution\./

  it('a private team with a public side says anyone sees it archived, with the resolution', () => {
    const { unmount } = archive({ ...leadership, channel: `39000:relay:${TEAM}` })
    expect(screen.getByText(everyone)).toBeTruthy()
    unmount()
  })

  it('a private team with no public side yet says nothing of the kind: its archive stays inside', () => {
    const { unmount } = archive({ id: TEAM, name: 'Leadership', hasState: true, private: true, channel: `39000:relay:${TEAM}` })
    expect(screen.queryByText(everyone)).toBeNull()
    unmount()
  })

  it('says nothing of the kind for an open team', () => {
    const { unmount } = archive({ id: TEAM, name: 'Design', hasState: true, channel: `39000:relay:${TEAM}` })
    expect(screen.queryByText(everyone)).toBeNull()
    unmount()
  })
})
