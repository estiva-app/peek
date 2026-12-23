/**
 * The copy on the device that a reload draws Desk from (PEE-2).
 *
 * Miky, 12 Oct: a copy that survives a reload, kept until sign-out; while it is
 * older than the relay it shows as it is, and corrections land in place. The
 * copy is `@estiva-app/platform`'s event snapshot — signed events and the
 * plaintexts of the person's own blobs, never a folded view — held in
 * IndexedDB per relay and person. The code around it is that package's too
 * (`createDeviceCopy`, 7b1eb4c8), which Ship and Leaf use; what stays here is
 * Peek's own: its database and owner key, what else goes with the copy, and
 * the marks its speed kit reads.
 *
 * ## How a store uses it
 *
 * Every answer the relay gives `queryRelay` is kept here, whoever asked. A
 * store that should draw before the relay answers asks {@link readFromCopy}
 * with the same filters it sends the relay, folds that answer as it would the
 * relay's, and sends the relay its read as before: the relay's answer replaces
 * the copy's, and a store that already has the relay's answer ignores a late
 * copy. The copy never stands in for the relay's answer where the difference
 * matters — a blob drawn from it is `cached`, and nothing publishes over it.
 * The one value taken from it as settled is the relay's own signing key, read
 * off a team record only the relay can sign (`relaySigningKeyAsViewer`).
 *
 * A direct message is kept as the relay sends it, in plain text like a topic
 * message (Miky, 13 Oct). Signing out removes every copy.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/peek-keeps-a-plain-copy-on-the-device-until-sign-out.md
 */
import {
  createDeviceCopy,
  DEVICE_COPY_SIGNED_OUT,
  indexedDbSnapshotStorage,
  memorySnapshotStorage,
  type EventSnapshot,
  type IdbFactoryLike,
  type SnapshotStorage,
} from '@estiva-app/platform'
import { caughtUpAt, timesCopy } from './reopen'
import type { SignedEvent } from '@estiva-app/protocol'
import { clearPagePictures } from '@/lib/pagePicture'
import { clearRailMemory } from '@/lib/railMemory'
import { cardShapes } from '@/lib/cardShapes'
import { clearUnavailableCards } from '@/lib/unavailableCards'
import { clearRecents } from '@/lib/recents'
import { clearTopicOrder } from '@/lib/topicOrder'
import { clearOwnAgents } from './agentOwners'

/**
 * Bump when what Peek folds from the copy changes meaning: a copy written
 * under another version is dropped unread and the next load reads the relay.
 */
export const DEVICE_COPY_VERSION = 1

const DATABASE = 'peek-device-copy'

/** Whose copy this device last held: somebody else signing in wipes it first. */
export const OWNER_KEY = 'peek-device-copy-owner'

/** Kept as the owner while a sign-out's clear may not have finished: the next copy opened wipes first. */
export const SIGNED_OUT = DEVICE_COPY_SIGNED_OUT

/** For the speed kit's reopen leg: how long the copy took to read, against when the Desk drew from it (THE-6). */
const MARKS = { open: 'peek-copy-read', loaded: 'peek-copy-ready', 'early-read': 'peek-copy-early-read' } as const

/** The first of each only: a later copy opened on this page is not the open the kit times. */
function markCopy(name: string): void {
  if (typeof performance !== 'undefined' && typeof performance.mark === 'function' && !performance.getEntriesByName(name).length) performance.mark(name)
}

const copy = createDeviceCopy({
  storage: (): SnapshotStorage =>
    typeof indexedDB === 'undefined' ? memorySnapshotStorage() : indexedDbSnapshotStorage(indexedDB as unknown as IdbFactoryLike, DATABASE),
  ownerStorage: () => (typeof localStorage === 'undefined' ? null : localStorage),
  ownerKey: OWNER_KEY,
  version: DEVICE_COPY_VERSION,
  // When each question last had a whole answer names the teams and people it asked about: wiped with the copy (THE-22).
  caughtUpAt,
  /** What else on this device names the person, removed when they sign out and before somebody else's copy is read. */
  forget: ({ signOut }) => {
    clearPagePictures()
    // Where the rail's items came back to was the last person's (Katerina, 17 November).
    clearRailMemory()
    clearUnavailableCards()
    cardShapes.clear()
    // The launcher's Recent holds titles, summaries and projects of files opened (SUM-7).
    clearRecents()
    // The Topics column's last order says which topics you are in and when each was last active (TOPI-10).
    clearTopicOrder({ signOut })
    // The person's own agents name who used Peek here (THEJ-2).
    clearOwnAgents({ signOut })
    // When each file last changed names the files and teams this person reads (THE-21).
    timesCopy.clear({ signOut })
  },
  mark: (step) => markCopy(MARKS[step]),
})

/**
 * Whether this page found a copy a visit before it left (10912967). While the first open fills an empty copy, a first
 * read caught up from it meets a copy other reads are filling halfway: the reopen after it then fetched ~750 events
 * back (2.4 MB against 1.9 as Miky, 28 Nov). Read once {@link copyToCatchUp} has answered.
 */
export const copyKeptBeforeOpen = (): boolean => copy.wasKept()

/**
 * For the page-open timing's kind of open: whether the copy held anything when this page load read it, and
 * `undefined` when that is not known (not read yet, no copy open, or a sign-out under way), so an open is never
 * called one with nothing kept on a guess.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-page-open-timing-also-carries-where-its-wait-went-and-a-move-inside-the-app-sends-it-too.md
 */
export const copyKeptAtOpen = (): boolean | undefined => copy.keptAtOpen()

/**
 * Start reading the stored copy now, beside the first render rather than
 * after it: the page's first reads then find it already in memory.
 */
export function warmDeviceCopy(relayUrl: string | null | undefined, pubkey: string | undefined): void {
  if (relayUrl && pubkey) copy.open(relayUrl, pubkey)
  /*
    Opened signed out after a sign-out: the copy is wiped again. A sign-out in a tab still on a build before platform
    0.19 clears only the copy's old database, not the one 0.19 moved it to (@estiva-app/platform 0.19.0 CHANGELOG,
    "each app wipes its copy when it next opens with that person signed out"); and a sign-out's own clear may not
    have finished before its page left.
  */
  else if (!pubkey) copy.wipeIfSignedOut()
}

/**
 * What the copy holds for these filters, or `null` when it has never seen the
 * relay answer them — a read that has to wait for the relay, as before.
 */
export async function readFromCopy(
  relayUrl: string,
  filters: Record<string, unknown>[],
  pubkey: string | undefined,
): Promise<SignedEvent[] | null> {
  if (!pubkey) return null
  copy.open(relayUrl, pubkey)
  return copy.read(filters)
}

/**
 * The copy, read and ready, for a read to catch up from (THE-6); `null` while signing out, for a copy still loading
 * after the package's wait, and, unless `firstOpen`, on the open that first fills it.
 */
export async function copyToCatchUp(relayUrl: string, pubkey: string, options?: { firstOpen?: boolean }): Promise<EventSnapshot | null> {
  copy.open(relayUrl, pubkey)
  return copy.toCatchUp(relayUrl, pubkey, options)
}

/**
 * Keep the relay's answer: what it sent, and what it no longer has.
 * `askedAt` is when it was asked (`askClock`): an older answer never undoes a newer one.
 */
export function keepRelayAnswer(
  relayUrl: string,
  filters: Record<string, unknown>[],
  pubkey: string | undefined,
  events: SignedEvent[],
  askedAt?: number,
): void {
  if (!pubkey) return
  copy.open(relayUrl, pubkey)
  copy.keep(filters, events, askedAt)
}

/** Whether this is still the copy open: what was read for a person who has left is not kept in the next one's. */
export const copyIsOpen = (snapshot: EventSnapshot): boolean => copy.isOpen(snapshot)

/** Keep what a catch-up asked plainly, in the copy it is catching up: the package asks {@link copyIsOpen} first. */
export const keepCaughtUp = (filters: Record<string, unknown>[], events: SignedEvent[], askedAt?: number): void =>
  copy.keep(filters, events, askedAt)

/**
 * The person's own plaintext for a ciphertext this tab's copy holds. A
 * ciphertext always decrypts to the same text, so this is never stale, and an
 * unchanged blob costs no `/nip44/decrypt` on any load after the first.
 */
export const plaintextFromCopy = (ciphertext: string): string | undefined => copy.plaintextOf(ciphertext)

export const keepPlaintext = (ciphertext: string, plaintext: string): void => copy.keepPlaintext(ciphertext, plaintext)

/** Sign-out: every copy on this device goes. Never throws, and waits at most `ms`. */
export const clearDeviceCopy = (ms?: number): Promise<void> => copy.clear(ms)

/**
 * Another tab signed out (PEE-3: one session for every tab). This tab stops
 * keeping anything and clears again: a save it had in flight could otherwise
 * land after the signing-out tab's clear and refill the copy.
 */
export const followSignOutElsewhere = (event: Pick<StorageEvent, 'key' | 'newValue'>): void => copy.followWipeElsewhere(event)
if (typeof window !== 'undefined') window.addEventListener('storage', followSignOutElsewhere)

/** Tests: forget the open copy and use this storage. */
export const resetDeviceCopyForTest = (next?: SnapshotStorage): void => copy.resetForTest(next)
