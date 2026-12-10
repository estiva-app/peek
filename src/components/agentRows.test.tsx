/**
 * Rows by someone's Claude (WHA-5): a Screener row, its hover card, and an Activity line (a DM row's card draws the
 * same line) read as the person, with the agent named on the mark, and never draw the robot.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-persons-agent-is-with-them-wherever-they-are-and-is-never-a-member-beside-them.md
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { RowNewsItem } from '@/api'
import { ScreenerItem } from './ScreenerItem'
import { ScreenerPreviewCardView } from './ScreenerPreviewCard'
import { NewsLine } from './RowNewsCard'

const MIKYS_CLAUDE = { name: 'Claude (steered by Miky)' }
const AGENT = 'c'.repeat(64)

afterEach(cleanup)

/** What a person reads and a screen reader says: the name, and the agent the mark names. */
const said = (container: HTMLElement) => container.textContent ?? ''

describe("a row by someone's Claude", () => {
  it('a Screener file row reads as the person and names their agent', () => {
    const { container } = render(
      <ScreenerItem
        item={{ id: 'sc_f', kind: 'file', address: '30851:a:b', fileKind: 30851, title: 'Agent mark', preview: '@QA-2 have a look', authorName: 'Miky', authorAgent: MIKYS_CLAUDE }}
      />,
    )
    expect(said(container)).toContain('Miky')
    expect(said(container)).toContain('Claude (steered by Miky)')
  })

  it('a Screener DM row with a person’s Claude reads as the person and names their agent', () => {
    const { container } = render(
      <ScreenerItem item={{ id: 'sc_dm', kind: 'dm', dmId: AGENT, authorName: 'Miky', authorAgent: MIKYS_CLAUDE, preview: 'The draft is ready.' }} />,
    )
    expect(said(container)).toContain('Claude (steered by Miky)')
  })

  it('a row in the Screener’s hover card names the agent', () => {
    const { container } = render(
      <ScreenerPreviewCardView rows={[{ kind: 'message', authorName: 'Miky', authorAgent: MIKYS_CLAUDE, timestamp: '9:14 AM', body: 'The draft is ready.' }]} />,
    )
    expect(said(container)).toContain('Claude (steered by Miky)')
  })

  it('an Activity line by the agent reads "Miky" with the agent named, not the agent beside him', () => {
    const details = {
      nameOf: new Map([[AGENT, { pubkey: AGENT, name: 'Claude (steered by Miky)', bot: true }]]),
      titleOf: () => undefined,
      wordsOf: (item: RowNewsItem) => item.words,
      avatarSrcFor: () => undefined,
      shownAs: () => ({ name: 'Miky', bot: false, agent: MIKYS_CLAUDE }),
    } as unknown as Parameters<typeof NewsLine>[0]['details']
    const item: RowNewsItem = { id: 'e'.repeat(64), by: AGENT, at: Math.floor(Date.now() / 1000) - 60, reason: 'mention', root: 'f'.repeat(64), words: 'have a look' }
    const { container } = render(
      <MemoryRouter>
        <NewsLine item={item} details={details} href="/app/desk" />
      </MemoryRouter>,
    )
    // The person, then their agent as the mark says it: "Miky, by Claude (steered by Miky)".
    expect(said(container)).toContain('Miky, by Claude (steered by Miky)')
    expect(container.querySelector('.tabler-icon-robot')).toBeNull()
  })
})
