/**
 * A Journal entry opened in Peek shows its text under its card (THEJ-3; Miky, 30 Nov): the words, whichever app wrote
 * them — a block document from a Claude session, marker text from Ship's Journal box — and never another file's text.
 */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ForeignObject } from '@estiva-app/interop'
import { serializeBlockDocument } from '@estiva-app/protocol'
import { OverviewPanel } from './OverviewPanel'

afterEach(cleanup)

// No address: the card above it makes its own read, and this is about the text under it.
const entry = (body: ForeignObject['slots'][string], more: Partial<ForeignObject> = {}): ForeignObject => ({
  ref: 'entry',
  eventId: 'e'.repeat(64),
  kind: 30852,
  noun: 'decision',
  widget: 'card',
  slots: { title: { value: 'The dark theme check covers both Peek and Ship' }, word: { value: 'decision' }, body },
  meta: [],
  comments: [],
  actions: [],
  viaRecommendation: false,
  ...more,
})

describe('a Journal entry in Peek’s Overview', () => {
  it('a block document a Claude session wrote reads as its words, its list as a list', () => {
    const value = serializeBlockDocument({
      type: 'doc',
      content: [
        { type: 'paragraph', id: 'p1', content: [{ type: 'text', text: 'Peek and Ship, both.' }] },
        { type: 'bulletList', id: 'l1', content: [{ type: 'listItem', id: 'i1', content: [{ type: 'text', text: 'Katerina looks once' }] }] },
      ],
    } as never)
    const { container } = render(<OverviewPanel file={entry({ value, format: 'blocks' })} />)
    expect(screen.getByText('Peek and Ship, both.')).toBeTruthy()
    expect(screen.getByRole('listitem').textContent).toBe('Katerina looks once')
    expect(container.textContent).not.toContain('"type"')
  })

  it('text typed in Ship’s Journal box reads as written', () => {
    render(<OverviewPanel file={entry({ value: 'We keep five minutes in OPT-3.', format: 'marker' })} />)
    expect(screen.getByText('We keep five minutes in OPT-3.')).toBeTruthy()
  })

  it('a deleted entry shows no text under its card', () => {
    render(<OverviewPanel file={entry({ value: 'Words of a deleted entry', format: 'marker' }, { deleted: { by: 'c'.repeat(64), at: 1_795_970_000 } } as Partial<ForeignObject>)} />)
    expect(screen.queryByText('Words of a deleted entry')).toBeNull()
  })

  it('a file that is not a Journal entry shows no text here', () => {
    const issue = entry({ value: 'An issue description', format: 'marker' }, { kind: 30851, noun: 'issue' })
    delete (issue.slots as Record<string, unknown>).word
    render(<OverviewPanel file={issue} />)
    expect(screen.queryByText('An issue description')).toBeNull()
  })
})
