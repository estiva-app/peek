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
import { useStillLoading } from '@/lib/stillLoading'
import { recordReadAnswered, resetFreshnessForTests } from '@/nostr/freshness'
import { PeekFrame } from './PeekFrame'

/** A page still drawing its loading shape. */
function Loading() {
  useStillLoading()
  return <p>loading shape</p>
}

const frame = (page = <p>the page</p>) =>
  render(
    <MemoryRouter initialEntries={['/people']}>
      <DebugProvider>
        <PeekDataProvider>
          <LastSelectionProvider>
            <PeekFrame leftPanel={null} rightPanel={page} />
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
  it('says to wait while the page still loads, also long after the server first answered', () => {
    signer.silent = true
    recordReadAnswered(true)
    frame(<Loading />)
    expect(screen.getByText('Wait a moment…')).toBeTruthy()
  })

  it('says nothing over a drawn page, also one drawn from this device with nothing answered yet', () => {
    signer.silent = true
    frame()
    expect(screen.getByText('the page')).toBeTruthy()
    expect(screen.queryByText('Wait a moment…')).toBeNull()
  })

  it('says nothing over a loading page while the signer answers', () => {
    frame(<Loading />)
    expect(screen.queryByText('Wait a moment…')).toBeNull()
  })
})
