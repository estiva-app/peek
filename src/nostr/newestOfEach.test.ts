import { describe, expect, it, vi } from 'vitest'
import type { SignedEvent } from '@estiva-app/protocol'
import { askNewestOfEach, EVENTS_PER_PAGE, FILES_PER_FILTER } from './newestOfEach'

type Filter = Record<string, unknown>

const comment = (id: string, file: string, at: number, tag = 'A', kind = 1111): SignedEvent => ({
  id, kind, pubkey: 'p', created_at: at, tags: [[tag, file]], content: '', sig: '',
})

/** A relay: each filter's newest first, up to its limit, and one answer for the request with nothing twice. */
function relayOver(events: SignedEvent[]) {
  const answer = (filter: Filter) => {
    const tag = Object.keys(filter).find((key) => key.startsWith('#'))
    return events
      .filter((e) => (filter.kinds as number[]).includes(e.kind))
      .filter((e) => !tag || e.tags.some((t) => t[0] === tag.slice(1) && (filter[tag] as string[]).includes(t[1])))
      .sort((a, b) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1))
      .slice(0, (filter.limit as number) ?? Infinity)
  }
  return vi.fn(async (filters: Filter[]) => ({ ok: true, events: [...new Map(filters.flatMap(answer).map((e) => [e.id, e])).values()] }))
}

const newestOf = (file: string, tag = 'A', kinds = [1111]): Filter => ({ kinds, [`#${tag}`]: [file], limit: 1 })
const idsOf = (events: SignedEvent[]) => events.map((e) => e.id).sort()

describe('the newest event of each of many files (PEE-109)', () => {
  const files = Array.from({ length: 250 }, (_, i) => `file-${i}`)

  it('answers what one filter per file would, in a few filters', async () => {
    // One file with far more comments than a page holds, newer than everyone else's; a few with one; the rest with none.
    const busy = Array.from({ length: EVENTS_PER_PAGE * 3 }, (_, i) => comment(`busy-${i}`, 'file-3', 10_000 + i))
    const few = [7, 8, 90, 120, 249].flatMap((n) => [comment(`new-${n}`, `file-${n}`, 500 + n), comment(`old-${n}`, `file-${n}`, 100)])
    const other = [comment('o-1', 'file-7', 900, 'O'), comment('o-0', 'file-7', 800, 'O'), comment('message', 'topic', 5, 'A', 9)]
    const held = [...busy, ...few, ...other]
    const filters = [...files.map((f) => newestOf(f)), ...files.map((f) => newestOf(f, 'O')), newestOf('topic', 'A', [1111, 9])]
    const one = await relayOver(held)(filters)
    const ask = relayOver(held)
    const answer = await askNewestOfEach(filters, ask)
    expect(answer.ok).toBe(true)
    expect(idsOf(answer.events)).toEqual(idsOf(one.events))
    expect(answer.events).toHaveLength(8)
    // Two shapes of 250 files and one of a topic; the busy file's page is full, so the files not in it are asked once more.
    expect(ask.mock.calls.map(([asked]) => asked.length)).toEqual([7, 1])
    expect((ask.mock.calls[1][0][0]['#A'] as string[])).toHaveLength(FILES_PER_FILTER - 1)
  })

  it('asks one by one once its pages have each found little, and still misses nothing', async () => {
    const busy = [0, 1, 2, 3, 4, 5].flatMap((n) =>
      Array.from({ length: EVENTS_PER_PAGE }, (_, i) => comment(`b${n}-${i}`, `file-${n}`, 100_000 - n * 1_000 + i)),
    )
    const held = [...busy, comment('quiet', 'file-60', 1)]
    const filters = files.slice(0, 80).map((f) => newestOf(f))
    const ask = relayOver(held)
    const answer = await askNewestOfEach(filters, ask)
    expect(idsOf(answer.events)).toEqual(idsOf((await relayOver(held)(filters)).events))
    expect(ask.mock.calls.map(([asked]) => asked.length)).toEqual([1, 1, 1, 1, 76])
  })

  it('asks any other filter as it came, beside them, and hands back its answer', async () => {
    const held = [comment('a', 'file-1', 2), comment('b', 'file-1', 1), comment('c', 'file-2', 1), comment('d', 'file-9', 3)]
    const all: Filter = { kinds: [1111], '#A': ['file-9', 'file-1'] }
    const answer = await askNewestOfEach([all, newestOf('file-1'), newestOf('file-2')], relayOver(held))
    expect(idsOf(answer.events)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('adds no event a filter beside them did not ask for: one with a limit of two gets two', async () => {
    // Four comments on file-1; file-2's newest is its own. Only the two newest of file-1 were asked for.
    const held = [4, 3, 2, 1].map((at) => comment(`c${at}`, 'file-1', at)).concat(comment('z', 'file-2', 1))
    const filters = [{ kinds: [1111], '#A': ['file-1'], limit: 2 }, newestOf('file-1'), newestOf('file-2')]
    const answer = await askNewestOfEach(filters, relayOver(held))
    expect(idsOf(answer.events)).toEqual(idsOf((await relayOver(held)(filters)).events))
  })

  it('is refused whole when the filter beside them is refused', async () => {
    const all: Filter = { kinds: [9], limit: 500 }
    const relay = relayOver([comment('a', 'file-1', 1)])
    const answer = await askNewestOfEach([all, newestOf('file-1'), newestOf('file-2')], (filters) =>
      filters.includes(all) ? Promise.resolve({ ok: false, events: [], reason: 'busy' }) : relay(filters),
    )
    expect(answer).toEqual({ ok: false, events: [], reason: 'busy' })
  })

  it('never puts together filters that also name an author or a time: each is somebody’s own file, or nothing', async () => {
    // Two people's topics, as a list names them: merged, anyone's file with the same id would pass for theirs.
    const filters: Filter[] = [
      { kinds: [30840], authors: ['ann'], '#d': ['a'], limit: 1, fields: 'newest' },
      { kinds: [30840], authors: ['bob'], '#d': ['b'], limit: 1, fields: 'newest' },
      { kinds: [1111], '#A': ['file-1'], limit: 1, since: 5 },
      { kinds: [1111], '#A': ['file-2'], limit: 1, since: 5 },
    ]
    const ask = relayOver([])
    await askNewestOfEach(filters, ask)
    expect(ask.mock.calls).toEqual([[filters]])
  })

  it('asks as it came when there is nothing to put together', async () => {
    const ask = relayOver([])
    const filters = [newestOf('file-1'), { kinds: [30840], limit: 500 }]
    await askNewestOfEach(filters, ask)
    expect(ask.mock.calls).toEqual([[filters]])
  })

  it('is refused whole when a later page is refused', async () => {
    const busy = Array.from({ length: EVENTS_PER_PAGE }, (_, i) => comment(`busy-${i}`, 'file-3', i))
    const relay = relayOver(busy)
    let asked = 0
    const answer = await askNewestOfEach(files.map((f) => newestOf(f)), (filters) =>
      ++asked === 1 ? relay(filters) : Promise.resolve({ ok: false, events: [], reason: 'busy' }),
    )
    expect(answer).toEqual({ ok: false, events: [], reason: 'busy' })
  })
})
