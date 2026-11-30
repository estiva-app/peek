/*
  When each question last had a whole answer from the relay, kept on the device (THE-22), so the first time a page
  load asks it again it can ask only what is newer, and compare in full afterwards.
  why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-reopen-asks-what-is-new-first-and-compares-in-full-after.md
*/

const STORE_KEY = 'peek.caughtUpAt'
/** Questions remembered: about a dozen reopens of Miky's Desk. The least recently answered is forgotten first. */
export const CAUGHT_UP_MOST = 3_000

/** When the question last had a whole answer, and the `since` it was asked with (0 for none), both in seconds. */
type Times = Record<string, [at: number, since: number]>

let memory: Times | null = null
/** Questions answered in this page load: asked again, they catch up in full, as before THE-22. */
const thisLoad = new Set<string>()
/*
  A time is written to the device only once the copy holding that answer is saved: a tab closed between the answer and
  the copy's save (about 1–3 s) would otherwise reopen asking only what is newer than events the copy never kept.
  Each time waits by the order it was noted in; the copy says up to which one it has saved.
*/
const waiting: { seq: number; key: string; time: [number, number] }[] = []
let noted = 0
/** A copy with nothing to save writes no save: past this, a time noted while nothing waited to be kept is written. */
export const CAUGHT_UP_WRITE_AFTER_MS = 10_000
let fallback: ReturnType<typeof setTimeout> | undefined
/** Whether nothing waits to be taken into the copy now; the device copy says, once it loads. */
let copyIdle = () => true
export function copyIdleIs(check: () => boolean): void {
  copyIdle = check
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function load(): Times {
  if (memory) return memory
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(STORE_KEY) ?? '{}')
    memory = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Times) : {}
  } catch {
    memory = {}
  }
  return memory
}

/** One spelling per question: keys and string lists sorted, so `#h: [a, b]` and `#h: [b, a]` are the same question. */
function stable(value: unknown): string {
  if (Array.isArray(value)) {
    const items = value.map(stable)
    return `[${(value.every((item) => typeof item === 'string') ? items.sort() : items).join(',')}]`
  }
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(',')}}`
  return JSON.stringify(value)
}

/*
  A question is known by everything but its `since`: a window of the last days moves on every load (`since` = now
  less a span), and would never be found again. A later window is covered by an earlier one's answer, so the time
  counts only for a `since` no earlier than the one it was asked with.
*/
const keyOf = (relayUrl: string, pubkey: string, { since: _since, ...filter }: Record<string, unknown>) => `${relayUrl} ${pubkey} ${stable(filter)}`
const sinceOf = (filter: Record<string, unknown>) => (typeof filter.since === 'number' ? filter.since : 0)

/** When this question last had a whole answer, in seconds; none when this page load already asked it, or never was. */
export function lastCaughtUp(relayUrl: string, pubkey: string, filter: Record<string, unknown>): number | undefined {
  const key = keyOf(relayUrl, pubkey, filter)
  const known = thisLoad.has(key) ? undefined : load()[key]
  return Array.isArray(known) && sinceOf(filter) >= known[1] ? known[0] : undefined
}

/**
 * These questions had a whole answer as of `at` (seconds, when they were asked). The time is kept once the copy is
 * saved with that answer in it ({@link caughtUpSaved}); `idle` says whether nothing waits to be kept into the copy now.
 */
export function noteCaughtUp(relayUrl: string, pubkey: string, filters: Record<string, unknown>[], at: number, idle = copyIdle): void {
  if (signedOut || !filters.length) return
  noted += 1
  for (const filter of filters) {
    const key = keyOf(relayUrl, pubkey, filter)
    thisLoad.add(key)
    // The latest answer's window: a later window is covered by it, an earlier (wider) one compares in full.
    waiting.push({ seq: noted, key, time: [at, sinceOf(filter)] })
  }
  if (fallback !== undefined) clearTimeout(fallback)
  fallback = setTimeout(() => {
    fallback = undefined
    if (idle()) caughtUpSaved(noted)
  }, CAUGHT_UP_WRITE_AFTER_MS)
}

/** The order of the last time noted: a copy save that starts now holds every answer noted up to it, once kept. */
export const caughtUpNoted = () => noted

/** The copy was saved holding every answer noted up to `upTo`: their times are kept on the device. */
export function caughtUpSaved(upTo: number): void {
  if (signedOut || !waiting.length || waiting[0].seq > upTo) return
  const times = load()
  while (waiting.length && waiting[0].seq <= upTo) {
    const { key, time } = waiting.shift()!
    times[key] = time
  }
  const keys = Object.keys(times)
  if (keys.length > CAUGHT_UP_MOST)
    for (const key of keys.sort((a, b) => times[a][0] - times[b][0]).slice(0, keys.length - CAUGHT_UP_MOST)) delete times[key]
  try {
    storage()?.setItem(STORE_KEY, JSON.stringify(times))
  } catch {
    // Full or refused: the next reopen compares in full, as before.
  }
}

/** After a sign-out nothing is noted: a read still on its way, or the comparison after, would write it back. */
let signedOut = false

/** Sign-out, or another person's copy: the questions asked say which teams and people this person follows. */
export function clearCaughtUp({ signOut = false } = {}): void {
  if (signOut) signedOut = true
  if (fallback !== undefined) clearTimeout(fallback)
  fallback = undefined
  memory = {}
  waiting.length = 0
  thisLoad.clear()
  try {
    storage()?.removeItem(STORE_KEY)
  } catch {
    // Nothing kept without storage.
  }
}

/** For tests: a reload forgets this page load and keeps what the device holds; `device` forgets that too. */
export function resetCaughtUpForTest({ device = false } = {}): void {
  if (device) clearCaughtUp()
  signedOut = false
  if (fallback !== undefined) clearTimeout(fallback)
  fallback = undefined
  waiting.length = 0
  thisLoad.clear()
}
