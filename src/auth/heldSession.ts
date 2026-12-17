/**
 * The session this device holds, and when the relay can be read with it again
 * (AUT-3).
 *
 * Peek opened while Estiva ID cannot be reached (a laptop waking before its
 * wifi) enters on the token the device holds, expired, and renews it once the
 * network answers (Miky, 17 Oct, on the issue). `validToken()` is null for all
 * of that time, so anything that reads through it skips the device copy too and
 * Desk comes up empty.
 *
 * **What reads the held token:** the device copy and every "me" filter, which
 * need only whose session this is; and the seams that read the copy beside the
 * relay. A relay read with an expired token fails at Estiva ID's `/sign`
 * (`SignerTokenExpired`), before anything reaches the relay, and each seam
 * already treats that as "could not find out", never as an empty answer.
 *
 * **What stays on `validToken()`:** a read that only the relay can answer and
 * whose miss is cheap to wait out (the socket's credential, media, uploads, a
 * link's card value), so an expired token does not spend a `/sign` per try.
 *
 * A read that runs once per mount is re-run by {@link useSessionResumed}, which
 * moves only when a renewal ends a stretch on an expired token, not on every
 * routine renewal.
 */
import { useSyncExternalStore } from 'react'
import { clearSession, stashShellReason, storedToken, type StoredToken } from './estivaId'

/** The session this device holds, expired or not; null only when signed out or ended. */
export function heldToken(): StoredToken | null {
  const token = storedToken()
  enteredAs ??= token?.pubkey
  return token
}

/**
 * Whose sign-in this page runs as: the first person it read a token for. Not only at load: a sign-in ends at
 * `/auth/callback`, which writes the token and moves on inside the page.
 */
let enteredAs: string | undefined = storedToken()?.pubkey

let resumed = 0
const listeners = new Set<() => void>()

/** A renewal landed after the page ran on an expired token: the relay can be read again. */
export function noteSessionResumed(): void {
  resumed += 1
  for (const listener of listeners) listener()
}

const endedListeners = new Set<() => void>()

/**
 * A renewal asked outside the schedule — a read that found its token had run out (PEE-90) — was refused: the sign-in
 * is over, and the page shows the passkey prompt as when the schedule's own renewal is refused.
 */
export function noteSessionEnded(): void {
  for (const listener of endedListeners) listener()
}

/**
 * The signer on the device says this browser is signed out of Estiva ID, or holds another person's key (77d13eb4).
 * SPEC §4.3: Peek's own sign-in is over. A new token cannot help, so the held one goes: the shell would otherwise trust
 * it, renew, enter, and meet the same answer again. The shell then asks for the passkey on this page ("session ended"),
 * and Peek's other tabs follow the cleared token. Typed text is kept by the drafts store, which outlives the page.
 * Several requests refused at once end it once. A token for somebody else (signed in in another tab meanwhile) is
 * theirs, and stays: this page only ends its own sign-in, and the storage listener reloads it into theirs.
 */
export function endSignInSignedOutOfEstivaId(): void {
  const held = storedToken()
  // A page that asked the signer was signed in: with nothing read yet, the held token is the one it asked with.
  enteredAs ??= held?.pubkey
  if (held !== null && held.pubkey === enteredAs) {
    clearSession()
    stashShellReason('session_expired')
  }
  noteSessionEnded()
}

/** Calls back when {@link noteSessionEnded} says the sign-in is over. */
export function onSessionEnded(listener: () => void): () => void {
  endedListeners.add(listener)
  return () => endedListeners.delete(listener)
}

/** Moves each time the relay becomes readable after a stretch on an expired token; a dependency for reads that run once per mount. */
export function useSessionResumed(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => resumed,
    () => resumed,
  )
}
