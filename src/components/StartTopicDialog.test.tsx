import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FolderSummary } from '@estiva-app/interop'
import { StartTopicDialog } from './StartTopicDialog'

/**
 * Start a topic in a private team asks who can see it (PRI-6, the prototype Miky approved on 7 December): the team
 * only, already chosen, or Everyone, which stores and lists the topic on the team's front. An open team asks nothing.
 */
const TEAM = '33333333-3333-4333-8333-333333333333'
const FRONT = '44444444-4444-4444-8444-444444444444'
const leadership: FolderSummary = { id: TEAM, name: 'Leadership', hasState: true, private: true, front: FRONT }
const open: FolderSummary = { id: TEAM, name: 'Steer', hasState: true }

const start = async (team: FolderSummary, choose?: string) => {
  const onCreate = vi.fn(async (_title: string, _folder: string | undefined, _summary: string, _front?: string) => true)
  const { unmount } = render(<StartTopicDialog folderName={team.name} team={team} onCreate={onCreate} onClose={() => {}} />)
  await userEvent.type(screen.getByPlaceholderText('What is it about?'), 'Ask Leadership')
  if (choose) await userEvent.click(screen.getByRole('radio', { name: new RegExp(choose) }))
  await userEvent.click(screen.getByRole('button', { name: 'Start' }))
  unmount()
  return onCreate
}

describe('StartTopicDialog in a private team (PRI-6)', () => {
  it('asks who can see it, with the team only already chosen, and no explaining lines', async () => {
    render(<StartTopicDialog folderName="Leadership" team={leadership} onCreate={async () => true} onClose={() => {}} />)
    expect(screen.getByRole('radio', { name: /Leadership only/ })).toBeChecked()
    expect(screen.getByRole('radio', { name: /Everyone/ })).not.toBeChecked()
    expect(screen.queryByText(/A conversation in/)).not.toBeInTheDocument()
    expect(screen.queryByText(/One or two sentences/)).not.toBeInTheDocument()
  })

  it('starts it inside by default, and on the team’s front when Everyone is chosen', async () => {
    expect((await start(leadership)).mock.calls[0]?.[3]).toBeUndefined()
    expect((await start(leadership, 'Everyone')).mock.calls[0]?.[3]).toBe(FRONT)
  })

  it('an open team asks nothing and keeps its lines', async () => {
    render(<StartTopicDialog folderName="Steer" team={open} onCreate={async () => true} onClose={() => {}} />)
    expect(screen.queryByText('Who can see it')).not.toBeInTheDocument()
    expect(screen.getByText(/A conversation in Steer/)).toBeInTheDocument()
  })
})
