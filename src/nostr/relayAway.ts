/**
 * A page's first read waits out a relay that gives no answer, or says it is busy, for half a minute (PEE-99).
 *
 * A relay restart is 18–19 s of "Failed to fetch" at every deploy, and a file opened in it said "This conversation
 * could not be read." at once, for a page the relay answered seconds later (Sentry PEEK-S, two smoke runs on 8 Dec
 * 2026). The per-minute limit has its own wait under every read (`waitingOut`); this one is only for a read whose page
 * has nothing to draw yet. A refresh, a card and a pressed control fail as before: there the wait would show nothing.
 * Leaf waits the same way, as long and in the same words (LFB-23, leaf `src/relay/readsWaiting.ts`).
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-busy-relay-says-it-is-busy.md
 */
import { useSyncExternalStore } from 'react'
import { refusalCause } from '@estiva-app/conversation'
import { failureReasonOf } from '@estiva-app/platform'
import { RelayReadError } from './relayRead'

/** How long a page's reads wait for a relay that gives no answer: a deploy takes 18–19 s. */
export const AWAY_WAIT_OUT_MS = 30_000
/** The first wait before asking again; each round waits twice as long as the last, up to the second number. */
const AWAY_AGAIN_MS = 2_000
const AWAY_AGAIN_MAX_MS = 8_000
/** Spread over this, so the tabs that waited do not all ask in the relay's first instant. */
const AWAY_JITTER_MS = 500

/**
 * The outage being waited out: one for the tab, since opening a file asks for its address, the file and its
 * conversation one after another, and a half minute for each would keep a person offline waiting for minutes.
 */
let away: { giveUpAt: number; againAt: number; rounds: number } | null = null

let waitingReads = 0
const listeners = new Set<() => void>()
function waiting(by: 1 | -1): void {
  waitingReads += by
  for (const listener of listeners) listener()
}

/**
 * Whether the read ended with no answer, or a busy one. Not `relayFailureKind`: its `unreachable` is also everything it
 * does not know, a lapsed sign-in among them, which no wait mends.
 */
function relayIsAway(error: unknown): boolean {
  if (error instanceof RelayReadError) return error.kind === 'silent' || error.kind === 'busy'
  const reason = failureReasonOf(error)
  return reason === 'not-reached' || reason === 'relay-busy' || (error instanceof Error && refusalCause(error.message) === 'busy')
}

/** Run a page's first read; while the relay gives no answer or is busy, ask again, until {@link AWAY_WAIT_OUT_MS} is over. */
export async function waitingOutAway<T>(read: () => Promise<T>): Promise<T> {
  let waits = false
  /** When this read gives up, set by the outage it met first. */
  let giveUpAt: number | undefined
  try {
    for (;;) {
      const askedAt = Date.now()
      try {
        const answer = await read()
        away = null
        return answer
      } catch (error) {
        if (!relayIsAway(error)) {
          // It answered, if only to say no.
          if (error instanceof RelayReadError) away = null
          throw error
        }
        const now = Date.now()
        // A read asked after the last outage was given up on is a page opened, or Try again pressed: it waits afresh.
        // Its own last ask is not one: a timer fires late, so that ask goes out just past the deadline it was held to.
        if (giveUpAt === undefined && (!away || askedAt > away.giveUpAt)) away = { giveUpAt: now + AWAY_WAIT_OUT_MS, againAt: 0, rounds: 0 }
        away ??= { giveUpAt: giveUpAt ?? now + AWAY_WAIT_OUT_MS, againAt: 0, rounds: 0 }
        giveUpAt ??= away.giveUpAt
        if (now >= giveUpAt) throw error
        // The reads waiting ask again together.
        if (away.againAt <= now) {
          away.againAt = now + Math.min(AWAY_AGAIN_MS * 2 ** away.rounds, AWAY_AGAIN_MAX_MS) + Math.random() * AWAY_JITTER_MS
          away.rounds += 1
        }
        if (!waits) {
          waits = true
          waiting(1)
        }
        const wait = Math.min(away.againAt, giveUpAt) - now
        await new Promise<void>((done) => setTimeout(done, wait))
      }
    }
  } finally {
    if (waits) waiting(-1)
  }
}

/** {@link waitingOutAway} for a read that answers `unreachable` with why, rather than throwing: Open work's, the stars'. */
export const waitingOutUnreachable = <T extends { state: string; reason?: string }>(read: () => Promise<T>): Promise<T> =>
  waitingOutAway(async () => {
    const answer = await read()
    if (answer.state === 'unreachable' && answer.reason) throw new RelayReadError(answer.reason)
    return answer
  })

/** Whether a page's read is waiting for the relay, for a page still loading to say so. */
export const useRelayAway = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => waitingReads > 0,
    () => false,
  )
