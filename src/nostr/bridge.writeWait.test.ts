// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const signedOut = vi.hoisted(() => ({ startingOver: false }))
vi.mock('@estiva-app/identity', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isStartingOver: () => signedOut.startingOver,
  signViaEstivaId: vi.fn(async (event: object) => ({ ...event, id: 'auth', sig: 'sig' })),
}))
vi.mock('./deviceCopy', () => ({ keepRelayAnswer: vi.fn() }))
const heard = vi.hoisted(() => ({ codes: [] as string[] }))
vi.mock('@/lib/failureReports', () => ({ heardRefusal: (code: string) => heard.codes.push(code) }))

import { publishSigned, resetReadsOnTheWayForTests } from './bridge'

/** `quietly`, imported where it is used, so the rest of this file also loads (and fails) on the code before it. */
const WRITE_WAIT = './writeWait'
const quietly = async <E extends object>(e: E): Promise<E> =>
  ((await import(/* @vite-ignore */ WRITE_WAIT)) as { quietly: <T extends object>(event: T) => T }).quietly(e)

/*
  53433afe: the relay keeps one count of 300 a minute per person, reads and saves together, so a message sent after a
  lot of opening is refused "rate-limited: quota exceeded; retry in Ns" before the relay takes it. Peek used to send
  once and take the message back; now the same signed event waits the minute out and goes through, in order, and the
  tab asks "Leave site?" while a person's change waits.
*/

const ME = 'a'.repeat(64)
const QUOTA = (seconds: number) =>
  new Response(JSON.stringify({ error: `rate-limited: quota exceeded; retry in ${seconds}s` }), { status: 429 })
const TAKEN = () => new Response(JSON.stringify({ accepted: true, message: '' }), { status: 200 })

/** Every event posted to `/events`, by id, in the order it reached the relay. */
let posted: string[]
/** What the relay answers each post, in turn; once empty, it takes everything. */
let answers: (() => Response)[]

const event = (id: string) => ({ id, kind: 9, pubkey: ME, created_at: 1, tags: [], content: id, sig: 's' }) as never

/** The browser asking before the tab closes: true when the page asks "Leave site?". */
function leavingAsks(): boolean {
  const leaving = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(leaving)
  return leaving.defaultPrevented
}

beforeEach(() => {
  vi.useFakeTimers()
  resetReadsOnTheWayForTests()
  heard.codes.length = 0
  posted = []
  answers = []
  vi.spyOn(Math, 'random').mockReturnValue(0)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body: string }) => {
      if (url.endsWith('/events')) posted.push((JSON.parse(init.body) as { id: string }).id)
      return (answers.shift() ?? TAKEN)()
    }),
  )
})

afterEach(async () => {
  // Let every wait end, so the next test starts with no write waiting.
  await vi.advanceTimersByTimeAsync(200_000)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a send refused for the per-minute limit (53433afe)', () => {
  it('waits the time the relay named and sends the same event again, which the relay takes', async () => {
    answers = [() => QUOTA(20)]
    const sent = publishSigned('https://relay', event('m1'), 'token', ME)
    await vi.advanceTimersByTimeAsync(19_000)
    expect(posted).toEqual(['m1'])
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(sent).resolves.toMatchObject({ ok: true })
    expect(posted).toEqual(['m1', 'm1'])
    expect(heard.codes).toEqual([])
  })

  it('a send made while another waits reaches the relay after it, in the order they were made', async () => {
    answers = [() => QUOTA(20)]
    const first = publishSigned('https://relay', event('message'), 'token', ME)
    await vi.advanceTimersByTimeAsync(0)
    const second = publishSigned('https://relay', event('its-edit'), 'token', ME)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(posted).toEqual(['message'])
    await vi.advanceTimersByTimeAsync(15_000)
    await Promise.all([first, second])
    expect(posted).toEqual(['message', 'message', 'its-edit'])
  })

  it('two sends on the way together, both refused, are sent again in the order they were made', async () => {
    // The relay counts down, so the later one is told a shorter wait: alone, it would go out first.
    answers = [() => QUOTA(21), () => QUOTA(20)]
    const star = publishSigned('https://relay', event('star'), 'token', ME)
    const unstar = publishSigned('https://relay', event('unstar'), 'token', ME)
    await vi.advanceTimersByTimeAsync(25_000)
    await Promise.all([star, unstar])
    expect(posted).toEqual(['star', 'unstar', 'star', 'unstar'])
  })

  it('is taken back once the relay still refuses it after about 70 s, and only that last refusal is reported', async () => {
    answers = Array.from({ length: 10 }, () => () => QUOTA(30))
    const sent = publishSigned('https://relay', event('m1'), 'token', ME)
    await vi.advanceTimersByTimeAsync(71_000)
    await expect(sent).resolves.toMatchObject({ ok: false, reason: expect.stringMatching(/^rate-limited:/) })
    // Sent at 0 s, 30 s and 60 s: a fourth try at 90 s would be past the wait, so it is not spent.
    expect(posted).toEqual(['m1', 'm1', 'm1'])
    expect(heard.codes).toEqual(['rate-limited'])
  })

  it('a refusal for any other reason is not sent again', async () => {
    answers = [() => new Response(JSON.stringify({ accepted: false, message: 'blocked: not a member' }), { status: 200 })]
    await expect(publishSigned('https://relay', event('m1'), 'token', ME)).resolves.toMatchObject({ ok: false })
    await vi.advanceTimersByTimeAsync(80_000)
    expect(posted).toEqual(['m1'])
  })
})

describe('leaving the page while a change waits out the limit (53433afe)', () => {
  it('asks "Leave site?" while the person’s change waits, and no longer once the relay took it', async () => {
    answers = [() => QUOTA(20)]
    const sent = publishSigned('https://relay', event('m1'), 'token', ME)
    await vi.advanceTimersByTimeAsync(0)
    expect(leavingAsks()).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    await sent
    expect(leavingAsks()).toBe(false)
  })

  it('does not ask when the page goes because somebody signed out, where Cancel would keep it', async () => {
    answers = [() => QUOTA(20)]
    const sent = publishSigned('https://relay', event('m1'), 'token', ME)
    await vi.advanceTimersByTimeAsync(0)
    expect(leavingAsks()).toBe(true)
    signedOut.startingOver = true
    onTestFinished(() => void (signedOut.startingOver = false))
    expect(leavingAsks()).toBe(false)
    await vi.advanceTimersByTimeAsync(20_000)
    await sent
  })

  it('does not hold the person for Peek’s own read-state write waiting alone', async () => {
    answers = [() => QUOTA(20)]
    const sent = publishSigned('https://relay', await quietly(event('read-state')), 'token', ME)
    await vi.advanceTimersByTimeAsync(0)
    expect(leavingAsks()).toBe(false)
    await vi.advanceTimersByTimeAsync(20_000)
    await sent
  })

  it('asks while the person’s change is queued behind Peek’s own waiting write', async () => {
    answers = [() => QUOTA(20)]
    const background = publishSigned('https://relay', await quietly(event('read-state')), 'token', ME)
    await vi.advanceTimersByTimeAsync(0)
    const message = publishSigned('https://relay', event('m1'), 'token', ME)
    expect(leavingAsks()).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    await Promise.all([background, message])
    expect(leavingAsks()).toBe(false)
  })

  it('asks while a move is still reading the team it leaves, before any write, and no longer once it is done', async () => {
    const { holdWhileChanging } = (await import(/* @vite-ignore */ WRITE_WAIT)) as {
      holdWhileChanging: <T>(change: Promise<T>) => Promise<T>
    }
    let finish = () => {}
    const move = holdWhileChanging(new Promise<void>((resolve) => (finish = resolve)))
    expect(leavingAsks()).toBe(true)
    finish()
    await move
    expect(leavingAsks()).toBe(false)
  })

  it('does not ask when nothing waits', async () => {
    await publishSigned('https://relay', event('m1'), 'token', ME)
    expect(leavingAsks()).toBe(false)
  })
})
