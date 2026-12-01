/*
  Peek's reopen, from the shared package (4fdfb448): what it remembers of when each question last had a whole answer,
  and the catch-up from the copy that asks first what is new and compares in full after. Ship and Leaf use the same
  code with their own key and relay.
  why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-reopen-asks-what-is-new-first-and-compares-in-full-after.md
*/
import { createCaughtUpAt, createCopyCatchUp, createTimesCopy, relaySpeaksNip77 } from '@estiva-app/platform'
import { RELAY_URL } from '@/api/relayUrl'
import { relayInfo } from './relayInfo'

/** Kept on the device under the key Peek has used since THE-22, so a device's memory survives the move. */
export const caughtUpAt = createCaughtUpAt({
  storageKey: 'peek.caughtUpAt',
  storage: () => (typeof localStorage === 'undefined' ? null : localStorage),
})

/**
 * The times read kept on the device and caught up by what is new (THE-21), under the key Peek has used since then, so
 * a device's rows survive the move to the shared package (SPD-3).
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-times-answer-only-grows-so-a-copy-asks-only-what-is-new.md
 */
export const timesCopy = createTimesCopy({
  storageKey: 'peek.timesCopy',
  storage: () => (typeof localStorage === 'undefined' ? null : localStorage),
})

/** Peek's relay's NIP-11 says NIP-77; another relay, or one whose document cannot be read, is asked plainly. */
export const copyCatchUp = createCopyCatchUp({
  speaksNip77: async (relayUrl) => !!RELAY_URL && relayUrl === RELAY_URL && relaySpeaksNip77(await relayInfo()),
})
