/**
 * The newest event of each of many files, in a few filters rather than one per file (PEE-109). The order of Initiatives
 * asks for it: 916 filters on Miky's workspace, 73 events in answer, and the relay answers a request's filters one after
 * another (6.5–11 s for 783 on 18 December, 1.8–2.1 s for the same files at a hundred to a filter).
 *
 * A filter over many files is answered newest first, so every file in its page has its newest event there; only the files
 * that are not in a full page are asked again, without the busy ones that filled it. The answer is the one the filters
 * would have had one by one, so whoever asked, and the copy on the device, cannot tell the difference.
 */
import type { SignedEvent } from '@estiva-app/protocol'

type Filter = Record<string, unknown>
type Answer = { ok: boolean; events: SignedEvent[]; reason?: string }

/** Files to one filter: the relay reads this many values of a tag at once, as interop's reads ask it. */
export const FILES_PER_FILTER = 100
/** Events to one page: enough to find most files in it, and few enough that a busy one does not send all its comments. */
export const EVENTS_PER_PAGE = 50
/** After this many pages the files still not found are asked one by one: each page finds at least one file, maybe no more. */
const PAGES_AT_MOST = 4

/** A filter asking the one newest event that names one value: its kinds, the tag and the value, or null for any other. */
function newestNaming(filter: Filter): { kinds: number[]; tag: string; value: string } | null {
  const tag = Object.keys(filter).find((key) => key.startsWith('#'))
  const values = tag ? filter[tag] : null
  if (!tag || filter.limit !== 1 || !Array.isArray(filter.kinds) || Object.keys(filter).length !== 3) return null
  return Array.isArray(values) && values.length === 1 && typeof values[0] === 'string' ? { kinds: filter.kinds as number[], tag, value: values[0] } : null
}

const newestFirst = (a: SignedEvent, b: SignedEvent) => b.created_at - a.created_at || (a.id < b.id ? -1 : 1)

/** `filters` asked through `ask`, those of one shape together. A refused page refuses the whole: never a part of an answer. */
export async function askNewestOfEach(filters: Filter[], ask: (filters: Filter[]) => Promise<Answer>): Promise<Answer> {
  const alone: Filter[] = []
  const shapes = new Map<string, { kinds: number[]; tag: string; left: Set<string> }>()
  for (const filter of filters) {
    const one = newestNaming(filter)
    if (!one) {
      alone.push(filter)
      continue
    }
    const key = JSON.stringify([one.kinds, one.tag])
    const shape = shapes.get(key) ?? { kinds: one.kinds, tag: one.tag, left: new Set<string>() }
    shape.left.add(one.value)
    shapes.set(key, shape)
  }
  // Nothing to put together: asked as it came.
  if (filters.length - alone.length <= shapes.size) return ask(filters)

  const events = new Map<string, SignedEvent>()
  for (let page = 0; ; page++) {
    const each = page >= PAGES_AT_MOST ? 1 : FILES_PER_FILTER
    const limit = each === 1 ? 1 : EVENTS_PER_PAGE
    const asked = [...shapes.values()].flatMap((shape) => {
      const values = [...shape.left]
      return Array.from({ length: Math.ceil(values.length / each) }, (_, i) => ({ shape, values: values.slice(i * each, (i + 1) * each) }))
    })
    const others = page === 0 ? alone : []
    if (asked.length + others.length === 0) return { ok: true, events: [...events.values()] }
    const answer = await ask([...others, ...asked.map(({ shape, values }) => ({ kinds: shape.kinds, [shape.tag]: values, limit }))])
    if (!answer.ok) return answer
    if (others.length > 0) for (const event of answer.events) if (others.some((filter) => couldAnswer(filter, event))) events.set(event.id, event)
    for (const { shape, values } of asked) {
      const name = shape.tag.slice(1)
      const among = new Set(values)
      const namedBy = (event: SignedEvent) => event.tags.filter((tag) => tag[0] === name && among.has(tag[1])).map((tag) => tag[1])
      // The request's other filters answer here too: this one's own page is the newest of what it matches.
      const own = answer.events.filter((event) => shape.kinds.includes(event.kind) && namedBy(event).length > 0).sort(newestFirst).slice(0, limit)
      const found = new Set<string>()
      for (const event of own)
        for (const value of namedBy(event)) {
          if (found.has(value)) continue
          found.add(value)
          events.set(event.id, event)
        }
      // A page that is not full holds everything there is: a file not in it has no such event.
      for (const value of own.length < limit ? values : found) shape.left.delete(value)
      if (each === 1) for (const value of values) shape.left.delete(value)
    }
  }
}

/** Whether an event may be an answer to a filter asked as it came, by kind and tag: enough to leave out a shared page's extras. */
function couldAnswer(filter: Filter, event: SignedEvent): boolean {
  if (Array.isArray(filter.kinds) && !filter.kinds.includes(event.kind)) return false
  return Object.entries(filter).every(
    ([key, values]) => !key.startsWith('#') || !Array.isArray(values) || event.tags.some((tag) => tag[0] === key.slice(1) && values.includes(tag[1])),
  )
}
