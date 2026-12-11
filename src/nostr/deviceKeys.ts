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
    onLocked: setLocked,
  })
  return made
}

type LegacySign = (unsigned: UnsignedEvent, token: string, expectedPubkey?: string) => Promise<SignedEvent>

let legacySign: LegacySign = () => Promise.reject(new Error('Peek has not told the device signer how to ask Estiva ID'))

/** `bridge.ts` says how Peek asks Estiva ID to sign (its token renewal included); the device signer falls back to it. */
export function bindLegacySign(sign: LegacySign): void {
  legacySign = sign
}

/** The key opened, or a request was answered: nothing waits on the Continue card any more. */
const opened = <T>(answer: Promise<T>): Promise<T> => answer.finally(() => setLocked(null))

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
  opened(keys().sign(unsigned, token, expectedPubkey))
export const encryptOnDevice = (plaintext: string, token: string) => opened(keys().encrypt(plaintext, token))
export const decryptOnDevice = (ciphertext: string, token: string) => opened(keys().decrypt(ciphertext, token))
