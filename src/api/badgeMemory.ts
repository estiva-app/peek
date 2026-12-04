/**
 * This tab's last answer for each file's conversation, by viewer (PEE-73).
 *
 * A row's dot is judged from its file's conversation. A list that asks for it
 * only after its first render — the copy on the device, then the relay — draws
 * its rows a moment before their dots: 58–141 ms going from Initiatives to a
 * team's page, measured on 4 Dec. What the tab was already answered is drawn
 * in the first render instead (`useConversationBadges`), and the places the tab
 * holds are answered from the copy while it is idle, before anybody opens
 * them (`useBadgesWarmFromCopy`). Neither reads the relay: a list still asks
 * the relay as it did, and its answer replaces the remembered one.
 *
 * Vitest keeps module state per test file: a test file that uses the memory
 * resets it itself (`resetBadgeMemoryForTest`).
 */
import type { ConversationMessage, ForeignObject } from '@estiva-app/interop'

type Remembered = { messages: ConversationMessage[]; fromRelay: boolean }

let viewer = ''
let byRef = new Map<string, Remembered>()
/** The sets being answered from the copy now, by viewer and set: several mounts share one warm. */
const warming = new Set<string>()

function rememberedFor(pubkey: string): Map<string, Remembered> {
  if (viewer !== pubkey) {
    viewer = pubkey
    byRef = new Map()
  }
  return byRef
}

/**
 * Keep an answer. One from the copy never replaces one this tab had from the relay, even where another tab has
 * since kept a newer one in the shared copy: the list's own relay read, which still goes out, replaces either.
 */
export function rememberBadges(pubkey: string | undefined, answer: Record<string, ConversationMessage[]>, fromRelay: boolean): void {
  if (!pubkey) return
  const held = rememberedFor(pubkey)
  for (const [ref, messages] of Object.entries(answer)) {
    if (!fromRelay && held.get(ref)?.fromRelay) continue
    held.set(ref, { messages, fromRelay })
  }
}

/** What the tab was last answered for each of these files; a file it was never answered for is absent. */
export function recalledBadges(pubkey: string | undefined, files: readonly ForeignObject[]): Record<string, ConversationMessage[]> {
  if (!pubkey || viewer !== pubkey) return {}
  const out: Record<string, ConversationMessage[]> = {}
  for (const file of files) {
    const held = byRef.get(file.ref)
    if (held) out[file.ref] = held.messages
  }
  return out
}

/** Whether every one of these files has an answer remembered. */
export function allRemembered(pubkey: string, files: readonly ForeignObject[]): boolean {
  const held = rememberedFor(pubkey)
  return files.every((file) => held.has(file.ref))
}

/** Claim a warm of this set; false when one is already running. {@link endWarm} when it settles. */
export function startWarm(key: string): boolean {
  if (warming.has(key)) return false
  warming.add(key)
  return true
}

export function endWarm(key: string): void {
  warming.delete(key)
}

/** Forget everything: one test's answers are not the next one's. */
export function resetBadgeMemoryForTest(): void {
  viewer = ''
  byRef = new Map()
  warming.clear()
}
