/**
 * Members — the dialog's rows for whoever holds a part in a file (Author, Assignee, Lead).
 *
 * What is pinned: a person with a part who left is listed "· not following"; an agent with a part is never a row,
 * since its person stands for it (NOA-4).
 */
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Members } from './Members'

const ME = 'c'.repeat(64)
const ANA = 'a'.repeat(64)
const CLAUDE = 'd'.repeat(64)

const draw = (roles: { pubkey: string; role: string }[]) =>
  render(
    <Members
      members={new Map([[ME, { member: true }]])}
      me={ME}
      directory={{ [ME]: { displayName: 'Miky' }, [ANA]: { displayName: 'Ana Duarte' }, [CLAUDE]: { displayName: 'Claude (steered by Miky)', bot: true } } as never}
      roles={roles}
      onSetMine={vi.fn()}
      onAdd={vi.fn(async () => true)}
    />,
  )

const open = async () => {
  await userEvent.setup().click(screen.getByRole('button', { name: /members?$/ }))
  return screen.findByRole('dialog', { name: /Members/ })
}

afterEach(cleanup)

describe('Members', () => {
  it('keeps a person with a part who left, saying they are not following', async () => {
    draw([{ pubkey: ANA, role: 'Assignee' }])
    expect(within(await open()).getByText('Assignee · not following')).toBeTruthy()
  })

  it('draws no row for an agent that holds a part: its person stands for it (NOA-4)', async () => {
    draw([{ pubkey: CLAUDE, role: 'Author' }])
    const dialog = await open()
    expect(dialog.textContent).not.toContain('Claude')
    expect(dialog.textContent).not.toContain('not following')
  })

  it('asks whose agent a key is, not only the bot flag: an agent whose profile names its person is neither a row nor offered to Add (NOA-5)', async () => {
    const PAT = 'e'.repeat(64)
    render(
      <Members
        members={new Map([[ME, { member: true }]])}
        me={ME}
        directory={{ [ME]: { displayName: 'Miky' }, [ANA]: { displayName: 'Ana Duarte' }, [PAT]: { displayName: 'Pat’s helper', owner: ANA } } as never}
        roles={[{ pubkey: PAT, role: 'Author' }]}
        onSetMine={vi.fn()}
        onAdd={vi.fn(async () => true)}
      />,
    )
    const dialog = await open()
    expect(dialog.textContent).not.toContain('Pat’s helper')
    const user = userEvent.setup()
    await user.click(within(dialog).getByRole('button', { name: /^Add/ }))
    const field = await screen.findByRole('combobox')
    await user.type(field, 'a')
    const offered = (await screen.findAllByRole('option')).map((o) => o.textContent)
    expect(offered.some((t) => t?.includes('Ana Duarte'))).toBe(true)
    expect(offered.some((t) => t?.includes('Pat’s helper'))).toBe(false)
  })
})
