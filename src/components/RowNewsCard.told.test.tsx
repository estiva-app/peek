/**
 * What a told line says on the page's row (HIGH-9, HIGH-8): who deleted your signal, added it to a project, or made
 * it into an issue, the signal named by its word as Leaf labels it ("To-do", never "Todo").
 */
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { RowNewsItem } from '@/api'
import { NewsLine } from './RowNewsCard'

const KATERINA = 'b'.repeat(64)
const SIGNAL = `30852:${'a'.repeat(64)}:7db40030-6a1c-4150-8ea1-06fdf5c0441a`

const details = {
  nameOf: new Map([[KATERINA, { pubkey: KATERINA, name: 'Katerina' }]]),
  titleOf: () => undefined,
  wordsOf: (item: RowNewsItem) => item.words,
  avatarSrcFor: () => undefined,
  shownAs: () => ({ name: 'Katerina' }),
} as unknown as Parameters<typeof NewsLine>[0]['details']

/** The line as a person reads it. */
function drawn(told: Partial<NonNullable<RowNewsItem['told']>>): string {
  const item: RowNewsItem = {
    id: 'e'.repeat(64),
    by: KATERINA,
    at: Math.floor(Date.now() / 1000) - 60,
    reason: 'told',
    root: SIGNAL,
    words: 'Keep the list short',
    told: { signal: SIGNAL, contexts: [], ...told },
  }
  const { container, unmount } = render(
    <MemoryRouter>
      <NewsLine item={item} details={details} href="/app/initiatives" />
    </MemoryRouter>,
  )
  const text = container.textContent ?? ''
  unmount()
  return text
}

describe('a told line names what was done to your signal (HIGH-8, HIGH-9)', () => {
  it('an add says which project, a made issue which issue, each by its title', () => {
    expect(drawn({ word: 'decision', into: { title: 'Launch', issue: false } })).toContain('added your Decision to Launch')
    expect(drawn({ word: 'todo', into: { title: 'Keep the list short', issue: true } })).toContain('made your To-do into Keep the list short')
  })

  it('a project or issue with no title yet is named "a project" or "an issue"', () => {
    expect(drawn({ word: 'risk', into: { title: '', issue: false } })).toContain('added your Risk to a project')
    expect(drawn({ word: 'todo', into: { title: ' ', issue: true } })).toContain('made your To-do into an issue')
  })

  it('a delete says deleted, its word as Leaf labels it', () => {
    expect(drawn({ word: 'todo' })).toContain('deleted your To-do')
    expect(drawn({})).toContain('deleted your signal')
  })
})
