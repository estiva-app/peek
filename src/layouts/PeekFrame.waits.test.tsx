import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

/*
  Peek opening while the signer on the device is silent (PEEKS-26): about 20 seconds of loading shapes, with a word that
  it is waiting. A page that has drawn says nothing of a wait that ends by itself.
*/
const signer = vi.hoisted(() => ({ silent: false }))
vi.mock('@/nostr/deviceKeys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/nostr/deviceKeys')>()),
  useSignerSilent: () => signer.silent,
}))

import { PeekDataProvider } from '@/api'
import { DebugProvider } from '@/lib/debug'
import { LastSelectionProvider } from '@/lib/lastSelection'
import { recordReadAnswered, resetFreshnessForTests } from '@/nostr/freshness'
import { PeekFrame } from './PeekFrame'

const frame = () =>
  render(
    <MemoryRouter initialEntries={['/people']}>
      <DebugProvider>
        <PeekDataProvider>
          <LastSelectionProvider>
            <PeekFrame leftPanel={null} rightPanel={<p>the page</p>} />
          </LastSelectionProvider>
        </PeekDataProvider>
      </DebugProvider>
    </MemoryRouter>,
  )

afterEach(() => {
  signer.silent = false
  resetFreshnessForTests()
})

describe('Peek while the signer on the device is asked again', () => {
  it('says to wait while nothing has answered on this page yet', () => {
    signer.silent = true
    frame()
    expect(screen.getByText('Wait a moment…')).toBeTruthy()
  })

  it('says nothing over a page the server has answered', () => {
    signer.silent = true
    recordReadAnswered(true)
    frame()
    expect(screen.getByText('the page')).toBeTruthy()
    expect(screen.queryByText('Wait a moment…')).toBeNull()
  })

  it('says nothing while the signer answers', () => {
    frame()
    expect(screen.queryByText('Wait a moment…')).toBeNull()
  })
})
