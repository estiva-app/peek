/**
 * Peek signs and decrypts on the person's device (PEEKS-6), through the
 * part every app shares, `@estiva-app/identity`'s `deviceKeys` (PEEKS-7).
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-persons-key-lives-only-on-their-devices-and-a-lost-key-is-replaced-not-restored.md
 *
 * Estiva ID's `/signer` page runs in a hidden frame and holds the unlocked key;
 * Peek asks it in NIP-46's words and never receives the key. Where the signer
 * is not there (a preview or local address is no registered app) or this
 * person's key does not open on devices yet, Peek asks Estiva ID's `/sign` and
 * `/nip44/*` as before, once for the whole page load.
 *
 * What stays here is Peek's: its address, its storage, where a lost key is
 * reported, and the hook its sign-in screen (`AuthGate`) reads.
 */
import { useSyncExternalStore } from 'react'
import { deviceKeys, frameTransport, type ComeBack, type DeviceKeys, type FrameHost } from '@estiva-app/identity'
import type { SignedEvent, UnsignedEvent } from '@estiva-app/protocol'
import { waitingOn } from '@estiva-app/platform'
import { ESTIVA_ID_ORIGIN, storedToken } from '@/auth/estivaId'
import { endSignInSignedOutOfEstivaId } from '@/auth/heldSession'

/** Registered apps' addresses: the only pages the signer answers (SPEC §4.3). Everything else signs through Estiva ID. */
const SIGNER_ANSWERS_HOSTS = ['peek.estiva.app']

const frames: FrameHost = {
  createFrame: () => document.createElement('iframe'),
  appendFrame: (frame) => document.body.appendChild(frame as unknown as HTMLIFrameElement),
  addMessageListener: (listener) => {
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  },
}

type LegacySign = (unsigned: UnsignedEvent, token: string, expectedPubkey?: string) => Promise<SignedEvent>

let legacySign: LegacySign = () => Promise.reject(new Error('Peek has not told the device signer how to ask Estiva ID'))

/** `bridge.ts` says how Peek asks Estiva ID to sign (its token renewal included); the device signer falls back to it. */
export function bindLegacySign(sign: LegacySign): void {
  legacySign = sign
}

const storage = () => {
  try {
    return localStorage
  } catch {
    return undefined
  }
}

/** Loaded here, not at the top: the reporter reads the page and the sign-in when it loads. */
const report = (error: Error): void =>
  void import('@/lib/errorReports').then(({ errorReporter }) => errorReporter.report(error, 'error')).catch(() => {})

let made: DeviceKeys | undefined
/** Made on first use, so importing this reads no configuration. */
const keys = (): DeviceKeys =>
  (made ??= deviceKeys({
    base: ESTIVA_ID_ORIGIN,
    app: 'peek',
    signerAnswersHere: () => typeof location !== 'undefined' && SIGNER_ANSWERS_HOSTS.includes(location.hostname),
    frames,
    transport: () => frameTransport(ESTIVA_ID_ORIGIN, frames),
    userAgent: () => (typeof navigator === 'undefined' ? '' : navigator.userAgent),
    ...(storage() ? { storage: storage() } : {}),
    // Whose sign-in this page holds: the signer's person is compared with it before anything is signed or decrypted.
    pubkey: () => storedToken()?.pubkey,
    signViaEstivaId: (unsigned, token, expectedPubkey) => legacySign(unsigned, token, expectedPubkey),
    // A wait on Estiva ID in the page-open timing: only the requests that go there, never the device's.
    waiting: () => waitingOn('id'),
    // Signed out of Estiva ID on this browser (or another person's key): Peek's own sign-in ends now and the passkey
    // prompt shows, never a renewal first (77d13eb4: Edge dropped Estiva ID's cookie overnight, and Peek renewed about
    // 20 times a minute while every read failed).
    onSignedOut: () => endSignInSignedOutOfEstivaId(),
    onLost: report,
    // The signer did not answer, or this page signs through Estiva ID: never unseen (PEEKS-26).
    onSignerReport: report,
  }))

/** Whether a read waits on a signer that has not answered yet, which is being asked again (PEEKS-26). */
export function useSignerSilent(): boolean {
  return useSyncExternalStore(
    (listener) => keys().subscribe(listener),
    () => keys().signerSilent(),
    () => false,
  )
}

/** The Continue card's address while no key is open on this browser; `null` otherwise. */
export function useLockedKeyUrl(): string | null {
  return useSyncExternalStore(
    (listener) => keys().subscribe(listener),
    () => keys().lockedUrl(),
    () => null,
  )
}

/** Safari (and every browser on iPhone): the passkey tap runs inside Peek's frame. */
export const keyOpensInFrame = (): boolean => keys().keyOpensInFrame()

/** The signer page's passkey button, shown in a frame of Peek's own sign-in screen. */
export const tapFrameUrl = (): string => keys().tapFrameUrl()

/** Signed out from Peek: the key is expected to be gone, so a later lock is no loss. Only on that click. */
export const forgetKeyAnswered = (): void => keys().forgetKeyAnswered()

/**
 * On Peek's sign-in screen: with `back`, Peek goes back by itself once its person signs in again in any app (PEEKS-32).
 * On Safari, a sign-out of Estiva ID also wipes the key in Peek's frame. Returns the cleanup.
 */
export const checkKeyWhileSignedOut = (back?: ComeBack): (() => void) => keys().checkWhileSignedOut(back)

export const signOnDevice = (unsigned: UnsignedEvent, token: string, expectedPubkey?: string) =>
  keys().sign(unsigned, token, expectedPubkey)
export const encryptOnDevice = (plaintext: string, token: string) => keys().encrypt(plaintext, token)
export const decryptOnDevice = (ciphertext: string, token: string) => keys().decrypt(ciphertext, token)
