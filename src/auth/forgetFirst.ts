/** First of all `main.tsx` imports, so nothing has read what the last person left when it goes (LEAFO-12). */
import { watchSignOutNote } from '@estiva-app/identity'
import { forgetIfSignedOutSince } from './forgetKept'

forgetIfSignedOutSince()
// And while the page is open.
watchSignOutNote(() => {
  forgetIfSignedOutSince()
  try {
    sessionStorage.clear()
  } catch {
    // Blocked storage keeps nothing.
  }
})
