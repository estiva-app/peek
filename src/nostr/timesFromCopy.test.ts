// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileTimes, SignedEvent } from '@estiva-app/protocol'
import { clearTimesCopy, KIND_CHANGE, resetTimesCopyForTest, timesFromCopy, type TimesFromCopyOptions } from './timesFromCopy'

/*
  A relay in miniature: it answers the times read as SPEC §6.13 says (one row per first record the filter picks, each
  field's current change, `member:<P>` left out) and a plain read by kinds, `#a`, `#d`, `authors` and `since`. A row
  kept on the device and caught up must equal the row the relay answers in full at the same moment.
*/
const ME = 'a'.repeat(64)
const RELAY = 'wss://relay'
const TEAM = 'team-1'
const PROJECT = `30850:${ME}:p1`
const T0 = 1_790_000_000

let events: SignedEvent[] = []
let clock = T0
let seq = 0

const id = () => (seq++).toString(16).padStart(64, '0')
function file(kind: number, d: string, at: number, under = PROJECT, h = TEAM): SignedEvent {
  const event = { id: id(), pubkey: ME, created_at: at, kind, tags: [['d', d], ['h', h], ['a', under]], content: '', sig: '' }
  events.push(event)
  return event
}
function change(address: string, fields: string[], at: number, h = TEAM): SignedEvent {
  const event = { id: id(), pubkey: ME, created_at: at, kind: KIND_CHANGE, tags: [['a', address], ['h', h], ...fields.map((f) => ['set', f, 'x'])], content: '', sig: '' }
  events.push(event)
  return event
}
const address = (event: SignedEvent) => `${event.kind}:${event.pubkey}:${event.tags.find((t) => t[0] === 'd')![1]}`
const tag = (event: SignedEvent, name: string) => event.tags.filter((t) => t[0] === name).map((t) => t[1])

function matches(filter: Record<string, unknown>, event: SignedEvent): boolean {
  if (Array.isArray(filter.kinds) && !filter.kinds.includes(event.kind)) return false
  if (Array.isArray(filter.authors) && !filter.authors.includes(event.pubkey)) return false
  if (typeof filter.since === 'number' && event.created_at < filter.since) return false
  for (const name of ['a', 'd', 'h', 'A']) {
    const values = filter[`#${name}`]
    if (Array.isArray(values) && !tag(event, name).some((value) => values.includes(value))) return false
  }
  return true
}

function relayTimes(filters: Record<string, unknown>[]): FileTimes[] {
  const rows: FileTimes[] = []
  for (const filter of filters) {
    const { fields: _f, limit, ...picking } = filter
    const roots = events.filter((event) => event.kind !== KIND_CHANGE && matches(picking, event) && tag(event, 'a')[0] !== undefined)
    // The relay picks by the first `a` (§6.7): the file it sits under.
    const under = (picking['#a'] as string[] | undefined) ?? null
    const picked = roots.filter((root) => !under || under.includes(tag(root, 'a')[0]!)).sort((x, y) => y.created_at - x.created_at)
    for (const root of typeof limit === 'number' ? picked.slice(0, limit) : picked) {
      const a = address(root)
      const current = new Map<string, SignedEvent>()
      for (const c of events.filter((e) => e.kind === KIND_CHANGE && tag(e, 'a')[0] === a).sort((x, y) => x.created_at - y.created_at))
        for (const f of tag(c, 'set')) if (!f!.startsWith('member:')) current.set(f!, c)
      const byChange = new Map<string, { id: string; created_at: number; fields: string[] }>()
      for (const [f, c] of current) {
        const entry = byChange.get(c.id) ?? { id: c.id, created_at: c.created_at, fields: [] }
        entry.fields.push(f)
        byChange.set(c.id, entry)
      }
      rows.push({ a, created_at: root.created_at, h: tag(root, 'h')[0] ?? null, under: tag(root, 'a')[0], changes: [...byChange.values()] })
    }
  }
  return rows
}

/** A row's changes compared as sets: the order the relay lists them in says nothing. */
const shape = (rows: FileTimes[]) =>
  rows
    .map((row) => ({ ...row, changes: row.changes.map((c) => ({ ...c, fields: [...c.fields].sort() })).sort((x, y) => (x.id < y.id ? -1 : 1)) }))
    .sort((x, y) => (x.a < y.a ? -1 : 1))

let roster: string[] = [ME]
const options = (): TimesFromCopyOptions & { whole: ReturnType<typeof vi.fn>; plain: ReturnType<typeof vi.fn> } => ({
  whole: vi.fn(async (filters: Record<string, unknown>[]) => relayTimes(filters)),
  plain: vi.fn(async (filters: Record<string, unknown>[]) => ({ ok: true, events: events.filter((e) => filters.some((f) => matches(f, e))) })),
  rosters: vi.fn(async (teams: string[]) => ({
    ok: true,
    events: teams.map((team) => ({ id: id(), pubkey: 'f'.repeat(64), created_at: T0, kind: 39002, tags: [['d', team], ...roster.map((p) => ['p', p])], content: '', sig: '' })),
  })),
  now: () => clock,
})

const UNDER = { fields: 'times', kinds: [30842, 30851], '#a': [PROJECT], limit: 1000 }

/** A new page load: what this page kept in memory is gone, what the device kept is read again. */
function reload() {
  resetTimesCopyForTest()
}

beforeEach(() => {
  events = []
  clock = T0
  seq = 0
  roster = [ME]
  localStorage.clear()
  resetTimesCopyForTest()
})
afterEach(() => localStorage.clear())

describe('the times read on a reopen (THE-21)', () => {
  it('answers a question asked before without asking the times read again, the same as the relay would answer it now', async () => {
    const issue = file(30851, 'i1', T0 - 500)
    change(`30851:${ME}:i1`, ['title', 'status'], T0 - 400)
    file(30842, 'doc1', T0 - 300)
    const first = options()
    await timesFromCopy(RELAY, ME, [UNDER], first)
    expect(first.whole).toHaveBeenCalledTimes(1)

    // While Peek was closed: a status change, a text-only edit, a new issue with a change, a member added.
    clock = T0 + 3_600
    change(address(issue), ['status'], T0 + 1_000)
    change(`30842:${ME}:doc1`, ['description'], T0 + 1_100)
    file(30851, 'i2', T0 + 1_200)
    change(`30851:${ME}:i2`, ['title', 'deleted'], T0 + 1_300)
    change(address(issue), [`member:${'b'.repeat(64)}`], T0 + 1_400)
    reload()
    const again = options()
    const rows = await timesFromCopy(RELAY, ME, [UNDER], again)

    expect(again.whole).not.toHaveBeenCalled()
    expect(shape(rows)).toEqual(shape(relayTimes([UNDER])))
    // Only what is newer than the last whole answer, less the margin, went on the wire.
    for (const [asked] of again.plain.mock.calls) for (const filter of asked as Record<string, unknown>[]) expect(filter.since).toBe(T0 - 1_800)
  })

  it('keeps a field on its newest change when the quick read brings back older changes it already passed', async () => {
    const issue = file(30851, 'i1', T0 - 900)
    change(address(issue), ['status'], T0 - 600)
    change(address(issue), ['status', 'title'], T0 - 300)
    await timesFromCopy(RELAY, ME, [UNDER], options())
    clock = T0 + 60
    reload()
    const again = options()
    const rows = await timesFromCopy(RELAY, ME, [UNDER], again)
    expect(again.whole).not.toHaveBeenCalled()
    expect(shape(rows)).toEqual(shape(relayTimes([UNDER])))
  })

  it('asks the times read in full when the roster of a held row’s team no longer names the person', async () => {
    file(30851, 'i1', T0 - 500)
    await timesFromCopy(RELAY, ME, [UNDER], options())
    roster = ['c'.repeat(64)]
    reload()
    const again = options()
    await timesFromCopy(RELAY, ME, [UNDER], again)
    expect(again.whole).toHaveBeenCalledTimes(1)
    expect(again.plain).not.toHaveBeenCalled()
  })

  it('asks the times read in full when the team’s newest roster drops the person, though an older one still names them', async () => {
    file(30851, 'i1', T0 - 500)
    await timesFromCopy(RELAY, ME, [UNDER], options())
    reload()
    const again = options()
    const roster = (at: number, members: string[]) => ({ id: id(), pubkey: 'f'.repeat(64), created_at: at, kind: 39002, tags: [['d', TEAM], ...members.map((p) => ['p', p])], content: '', sig: '' })
    again.rosters = vi.fn(async () => ({ ok: true, events: [roster(T0 - 1_000, [ME]), roster(T0 + 100, ['c'.repeat(64)])] }))
    await timesFromCopy(RELAY, ME, [UNDER], again)
    expect(again.whole).toHaveBeenCalledTimes(1)
    expect(again.plain).not.toHaveBeenCalled()
  })

  it('asks in full again when the rows reach the filter’s limit, where the relay may have left some out', async () => {
    const small = { ...UNDER, limit: 2 }
    file(30851, 'i1', T0 - 500)
    await timesFromCopy(RELAY, ME, [small], options())
    clock = T0 + 60
    file(30851, 'i2', T0 + 10)
    reload()
    const again = options()
    await timesFromCopy(RELAY, ME, [small], again)
    expect(again.whole).toHaveBeenCalledTimes(1)
  })

  it('keeps both of two times reads on their way at once, the later answered first', async () => {
    file(30851, 'i1', T0 - 500)
    file(30840, 't1', T0 - 400, `30850:${ME}:p2`)
    const BY_D = { fields: 'times', kinds: [30840], '#d': ['t1'] }
    const first = options()
    const answers: (() => void)[] = []
    first.whole.mockImplementation(async (filters: Record<string, unknown>[]) => {
      await new Promise<void>((resolve) => answers.push(resolve))
      return relayTimes(filters)
    })
    const under = timesFromCopy(RELAY, ME, [UNDER], first)
    const byD = timesFromCopy(RELAY, ME, [BY_D], first)
    for (let i = 0; i < 50 && answers.length < 2; i++) await Promise.resolve()
    expect(answers).toHaveLength(2)
    answers[1]!()
    await byD
    answers[0]!()
    await under

    reload()
    const again = options()
    await timesFromCopy(RELAY, ME, [UNDER], again)
    await timesFromCopy(RELAY, ME, [BY_D], again)
    expect(again.whole).not.toHaveBeenCalled()
  })

  it('keeps nothing after sign-out, so the next person’s reopen asks in full', async () => {
    file(30851, 'i1', T0 - 500)
    await timesFromCopy(RELAY, ME, [UNDER], options())
    clearTimesCopy({ signOut: true })
    expect(localStorage.getItem('peek.timesCopy')).toBeNull()
    resetTimesCopyForTest()
    const again = options()
    await timesFromCopy(RELAY, ME, [UNDER], again)
    expect(again.whole).toHaveBeenCalledTimes(1)
  })
})
