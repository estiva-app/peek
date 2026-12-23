/**
 * A change the relay refused for its per-minute limit waits for the minute to turn and goes through, and leaving the
 * page while a person's change waits asks first (53433afe, round 2 of the wait; Ship's `src/api/writeWait.ts`).
 *
 * The relay keeps one count of 300 requests a minute per person, reads and saves together, so a message sent after a
 * lot of opening is refused before the relay takes it ("rate-limited: quota exceeded; retry in Ns"). Peek signs and
 * sends its own saves ({@link publishSigned} in `bridge.ts`), so the wait lives there: the same signed event is sent
 * again after the wait the relay names, for at most {@link RATE_LIMITED_WRITE_WAIT_MS}. The screen shows the change as
 * made meanwhile (Miky, 7 Dec: a waiting message looks sent), and only a change still refused after the wait is taken
 * back (record a-refused-action-is-undone-and-your-text-comes-back).
 *
 * **Leaving while a change waits asks first.** A wait is long enough to close the tab in, and a change lost then is
 * lost with no word. So while a change of the person's is still on its way and a write waits, closing or reloading
 * the tab brings up the browser's own "Leave site?". Peek's own bookkeeping (read state, and open work, written as the
 * person moves between conversations) waits the same way and never holds the person ({@link quietly}). A star, a
 * join or leave, a screener answer and a hidden DM are the person's clicks, and do hold them.
 */

import { isStartingOver } from '@estiva-app/identity'

/** Writes still waiting out the limit, the person's and Peek's own. */
const waiting = new Set<Promise<unknown>>()

/** The person's changes not yet answered: one sent after a write that waits is queued behind it. */
const unanswered = new Set<Promise<unknown>>()

/** Events published for Peek's own bookkeeping, never a change the person made. */
const background = new WeakSet<object>()

let watching: EventTarget | undefined

function holdIn(set: Set<Promise<unknown>>, promise: Promise<unknown>): void {
  set.add(promise)
  const settled = () => {
    set.delete(promise)
  }
  promise.then(settled, settled)
}

/**
 * A change of the person's is still on its way while a write waits out the limit: its own wait, or a write of Peek's
 * it is queued behind (Ship's security review of ship#472: a change queued behind the read-state write's wait was lost).
 */
export function aChangeWaits(): boolean {
  return waiting.size > 0 && unanswered.size > 0
}

function warnWhileWaiting(event: Event): void {
  // Not when the page goes because somebody signed out: Cancel would keep it.
  if (!aChangeWaits() || isStartingOver()) return
  event.preventDefault()
  // Older browsers ask only when a value is set; the words are the browser's own.
  ;(event as BeforeUnloadEvent).returnValue = ''
}

function watch(target: EventTarget | undefined): void {
  if (!target || watching === target) return
  watching?.removeEventListener('beforeunload', warnWhileWaiting)
  target.addEventListener('beforeunload', warnWhileWaiting)
  watching = target
}

/** Mark `event` as Peek's own bookkeeping: it waits out the limit like any write, and never holds the person on the page. */
export function quietly<E extends object>(event: E): E {
  background.add(event)
  return event
}

/** Whether `event` is a change the person made, not Peek's own bookkeeping. */
export function isPersonsChange(event: object): boolean {
  return !background.has(event)
}

/** `answer` is the relay's answer to a change the person made: it is on its way until it settles. */
export function holdUntilAnswered(answer: Promise<unknown>): void {
  holdIn(unanswered, answer)
}

/**
 * A change of the person's that reads before it writes, such as a move (it reads each team it leaves): its reads wait
 * out the limit before any write is sent, so the whole of it holds the person on the page until it settles.
 */
export function holdWhileChanging<T>(change: Promise<T>): Promise<T> {
  holdIn(unanswered, change)
  holdWhileWaiting(change)
  return change
}

/** A write is waiting out the limit until `done` settles. */
export function holdWhileWaiting(done: Promise<unknown>): void {
  holdIn(waiting, done)
  watch(typeof window === 'undefined' ? undefined : window)
}
