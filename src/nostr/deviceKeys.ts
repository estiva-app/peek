/**
 * Peek signs and decrypts on the person's device (PEEKS-6).
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-persons-key-lives-only-on-their-devices-and-a-lost-key-is-replaced-not-restored.md
 *
 * Estiva ID's `/signer` page runs in a hidden frame and holds the unlocked key;
 * Peek asks it in NIP-46's words and never receives the key. Where the signer
 * is not there (a preview or local address is no registered app) or this
 * person's key does not open on devices yet, `deviceFirst` asks Estiva ID's
 * `/sign` and `/nip44/*` as before, once for the whole page load.
 *
 * When no key is open on this browser the signer answers "locked" with the
 * Continue card's address. Peek keeps that address here for its sign-in screen
 * (`AuthGate`), and the held request is answered by itself once the key opens.
 */
import { useSyncExternalStore } from 'react'
import { deviceFirst, deviceSigner, frameTransport, type DeviceFirst, type DeviceSigner } from '@estiva-app/identity'
import type { SignedEvent, UnsignedEvent } from '@estiva-app/protocol'
import { waitingOn } from '@estiva-app/platform'
import { ESTIVA_ID_ORIGIN, storedToken } from '@/auth/estivaId'

/** Registered apps' addresses: the only pages the signer answers (SPEC §4.3). Everything else signs through Estiva ID. */
const SIGNER_ANSWERS_HOSTS = ['peek.estiva.app']

/** The Continue card's address while a request waits on the key; `null` when none does. */
let lockedUrl: string | null = null
const listeners = new Set<() => void>()

function setLocked(url: string | null): void {
  if (lockedUrl === url) return
  // The card is Estiva ID's own page: any other address in a frame's reply is not followed.
  if (url !== null) {
    try {
      if (new URL(url).origin !== ESTIVA_ID_ORIGIN) return
    } catch {
      return
    }
  }
  lockedUrl = url
  for (const listener of listeners) listener()
}

/** The Continue card's address while no key is open on this browser; `null` otherwise. */
export function useLockedKeyUrl(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => lockedUrl,
    () => null,
  )
}

/**
 * Safari (and every browser on iPhone) keeps an app's frame storage apart from
 * Estiva ID's own page, so the Continue card cannot open the key for Peek: the
 * tap runs inside Peek's frame (SPEC §4.3, informative).
 */
export function keyOpensInFrame(): boolean {
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/iPhone|iPad|iPod/.test(agent)) return true
  return /AppleWebKit/.test(agent) && !/Chrome|Chromium|Edg|Android|Firefox/.test(agent)
}

/** The signer page's passkey button, shown in a frame of Peek's own sign-in screen. */
export const tapFrameUrl = (): string => `${ESTIVA_ID_ORIGIN}/signer?tap=1`

let made: DeviceSigner | undefined

function signerHere(): DeviceSigner | undefined {
  if (made) return made
  if (typeof location === 'undefined' || !SIGNER_ANSWERS_HOSTS.includes(location.hostname)) return undefined
  made = deviceSigner({
    transport: frameTransport(ESTIVA_ID_ORIGIN, {
      createFrame: () => document.createElement('iframe'),
      appendFrame: (frame) => document.body.appendChild(frame as unknown as HTMLIFrameElement),
      addMessageListener: (listener) => {
        window.addEventListener('message', listener)
        return () => window.removeEventListener('message', listener)
      },
    }),
    onLocked: lockedHere,
    // Only once every request that met the lock has its answer: another request finishing says nothing about the key.
    onUnlocked: () => setLocked(null),
  })
  return made
}

/**
 * A note in Peek's own storage that the key answered here (PEEKS-6). Safari
 * keeps the key in Peek's frame storage, apart from Peek's own; a lock after
 * the key answered here, with no sign-out since, means Safari lost it, and is
 * reported once (Miky's iPhone asked again after a restart, 12 Dec).
 */
const KEY_ANSWERED = 'estiva.peek.keyAnsweredAt'

function noteAnswered(): void {
  try {
    if (!keys().viaEstivaId && !localStorage.getItem(KEY_ANSWERED))
      localStorage.setItem(KEY_ANSWERED, String(Date.now()))
  } catch {
    // No storage: nothing to compare with later.
  }
}

/** Signed out: the key is expected to be gone, so a later lock is no loss. */
export function forgetKeyAnswered(): void {
  try {
    localStorage.removeItem(KEY_ANSWERED)
  } catch {
    // No storage.
  }
}

let lossReported = false

function lockedHere(url: string): void {
  try {
    const at = Number(localStorage.getItem(KEY_ANSWERED))
    // The signer says why it has no key (`lost=` on the card's address): it reports nothing itself.
    const why = new URL(url).searchParams.get('lost')
    const known = why && /^[a-z-]{1,24}$/.test(why) ? why : undefined
    if (!lossReported && (known || (at && keyOpensInFrame()))) {
      // Once per page: every held request meets the same lock.
      lossReported = true
      localStorage.removeItem(KEY_ANSWERED)
      const since = !at
        ? 'not answered here before'
        : Date.now() - at < 86_400_000
          ? 'within a day'
          : 'after a day or more'
      const lost = new Error(`device key lost (${known ?? 'gone'}), ${since}`)
      // Loaded here, not at the top: the reporter reads the page and the sign-in when it loads.
      void import('@/lib/errorReports').then(({ errorReporter }) => errorReporter.report(lost, 'error')).catch(() => {})
    }
  } catch {
    // Reporting never stands between the person and the card.
  }
  setLocked(url)
}

/**
 * On Peek's sign-in screen: load the signer once, so on Safari, where the key
 * sits in Peek's own frame storage, a sign-out of Estiva ID also wipes it
 * there (its first check hears the sign-in ended). Returns the cleanup.
 */
export function checkKeyWhileSignedOut(): () => void {
  if (typeof location === 'undefined' || !SIGNER_ANSWERS_HOSTS.includes(location.hostname)) return () => {}
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.src = `${ESTIVA_ID_ORIGIN}/signer`
  document.body.appendChild(frame)
  return () => frame.remove()
}

type LegacySign = (unsigned: UnsignedEvent, token: string, expectedPubkey?: string) => Promise<SignedEvent>

let legacySign: LegacySign = () => Promise.reject(new Error('Peek has not told the device signer how to ask Estiva ID'))

/** `bridge.ts` says how Peek asks Estiva ID to sign (its token renewal included); the device signer falls back to it. */
export function bindLegacySign(sign: LegacySign): void {
  legacySign = sign
}

/** A request answered: note that the key answered on this browser (see {@link KEY_ANSWERED}). */
const answered = <T>(answer: Promise<T>): Promise<T> =>
  answer.then((result) => {
    noteAnswered()
    return result
  })

let keysMade: DeviceFirst | undefined
/** Made on first use, so importing this reads no configuration. */
const keys = (): DeviceFirst =>
  (keysMade ??= deviceFirst({
    base: ESTIVA_ID_ORIGIN,
    signer: signerHere,
    // Whose sign-in this page holds: the signer's person is compared with it before anything is signed or decrypted.
    pubkey: () => storedToken()?.pubkey,
    signViaEstivaId: (unsigned, token, expectedPubkey) => legacySign(unsigned, token, expectedPubkey),
    // A wait on Estiva ID in the page-open timing: only the requests that go there, never the device's.
    waiting: () => waitingOn('id'),
  }))

export const signOnDevice = (unsigned: UnsignedEvent, token: string, expectedPubkey?: string) =>
  answered(keys().sign(unsigned, token, expectedPubkey))
export const encryptOnDevice = (plaintext: string, token: string) => answered(keys().encrypt(plaintext, token))
export const decryptOnDevice = (ciphertext: string, token: string) => answered(keys().decrypt(ciphertext, token))
