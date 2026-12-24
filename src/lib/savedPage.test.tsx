/**
 * What Peek decides about a page as it was last seen: which pages, at which addresses, whose, and when it goes. How one
 * is kept, shown and gives way to the live page is the shared package's, and tested there (LEAFO-5).
 */
import { memorySnapshotStorage } from '@estiva-app/platform'
import { savedScreenScript } from '@estiva-app/platform/saved-screen'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OWNER_KEY, clearDeviceCopy, resetDeviceCopyForTest } from '@/nostr/deviceCopy'
import { savedPage, useNotSavedWhile, useSavedPage } from './savedPage'
import { SAVED_PAGE } from './savedPageNames'

const ME = 'a'.repeat(64)

/** A page showing `words`: `plain` when it is loaded with nothing open, as Desk and Topics say. */
function Page({ words, plain, failed }: { words: string; plain: boolean; failed: boolean }) {
  useSavedPage(plain)
  return (
    <main>
      {words}
      <List failed={failed} />
    </main>
  )
}

/** A list in it, which may say it could not load. */
function List({ failed }: { failed: boolean }) {
  useNotSavedWhile(failed)
  return failed ? <p>Couldn’t load all topics.</p> : null
}

/** The page at `path` stays on screen until it is kept. */
async function seen(path: string, words: string, plain = true, failed = false) {
  history.replaceState(null, '', path)
  document.head.innerHTML = '<link rel="stylesheet" href="/assets/index-abc.css">'
  document.body.innerHTML = '<div id="root"></div>'
  render(<Page words={words} plain={plain} failed={failed} />, { container: document.getElementById('root')! })
  const stop = savedPage.keep()
  await vi.advanceTimersByTimeAsync(3_500)
  stop()
  cleanup()
}

/** What a new tab at `path` shows before Peek's code has loaded. */
function opened(path: string): string | undefined {
  history.replaceState(null, '', path)
  document.body.innerHTML = '<div id="root"></div>'
  new Function(savedScreenScript(SAVED_PAGE))()
  return document.getElementById('peek-picture')?.textContent ?? undefined
}

describe('a Peek page as it was last seen', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    resetDeviceCopyForTest(memorySnapshotStorage())
    localStorage.setItem('peek.estivaId.token', JSON.stringify({ accessToken: 'at', refreshToken: 'rt', pubkey: ME, expiresAt: 0 }))
    localStorage.setItem(OWNER_KEY, `https://relay.test|${ME}`)
  })
  afterEach(() => {
    vi.useRealTimers()
    resetDeviceCopyForTest()
  })

  it('is on screen at once in a new tab, Desk at each address that opens it, and Topics at its own', async () => {
    await seen('/app/desk', 'Open work')
    await seen('/app/teams', 'Launch team')
    expect(opened('/app/desk')).toBe('Open work')
    expect(opened('/')).toBe('Open work')
    expect(opened('/app')).toBe('Open work')
    expect(opened('/app/teams')).toBe('Launch team')
  })

  it('is never one with something open beside it, still loading, or asked for with a query', async () => {
    await seen('/app/desk', 'A conversation is open', false)
    await seen('/app/teams?chat=1', 'Team chat')
    expect(opened('/app/desk')).toBeUndefined()
    expect(opened('/app/teams?chat=1')).toBeUndefined()
  })

  it('stays the last good one when a list in it could not load', async () => {
    await seen('/app/teams', 'Launch team')
    await seen('/app/teams', 'Launch team', true, true)
    expect(opened('/app/teams')).toBe('Launch team')
  })

  it('is never kept under the address of a page Peek is on its way to', async () => {
    await seen('/topic/launch', 'Open work')
    expect(opened('/topic/launch')).toBeUndefined()
  })

  it('goes with the copy at sign-out', async () => {
    await seen('/app/desk', 'Open work')
    const cleared = clearDeviceCopy()
    await vi.advanceTimersByTimeAsync(1_000)
    await cleared
    localStorage.setItem(OWNER_KEY, `https://relay.test|${ME}`)
    expect(opened('/app/desk')).toBeUndefined()
  })
})
