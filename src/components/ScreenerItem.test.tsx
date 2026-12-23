/**
 * A Screener row opens its item when clicked, and so does its hover card
 * (Katerina, 30 October); its buttons and the Later menu keep their own
 * clicks. The menu is a portal — outside the row in the page, but React hands
 * its clicks up to the row all the same.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { savedPage } from '@/lib/savedPage'
import { ScreenerItem } from './ScreenerItem'
import { ScreenerPreviewCardView } from './ScreenerPreviewCard'

const ITEM = { id: 'sc_dm_dm-7', kind: 'dm' as const, dmId: 'dm-7', authorName: 'Cleo', preview: 'A message from Cleo' }
const CARD = <ScreenerPreviewCardView rows={[{ kind: 'message', authorName: 'Cleo', timestamp: '9:14 AM', body: 'The whole message from Cleo' }]} />

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete window.__peekPicture
})

function mount() {
  const onRead = vi.fn()
  const onOpen = vi.fn()
  const onLater = vi.fn()
  const onDismiss = vi.fn()
  render(<ScreenerItem item={ITEM} onRead={onRead} onOpen={onOpen} onLater={onLater} onDismiss={onDismiss} preview={CARD} />)
  return { onRead, onOpen, onLater, onDismiss }
}

describe('a Screener row', () => {
  it('opens its item when its words are clicked', () => {
    const { onRead } = mount()
    fireEvent.click(screen.getByText('A message from Cleo'))
    expect(onRead).toHaveBeenCalledWith(ITEM.id)
  })

  it('Open work, Dismiss and a Later choice do their own job and open nothing', async () => {
    const { onRead, onOpen, onLater, onDismiss } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Open work' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    fireEvent.click(screen.getByRole('button', { name: 'Later' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }))
    expect(onOpen).toHaveBeenCalledWith(ITEM.id)
    expect(onDismiss).toHaveBeenCalledWith(ITEM.id)
    expect(onLater).toHaveBeenCalledTimes(1)
    expect(onRead).not.toHaveBeenCalled()
  })

  it('its hover card opens the item too', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { onRead } = mount()
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).hover(screen.getByText('A message from Cleo'))
    // Past the card's 350ms wait.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    fireEvent.click(screen.getByText('The whole message from Cleo'))
    expect(onRead).toHaveBeenCalledWith(ITEM.id)
  })
})

describe('a click on a Screener row of Desk as last seen', () => {
  /** jsdom lays nothing out: the words under the click are the only thing with a size, in the saved row and the live one. */
  function onlyTheWordsHaveASize(words: string) {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const side = this.childElementCount === 0 && this.textContent === words ? 100 : 0
      return new DOMRect(0, 0, side, side)
    })
    document.elementFromPoint = () => screen.queryByText(words)
  }

  it('opens the item once the live Desk is there, and never presses its Open work', () => {
    for (const [words, opens] of [['A message from Cleo', 1], ['Open work', 0]] as const) {
      const row = <ScreenerItem item={ITEM} onRead={() => undefined} onOpen={() => undefined} preview={CARD} />
      const cover = document.createElement('div')
      cover.id = 'peek-picture'
      cover.append(render(row).container.cloneNode(true))
      cleanup()
      const { onRead, onOpen } = mount()
      onlyTheWordsHaveASize(words)
      document.body.append(cover)
      window.__peekPicture = { shownAt: 0, click: { x: 10, y: 10 } }
      savedPage.reveal()
      expect(onRead).toHaveBeenCalledTimes(opens)
      expect(onOpen).not.toHaveBeenCalled()
      cleanup()
    }
  })
})
