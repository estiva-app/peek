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

/** These questions had a whole answer as of `at` (seconds, when they were asked). */
export function noteCaughtUp(relayUrl: string, pubkey: string, filters: Record<string, unknown>[], at: number): void {
  const times = load()
  for (const filter of filters) {
    const key = keyOf(relayUrl, pubkey, filter)
    thisLoad.add(key)
    const known = times[key]
    // A narrower window answered does not cover the wider one asked before it.
    times[key] = Array.isArray(known) && known[1] < sinceOf(filter) ? known : [at, sinceOf(filter)]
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

/** For tests: a reload forgets this page load and keeps what the device holds; `device` forgets that too. */
export function resetCaughtUpForTest({ device = false } = {}): void {
  if (device) {
    memory = {}
    storage()?.removeItem(STORE_KEY)
  }
  thisLoad.clear()
}
