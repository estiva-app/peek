// @vitest-environment jsdom
/**
 * New team asks who can see it, Open already chosen (PRI-4): what the person picks is what the create is sent with,
 * and a rename never asks.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CreateFolderDialog } from './CreateFolderDialog'

afterEach(cleanup)

const create = async (choose?: string) => {
  const onCreate = vi.fn().mockResolvedValue(true)
  render(<CreateFolderDialog onCreate={onCreate} onClose={() => {}} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Team name' }), 'Leadership')
  if (choose) await userEvent.click(screen.getByText(choose))
  await userEvent.click(screen.getByRole('button', { name: 'Create' }))
  return onCreate
}

describe('New team (PRI-4)', () => {
  it('asks who can see it, with Open already chosen and no line explaining the dialog', () => {
    render(<CreateFolderDialog onCreate={vi.fn()} onClose={() => {}} />)
    expect(screen.getByRole('radiogroup', { name: 'Who can see it' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: /Open/ }).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByText(/A place for files and conversations/)).toBeNull()
  })

  it('left on Open, creates an open team', async () => {
    expect(await create()).toHaveBeenCalledWith('Leadership', 'open')
  })

  it('Private chosen, creates a private team', async () => {
    expect(await create('Only members see inside.')).toHaveBeenCalledWith('Leadership', 'private')
  })

  it('a rename does not ask who can see it: a team never changes between the two', () => {
    render(<CreateFolderDialog rename="Leadership" onCreate={vi.fn()} onClose={() => {}} />)
    expect(screen.queryByRole('radiogroup')).toBeNull()
  })
})
