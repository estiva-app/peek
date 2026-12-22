import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

/*
  A link into Peek whose read failed (PEEKS-26). A laptop that just woke could not sign the read, and the page said the
  link pointed at nothing: a good link was called a bad one.
*/
const place = vi.hoisted(() => ({ read: vi.fn<(ref: string) => Promise<unknown>>() }))
vi.mock('@/api', () => ({ useForeignObjects: () => ({ placeForReference: place.read }), useRouteWords: () => null }))
// One value, as the provider hands out: a new function on each render would have the page read the link again each time.
vi.mock('@/lib/lastSelection', () => {
  const held = { setPendingTopicMessage: () => {} }
  return { useLastSelection: () => held }
})
vi.mock('@/pages/FilePage', () => ({ FilePage: () => null }))

import { ObjectPage } from './ObjectPage'

const UNOPENABLE = 'That link does not point at anything Peek can open.'
const open = () =>
  render(
    <MemoryRouter initialEntries={[`/o/${'a'.repeat(64)}`]}>
      <Routes>
        <Route path="/o/:ref" element={<ObjectPage />} />
        <Route path="/app/dms/:id" element={<p>the conversation</p>} />
      </Routes>
    </MemoryRouter>,
  )

afterEach(() => place.read.mockReset())

describe('a link into Peek', () => {
  it('whose read failed says it could not load, never that the link is bad, and Try again opens it', async () => {
    place.read.mockRejectedValueOnce(Object.assign(new Error('Estiva ID did not answer. Try again.'), { name: 'SignerNoAnswer' }))
    place.read.mockResolvedValue({ folder: 'dm', dm: 'cath' })
    open()
    expect(await screen.findByText('Could not load. Try again in a moment.')).toBeTruthy()
    expect(screen.queryByText(UNOPENABLE)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('the conversation')).toBeTruthy()
  })

  it('refused by the server says it cannot be opened, with no Try again that could not help', async () => {
    place.read.mockRejectedValue(new Error('restricted: not a channel member'))
    open()
    expect(await screen.findByText(UNOPENABLE)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('opened while the server restarts says to wait, then opens (PEE-99)', async () => {
    vi.useFakeTimers()
    try {
      place.read.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      place.read.mockResolvedValue({ folder: 'dm', dm: 'cath' })
      open()
      await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)))
      expect(screen.getByText('Wait a moment…')).toBeTruthy()
      await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)))
      expect(screen.getByText('the conversation')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('that names nothing Peek can open still says so', async () => {
    place.read.mockResolvedValue(null)
    open()
    expect(await screen.findByText(UNOPENABLE)).toBeTruthy()
  })
})
