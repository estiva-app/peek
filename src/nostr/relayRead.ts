/**
 * What a failed relay read means (PEE-10).
 *
 * Every read failure in Peek used to end in `console.warn` and a silent return.
 * Swallowing was right and still is — a relay that is down must leave the app
 * working off its Convex rows, and a toast per failed poll on a flaky
 * connection is worse than silence. What was missing is that **the person
 * cannot tell it happened**: an empty panel meaning "refused" looks exactly
 * like an empty panel meaning "nothing here", and that ambiguity is what makes
 * an app feel untrustworthy rather than merely slow.
 *
 * So failures are classified rather than flattened, and the classification is
 * here because three places need the same one: the sidebar deciding which empty
 * state to draw, the freshness indicator deciding whether this counts as an
 * outage, and the logs.
 *
 * ## `not_a_member` is an answer, not an error
 *
 * `relay_membership_required` means the viewer is not a member of that channel.
 * That is a true fact about the world, arrived at successfully. Reporting it as
 * an outage would tell somebody the app is broken because they opened something
 * they are not in — and would light the connection indicator for a healthy
 * relay that answered correctly and promptly.
 */
import { RATE_LIMIT_DEFAULT_MS, relayBudget } from './relayBudget'
import { refusalCause, WAITING_LINE } from '@estiva-app/conversation'

export type RelayFailureKind =
  /** No answer: the network, DNS, the origin. Retrying may work. */
  | 'unreachable'
  /** The relay took the read and never answered it, within `READ_ANSWER_TIMEOUT_MS` (5cd7579f). Retrying may work. */
  | 'silent'
  /** The relay answered, and said no. Retrying will not help by itself. */
  | 'refused'
  /** The relay answered, said no *for now*, and said when to ask again. */
  | 'rate_limited'
  /**
   * The server answered that it is busy (a 502 or 503, `error: relay busy`). Retried as `unreachable` is; only its
   * words differ: "Wait a moment…", never "Not connected" (37b768b1).
   * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-busy-relay-says-it-is-busy.md
   */
  | 'busy'
  /** Not an error: the viewer is not a member of this channel. */
  | 'not_a_member'

/** A relay read that did not produce data, carrying why. */
export class RelayReadError extends Error {
  readonly kind: RelayFailureKind
  readonly reason: string
  /** What the relay said to wait, in ms — see {@link retryAfterMs}. */
  readonly retryAfterMs: number | null
  /** Set once {@link waitingOut} has waited its whole three minutes for this read: nothing above it waits again. */
  waitedOut?: true

  constructor(reason: string) {
    super(`relay read failed: ${reason}`)
    this.name = 'RelayReadError'
    this.reason = reason
    this.kind = classifyRelayFailure(reason)
    this.retryAfterMs = retryAfterMs(reason)
  }
}

/**
 * Classify what the relay (or the network) said.
 *
 * Matched on the substrings Buzz actually returns rather than on exact strings:
 * `queryRelay` surfaces `parsed.error` when there is one and a slice of the raw
 * body otherwise, so the text is not a stable contract. The default is
 * `unreachable`, which is the recoverable reading — the one that keeps retrying
 * and does not tell anybody something is permanently wrong.
 */
/**
 * How long a read over HTTP waits for the relay's first answer, its headers, before it gives up (5cd7579f).
 *
 * Measured as Miky on 24 Nov, a cold open and a reopen of the Desk: the slowest read answered in 4.8 s, p95 1.4–2.4 s.
 * With the socket's 10 s before a read falls back here, a silent relay shows at most about 25 s after a reopen (Miky
 * chose that, in the kickoff). The body is not timed: a big answer that has started is an answer.
 */
export const READ_ANSWER_TIMEOUT_MS = 15_000

/** The start of the reason a read that was never answered fails with; Peek's own words, never the relay's. */
export const NO_ANSWER = 'no answer:'

export function classifyRelayFailure(reason: string): RelayFailureKind {
  const text = reason.toLowerCase()
  if (text.includes('relay_membership_required') || text.includes('membership required')) {
    return 'not_a_member'
  }
  /*
    Before `refused`, and a kind of its own (FOL-40). A quota rejection is the
    relay working: it answered, promptly, and named the second at which it will
    answer again. Flattened into `unreachable` it read as "the network is
    broken", which is both untrue and, worse, un-actionable — nothing retried,
    because nothing knew there was anything to wait for. The team's unread dot
    lost its live re-read to exactly this and went quiet until the next refresh
    tick. Buzz emits the same sentence over HTTP (`429`) and over the socket
    (`CLOSED`/`NOTICE`), and its own desktop client parses it the same way
    (`extract_retry_in_hint`, `desktop/src-tauri/src/relay.rs`).
  */
  if (text.includes('rate-limited') || text.includes('quota exceeded')) {
    return 'rate_limited'
  }
  if (text.includes('restricted') || text.includes('auth-required') || text.includes('forbidden')) {
    return 'refused'
  }
  if (text.includes(NO_ANSWER)) return 'silent'
  if (refusalCause(reason) === 'busy') return 'busy'
  return 'unreachable'
}

/** What to wait when the relay says it is limited but not for how long. */
export { RATE_LIMIT_DEFAULT_MS }

/**
 * The longest a read will sit waiting for a quota window.
 *
 * Not a cap on the relay's authority — a bound on how long a *promise* is worth
 * holding open. Past this the refresh triggers (30 s) have re-read several
 * times over, so a longer wait would resolve with an answer that arrived by
 * another route minutes ago. A hint above it means no retry at all rather than
 * a shortened one: asking again before the window the relay named has rolled
 * over is how a client spends the next window being refused.
 */
export const RATE_LIMIT_MAX_WAIT_MS = 60_000

/** How many quota windows one read will wait out before giving up. */
export const RATE_LIMIT_ATTEMPTS = 2

/**
 * What the relay asked us to wait, in ms, or `null` if it did not ask.
 *
 * Buzz says it in the sentence itself — `rate-limited: quota exceeded; retry in
 * 8s` (`api/bridge.rs`, `connection.rs`) — so **the wait is read, never
 * guessed**: the relay knows when its own window rolls over and a client
 * inventing a backoff either wastes the difference or spends the next window
 * being refused again. The one branch that carries no number is
 * `rate-limited: shared admission unavailable`, a 503 from the shared limiter,
 * and that gets {@link RATE_LIMIT_DEFAULT_MS}.
 *
 * The number is the relay's and the relay is not this app, so it is parsed
 * defensively and its use is bounded by {@link withRateLimitRetry}, not here.
 */
export function retryAfterMs(reason: string): number | null {
  if (classifyRelayFailure(reason) !== 'rate_limited') return null
  const stated = /retry in (\d+)\s*s/i.exec(reason)
  if (!stated) return RATE_LIMIT_DEFAULT_MS
  const seconds = Number.parseInt(stated[1], 10)
  // `0s` means the window has already rolled over; waiting a tick is still
  // right, because the read that would go out now is the one that was refused.
  if (!Number.isFinite(seconds) || seconds <= 0) return RATE_LIMIT_DEFAULT_MS
  return seconds * 1_000
}

/** The relay's own words, out of whatever the read threw. */
function reasonOf(error: unknown): string {
  if (error instanceof RelayReadError) return error.reason
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : ''
}

/**
 * What a thrown read means, whatever it was thrown as.
 *
 * A read that went through `viewerQuery` throws {@link RelayReadError} and has
 * already classified itself; one that failed before that — `fetch` rejecting,
 * a bug — has only a message. Callers that catch both wrote this out by hand,
 * and a caller that forgot the second half read every network failure as the
 * default.
 */
export function relayFailureKind(error: unknown): RelayFailureKind {
  return error instanceof RelayReadError ? error.kind : classifyRelayFailure(reasonOf(error))
}

/**
 * Run a relay read, waiting out a quota rejection at the time the relay named.
 *
 * **It waits for the tab's pause, not only its own** (PER-13). This used to be
 * stateless: each refused read slept for its own hint and asked again, so a
 * refresh fan-out refused in one second retried in one second, into a window
 * that another read — or another tab — had already learned was longer. Now:
 *
 * - a pause already in force is waited out *before* the first attempt, because
 *   a read sent into it is refused for certain — 33 in one second on
 *   2026-09-23 were exactly that;
 * - a refusal is recorded in {@link relayBudget}, and the retry waits for
 *   whichever is later, its own hint or the pause everybody has learned.
 *
 * Every other failure is rethrown untouched, on the first attempt: `refused`
 * and `not_a_member` will not change their minds, and `unreachable` is already
 * covered by the refresh triggers underneath every one of these hooks.
 */
export async function withRateLimitRetry<T>(
  read: () => Promise<T>,
  options: {
    attempts?: number
    maxWaitMs?: number
    sleep?: (ms: number) => Promise<void>
    budget?: Pick<typeof relayBudget, 'noteRateLimited' | 'pausedForMs'>
  } = {},
): Promise<T> {
  const attempts = options.attempts ?? RATE_LIMIT_ATTEMPTS
  const maxWaitMs = options.maxWaitMs ?? RATE_LIMIT_MAX_WAIT_MS
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  const budget = options.budget ?? relayBudget

  const pending = budget.pausedForMs()
  if (pending > maxWaitMs) {
    // Sending it would only be refused; saying so in the relay's own words
    // keeps every caller's classification (`rate_limited`) unchanged.
    throw new RelayReadError(`rate-limited: paused; retry in ${Math.ceil(pending / 1_000)}s`)
  }
  if (pending > 0) await sleep(pending)

  for (let waited = 0; ; waited += 1) {
    try {
      return await read()
    } catch (error) {
      const reason = reasonOf(error)
      const hint = retryAfterMs(reason)
      // A read that already waited the limit out underneath (`waitingOut`) is not run, and waited for, again.
      if (hint === null || (error instanceof RelayReadError && error.waitedOut)) throw error
      const wait = Math.max(hint, budget.noteRateLimited(reason))
      if (waited >= attempts || wait > maxWaitMs) throw error
      await sleep(wait)
    }
  }
}

/**
 * How long a read somebody asked for waits out the relay's per-minute limit
 * before it fails as it always did: three of the relay's one-minute windows.
 */
export const WAIT_OUT_MS = 180_000

/** Spread over this, so the reads a tab holds do not all land in the new window's first instant. */
export const WAIT_OUT_JITTER_MS = 1_000

/**
 * Run a relay read; while the relay only says "wait", wait and ask again.
 *
 * Under every read a person asked for (`viewerQuery`), where
 * {@link withRateLimitRetry} sits on six of them and gives up after two tries.
 * A file opened several times in a minute spends the person's 300 requests,
 * and its first read then threw at once: "This conversation could not be
 * read." under a bare "File" title (Sentry PEEK-9, 19–21 Nov) for a page the
 * relay would have answered seconds later. Now the caller stays loading, or
 * keeps what it drew, until the relay answers.
 *
 * - The wait is the later of the relay's stated seconds and the pause the tab
 *   has learned ({@link relayBudget}), plus a little jitter.
 * - Past {@link WAIT_OUT_MS} the refusal is thrown as before, so a limit that
 *   never lifts still ends in words rather than a skeleton for good.
 * - `waits` answering false throws at once: a read loaded ahead of any click is
 *   nobody's wait, and holding it would spend the next minute on it.
 * - Any other failure is rethrown untouched: no access and a refusal will not
 *   change their minds.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-busy-relay-says-it-is-busy.md
 */
export async function waitingOut<T>(
  read: () => Promise<T>,
  options: {
    waits?: () => boolean
    waitOutMs?: number
    sleep?: (ms: number) => Promise<void>
    now?: () => number
    jitter?: () => number
    budget?: Pick<typeof relayBudget, 'noteRateLimited'>
  } = {},
): Promise<T> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  const now = options.now ?? Date.now
  const jitter = options.jitter ?? (() => Math.random() * WAIT_OUT_JITTER_MS)
  const budget = options.budget ?? relayBudget
  const giveUpAt = now() + (options.waitOutMs ?? WAIT_OUT_MS)
  for (;;) {
    try {
      return await read()
    } catch (error) {
      const reason = reasonOf(error)
      const hint = retryAfterMs(reason)
      if (hint === null || options.waits?.() === false) throw error
      const wait = Math.max(hint, budget.noteRateLimited(reason)) + jitter()
      if (now() + wait > giveUpAt) {
        if (error instanceof RelayReadError) error.waitedOut = true
        throw error
      }
      await sleep(wait)
    }
  }
}

/** Whether this failure says anything about the relay being reachable. */
export function isOutage(kind: RelayFailureKind): boolean {
  return kind !== 'not_a_member'
}

/** One line a person can read, per kind. Plain, and never alarming. */
export function describeRelayFailure(kind: RelayFailureKind): string {
  switch (kind) {
    case 'not_a_member':
      return 'You are not a member of this team, so its contents are not visible to you.'
    case 'refused':
      return 'The server refused this read. Showing what was already saved.'
    case 'rate_limited':
      return WAITING_LINE
    case 'busy':
      return WAITING_LINE
    case 'unreachable':
      return 'Could not reach the server. Showing what was already saved.'
    case 'silent':
      return "The server isn't answering. Showing what was already saved."
  }
}
