// @vitest-environment jsdom
/**
 * A sign-out anywhere makes every open tab of Peek start over (LEAFO-12), some seconds later, or up to a minute in a
 * hidden tab. Somebody may have signed in again by then: Peek waits for a click all the same (PEEKS-32).
 */
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAuthShell } from './shell/useAuthShell'

const reload = vi.fn()
const assign = vi.fn<(url: string) => void>()

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  localStorage.setItem('peek.estivaId.token', JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiresAt: Date.now() + 600_000, pubkey: 'a1'.repeat(32) }))
  vi.stubGlobal('location', Object.assign(new URL('https://peek.estiva.app/topics/plan'), { reload, assign }))
})

afterEach(() => {
  document.cookie = 'estiva_signed_out=; max-age=0'
  vi.unstubAllGlobals()
})

it('stays on its sign-in screen when the tab starts over after a sign-out, asking Estiva ID nothing', async () => {
  await import('./forgetFirst')
  document.cookie = 'estiva_signed_out=1700000000000'
  window.dispatchEvent(new Event('focus'))
  expect(reload).toHaveBeenCalledOnce()

  // The page loads again.
  const { result } = renderHook(() => useAuthShell())
  await waitFor(() => expect(result.current.state.phase).toBe('authenticating'))
  expect(assign).not.toHaveBeenCalled()
})
