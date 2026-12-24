import { useEffect, type ReactNode } from 'react'
import { isRecoverable } from '@estiva-app/identity'
import { leavingToSignIn } from '@estiva-app/ui'
import { hasRelay } from '@/api'
import { comeBack } from './estivaId'
import { useEstivaIdSession } from './useEstivaIdSession'
import { AuthShell } from './shell/AuthShell'
import { markEntered, useAuthShell } from './shell/useAuthShell'
import { savedPage } from '@/lib/savedPage'
import { checkKeyWhileSignedOut, keyOpensInFrame, tapFrameUrl, useLockedKeyUrl } from '@/nostr/deviceKeys'

/**
 * Router-level auth gate.
 *
 * **Estiva ID's session decides, not Convex (REM-2).** This used to render
 * Convex's `<AuthLoading>` / `<Unauthenticated>` / `<Authenticated>`, and then
 * hold everything on "entering" until `users.adoptIdentity` had made a row — so
 * a Convex outage was a Peek outage, including for the Folder tree and a file's
 * conversation, which read nothing from Convex at all. Now the app renders as
 * soon as this tab holds an Estiva ID session.
 *
 * **Nothing is bootstrapped beside it (REM-6).** The viewer is the token's
 * pubkey and names and faces are read from the relay, so there is no Peek user
 * row to adopt and no Convex copy of `kind:0` to refresh. There are no Convex
 * screens left at all since REM-7.
 *
 * Mock mode (tests, Storybook, a checkout with no relay) has no identity server at all, so the app stays signed in as
 * CURRENT_USER_NAME — unchanged.
 *
 * **The signed-out branch is no longer a screen (PEEK-118).** It used to be a
 * "Sign in with Estiva ID" page, which is an app-specific login surface for an
 * identity system the person is usually already signed into. It is now the auth
 * shell: same canvas as the loading state, which tries to enter on its own and
 * only asks for anything when it genuinely cannot.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  if (!hasRelay) return <>{children}</>
  return <SessionGate>{children}</SessionGate>
}

function SessionGate({ children }: { children: ReactNode }) {
  const { isAuthenticated, renewing } = useEstivaIdSession()

  // From here a token expiring is an interruption, not a cold boot, and the
  // shell must ask before navigating away (PEEK-123).
  useEffect(() => {
    if (isAuthenticated) markEntered()
  }, [isAuthenticated])

  // A renewal in place is one `fetch`: whatever stands on the page meanwhile (a
  // saved Desk) stays, rather than the shell flashing over it (AUT-3).
  if (renewing) return null
  if (!isAuthenticated) return <AuthShellHost />
  return <KeyGate>{children}</KeyGate>
}

const CARD_KEY = 'estiva.peek.cardAt'

/** The tab goes to the Continue card: a message sent and not yet signed goes out once it is back (PEEKS-18). */
function toSignIn(url: string) {
  leavingToSignIn()
  window.location.assign(url)
}

/** The Continue card, told where to send the person once the key is open. */
const cardUrl = (locked: string) =>
  `${locked}${locked.includes('?') ? '&' : '?'}return=${encodeURIComponent(window.location.href)}`

/**
 * Signed in, but no key is open on this browser, so a request waits on the
 * device's signer (PEEKS-6). Chrome and Edge send the tab to Estiva ID's one
 * Continue card, which sends the person back after the tap (Miky, 11 Dec).
 * Safari keeps each app its own copy: there the tap is today's sign-in screen
 * with the passkey button inside the app's frame, see `deviceKeys.ts`.
 */

export function KeyGate({ children }: { children: ReactNode }) {
  const lockedUrl = useLockedKeyUrl()
  useEffect(() => (lockedUrl ? savedPage.reveal() : undefined), [lockedUrl])
  // Desk and Topics are kept as they are seen, for the next tab, for the person who is signed in here.
  useEffect(() => savedPage.keep(), [])
  const toCard = lockedUrl ? cardUrl(lockedUrl) : undefined
  // Chrome and Edge: one Continue card in this tab, which sends the person back here after the tap.
  useEffect(() => {
    if (!toCard || keyOpensInFrame()) return
    // Back from the card within the minute and still locked: show the sign-in screen, not another trip.
    // Where the browser keeps no site data the stamp cannot be kept either: the person taps instead.
    try {
      const last = Number(sessionStorage.getItem(CARD_KEY) ?? 0)
      if (Date.now() - last < 60_000) return
      sessionStorage.setItem(CARD_KEY, String(Date.now()))
    } catch {
      return
    }
    toSignIn(toCard)
  }, [toCard])
  // The app stays mounted under the sign-in screen, so a draft or scroll position survives a lock that opens again.
  return (
    <>
      <div style={{ display: lockedUrl ? 'none' : 'contents' }}>{children}</div>
      {lockedUrl && (
        <AuthShell
          state={{ phase: 'authenticating', reason: 'no_session' }}
          onContinue={() => toSignIn(cardUrl(lockedUrl))}
          {...(keyOpensInFrame() ? { tapFrameSrc: tapFrameUrl() } : {})}
        />
      )}
    </>
  )
}

/** Mounted only when there is no usable identity — see `useAuthShell`. */
function AuthShellHost() {
  const { state, onContinue } = useAuthShell()
  // A saved Desk a new tab showed must not stand over the sign-in screen.
  useEffect(() => savedPage.reveal(), [])
  // Peek goes back by itself once its person signs in again in any app (PEEKS-32), if a sign-in can help. Not while it is
  // on its way to Estiva ID already. On Safari, a sign-out wipes the key in Peek's frame too.
  const waitsForSignIn = 'reason' in state && isRecoverable(state.reason)
  useEffect(() => checkKeyWhileSignedOut(waitsForSignIn ? comeBack() : undefined), [waitsForSignIn])
  return <AuthShell state={state} onContinue={onContinue} />
}
