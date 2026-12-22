import { act, render, screen } from '@testing-library/react'
import type { ForeignObject } from '@estiva-app/interop'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/*
  A file opened while the relay restarts (PEE-99): the browser gets no answer for about 19 seconds. The page keeps its
  loading shape and says it waits, then draws, and the words go.
*/
const seam = vi.hoisted(() => ({ resolveObject: vi.fn<(naddr: string) => Promise<ForeignObject | null>>() }))
vi.mock('@/api/foreign', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/foreign')>()),
  useForeignObjects: () => seam,
}))

import { PeekDataProvider } from '@/api'
import { useForeignConversation } from '@/api/useForeignConversation'
import { ForeignConversationView } from '@/components/views/ForeignConversationView'
import { DebugProvider } from '@/lib/debug'
import { LastSelectionProvider } from '@/lib/lastSelection'
import { useStillLoading } from '@/lib/stillLoading'
import { PeekFrame } from './PeekFrame'

const ISSUE = `30851:${'b'.repeat(64)}:d68a8c78-5ec7-4652-b236-89ab57ac5b1e`

function File() {
  const { state } = useForeignConversation(ISSUE)
  useStillLoading(state === 'loading')
  return <ForeignConversationView state={state} />
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(seam, { resolveObjectFromDevice: async () => undefined })
})
afterEach(() => vi.useRealTimers())

it('a file opened while the relay restarts says to wait, then draws, and never that it could not be read', async () => {
  const back = Date.now() + 19_000
  seam.resolveObject.mockImplementation(async () => {
    if (Date.now() < back) throw new TypeError('Failed to fetch')
    return { ref: ISSUE, address: ISSUE, kind: 30851, slots: {}, meta: [], comments: [], actions: [] } as unknown as ForeignObject
  })
  render(
    <MemoryRouter initialEntries={['/people']}>
      <DebugProvider>
        <PeekDataProvider>
          <LastSelectionProvider>
            <PeekFrame leftPanel={null} rightPanel={<File />} />
          </LastSelectionProvider>
        </PeekDataProvider>
      </DebugProvider>
    </MemoryRouter>,
  )
  await act(async () => vi.advanceTimersByTimeAsync(10_000))
  expect(screen.queryByText('This conversation could not be read.')).toBeNull()
  expect(screen.getByText('Wait a moment…')).toBeTruthy()

  await act(async () => vi.advanceTimersByTimeAsync(18_000))
  expect(screen.getByText('Nothing said about this yet.')).toBeTruthy()
  expect(screen.queryByText('Wait a moment…')).toBeNull()
})
