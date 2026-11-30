import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEventSnapshot, matchesSnapshotFilter, memorySnapshotStorage, type SnapshotFilter } from '@estiva-app/platform'
import type { ReconcileOutcome, SignedEvent } from '@estiva-app/protocol'
import { catchUpFromCopy } from './catchUpFromCopy'

const ME = 'a'.repeat(64)
let n = 0
function event(kind: number, tags: string[][], created_at: number): SignedEvent {
  n += 1
  return { id: n.toString(16).padStart(64, '0'), pubkey: ME, created_at, kind, tags, content: `e${n}`, sig: 'f'.repeat(128) }
}

const newestFirst = (a: SignedEvent, b: SignedEvent) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1)
const without = ({ limit: _limit, fields: _fields, ...rest }: Record<string, unknown>) => rest as SnapshotFilter
/**
 * What a filter matches. A list read (`fields`) answers its first records and, for each, the changes whose `a` names
 * it (SPEC §6.13); a first record's own `a` tags name other files and never make it theirs.
 */
function matches(filter: Record<string, unknown>, e: SignedEvent): boolean {
  if (matchesSnapshotFilter(without(filter), e)) return true
  if (!('fields' in filter) || e.kind >= 30_000) return false
  const target = e.tags.find((tag) => tag[0] === 'a')?.[1]
  if (!target) return false
  const [kind, pubkey, d] = target.split(':')
  return matchesSnapshotFilter(without(filter), { ...e, kind: Number(kind), pubkey, tags: [['d', d]] })
}

/** A relay holding `events`: it answers a plain read, and a catch-up by comparing what the copy holds. */
function fakeRelay(events: SignedEvent[]) {
  const plain: Record<string, unknown>[][] = []
  const reconciled: SnapshotFilter[] = []
  const answer = (filters: Record<string, unknown>[]) => {
    const out = new Map<string, SignedEvent>()
    for (const filter of filters) {
      const matched = events.filter((e) => matches(filter, e)).sort(newestFirst)
      // A list's `limit` counts its first records; their changes come with them.
      const firsts = matched.filter((e) => matchesSnapshotFilter(without(filter), e))
      const kept = typeof filter.limit === 'number' ? firsts.slice(0, filter.limit) : firsts
      const keptAt = new Set(kept.map((e) => `${e.kind}:${e.pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1]}`))
      const changes = matched.filter((e) => !firsts.includes(e) && keptAt.has(e.tags.find((t) => t[0] === 'a')?.[1] ?? ''))
      for (const e of [...kept, ...changes]) out.set(e.id, e)
    }
    return [...out.values()]
  }
  return {
    plain,
    reconciled,
    /** Plain reads that were not a fetch by id. */
    asked: () => plain.filter((filters) => !filters.every((f) => 'ids' in f)),
    fetchedIds: () => plain.filter((filters) => filters.every((f) => 'ids' in f)).flatMap((filters) => filters.flatMap((f) => f.ids as string[])),
    ask: vi.fn(async (filters: Record<string, unknown>[]) => {
      plain.push(filters)
      return { ok: true, events: answer(filters) }
    }),
    reconcile: vi.fn(async (filter: SnapshotFilter, held: readonly { id: string }[]): Promise<ReconcileOutcome> => {
      reconciled.push(filter)
      const set = new Set(events.filter((e) => matches(filter, e)).map((e) => e.id))
      const holds = new Set(held.map((h) => h.id))
      return { ok: true, need: [...set].filter((id) => !holds.has(id)), have: [...holds].filter((id) => !set.has(id)) }
    }),
  }
}

async function copyHolding(filters: Record<string, unknown>[], events: SignedEvent[]) {
  const copy = createEventSnapshot({ storage: memorySnapshotStorage(), scope: 'test', version: 1 })
  await copy.ready
  copy.absorb(filters as SnapshotFilter[], events)
  return copy
}

const options = (relay: ReturnType<typeof fakeRelay>, keep = vi.fn()) => ({
  relayUrl: 'wss://relay',
  speaksNip77: () => true,
  reconcile: relay.reconcile,
  ask: relay.ask,
  keep,
})

describe('a reopen catches a question up from the copy (THE-6)', () => {
  const room = 'room-1'
  const asked = [{ kinds: [9], '#h': [room] }]

  it('downloads only the message that arrived while Peek was closed, and answers the whole room', async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding(asked, before)
    const arrived = event(9, [['h', room]], 2_000)
    const relay = fakeRelay([...before, arrived])

    const answer = await catchUpFromCopy(copy, asked, options(relay))

    expect(relay.asked()).toEqual([])
    expect(relay.fetchedIds()).toEqual([arrived.id])
    expect(answer?.ok).toBe(true)
    expect(answer?.events.map((e) => e.id)).toEqual([arrived, ...before.slice().reverse()].map((e) => e.id))
  })

  it('leaves out a message deleted while Peek was closed, and the copy no longer holds it', async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding(asked, before)
    const [deleted, ...kept] = before
    const relay = fakeRelay(kept)

    const answer = await catchUpFromCopy(copy, asked, options(relay))

    expect(answer?.events.map((e) => e.id)).not.toContain(deleted.id)
    expect(answer?.events).toHaveLength(19)
    expect(copy.held(asked[0] as SnapshotFilter)?.map((e) => e.id)).not.toContain(deleted.id)
  })

  it('drops a whole team the person can no longer read', async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding(asked, before)
    const relay = fakeRelay([])

    const answer = await catchUpFromCopy(copy, asked, options(relay))

    expect(answer).toEqual({ ok: true, events: [] })
    expect(copy.held(asked[0] as SnapshotFilter)).toEqual([])
  })

  it("catches up a hundred files' comments as one question, each still answered to its own limit", async () => {
    const files = Array.from({ length: 100 }, (_, i) => `30851:${ME}:issue-${i}`)
    const perFile = files.map((a) => ({ kinds: [1111], '#a': [a], limit: 200 }))
    const comments = files.flatMap((a, i) => [event(1111, [['a', a]], 1_000 + i), event(1111, [['a', a]], 1_500 + i)])
    const copy = await copyHolding(perFile, comments)
    const fresh = event(1111, [['a', files[7]]], 3_000)
    const relay = fakeRelay([...comments, fresh])

    const answer = await catchUpFromCopy(copy, perFile, options(relay))

    expect(relay.reconcile).toHaveBeenCalledTimes(1)
    expect(relay.reconciled[0]['#a']).toHaveLength(100)
    expect(relay.asked()).toEqual([])
    expect(relay.fetchedIds()).toEqual([fresh.id])
    expect(answer?.events).toHaveLength(201)
  })

  it("answers each packed file only its newest events up to its limit when one grew past it while away", async () => {
    const files = [`30851:${ME}:one`, `30851:${ME}:two`]
    const perFile = files.map((a) => ({ kinds: [1111], '#a': [a], limit: 10 }))
    const held = files.flatMap((a) => Array.from({ length: 9 }, (_, i) => event(1111, [['a', a]], 1_000 + i)))
    const copy = await copyHolding(perFile, held)
    const flood = Array.from({ length: 5 }, (_, i) => event(1111, [['a', files[0]]], 2_000 + i))
    const relay = fakeRelay([...held, ...flood])

    const answer = await catchUpFromCopy(copy, perFile, options(relay))

    const first = answer!.events.filter((e) => e.tags[0][1] === files[0])
    expect(first).toHaveLength(10)
    expect(first.slice(0, 5).map((e) => e.id)).toEqual(flood.slice().reverse().map((e) => e.id))
    expect(answer!.events.filter((e) => e.tags[0][1] === files[1])).toHaveLength(9)
  })

  it('asks a packed file that grew by hundreds while away by its window, never downloading all of it', async () => {
    const files = [`30851:${ME}:one`, `30851:${ME}:two`]
    const perFile = files.map((a) => ({ kinds: [1111], '#a': [a], limit: 10 }))
    const held = files.flatMap((a) => Array.from({ length: 9 }, (_, i) => event(1111, [['a', a]], 1_000 + i)))
    const copy = await copyHolding(perFile, held)
    const flood = Array.from({ length: 500 }, (_, i) => event(1111, [['a', files[0]]], 2_000 + i))
    const relay = fakeRelay([...held, ...flood])

    const answer = await catchUpFromCopy(copy, perFile, options(relay))

    expect(relay.fetchedIds()).toEqual([])
    const first = answer!.events.filter((e) => e.tags[0][1] === files[0])
    expect(first.map((e) => e.id)).toEqual(flood.slice(-10).reverse().map((e) => e.id))
    expect(answer!.events.filter((e) => e.tags[0][1] === files[1])).toHaveLength(9)
  })

  it("catches up forty files' newest comment as one question when none had one, downloading only the comment made while Peek was closed (THE-22)", async () => {
    // The Desk's topic activity asks each listed file for its newest comment; on Miky's Desk 372 of 407 answer nothing.
    const files = Array.from({ length: 40 }, (_, i) => `30851:${ME}:issue-${i}`)
    const newest = files.map((a) => ({ kinds: [1111], '#A': [a], limit: 1 }))
    const copy = await copyHolding(newest, [])
    const fresh = event(1111, [['A', files[3]]], 3_000)
    const relay = fakeRelay([fresh])

    const answer = await catchUpFromCopy(copy, newest, options(relay))

    expect(relay.reconcile).toHaveBeenCalledTimes(1)
    expect(relay.reconciled[0]['#A']).toHaveLength(40)
    expect(relay.asked()).toEqual([])
    expect(relay.fetchedIds()).toEqual([fresh.id])
    expect(answer?.events.map((e) => e.id)).toEqual([fresh.id])
  })

  it('asks a question the copy holds too little of as before, beside the catch-up, and keeps its answer', async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const profile = { kinds: [0], authors: [ME] }
    const copy = await copyHolding(asked, before)
    const relay = fakeRelay([...before, event(0, [], 500)])
    const keep = vi.fn()

    const answer = await catchUpFromCopy(copy, [...asked, profile], options(relay, keep))

    expect(relay.asked()).toEqual([[profile]])
    expect(keep).toHaveBeenCalledWith([profile], [expect.objectContaining({ kind: 0 })])
    expect(answer?.events).toHaveLength(21)
  })

  describe("the workspace's project list (SPEC §6.13), which lists each team's projects (THE-11)", () => {
    const projectList = { fields: 'newest', kinds: [30850] }
    const project = (i: number, at: number) => event(30850, [['d', `p${i}`], ['buzz-channel', `team-${i % 3}`]], at)

    it('downloads none of it again on a reopen with nothing new, and answers every project', async () => {
      const projects = Array.from({ length: 20 }, (_, i) => project(i, 1_000 + i))
      const copy = await copyHolding([projectList], projects)
      const relay = fakeRelay(projects)

      const answer = await catchUpFromCopy(copy, [projectList], options(relay))

      expect(relay.asked()).toEqual([])
      expect(relay.fetchedIds()).toEqual([])
      expect(relay.reconciled).toEqual([projectList])
      expect(answer?.events.map((e) => e.id).sort()).toEqual(projects.map((e) => e.id).sort())
    })

    it('downloads only a project made while Peek was closed, and lists it with the rest', async () => {
      const projects = Array.from({ length: 20 }, (_, i) => project(i, 1_000 + i))
      const copy = await copyHolding([projectList], projects)
      const made = project(20, 2_000)
      const relay = fakeRelay([...projects, made])

      const answer = await catchUpFromCopy(copy, [projectList], options(relay))

      expect(relay.asked()).toEqual([])
      expect(relay.fetchedIds()).toEqual([made.id])
      expect(answer?.events.map((e) => e.id)).toContain(made.id)
      expect(answer?.events).toHaveLength(21)
    })

    it('leaves out a project deleted while Peek was closed', async () => {
      const projects = Array.from({ length: 20 }, (_, i) => project(i, 1_000 + i))
      const copy = await copyHolding([projectList], projects)
      const [gone, ...kept] = projects
      const relay = fakeRelay(kept)

      const answer = await catchUpFromCopy(copy, [projectList], options(relay))

      expect(relay.asked()).toEqual([])
      expect(answer?.events.map((e) => e.id)).not.toContain(gone.id)
      expect(answer?.events).toHaveLength(19)
    })

    it("catches each team's file list up as it was asked, never as one list of both teams", async () => {
      const lists = ['team-a', 'team-b'].map((team) => ({ fields: 'newest', kinds: [30850], '#h': [team] }))
      const files = lists.flatMap((list) =>
        Array.from({ length: 20 }, (_, i) => event(30850, [['d', `${list['#h'][0]}-${i}`], ['h', list['#h'][0]]], 1_000 + i)),
      )
      const copy = createEventSnapshot({ storage: memorySnapshotStorage(), scope: 'test', version: 1 })
      await copy.ready
      for (const list of lists) copy.absorb([list as SnapshotFilter], files.filter((e) => e.tags[1][1] === list['#h'][0]))
      const relay = fakeRelay(files)

      const answer = await catchUpFromCopy(copy, lists, options(relay))

      expect(relay.asked()).toEqual([])
      expect(relay.reconciled).toEqual(expect.arrayContaining(lists))
      expect(relay.reconciled).toHaveLength(2)
      expect(answer?.events).toHaveLength(40)
    })
  })

  /*
    A team's listing asks the newest version of each file it shows, one list per file (`#d`, `limit` 1), all in one
    read: as Miky on 28 Nov a reopened team read 164 KB of them in full, each list holding one file, too few to catch
    up alone (THE-19).
  */
  describe("a team's listing, one list per file it shows (THE-19)", () => {
    const d = (i: number) => `file-${i}`
    const perFile = Array.from({ length: 30 }, (_, i) => ({ fields: 'newest', kinds: [30840], authors: [ME], '#d': [d(i)], limit: 1 }))
    const version = (i: number, at: number) => event(30840, [['d', d(i)]], at)

    it('downloads only the file that changed while Peek was closed, and answers every file at its newest', async () => {
      const files = perFile.map((_, i) => version(i, 1_000 + i))
      const copy = await copyHolding(perFile, files)
      const edited = version(7, 3_000)
      const relay = fakeRelay([...files.filter((_, i) => i !== 7), edited])

      const answer = await catchUpFromCopy(copy, perFile, options(relay))

      expect(relay.asked()).toEqual([])
      expect(relay.reconcile).toHaveBeenCalledTimes(1)
      expect(relay.fetchedIds()).toEqual([edited.id])
      expect(answer?.events).toHaveLength(30)
      expect(answer?.events.map((e) => e.id)).toContain(edited.id)
      expect(answer?.events.map((e) => e.id)).not.toContain(files[7].id)
    })

    it('catches up a list of three files too, downloading none of them again', async () => {
      const few = perFile.slice(0, 3)
      const files = few.map((_, i) => version(i, 1_000 + i))
      const copy = await copyHolding(few, files)
      const relay = fakeRelay(files)

      const answer = await catchUpFromCopy(copy, few, options(relay))

      expect(relay.asked()).toEqual([])
      expect(relay.fetchedIds()).toEqual([])
      expect(answer?.events).toHaveLength(3)
    })

    it('asks the lists of files the copy never held as before', async () => {
      const files = perFile.map((_, i) => version(i, 1_000 + i))
      const copy = await copyHolding([], [])
      const relay = fakeRelay(files)

      expect(await catchUpFromCopy(copy, perFile, options(relay))).toBeNull()
      expect(relay.reconcile).not.toHaveBeenCalled()
    })
  })

  describe('a read of many lists of other kinds and authors, as the Desk asks its files on a reopen (THE-22)', () => {
    const OTHER = 'b'.repeat(64)
    const topicList = (i: number) => ({ fields: 'newest', kinds: [30840], authors: [ME], '#d': [`topic-${i}`], limit: 1 })
    const issueList = (i: number) => ({ fields: 'newest', kinds: [30851], authors: [OTHER], '#d': [`issue-${i}`], limit: 1 })
    const lists = [0, 1, 2].flatMap((i) => [topicList(i), issueList(i)])
    const topic = (i: number) => event(30840, [['d', `topic-${i}`]], 1_000 + i)
    // An issue's first record names its topic: that never makes it the topic's.
    const issue = (i: number) => ({ ...event(30851, [['d', `issue-${i}`], ['a', `30840:${ME}:topic-${i}`]], 1_100 + i), pubkey: OTHER })
    const change = (i: number, at: number) => event(1851, [['a', `30851:${OTHER}:issue-${i}`], ['field', 'status']], at)

    async function reopen() {
      const topics = [0, 1, 2].map(topic)
      const issues = [0, 1, 2].map(issue)
      const held = change(1, 1_200)
      const copy = createEventSnapshot({ storage: memorySnapshotStorage(), scope: 'test', version: 1 })
      await copy.ready
      // Each list as the relay answered it on the visit before.
      for (const i of [0, 1, 2]) {
        copy.absorb([topicList(i) as SnapshotFilter], [topics[i]])
        copy.absorb([issueList(i) as SnapshotFilter], i === 1 ? [issues[i], held] : [issues[i]])
      }
      return { copy, topics, issues, held }
    }

    it('catches them all up as one question, downloading only what changed while Peek was closed', async () => {
      const { copy, topics, issues, held } = await reopen()
      const moved = change(2, 2_000)
      // While Peek was closed: issue 2 moved, and topic 0 was deleted.
      const relay = fakeRelay([...topics.slice(1), ...issues, held, moved])

      const answer = await catchUpFromCopy(copy, lists, options(relay))

      expect(relay.reconcile).toHaveBeenCalledTimes(1)
      expect(relay.asked()).toEqual([])
      expect(relay.fetchedIds()).toEqual([moved.id])
      const ids = answer?.events.map((e) => e.id)
      expect(ids).toEqual(expect.arrayContaining([...topics.slice(1), ...issues, held, moved].map((e) => e.id)))
      expect(ids).not.toContain(topics[0].id)
    })

    it('leaves each list in the copy holding only its own file and changes', async () => {
      const { copy, topics, issues, held } = await reopen()
      const moved = change(2, 2_000)
      const relay = fakeRelay([...topics.slice(1), ...issues, held, moved])

      await catchUpFromCopy(copy, lists, options(relay))

      const holds = (list: Record<string, unknown>) => (copy.held(list as SnapshotFilter) ?? []).map((e) => e.id).sort()
      expect(holds(issueList(2))).toEqual([issues[2].id, moved.id].sort())
      expect(holds(issueList(1))).toEqual([issues[1].id, held.id].sort())
      expect(holds(topicList(1))).toEqual([topics[1].id])
      expect(holds(topicList(0))).toEqual([])
    })

    it("compares once more when the person's quota refused it, never downloading the lists in full (THE-15)", async () => {
      const { copy, topics, issues, held } = await reopen()
      const relay = fakeRelay([...topics, ...issues, held])
      relay.reconcile.mockResolvedValueOnce({ ok: false, reason: 'refused', message: 'rate-limited: quota exceeded' })

      const answer = await catchUpFromCopy(copy, lists, options(relay))

      expect(relay.reconcile).toHaveBeenCalledTimes(2)
      expect(relay.asked()).toEqual([])
      expect(relay.fetchedIds()).toEqual([])
      expect(answer?.events).toHaveLength(7)
    })

    it('asks each list as it was put when the relay will not compare them together', async () => {
      const { copy, topics, issues, held } = await reopen()
      const relay = fakeRelay([...topics, ...issues, held])
      relay.reconcile.mockResolvedValueOnce({ ok: false, reason: 'refused', message: 'invalid: too many kinds' })

      const answer = await catchUpFromCopy(copy, lists, options(relay))

      expect(relay.asked()).toEqual([lists])
      expect(answer?.events).toHaveLength(7)
    })
  })

  it('asks a list cut by its limit plainly, though the copy holds the whole list: files past the cut are not its answer', async () => {
    const whole = { fields: 'newest', kinds: [9], '#h': [room] }
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding([whole], before)
    const relay = fakeRelay(before)

    expect(await catchUpFromCopy(copy, [{ ...whole, limit: 10 }], options(relay))).toBeNull()
    expect(relay.reconcile).not.toHaveBeenCalled()
  })

  it("asks a list read the copy never answered plainly: its events alone do not say what it lists", async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding(asked, before)
    const relay = fakeRelay(before)
    const list = { fields: 'newest', kinds: [9], '#h': [room] }

    expect(await catchUpFromCopy(copy, [list], options(relay))).toBeNull()
    expect(relay.reconcile).not.toHaveBeenCalled()
  })

  it('leaves every question to be asked as before when the relay does not speak NIP-77', async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding(asked, before)
    const relay = fakeRelay(before)

    expect(await catchUpFromCopy(copy, asked, { ...options(relay), speaksNip77: () => false })).toBeNull()
    expect(relay.reconcile).not.toHaveBeenCalled()
    expect(relay.ask).not.toHaveBeenCalled()
  })

  it("answers the relay's refusal when fetching what is missing is refused", async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding(asked, before)
    const relay = fakeRelay([...before, event(9, [['h', room]], 2_000)])
    relay.ask.mockResolvedValue({ ok: false, events: [], reason: 'restricted: not a member' } as never)

    expect(await catchUpFromCopy(copy, asked, options(relay))).toEqual({ ok: false, events: [], reason: 'restricted: not a member' })
  })
})

describe('a reopen asks first what is new, and compares in full after (THE-22)', () => {
  // A room of its own per test: a page load compares each team's roster once.
  let rooms = 0
  let room = ''
  let asked: Record<string, unknown>[] = []
  let rosterQ: Record<string, unknown> = {}
  beforeEach(() => {
    room = `room-q${++rooms}`
    asked = [{ kinds: [9], '#h': [room] }]
    rosterQ = { kinds: [39002], '#d': [room] }
  })
  // The room last had a whole answer at 5 000 s: what is newer, less the margin, is asked from 3 200 s.
  const quick = (later = vi.fn()) => ({ quickSince: () => 5_000, later, member: ME })
  // The room's roster, naming these people: compared in full before the room is asked quickly.
  const roster = (...members: string[]) => event(39002, [['d', room], ...members.map((p) => ['p', p])], 900)
  const notRoster = (filters: Record<string, unknown>[]) => !filters.some((f) => (f.kinds as number[])?.includes(39002))

  it('asks a room only for what is newer than its last whole answer, compares nothing now, and answers the whole room', async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding([...asked, rosterQ], [...before, roster(ME)])
    const arrived = event(9, [['h', room]], 4_500)
    const relay = fakeRelay([...before, arrived, roster(ME)])
    const later = vi.fn()

    const answer = await catchUpFromCopy(copy, asked, { ...options(relay), ...quick(later) })

    expect(relay.reconciled.filter((f) => notRoster([f]))).toEqual([])
    expect(relay.plain.filter(notRoster)).toEqual([[{ kinds: [9], '#h': [room], since: 3_200 }]])
    expect(answer?.events.map((e) => e.id)).toEqual([arrived, ...before.slice().reverse()].map((e) => e.id))
    expect(copy.held(asked[0] as SnapshotFilter)?.map((e) => e.id)).toContain(arrived.id)
    expect(later).toHaveBeenCalledWith(asked)
  })

  it('shows nothing more of a team the person was removed from while Peek was closed', async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding([...asked, rosterQ], [...before, roster(ME)])
    // Removed: the roster no longer names them, and the relay leaves the team's messages out of their reads.
    const relay = fakeRelay([roster('b'.repeat(64))])
    const later = vi.fn()

    const answer = await catchUpFromCopy(copy, asked, { ...options(relay), ...quick(later), smallestHeld: 1 })

    expect(answer?.events.filter((e) => e.kind === 9)).toEqual([])
    expect(copy.held(asked[0] as SnapshotFilter)).toEqual([])
    expect(later).not.toHaveBeenCalled()
  })

  it('compares a room at once when more arrived while away than its window shows, so no message is left out between', async () => {
    const window = [{ kinds: [9], '#h': [room], limit: 5 }]
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding([...window, rosterQ], [...before, roster(ME)])
    const arrived = Array.from({ length: 8 }, (_, i) => event(9, [['h', room]], 4_000 + i))
    const relay = fakeRelay([...before, ...arrived, roster(ME)])
    const later = vi.fn()

    const answer = await catchUpFromCopy(copy, window, { ...options(relay), ...quick(later), smallestHeld: 1 })

    expect(relay.reconciled.filter((f) => notRoster([f])).map((f) => f['#h'])).toEqual([[room]])
    expect(answer?.events.map((e) => e.id)).toEqual(arrived.slice(-5).reverse().map((e) => e.id))
    expect(later).not.toHaveBeenCalled()
  })

  it("compares who is in a team in full at once: a person removed from it stops seeing the team's roster", async () => {
    const roster = [{ kinds: [39002], '#d': ['team-q'] }]
    const members = event(39002, [['d', 'team-q']], 1_000)
    const copy = await copyHolding(roster, [members])
    const relay = fakeRelay([])
    const later = vi.fn()

    const answer = await catchUpFromCopy(copy, roster, { ...options(relay), ...quick(later), smallestHeld: 1 })

    expect(relay.reconciled.map((f) => f.kinds)).toEqual([[39002]])
    expect(answer).toEqual({ ok: true, events: [] })
    expect(later).not.toHaveBeenCalled()
  })

  it('still shows a message deleted while Peek was closed, until the comparison after drops it', async () => {
    const before = Array.from({ length: 20 }, (_, i) => event(9, [['h', room]], 1_000 + i))
    const copy = await copyHolding([...asked, rosterQ], [...before, roster(ME)])
    const [deleted, ...kept] = before
    const relay = fakeRelay([...kept, roster(ME)])
    let after: Record<string, unknown>[] = []

    const first = await catchUpFromCopy(copy, asked, { ...options(relay), ...quick(vi.fn((filters) => (after = filters))) })
    expect(first?.events.map((e) => e.id)).toContain(deleted.id)

    const compared = await catchUpFromCopy(copy, after, options(relay))
    expect(compared?.events.map((e) => e.id)).not.toContain(deleted.id)
    expect(copy.held(asked[0] as SnapshotFilter)?.map((e) => e.id)).not.toContain(deleted.id)
  })
})
