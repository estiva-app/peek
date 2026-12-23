/** First of all `main.tsx` imports, so nothing has read what the last person left when it goes (LEAFO-12). */
import { GUARD_KEY, watchSignOutNote } from '@estiva-app/identity'
import { forgetIfSignedOutSince } from './forgetKept'

forgetIfSignedOutSince()
// And while the page is open.
watchSignOutNote(() => {
  forgetIfSignedOutSince()
  try {
    sessionStorage.clear()
    // The tab starts over some seconds after the sign-out, and somebody may be signed in again: it waits for a click
    // all the same, so it must not ask Estiva ID by itself (PEEKS-32).
    sessionStorage.setItem(GUARD_KEY, String(Date.now()))
  } catch {
    // Blocked storage keeps nothing.
  }
})
