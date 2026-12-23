/**
 * Browser-side client for `/sign` and Buzz's HTTP bridge (PEEK-106).
 *
 * It replaced `convex/nostr/bridge.ts` for every user-attributed path, and is
 * the only one since REM-7. The reason it exists is not architectural
 * neatness: **Convex surfaces function arguments in its dashboard logs**, so
 * every `estivaAccessToken` passed to an action is a bearer token — usable to
 * publish under that person's name — sitting in log retention for anyone with
 * dashboard access. Raising the access-token TTL to 3600s widened that window
 * six-fold.
 *
 * Ship never had the problem: `estivaIdSigner` calls `/sign` straight from the
 * browser, so its backend holds no user credential at all. This is Peek
 * reaching the same shape. The division of labour becomes:
 *
 *   1. Convex builds the **unsigned** event from its own rows — it has the data
 *      and needs no credential to shape it
 *   2. the browser signs it via `/sign` and POSTs it to the relay — it has the
 *      token and it is the only place the token belongs
 *   3. Convex records the resulting event id — a fact, not a secret
 *
 * Both endpoints are CORS-open to `peek.estiva.app`, verified against the live
 * services rather than assumed.
 *
 * **The tag layout is deliberately not re-implemented here**, and neither is the
 * relay's answer. Both come from `@estiva-app/protocol`, because both are part
 * of what the relay judges: the tag layout is the event id preimage, and reading
 * `200 {"accepted":false}` as a success is a way to fail that no test notices.
 * A second copy of either would not be duplication, it would be a silent
 * divergence the relay notices and we do not.
 *
 * That was true before SHA-3 too — this file already imported the builders
 * rather than copying them — but the copy it imported *from* was one of three.
 * `convex/nostr/` held Peek's, `ship/lib/nostr/` held Ship's, and the two had
 * already drifted on `buildMessage`. The package is that sentence applied across
 * repositories instead of only within one.
 *
 * The `/sign` round trip moved into `@estiva-app/identity` with SHA-4, which is
 * what this file said would happen. What is left of it here is Peek's *binding*
 * of it — the identity origin, and the positional signature thirteen files
 * already call.
 */
import {
  authorizationHeaderFor,
  buildUnsignedAuthEvent,
  isRateLimitedRefusal,
  isRelayBusyResponse,
  parsePublishResponse,
  parseQueryResponse,
  RATE_LIMITED_WRITE_WAIT_MS,
  rateLimitHintMs,
  RELAY_BUSY_MESSAGE,
  refusalCodeOf,
  retryAfterMsOf,
  retryWhileBusy,
  timesOf,
  type FileTimes,
  type RelayAnswer,
} from '@estiva-app/protocol'
import { askNewestOfEach } from './newestOfEach'
import { askClock, createCopyReads, kindsAsked, waitingOn, type CopyAsk, type CopyReads, type QueryLane, type SocketReader } from '@estiva-app/platform'
import { recordReadAnswered, recordReadFailure } from './freshness'
import { bindLegacySign, signOnDevice } from './deviceKeys'
import { NO_ANSWER, READ_ANSWER_TIMEOUT_MS } from './relayRead'
import type { PublishResult, SignedEvent, UnsignedEvent } from '@estiva-app/protocol'

/**
 * The pacer's lanes, and `first`: a file's first page while the person waits on
 * its placeholder (PEE-7) — a click's read that goes ahead of every other
 * (`socketRead.ts`, `socketFrames.ts`). Over HTTP it is a click's.
 */
export type { QueryLane, SocketReader }
/**
 * Where a read waits: one of the socket reader's lanes, or `post`, over HTTP at once and asked once (PEE-109). For what
 * Desk loads ahead while it still fills in: on the tab's connection those reads waited behind Desk's wide ones, and were
 * lost with them for 10 s when the relay's queue to the tab was full. Beside it they neither wait nor take its turns.
 */
export type AskLane = QueryLane | 'post'
import { SignerTokenExpired, signedOutOfEstivaId, signViaEstivaId as signViaPackage } from '@estiva-app/identity'
import { ESTIVA_ID_ORIGIN, renew, validToken } from '@/auth/estivaId'
import { noteSessionEnded } from '@/auth/heldSession'
import { heardRefusal } from '@/lib/failureReports'
import { heardFailure } from '@/lib/heardFailures'
import { RATE_LIMIT_DEFAULT_MS, relayBudget } from './relayBudget'
import { holdUntilAnswered, holdWhileWaiting, isPersonsChange } from './writeWait'
import { RelayReadError } from './relayRead'
import { copyIsOpen, copyToCatchUp, keepCaughtUp, keepRelayAnswer } from './deviceCopy'
import { caughtUpAt, copyCatchUp, timesCopy } from './reopen'
import { recordRelayRequest, refusalOf } from './relayMeter'

/**
 * Sign as the token's subject, over the package's round trip.
 *
 * `expectedPubkey` is not a request — `/sign` ignores any pubkey it is handed
 * and signs as the token's subject, always. It is a **check**, and the reason
 * one is needed at all: a mismatch comes back as HTTP 200 with a perfectly
 * valid event authored by somebody else. Without it the failure is invisible at
 * the call site and only shows up later as a message attributed to the wrong
 * person. `signWithIdentityService` keeps the same guard server-side; do not
 * drop either.
 *
 * **Peek's copy of this check was the only one of three that had it.** The other
 * two were `ship/lib/nostr/signer.ts` and its byte-identical twin in
 * `estiva-agent`, and neither compared the pubkey at all. That is what three
 * implementations of one call produce, and it is why SHA-4 collapsed them.
 *
 * Kept as a positional three-argument function rather than re-pointed at the
 * package's options object, because thirteen files call it and a rename across
 * thirteen files in the same commit as an auth change is how a real regression
 * hides in a diff nobody can read. The same reasoning `auth/estivaId.ts` gives
 * for its own re-exports.
 */
export type { PublishResult }

/**
 * Signs on the person's device when the signer there answers, and asks Estiva
 * ID's `/sign` as below when it cannot (PEEKS-6, `deviceKeys.ts`). The
 * positional signature is the one thirteen files call.
 */
export function signViaEstivaId(unsigned: UnsignedEvent, token: string, expectedPubkey?: string): Promise<SignedEvent> {
  return signOnDevice(unsigned, token, expectedPubkey).catch(async (error: unknown) => {
    if (!(error instanceof SignerTokenExpired)) throw error
    // Signed out of Estiva ID on this browser: the token is not what ended, so no renewal (77d13eb4). The device
    // signer has already ended this page's sign-in (`onSignedOut` in deviceKeys.ts).
    if (signedOutOfEstivaId(error)) throw error
    // The device says the person is signed out (another tab): the same ending as a refused token, once.
    const after = await tokenAfterExpiry(token, expectedPubkey ?? subjectOf(token))
    if (after === 'unreachable')
      throw new TypeError('Failed to fetch: Estiva ID could not be reached', { cause: error })
    if (after === null) throw error
    return signOnDevice(unsigned, after, expectedPubkey)
  })
}

async function signThroughEstivaId(
  unsigned: UnsignedEvent,
  token: string,
  expectedPubkey?: string,
): Promise<SignedEvent> {
  const once = (bearer: string) =>
    signViaPackage(unsigned, {
      base: ESTIVA_ID_ORIGIN,
      token: bearer,
      ...(expectedPubkey ? { expectedPubkey } : {}),
    })
  try {
    return await once(token)
  } catch (error) {
    if (!(error instanceof SignerTokenExpired)) throw error
    const after = await tokenAfterExpiry(token, expectedPubkey ?? subjectOf(token))
    if (after === 'unreachable') {
      // Not an ended sign-in: the schedule keeps retrying, and the failure is filed as a network one, not PEEK-H's.
      throw new TypeError('Failed to fetch: Estiva ID could not be reached to renew the sign-in', { cause: error })
    }
    if (after === null) throw error
    return await once(after)
  }
}

bindLegacySign(signThroughEstivaId)

/** Whose a token is: its `sub`, the pubkey Estiva ID issued it for; undefined when it cannot be read. */
function subjectOf(token: string): string | undefined {
  try {
    const payload = token.split('.')[1] ?? ''
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown }
    return typeof claims.sub === 'string' ? claims.sub : undefined
  } catch {
    return undefined
  }
}

/**
 * The token to sign with once Estiva ID has said `token` ran out, or null when the sign-in is over (PEE-90).
 *
 * A laptop asleep past the ten-minute token wakes with the page's reads and the renewal schedule racing: a read that
 * reached `/sign` first was refused, and the page drew "Could not load — the sign-in had ended" (Sentry PEEK-H,
 * 26 Nov). Ship's signer has always renewed once and asked again; Peek's binding passed the 401 straight up.
 *
 * A token renewed meanwhile — the schedule's on waking, another tab's — is taken as it is. Otherwise the client's
 * own renewal is asked, which shares one already out and holds the cross-tab lock, so no refresh token is spent twice.
 * Once, never in a loop: a second 401 is a token Estiva ID will not take. A refusal ends this page's session the way
 * the schedule's does, so the passkey prompt shows on the page; an unreachable Estiva ID leaves the session to the
 * schedule's retries.
 *
 * Only the same person's token: somebody else signing in in another tab meanwhile is entered by reloading
 * (`useEstivaIdAuth`), never by this page's read signing as them.
 */
async function tokenAfterExpiry(spent: string, person: string | undefined): Promise<string | null | 'unreachable'> {
  const theirs = (token: { accessToken: string; pubkey: string }) =>
    person === undefined || token.pubkey === person ? token.accessToken : null
  const held = validToken()
  if (held && held.accessToken !== spent) return theirs(held)
  const result = await renew()
  if (result.outcome === 'renewed') return theirs(result.token)
  if (result.outcome === 'unreachable') return 'unreachable'
  noteSessionEnded()
  return null
}

/**
 * One authenticated POST to the bridge.
 *
 * The NIP-98 auth event goes through `/sign` too, not just the content. That is
 * the half that is easy to leave out and impossible to spot afterwards: an app
 * that can sign content but not auth holds a perfectly valid event the bridge
 * will not accept, and the seam looks finished.
 *
 * `pubkey` is left empty in the auth event for the same reason as the server
 * path — `/sign` overwrites it with the token's subject, and the guard above
 * rejects a mismatch.
 *
 * A relay too busy to answer is asked again quietly, as the protocol's own
 * client does, each time with fresh auth; the last answer comes back as it came.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-busy-relay-says-it-is-busy.md
 */
function bridgePost(
  relayUrl: string,
  path: string,
  payload: unknown,
  token: string,
  pubkey?: string,
): Promise<RelayAnswer> {
  return retryWhileBusy(() => bridgePostOnce(relayUrl, path, payload, token, pubkey))
}

/** One ask, with the relay's `Retry-After` so a quiet retry waits as long as it was told. */
async function bridgePostOnce(
  relayUrl: string,
  path: string,
  payload: unknown,
  token: string,
  pubkey?: string,
): Promise<RelayAnswer> {
  const url = `${relayUrl.replace(/\/+$/, '')}${path}`
  const body = JSON.stringify(payload)
  const auth = await signViaEstivaId(
    buildUnsignedAuthEvent({ pubkey: pubkey ?? '', url, method: 'POST', body }),
    token,
    pubkey,
  )
  // A read the relay takes and never answers ends here, rather than waiting for good (5cd7579f). Only a read: a
  // publish that hangs is its own question. Timed per attempt, from when it is sent, so the waits for the allowance
  // and a busy retry are not counted, and only to the headers, so a big answer that has started is not cut.
  const read = path !== '/events'
  const abort = read ? new AbortController() : null
  const timer = abort ? setTimeout(() => abort.abort(), READ_ANSWER_TIMEOUT_MS) : null
  // Each request sent is a wait on the relay in the page-open timing, until its whole answer is in: a big read's
  // download is the relay's answer arriving, not the app's own work. A busy answer's retry is its own request.
  // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-page-open-timing-also-carries-where-its-wait-went-and-a-move-inside-the-app-sends-it-too.md
  // A read says it is one over the web, and the event kinds its filters name, should it be the open's slowest; a
  // publish says nothing of itself.
  // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-page-open-timing-also-carries-its-slowest-relay-request.md
  const waited = waitingOn(
    'relay',
    read ? { lane: 'web', kinds: kindsAsked(Array.isArray(payload) ? payload : []) } : undefined,
  )
  let res: Response
  let text: string
  try {
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: authorizationHeaderFor(auth) },
        body,
        ...(abort ? { signal: abort.signal } : {}),
      })
    } catch (error) {
      if (!abort?.signal.aborted) throw error
      recordReadFailure('silent')
      throw new RelayReadError(
        `${NO_ANSWER} the relay took the read and did not answer in ${READ_ANSWER_TIMEOUT_MS / 1000}s`,
      )
    } finally {
      if (timer) clearTimeout(timer)
    }
    text = await res.text()
  } finally {
    waited()
  }
  // Counted once the relay has answered, so the answer says whether this one
  // was refused, and why (PER-8, `window.__relayReads()`).
  const refusal = refusalOf(res.status, text)
  // Any answer ends a silent relay; only a read that brought data is a sync (5cd7579f).
  recordReadAnswered(read && res.ok && !refusal)
  recordRelayRequest(path, payload, refusal)
  // Every quota refusal passes here, so this is where the tab learns the pause
  // the refresh triggers and `withRateLimitRetry` honour (PER-13). No reader
  // has to know about quotas.
  if (refusal) relayBudget.noteRateLimited(text)
  return { status: res.status, text, retryAfterMs: retryAfterMsOf(res.headers.get('retry-after')) }
}

/**
 * Publish one signed event.
 *
 * **HTTP 200 does not mean accepted** — the relay answers a duplicate channel
 * create with `200 {"accepted":false,…}`, so the `accepted` field is
 * authoritative and the status code alone would read rejections as successes.
 * Same parsing as the server client, and for the same measured reasons.
 */
export function publishSigned(
  relayUrl: string,
  event: SignedEvent,
  token: string,
  pubkey?: string,
): Promise<PublishResult> {
  // A write made while another waits out the limit goes after it, so the relay takes them in the order they were made:
  // a message and its edit, a star and its removal, a member added then removed (53433afe; protocol's `Relay` lane).
  const ahead = lane
  const run = ahead
    ? ahead.then(() => publishNow(relayUrl, event, token, pubkey))
    : publishNow(relayUrl, event, token, pubkey)
  if (ahead) holdLane(run)
  if (isPersonsChange(event)) holdUntilAnswered(run)
  return run
}

/**
 * Set while a write waits out the rate limit: a publish made then goes after it, and after every write queued before
 * it. Cleared once everything queued has been answered, so a tab with no wait sends at once, as before.
 */
let lane: Promise<unknown> | undefined

function holdLane(run: Promise<unknown>): void {
  const held = Promise.allSettled([lane, run]).then(() => {})
  lane = held
  void held.then(() => {
    if (lane === held) lane = undefined
  })
}

/** Sent once; a refusal for the per-minute limit is waited out ({@link waitedOut}), and only the last answer is reported. */
async function publishNow(
  relayUrl: string,
  event: SignedEvent,
  token: string,
  pubkey?: string,
): Promise<PublishResult> {
  const first = await publishOnce(relayUrl, event, token, pubkey)
  const result = isRateLimitedRefusal(first) ? await waitedOut(relayUrl, event, token, pubkey, first) : first
  // Every refused write is reported by its reason code, busy answers included, never the relay's sentence (PROD-5).
  // Reading the code is inside the guard too: a malformed answer never turns a refusal into a thrown write.
  if (!result.ok) {
    try {
      heardRefusal(refusalCodeOf(result))
    } catch {
      /* the publish answer stands */
    }
  }
  return result
}

async function publishOnce(
  relayUrl: string,
  event: SignedEvent,
  token: string,
  pubkey?: string,
): Promise<PublishResult> {
  // A read asked from now on never joins one asked before this write: it must be able to see it (THE-19).
  // Counted again once the relay answered, so a read made after the write never joins one sent while it was on the way.
  writes += 1
  let posted: Awaited<ReturnType<typeof bridgePost>>
  try {
    posted = await bridgePost(relayUrl, '/events', event, token, pubkey)
  } finally {
    writes += 1
  }
  const { status, text } = posted
  return isRelayBusyResponse(status, text)
    ? { ok: false, reason: RELAY_BUSY_MESSAGE, httpStatus: status }
    : parsePublishResponse(status, text)
}

/** The wait before a resend when the relay's refusal names none (its shared limiter's 503 carries no number). */
const WRITE_WAIT_STEP_MS = RATE_LIMIT_DEFAULT_MS

/** Every write waiting out the limit, in the order each was refused: settles once all of them have ended. */
let waits: Promise<void> = Promise.resolve()

/**
 * A publish refused for the rate limit, sent again after the wait the relay names (else {@link WRITE_WAIT_STEP_MS}),
 * jittered, until it is taken, refused for another reason, or {@link RATE_LIMITED_WRITE_WAIT_MS} has passed — the
 * relay counts in a fixed minute, so a little over one always reaches the next (53433afe; protocol's `waitedOut`).
 *
 * The relay refuses for the limit before it takes the event, so the same signed event sent again is the same write;
 * a copy that did land comes back `duplicate:`, which is saved. The last answer is returned as it came.
 */
function waitedOut(
  relayUrl: string,
  event: SignedEvent,
  token: string,
  pubkey: string | undefined,
  refused: PublishResult,
): Promise<PublishResult> {
  // Two writes on the way at once are both refused, and each wait has its own jitter: the later one is resent only
  // once every earlier wait has ended, so a star and its removal, or a message and its edit, keep their order.
  const earlier = waits
  const done = (async () => {
    let result = refused
    let waited = 0
    while (isRateLimitedRefusal(result)) {
      const room = RATE_LIMITED_WRITE_WAIT_MS - waited
      if (room <= 0) break
      const named = rateLimitHintMs(result.reason ?? '') ?? WRITE_WAIT_STEP_MS
      // A resend before the time the relay named would be refused again, and spend a request of the person's.
      if (waited > 0 && named > room) break
      const wait = Math.min(named + Math.random() * 1_000, room)
      waited += wait
      await new Promise<void>((resolve) => setTimeout(resolve, wait))
      await earlier
      result = await publishOnce(relayUrl, event, token, pubkey)
    }
    return result
  })()
  waits = Promise.allSettled([earlier, done]).then(() => {})
  holdLane(done)
  holdWhileWaiting(done)
  return done
}

/**
 * Run Nostr filters against the relay.
 *
 * Takes a **bare JSON array** of filters — sending a single filter object gets
 * `invalid type: map, expected a sequence`.
 *
 * A non-member read is answered `403 relay_membership_required`, which is why
 * reads are viewer-driven in the first place: there is no backend identity that
 * can see anything.
 */
export function queryRelay(
  relayUrl: string,
  filters: Record<string, unknown>[],
  token: string,
  pubkey?: string,
  /**
   * `ahead` for what Desk loads before it is asked for (PEE-5): after every click, over HTTP only when the reader lets
   * it. A function when the person may join the read while it waits: asked again then, and `click` sends it at once.
   */
  lane: AskLane | (() => AskLane) = 'click',
): Promise<{ ok: boolean; events: SignedEvent[]; reason?: string }> {
  // The same question asked again while its answer is on the way joins it (THE-19): a team opened from the Desk asked
  // one file list five times within a second, from the screens that each draw a part of it.
  const asked = typeof lane === 'function' ? lane() : lane
  return sharedWhileAsked(readsOnTheWay, [relayUrl, pubkey, asked], filters, () =>
    askRelay(relayUrl, filters, token, pubkey, lane),
  ).then((answer) => ({ ...answer, events: [...answer.events] }))
}

/** Writes published from this tab, so a read asked after one never joins a read asked before it. */
let writes = 0
/** How many times {@link writes} moved: a read kept from before a different count may predate a write. */
export function writesSoFar(): number {
  return writes
}

/**
 * How long a fetch by id stands for the same ids asked again: an event never changes, and two catch-ups a few seconds
 * apart fetched the same 19, 37 KB twice, as Miky on 28 Nov (THE-19). Any other answer is shared only while it is on
 * the way: a read before a write must see what is there now.
 */
export const ANSWER_STANDS_MS = 15_000

interface Shared<T> {
  answer: Promise<T>
  /** When the answer stops standing: never while it is on the way. */
  until: number
}

/**
 * `ask()` once for every caller asking the same `question` while its answer is on the way, and for
 * {@link ANSWER_STANDS_MS} after it came when `stands` says it may (a refusal is asked again). Never across a write
 * from this tab.
 */
function sharedWhileAsked<T>(
  onTheWay: Map<string, Shared<T>>,
  question: unknown[],
  filters: Record<string, unknown>[],
  ask: () => Promise<T>,
  stands: (answer: T) => boolean = () => false,
  standsMs = ANSWER_STANDS_MS,
): Promise<T> {
  // Asked of the same files in another order is the same question: a team's listing and its times read each named
  // them in the order they arrived (THE-19). A filter's lists and the filters themselves are sets on the relay.
  const asked = filters
    .map((filter) =>
      JSON.stringify(
        Object.keys(filter)
          .sort()
          .map((name) => {
            const value = filter[name]
            return [name, Array.isArray(value) ? value.map((each) => JSON.stringify(each)).sort() : value]
          }),
      ),
    )
    .sort()
  const key = JSON.stringify([writes, ...question, asked])
  const now = Date.now()
  const joined = onTheWay.get(key)
  if (joined && joined.until > now) return joined.answer
  // Answers that stopped standing, and those from before a write, go once there are more than a page asks.
  if (onTheWay.size > 500)
    for (const [old, entry] of onTheWay) if (entry.until <= now || !old.startsWith(`[${writes},`)) onTheWay.delete(old)
  const entry: Shared<T> = { answer: ask(), until: Infinity }
  onTheWay.set(key, entry)
  const forget = () => {
    if (onTheWay.get(key) === entry) onTheWay.delete(key)
  }
  entry.answer.then((answer) => {
    if (stands(answer)) entry.until = Date.now() + standsMs
    else forget()
  }, forget)
  return entry.answer
}

/** `askedAt`: when a plain read was asked (`askClock`), so whoever joins it on its way knows how old its answer is. */
type Answered = { ok: boolean; events: SignedEvent[]; reason?: string; askedAt?: number }
const byIds = (filters: Record<string, unknown>[]) =>
  filters.every((filter) => Object.keys(filter).every((key) => key === 'ids'))
const readsOnTheWay = new Map<string, Shared<Answered>>()
const timesOnTheWay = new Map<string, Shared<FileTimes[]>>()
/** The plain reads a read asks the relay, a catch-up's fetches among them: shared apart from whole reads' answers. */
const plainOnTheWay = new Map<string, Shared<Answered>>()
/** How long one comparison of a file list stands for the same list asked again (THE-19): a screen drawn a moment ago drew no newer. */
export const LIST_RECONCILE_STANDS_MS = 5_000

/**
 * A question the copy on the device already holds is brought up to date from it, fetching only what changed (THE-6),
 * by the code every app shares (7b1eb4c8): what is new first, and the comparison in full after, in the ahead lane
 * (THE-22). A team opened from the Desk caught one project's list up twice, 4 s apart (THE-19, as Miky on 29 Nov), so
 * a comparison stands for {@link LIST_RECONCILE_STANDS_MS}.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-reopen-asks-what-is-new-first-and-compares-in-full-after.md
 */
const makeCopyReads = (): CopyReads =>
  createCopyReads({
    copy: {
      toCatchUp: (relayUrl, pubkey, options) => copyToCatchUp(relayUrl, pubkey, options),
      isOpen: (held) => copyIsOpen(held),
      keep: (filters, events, askedAt) => keepCaughtUp(filters, events, askedAt),
    },
    catchUp: copyCatchUp,
    caughtUpAt,
    reader: () => socketReader,
    // Every read says whose it is.
    me: () => undefined,
    listStandsMs: LIST_RECONCILE_STANDS_MS,
    writes: () => writes,
  })
let copyReads = makeCopyReads()

/** A test's reads left unanswered are not the next test's to join (a read on the wire ends within 15 s, never here). */
export function resetReadsOnTheWayForTests(): void {
  readsOnTheWay.clear()
  timesOnTheWay.clear()
  plainOnTheWay.clear()
  copyReads = makeCopyReads()
}

/** One plain read: over the socket, or over HTTP when the reader leaves it there. */
async function askOnce(
  relayUrl: string,
  asking: Record<string, unknown>[],
  token: string,
  pubkey: string | undefined,
  lane: AskLane,
  laneNow: () => AskLane,
): Promise<Answered> {
  const clock = askClock()
  let answered = socketReader && lane !== 'post' ? await socketReader(relayUrl, asking, pubkey, { lane }) : null
  // Answered over the socket: that ends a silent relay as an HTTP answer does (5cd7579f).
  if (answered) recordReadAnswered(answered.ok)
  if (!answered) {
    const release = lane === 'ahead' ? await aheadPost(() => laneNow() !== 'ahead') : null
    try {
      // An ahead read asks once: it holds the one ahead slot while it waits, and a busy relay is the moment
      // to leave it alone, not to keep it for seconds of quiet retries. A read the person has joined is theirs.
      const post = laneNow() === 'ahead' || laneNow() === 'post' ? bridgePostOnce : bridgePost
      const { status, text } = await post(relayUrl, '/query', asking, token, pubkey)
      answered = isRelayBusyResponse(status, text)
        ? { ok: false, events: [], reason: RELAY_BUSY_MESSAGE }
        : parseQueryResponse(status, text)
    } finally {
      release?.()
    }
  }
  return { ...answered, askedAt: clock }
}

async function askRelay(
  relayUrl: string,
  filters: Record<string, unknown>[],
  token: string,
  pubkey: string | undefined,
  lane: AskLane | (() => AskLane),
): Promise<{ ok: boolean; events: SignedEvent[]; reason?: string }> {
  const laneNow = typeof lane === 'function' ? lane : () => lane
  const asked = laneNow()
  const askedAt = Math.floor(Date.now() / 1000)
  // The oldest of the plain reads this answer is made of: one joined on its way was asked before this.
  let oldest = askClock()
  if (!socketReader && asked === 'ahead') return { ok: false, events: [], reason: 'ahead: no socket reader' }
  const click = asked !== 'ahead' && asked !== 'post'
  if (click) clickReads.open += 1
  let answer: Answered | null
  let kept = false
  // A catch-up's own reads too: two catch-ups at once fetched the same 19 events by id, 37 KB twice (THE-19).
  const askIn = (lane: AskLane, laneNow: () => AskLane, asking: Record<string, unknown>[]) =>
    sharedWhileAsked(
      plainOnTheWay,
      [relayUrl, pubkey, lane],
      asking,
      () => askOnce(relayUrl, asking, token, pubkey, lane, laneNow),
      (answer) => answer.ok && byIds(asking),
    ).then((answer) => ({
      ...answer,
      events: [...answer.events],
    }))
  const ask = async (asking: Record<string, unknown>[]) => {
    const answer = await askIn(asked, laneNow, asking)
    oldest = Math.min(oldest, answer.askedAt ?? oldest)
    return answer
  }
  // The comparison after a quick answer is nobody's click, whatever the read was.
  const askCatchingUp: CopyAsk = async (asking, lane) => {
    if (lane !== 'ahead') return ask(asking)
    // The connection has gone since: nothing is asked in the background without one.
    if (!socketReader) return { ok: false, events: [], reason: 'ahead: no socket reader' }
    return askIn('ahead', () => (asked === 'ahead' ? laneNow() : 'ahead'), asking)
  }
  try {
    // A first read too (the Desk's teams, rosters and team listing, a file's first page): the screen draws it from the
    // copy while the catch-up runs, and a question the copy does not hold is asked as before, past the pacer (10912967).
    // Only on a copy a visit before left: on the open that first fills it, a first read is asked as before.
    answer =
      asked !== 'post' && pubkey
        ? await copyReads.catchUp(relayUrl, filters, askCatchingUp, {
            me: pubkey,
            lane: () => (laneNow() === 'ahead' ? 'ahead' : 'click'),
            firstOpen: asked !== 'first',
          })
        : null
    if (answer) kept = true
    // Beside a Desk still filling in, a filter per file takes the relay longer than a request may wait (PEE-109).
    else answer = asked === 'post' ? await askNewestOfEach(filters, ask) : await ask(filters)
    if (answer.ok && pubkey && !kept) copyReads.noteAnswered(relayUrl, pubkey, filters, askedAt)
  } catch (error) {
    // Never answered: Estiva ID would not sign, or the relay was not reached. Said for the failure a screen draws next (34396209).
    heardFailure(error)
    throw error
  } finally {
    if (click) {
      clickReads.open -= 1
      clickReads.lastAt = Date.now()
    }
  }
  // Every answer is also the copy a reload draws from, and its correction (PEE-2).
  if (answer.ok) {
    if (!kept) keepRelayAnswer(relayUrl, filters, pubkey, answer.events, oldest)
  }
  // Why a read failed, for the report of the failure it becomes: the relay's prefix, never its sentence.
  else heardFailure(answer.reason ?? '')
  // When it was asked is for the copy alone.
  const { ok, events, reason } = answer
  return reason === undefined ? { ok, events } : { ok, events, reason }
}

/**
 * A search read that keeps what the relay found besides its events (SPEC §6.13): `matches` lists the files in rank
 * order, which the events alone do not say. Over HTTP, for `[` and the launcher finding a project by the words of its
 * current fields (ALO-6). Rejects on a refusal, for the search to answer no hits for a while.
 */
export async function queryRelayWithMatches(
  relayUrl: string,
  filters: Record<string, unknown>[],
  token: string,
  pubkey?: string,
): Promise<{ events: SignedEvent[]; matches: NonNullable<ReturnType<typeof parseQueryResponse>['matches']> }> {
  const { status, text } = await bridgePost(relayUrl, '/query', filters, token, pubkey)
  if (isRelayBusyResponse(status, text)) throw new Error(RELAY_BUSY_MESSAGE)
  const result = parseQueryResponse(status, text)
  if (!result.ok) throw new Error(`query failed: ${result.reason}`)
  return { events: result.events, matches: result.matches ?? [] }
}

/**
 * The relay's times read (SPEC §6.13, `"fields": "times"`): when each picked file's fields last changed, without the
 * changes. Over HTTP, for the order of topics, only where NIP-11 says `file_list.times`. A busy, refused or
 * not-a-times answer throws {@link RelayReadError}, as {@link queryRelay}'s callers throw for a failed read.
 */
export function queryRelayTimes(
  relayUrl: string,
  filters: Record<string, unknown>[],
  token: string,
  pubkey?: string,
  /** As {@link queryRelay}'s: `post` for what Desk loads before it is asked for (PEE-109). */
  lane: AskLane | (() => AskLane) = 'click',
): Promise<FileTimes[]> {
  const asked = typeof lane === 'function' ? lane() : lane
  // Asked twice within milliseconds by a team's listing, 162 KB each (THE-19): the second joins the first.
  // A question asked before is answered from the rows kept on the device, caught up by what is new (THE-21).
  const answer = () =>
    pubkey
      ? timesCopy.read(relayUrl, pubkey, filters, {
          whole: (asking) => askTimes(relayUrl, asking, token, pubkey, asked),
          plain: (asking) => askPlain(relayUrl, asking, token, pubkey, asked),
          rosters: (teams) => queryRelay(relayUrl, [{ kinds: [39002], '#d': teams }], token, pubkey, lane),
        })
      : askTimes(relayUrl, filters, token, pubkey, asked)
  return sharedWhileAsked(timesOnTheWay, [relayUrl, pubkey, asked], filters, answer).then((rows) => [...rows])
}

/**
 * A plain read kept out of the event copy: what is newer than a times answer the device holds (THE-21). Its `since`
 * changes every visit, so as a question of the copy's own it would be remembered and compared once per reopen, for
 * events only the times rows need.
 */
async function askPlain(
  relayUrl: string,
  filters: Record<string, unknown>[],
  token: string,
  pubkey: string,
  lane: AskLane,
): Promise<{ ok: boolean; events: SignedEvent[]; reason?: string }> {
  const answered = socketReader && lane !== 'post' ? await socketReader(relayUrl, filters, pubkey, { lane: 'click' }) : null
  if (answered) return answered
  const { status, text } = await (lane === 'post' ? bridgePostOnce : bridgePost)(relayUrl, '/query', filters, token, pubkey)
  if (isRelayBusyResponse(status, text)) return { ok: false, events: [], reason: RELAY_BUSY_MESSAGE }
  return parseQueryResponse(status, text)
}

async function askTimes(
  relayUrl: string,
  filters: Record<string, unknown>[],
  token: string,
  pubkey: string | undefined,
  lane: AskLane,
): Promise<FileTimes[]> {
  const { status, text } = await (lane === 'post' ? bridgePostOnce : bridgePost)(relayUrl, '/query', filters, token, pubkey)
  if (isRelayBusyResponse(status, text)) throw new RelayReadError(RELAY_BUSY_MESSAGE)
  try {
    return timesOf({ status, text })
  } catch (error) {
    throw new RelayReadError(error instanceof Error ? error.message.replace(/^query failed: /, '') : String(error))
  }
}

/**
 * Answers a read over the tab's open connection, or `null` to send it over
 * HTTP as before (OPT-2, `socketRead.ts`).
 *
 * A seam rather than an import: the reader needs the live client, which needs
 * `signViaEstivaId` from here, and the app installs it at boot (`main.tsx`) so
 * a test that reads through this file keeps the HTTP path it was written for.
 * The reader's shape is the shared package's `SocketReader`.
 */
let socketReader: SocketReader | null = null

/**
 * One `ahead` read over HTTP at a time (PEE-5). Each is a `/sign` round trip to
 * Estiva ID and then the POST; a spilled pack of ten sent at once queued ahead
 * of a click's own spilled reads, and of any write, at `/sign`.
 */
let aheadPosting = false

async function aheadPost(joined: () => boolean): Promise<() => void> {
  const until = Date.now() + AHEAD_HTTP_WAIT_AT_MOST_MS
  for (;;) {
    // The person has since asked for this very read and waits on it: it is theirs, and goes now.
    if (joined()) return () => {}
    // Otherwise only once the person's reads have been quiet a while, not merely after a press: one on the wire
    // cannot be taken back, and a click 1 s after Desk that found one there drew 200–300 ms later (QA-1 and QA-2).
    const quiet = clickReads.open === 0 && Date.now() - clickReads.lastAt >= AHEAD_HTTP_QUIET_MS
    if (!aheadPosting && (quiet || Date.now() >= until)) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  aheadPosting = true
  return () => {
    aheadPosting = false
  }
}

/** How long the `click` lane is quiet before the loader's next HTTP read goes, and the longest it waits for that (PEE-5). */
const AHEAD_HTTP_QUIET_MS = 2_000
const AHEAD_HTTP_WAIT_AT_MOST_MS = 8_000

/** The reads in the `click` lane not yet answered, socket or HTTP, and when the last one was (PEE-5). */
const clickReads = { open: 0, lastAt: 0 }

/**
 * Resolves once no `click` read has been open for `quietMs`, or after `atMostMs`
 * (PEE-5): for loader work that is not a read of its own — tracking Folders
 * opens their live watches, whose frames take the same window a click's reads
 * need. Desk's cadence reads keep the lane from ever being quiet for long, so
 * this only lets a click that is under way finish first.
 */
export async function whenClickReadsQuiet(quietMs: number, atMostMs: number): Promise<void> {
  const until = Date.now() + atMostMs
  while (Date.now() < until) {
    if (clickReads.open === 0 && Date.now() - clickReads.lastAt >= quietMs) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** The reader the app installed, for Desk's loader to promote its reads when the person acts (PEE-5). */
export function getSocketReader(): SocketReader | null {
  return socketReader
}

export function setSocketReader(reader: SocketReader | null): void {
  socketReader = reader
}
