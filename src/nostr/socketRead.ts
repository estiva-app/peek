/**
 * Peek's relay reads over the tab's open connection (OPT-2), through the shared package's socket reader (4fdfb448):
 * how it reads, packs, spills to HTTP and catches up with NIP-77 is `@estiva-app/platform`'s `createSocketReader`.
 * What stays here is Peek's own: its share of the person's allowance, its frame shaper, its token and live client,
 * and where it records what it asked.
 */
import { createRelayBudget, createSocketReader, type BudgetChannel, type LanedSocketReader, type SocketReaderOptions, type SocketReaderPacing, type SocketReadRecord } from '@estiva-app/platform'
import { validToken } from '@/auth/estivaId'
import { recordReadAnswered } from './freshness'
import { getLiveClient } from './liveTopics'
import { recordRelayRequest, refusalOf } from './relayMeter'
import { RATE_LIMIT_DEFAULT_MS, relayBudget } from './relayBudget'
import { firstFrameWaitMs, noteQuotaRefused, otherFramesSince, quotaFullForMs, readingFirst, sendingAsRead, sendingFirst, SHAPED_WINDOW_MS } from './socketFrames'

/**
 * Metered frames this tab sends per window, of buzz's 50 per pubkey,
 * counting the live watches' (`socketFrames.ts`, ~7 per 5 s while clicking
 * around) as well as the reads. Uncounted, a read cap of 40 ran at 46–48 with
 * the watches and the relay refused 22 at its window edges in a 60 s `--hammer`.
 * The 50 are the person's, across every socket: the rest is left for Ship and
 * other tabs, whose watches are refused silently when it runs out (Miky, OPT-2,
 * 2026-10-08).
 */
export const REQS_PER_WINDOW = 40
/**
 * Reads spilled to HTTP a minute: well under HTTP's 300, which Ship and every
 * write share (OPT-2).
 */
export const HTTP_SPILL_PER_MINUTE = 120
/**
 * Slots of each window a read loaded ahead leaves for clicks (PEE-5): Peek's
 * loader from Desk takes at most `REQS_PER_WINDOW` less this, and only while
 * no click is waiting (`@estiva-app/platform`'s `createPacer`, lane `ahead`).
 */
export const AHEAD_RESERVE = 15
/**
 * Of {@link HTTP_SPILL_PER_MINUTE}, how many a read loaded ahead may take after
 * waiting for the socket (PEE-5). Desk's own reads fill the socket's
 * windows for its first ~7 s, so on the socket alone the loader's first read went
 * out ~5 s after it was asked; HTTP had room (Desk spilled 5 of 120). A quarter,
 * so a click's spill always finds the rest.
 */
export const AHEAD_HTTP_PER_MINUTE = 30

/** Peek's share of the person's allowance, paced in its frame shaper's window. */
export const PEEK_PACING: SocketReaderPacing = {
  perWindow: REQS_PER_WINDOW,
  windowMs: SHAPED_WINDOW_MS,
  aheadReserve: AHEAD_RESERVE,
  spillPerMinute: HTTP_SPILL_PER_MINUTE,
  aheadSpillPerMinute: AHEAD_HTTP_PER_MINUTE,
}

/** Peek's frame shaper (`socketFrames.ts`), which every Peek load on the device shares. */
export const PEEK_FRAMES: NonNullable<SocketReaderOptions['frames']> = {
  asRead: sendingAsRead,
  first: sendingFirst,
  firstWaitMs: firstFrameWaitMs,
  readingFirst,
}

/** Each REQ and NEG-OPEN, in Peek's relay meter (`window.__relayReads`). */
export const meterRequest: NonNullable<SocketReaderOptions['onRequest']> = (verb, filters, refused) =>
  recordRelayRequest(verb, filters, refused === null ? null : refusalOf(0, refused))

/** The reader `main.tsx` installed, for `window.__socketReads` to say what is waiting. */
let appReader: LanedSocketReader | null = null

function otherTabs(): BudgetChannel | undefined {
  if (typeof window === 'undefined' || typeof window.BroadcastChannel !== 'function') return undefined
  return new window.BroadcastChannel('peek-socket-budget')
}

/**
 * The socket's own pause, apart from `relayBudget`'s: the two are different
 * meters on the relay, and a refusal on one says nothing about the other — HTTP
 * is exactly where a read goes while the socket's is spent.
 */
export const socketBudget = createRelayBudget({ defaultBackoffMs: RATE_LIMIT_DEFAULT_MS, channel: otherTabs() })

/** The shared reader with Peek's share of the allowance, its frame shaper, and its meters. */
export function createPeekSocketReader(
  options: Omit<SocketReaderOptions, 'pacing' | 'frames' | 'onRequest' | 'onAnswered' | 'onRead'>,
): LanedSocketReader {
  return createSocketReader({
    pacing: PEEK_PACING,
    frames: PEEK_FRAMES,
    onRequest: meterRequest,
    onAnswered: recordReadAnswered,
    onRead: recordSocketRead,
    ...options,
  })
}

/** Called once at boot (`main.tsx`). */
export function createAppSocketReader(log?: SocketReaderOptions['log']): LanedSocketReader {
  return (appReader = createPeekSocketReader({
    getClient: getLiveClient,
    currentPubkey: () => validToken()?.pubkey ?? null,
    budget: socketBudget,
    httpBudget: relayBudget,
    otherFrames: otherFramesSince,
    relayFull: (retryMs) => noteQuotaRefused(retryMs),
    relayFullForMs: () => quotaFullForMs(),
    log,
  }))
}

const reads: SocketReadRecord[] = []

export function recordSocketRead(record: SocketReadRecord): void {
  reads.push(record)
  if (reads.length > 2_000) reads.splice(0, reads.length - 2_000)
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
}

/** `window.__socketReads(minutes?)`: the reads of the last minute(s), by route, with where they waited. */
export function socketReads(minutes = 1, at: number = Date.now()) {
  const recent = reads.filter((r) => r.at > at - minutes * 60_000)
  const byVia: Record<string, number> = {}
  for (const r of recent) byVia[r.via] = (byVia[r.via] ?? 0) + 1
  const waits = (pick: (r: SocketReadRecord) => number, of = recent) => ({
    p50: percentile(of.map(pick), 0.5),
    p90: percentile(of.map(pick), 0.9),
    max: percentile(of.map(pick), 1),
  })
  const overSocket = recent.filter((r) => r.via === 'socket')
  return {
    reads: recent.length,
    reqs: overSocket.reduce((sum, r) => sum + r.reqs, 0),
    byVia,
    liveWaitMs: waits((r) => r.liveWaitMs),
    pacerWaitMs: waits((r) => r.pacerWaitMs),
    answerMs: waits((r) => r.answerMs, overSocket),
    recent: recent.slice(-40),
    /** What waits now, in the pacer and for a slot on the wire, by lane (PEE-5). */
    now: appReader?.waiting(),
  }
}

export function installSocketReadsDiagnostic(): void {
  if (typeof window === 'undefined') return
  ;(window as unknown as Record<string, unknown>).__socketReads = (minutes?: number) =>
    socketReads(typeof minutes === 'number' && minutes > 0 ? minutes : 1)
}
