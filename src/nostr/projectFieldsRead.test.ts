/**
 * Peek's reads of projects, files kept in order like every file (ALO-6, ALL-8, SPEC §6.13): a team's list and the files `[`
 * offers by the relay's list read, the cards under messages by its open read — all of a screen's cards in one read —
 * and `[` finding a project by a word in its current fields. Asserted on the filters that reach the relay.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withAddedApps } from '@/test/addedApps'

const { queryRelay, queryRelayTimes, queryRelayWithMatches, publishSigned, signViaEstivaId } = vi.hoisted(() => ({
  queryRelay: vi.fn(),
  queryRelayTimes: vi.fn<(...args: unknown[]) => Promise<unknown[]>>(async () => []),
  queryRelayWithMatches: vi.fn<(...args: unknown[]) => Promise<{ events: unknown[]; matches: unknown[] }>>(async () => ({ events: [], matches: [] })),
  publishSigned: vi.fn(async () => ({ ok: true })),
  signViaEstivaId: vi.fn(async (event: unknown) => event),
}))

vi.mock('./bridge', () => ({ queryRelay, queryRelayTimes, queryRelayWithMatches, publishSigned, signViaEstivaId }))
// A build with a relay, so its NIP-11 is asked; tests have none by default.
vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))

import {
  deletedProjectsAsViewer,
  fileCandidatesAsViewer,
  forgetUrlShapes,
  resolveFolderContentsAsViewer,
  resolveObjectsAsViewer,
  searchFileReferencesAsViewer,
} from './foreign'
import { forgetSearchedKinds } from './projectFields'
import { relayBudget } from './relayBudget'
import { relayTimes } from '@/test/listRead'

const AUTHOR = 'b38fd2687b17bbde2e8079577cba601936acfe1b731d2d2ba7cdef29a063db46'
const FOLDER = '9c69f247-0000-4000-8000-000000000000'
const A = `30850:${AUTHOR}:6f1c2b3a-0000-4000-8000-00000000aaaa`
const B = `30850:${AUTHOR}:6f1c2b3a-0000-4000-8000-00000000bbbb`
const token = { accessToken: 't', pubkey: AUTHOR } as never

/** The relay's NIP-11 saying it finds projects by a word in their current fields (`file_search`, SPEC §6.13). */
function relaySearchesProjects() {
  const info = { file_search: { types: ['osnova.project'] } }
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => info })))
}

const RELAY = 'cd'.repeat(32)
let seq = 0
const event = (kind: number, tags: string[][], pubkey = AUTHOR) => ({
  id: String(++seq).padStart(64, '0'),
  sig: '',
  pubkey,
  created_at: 1_700_000_000 + seq,
  kind,
  tags,
  content: '',
})
const manifest = {
  ...event(31990, [['d', 'estiva-ship'], ['k', '30850'], ['k', '30851']]),
  content: JSON.stringify({
    name: 'Estiva Ship',
    records: { changeKind: 1851, targetTag: 'a', fieldTag: 'field', valueTag: 'value' },
    projections: { 30850: { widget: 'card', slots: { title: { tag: 'name' } } }, 30851: { widget: 'card', slots: { title: { tag: 'title' } } } },
    actions: [],
  }),
}
/** A team listing two projects, and Ship's manifest for them. */
const world = [
  manifest,
  event(39000, [['d', FOLDER], ['name', 'Launch team']], RELAY),
  event(30890, [['d', FOLDER], ['a', A], ['a', B]], RELAY),
  event(30850, [['d', A.split(':')[2]], ['name', 'Launch'], ['h', FOLDER]]),
  event(30850, [['d', B.split(':')[2]], ['name', 'Roadmap'], ['h', FOLDER]]),
]

/** A relay answering from the world above: kinds, authors, ids and `#`-tags; the rest of a filter is the relay's. */
/** The relay over `events`, its times read included: a deleted file is found by its current changes (SPEC §6.5). */
function answering(events: readonly ReturnType<typeof event>[]) {
  queryRelay.mockImplementation((_url: string, filters: Record<string, unknown>[]) => answerFrom(events, filters))
  queryRelayTimes.mockImplementation(async (_url: unknown, filters: unknown) => relayTimes(events, filters as Record<string, unknown>[]))
}

async function answerFrom(events: readonly ReturnType<typeof event>[], filters: Record<string, unknown>[]) {
  // The list read leaves out a file whose newest `deleted` change is `true`, with its changes (SPEC §6.13).
  const addressOf = (e: ReturnType<typeof event>) => `${e.kind}:${e.pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1]}`
  const isDeleted = (address: string) =>
    events
      .filter((c) => c.kind === 1851 && c.tags.some((t) => t[0] === 'a' && t[1] === address) && c.tags.some((t) => t[0] === 'field' && t[1] === 'deleted'))
      .sort((x, y) => y.created_at - x.created_at)[0]
      ?.tags.find((t) => t[0] === 'value')?.[1] === 'true'
  return { ok: true, events: withAddedApps(events).filter((e) =>
    filters.some((f) => {
      if (f.fields === 'newest') {
        const aimedAt = e.kind === 1851 ? e.tags.find((t) => t[0] === 'a')?.[1] : addressOf(e)
        if (aimedAt && isDeleted(aimedAt)) return false
      }
      if (f.kinds && !(f.kinds as number[]).includes(e.kind)) return false
      if (f.authors && !(f.authors as string[]).includes(e.pubkey)) return false
      if (f.ids && !(f.ids as string[]).includes(e.id)) return false
      for (const [key, want] of Object.entries(f)) {
        if (!key.startsWith('#')) continue
        const held = e.tags.filter((t) => t[0] === key.slice(1)).map((t) => t[1])
        if (!(want as string[]).some((v) => held.includes(v))) return false
      }
      return true
    }),
  ) }
}

/** Every filter the relay was asked, one list per request. */
const requests = () => queryRelay.mock.calls.map(([, filters]) => filters as Record<string, unknown>[])
const listReads = () => requests().flat().filter((f) => f.fields === 'newest')

beforeEach(() => {
  queryRelay.mockReset()
  queryRelayTimes.mockReset()
  answering(world)
  queryRelayWithMatches.mockClear()
  forgetUrlShapes()
  forgetSearchedKinds()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a team’s projects', () => {
  it('reads a team’s projects by the relay’s list read', async () => {
    await resolveFolderContentsAsViewer(FOLDER, 'https://relay.test', token).catch(() => undefined)

    expect(listReads().length).toBeGreaterThan(0)
  })

  it('opens every project card on a screen by the open read, in one request', async () => {
    await resolveObjectsAsViewer([A, B], 'https://relay.test', token).catch(() => undefined)

    const opening = requests().filter((filters) => filters.some((f) => f.fields === 'newest' && f.text === true))
    expect(opening).toHaveLength(1)
    const named = opening[0].flatMap((f) => (f['#d'] as string[] | undefined) ?? [])
    expect(named).toEqual(expect.arrayContaining([A.split(':')[2], B.split(':')[2]]))
  })

  it('opens the Screener’s files without their text, which its rows never draw (APP-11)', async () => {
    const { ARCHIVED_WITH } = await import('@/api/internal/screener')
    await resolveObjectsAsViewer([A, B], 'https://relay.test', token, 'relay', ARCHIVED_WITH).catch(() => undefined)

    const opens = listReads().filter((f) => (f['#d'] as string[] | undefined)?.includes(A.split(':')[2]))
    expect(opens.length).toBeGreaterThan(0)
    expect(opens.filter((f) => f.text)).toEqual([])
  })

  it('`[` finds a project by a word in its current fields', async () => {
    relaySearchesProjects()
    await searchFileReferencesAsViewer('roadmap', 'https://relay.test', token).catch(() => undefined)

    const asked = queryRelayWithMatches.mock.calls.flatMap(([, filters]) => filters as Record<string, unknown>[])
    expect(asked.some((f) => (f.kinds as number[] | undefined)?.includes(30850) && typeof f.search === 'string' && f.search.includes('roadmap'))).toBe(true)
  })

  it('search asks the relay for highlights by their title once it says it can find them (HIGH-4)', async () => {
    const info = { file_search: { types: ['osnova.project', 'osnova.highlight'] } }
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => info })))
    await searchFileReferencesAsViewer('desk comes', 'https://relay.test', token).catch(() => undefined)

    const asked = queryRelayWithMatches.mock.calls.flatMap(([, filters]) => filters as Record<string, unknown>[])
    expect(asked.some((f) => (f.kinds as number[] | undefined)?.includes(30852) && typeof f.search === 'string' && f.search.includes('desk'))).toBe(true)
  })

  it('search asks for an Artifact by the words on its page once the relay says it can find them (6d75ae75)', async () => {
    const info = { file_search: { types: ['osnova.project', 'osnova.highlight', 'osnova.artifact'] } }
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => info })))
    await searchFileReferencesAsViewer('zephyrquartz', 'https://relay.test', token).catch(() => undefined)

    const asked = queryRelayWithMatches.mock.calls.flatMap(([, filters]) => filters as Record<string, unknown>[])
    const named = asked.find((f) => (f.kinds as number[] | undefined)?.includes(30852) && String(f.search).includes('zephyrquartz'))
    expect(named?.['#k']).toEqual(['osnova.highlight', 'osnova.artifact'])
  })
})

describe('a search the relay refuses', () => {
  const named = event(30850, [['d', B.split(':')[2]], ['name', 'Quarterly plan for the roof'], ['h', FOLDER]])
  const found = { events: [named], matches: [{ a: B, match: { fields: ['title'] } }] }
  const search = () => searchFileReferencesAsViewer('quarterly plan for the roof', 'https://relay.test', token)

  beforeEach(() => {
    relaySearchesProjects()
    vi.useFakeTimers()
  })
  afterEach(() => {
    queryRelayWithMatches.mockReset()
    queryRelayWithMatches.mockResolvedValue({ events: [], matches: [] })
    relayBudget.reset()
    vi.useRealTimers()
  })

  it('for the per-minute limit is asked again after the wait the relay names, and finds the file (PEE-129)', async () => {
    queryRelayWithMatches.mockRejectedValueOnce(new Error('query failed: rate-limited: quota exceeded; retry in 8s')).mockResolvedValue(found)
    let titles: string[] | undefined
    const asked = search().then((rows) => (titles = rows.map((row) => row.title)))
    asked.catch(() => undefined)

    await vi.advanceTimersByTimeAsync(7_900)
    expect(queryRelayWithMatches).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(titles).toEqual(['Quarterly plan for the roof'])
  })

  it('for any other reason fails at once', async () => {
    queryRelayWithMatches.mockRejectedValue(new Error('query failed: restricted: not yours to read'))
    await expect(search()).rejects.toThrow('restricted')
    expect(queryRelayWithMatches).toHaveBeenCalledTimes(1)
  })
})

describe('a deleted project', () => {
  // B's newest `deleted` change is `true`: deleted, still listed in its team's state (SPEC §6.5).
  const deleting = event(1851, [['a', B], ['O', B.split(':')[2]], ['field', 'deleted'], ['value', 'true'], ['h', FOLDER]])
  const withDeleted = [...world, deleting]

  it('is gone from its team’s list', async () => {
    answering(withDeleted)
    const contents = await resolveFolderContentsAsViewer(FOLDER, 'https://relay.test', token)

    expect(contents.files.map((file) => file.address)).toEqual([A])
  })

  it('is gone from the files `[` offers from a team', async () => {
    answering(withDeleted)
    const read = await resolveObjectsAsViewer([A, B], 'https://relay.test', token)
    const offered = await fileCandidatesAsViewer([read[A]!, read[B]!], 0, 'https://relay.test', token)

    expect(offered.map((candidate) => candidate.id)).toEqual([A])
  })

  it('is on Archive’s Deleted tab — one list across teams, each with its team, who deleted it and when, newest first', async () => {
    // C is in another team, which lists nothing; it was deleted before B, by somebody else: the order is B, then C.
    const OTHER = 'ef'.repeat(32)
    const SECOND = '9c69f247-0000-4000-8000-000000000002'
    const C = `30850:${AUTHOR}:6f1c2b3a-0000-4000-8000-00000000cccc`
    const deletingC = {
      ...event(1851, [['a', C], ['O', C.split(':')[2]], ['field', 'deleted'], ['value', 'true'], ['h', SECOND]], OTHER),
      created_at: deleting.created_at - 60,
    }
    const elsewhere = [
      event(39000, [['d', SECOND], ['name', 'Second team']], RELAY),
      event(30850, [['d', C.split(':')[2]], ['name', 'Elsewhere'], ['h', SECOND]]),
      deletingC,
    ]
    answering([...withDeleted, ...elsewhere])
    const deleted = await deletedProjectsAsViewer('https://relay.test', token)

    expect(deleted?.map((file) => [file.address, file.folder, file.deleted?.by, file.deleted?.at])).toEqual([
      [B, FOLDER, AUTHOR, deleting.created_at],
      [C, SECOND, OTHER, deletingC.created_at],
    ])
    // Each is read by its current changes from the times read, never by every change it ever had (aa0ddf0c).
    expect(requests().flat().filter((f) => (f.kinds as number[] | undefined)?.includes(1851) && f['#a'])).toEqual([])
  })

  it('lists a deleted issue beside the deleted projects, found by the times read and never by every issue’s changes (ISS-6)', async () => {
    const issueAt = (d: string) => `30851:${AUTHOR}:6f1c2b3a-0000-4000-8000-0000000${d}`
    const [GONE, RESTORED, OPEN] = [issueAt('0dddd'), issueAt('0eeee'), issueAt('0ffff')]
    const issue = (address: string, title: string) => event(30851, [['d', address.split(':')[2]], ['title', title], ['h', FOLDER]])
    const set = (address: string, field: string, value: string, at: number) => ({
      ...event(1851, [['a', address], ['O', address.split(':')[2]], ['field', field], ['value', value], ['h', FOLDER]]),
      created_at: at,
    })
    const deletingIssue = set(GONE, 'deleted', 'true', deleting.created_at + 60)
    const issues = [
      issue(GONE, 'Broken link'),
      deletingIssue,
      issue(RESTORED, 'Back again'),
      set(RESTORED, 'deleted', 'true', deleting.created_at + 10),
      set(RESTORED, 'deleted', '', deleting.created_at + 20),
      issue(OPEN, 'Still open'),
      set(OPEN, 'status', 'done', deleting.created_at + 30),
    ]
    const world = [...withDeleted, ...issues]
    // The times read answers each issue's current changes by id and the fields each set, never their values.
    answering(world)
    const deleted = await deletedProjectsAsViewer('https://relay.test', token)

    expect(deleted?.map((file) => [file.address, file.kind, file.deleted?.by])).toEqual([
      [GONE, 30851, AUTHOR],
      [B, 30850, AUTHOR],
    ])
    // Issues are asked of the relay by the times read, and only the ones it names opened: no list read of every issue.
    const asked = queryRelay.mock.calls.flatMap(([, filters]) => filters as Record<string, unknown>[])
    expect(asked.some((f) => f.fields === 'newest' && (f.kinds as number[] | undefined)?.includes(30851) && !f['#d'])).toBe(false)
    expect(queryRelayTimes.mock.calls.map(([, filters]) => filters)).toContainEqual([{ fields: 'times', kinds: [30851, 30840, 30842], limit: 500 }])
  })

  it('lists an issue deleted before the newest 500 issues changed, from the times read’s next page (ISS-6)', async () => {
    const GONE = `30851:${AUTHOR}:6f1c2b3a-0000-4000-8000-000000000aaa`
    const gone = event(30851, [['d', GONE.split(':')[2]], ['title', 'Old broken link'], ['h', FOLDER]])
    const deletingIssue = { ...event(1851, [['a', GONE], ['O', GONE.split(':')[2]], ['field', 'deleted'], ['value', 'true'], ['h', FOLDER]]), created_at: gone.created_at + 5 }
    answering([...withDeleted, gone, deletingIssue])
    // The newest page: 500 issues changed after it, none deleted; the oldest of them is where the next page starts.
    const newest = gone.created_at + 1000
    const busy = Array.from({ length: 500 }, (_, i) => ({
      a: `30851:${AUTHOR}:busy-${i}`,
      created_at: newest + i,
      h: FOLDER,
      changes: [{ id: `${i}`.padStart(64, 'c'), created_at: newest + i, fields: ['status'] }],
    }))
    const older = [{ a: GONE, created_at: gone.created_at, h: FOLDER, changes: [{ id: deletingIssue.id, created_at: deletingIssue.created_at, fields: ['deleted'] }] }]
    queryRelayTimes.mockImplementation(async (...args: unknown[]) => {
      const [filter] = args[1] as { kinds: number[]; until?: number; '#d'?: string[] }[]
      // A deleted file's own times read is the relay's; the issues' walk gets the pages above.
      if (filter['#d']) return relayTimes([...withDeleted, gone, deletingIssue], args[1] as Record<string, unknown>[])
      return filter.until === undefined ? busy : filter.until === newest ? older : []
    })
    const deleted = await deletedProjectsAsViewer('https://relay.test', token)

    expect(deleted?.map((file) => file.address)).toContain(GONE)
    expect(queryRelayTimes.mock.calls.map(([, filters]) => filters)).toContainEqual([{ fields: 'times', kinds: [30851, 30840, 30842], limit: 500, until: newest }])
  })

  it('is not on the Deleted tab once restored', async () => {
    const restoring = event(1851, [['a', B], ['O', B.split(':')[2]], ['field', 'deleted'], ['value', ''], ['h', FOLDER]])
    answering([...withDeleted, restoring])

    expect(await deletedProjectsAsViewer('https://relay.test', token)).toEqual([])
  })

  it('lists a deleted topic beside the deleted issues, found by the same times read of issues, topics and pages', async () => {
    const TOPIC =`30840:${AUTHOR}:6f1c2b3a-0000-4000-8000-00000000dddd`
    const topic = event(30840, [['d', TOPIC.split(':')[2]], ['title', 'Launch'], ['h', FOLDER]])
    const deletingTopic = event(1851, [['a', TOPIC], ['O', TOPIC.split(':')[2]], ['field', 'deleted'], ['value', 'true'], ['h', FOLDER]])
    answering([...withDeleted, topic, deletingTopic])
    // The times read names the topic only when topics are asked for.
    queryRelayTimes.mockImplementation(async (...args: unknown[]) => {
      const [filter] = args[1] as { kinds: number[]; '#d'?: string[] }[]
      // A deleted file's own times read is the relay's; the issues' walk names the topic.
      if (filter['#d']) return relayTimes([...withDeleted, topic, deletingTopic], args[1] as Record<string, unknown>[])
      return filter.kinds.includes(30840)
        ? [{ a: TOPIC, created_at: topic.created_at, h: FOLDER, changes: [{ id: deletingTopic.id, created_at: deletingTopic.created_at, fields: ['deleted'] }] }]
        : []
    })
    queryRelayTimes.mockClear()
    const deleted = await deletedProjectsAsViewer('https://relay.test', token)

    // One page naming the topic, then the page after it, which ends the walk; each asks for issues, topics and pages.
    const walk = queryRelayTimes.mock.calls.map(([, filters]) => (filters as { kinds: number[] }[])[0].kinds).filter((_kinds, i) => !(queryRelayTimes.mock.calls[i]![1] as { '#d'?: string[] }[])[0]['#d'])
    expect(walk).toEqual([
      [30851, 30840, 30842],
      [30851, 30840, 30842],
    ])
    expect(deleted.map((file) => [file.address, file.deleted?.by])).toContainEqual([TOPIC, AUTHOR])
  })
})

/*
  Topics, documents and issues are not kept in order yet, but the relay's open read answers them too (ALO-13): a
  cold open read every change of each one it drew, 13.8 of Miky's 18.9 MB on 11 Nov.
*/
describe('an issue or a topic on screen, before they are kept in order', () => {
  const ISSUE = `30851:${AUTHOR}:7a2d4c5e-0000-4000-8000-00000000cccc`
  const TOPIC = `30840:${AUTHOR}:7a2d4c5e-0000-4000-8000-00000000dddd`
  const files = {
    ...event(31990, [['d', 'estiva-files'], ['k', '30851'], ['k', '30840']]),
    content: JSON.stringify({
      name: 'Estiva Ship',
      records: { changeKind: 1851, targetTag: 'a', fieldTag: 'field', valueTag: 'value', order: ['created_at', 'id'], rule: 'last-write-wins-per-field' },
      projections: {
        30851: { widget: 'card', slots: { title: { tag: 'title', fold: 'title' } } },
        30840: { widget: 'card', slots: { title: { tag: 'title', fold: 'title' } } },
      },
      actions: [],
    }),
  }
  const issue = event(30851, [['d', ISSUE.split(':')[2]], ['title', 'Draft title'], ['h', FOLDER]])
  const topic = event(30840, [['d', TOPIC.split(':')[2]], ['title', 'Planning'], ['h', FOLDER]])
  const oldRename = event(1851, [['a', ISSUE], ['field', 'title'], ['value', 'Older title'], ['h', FOLDER]])
  const rename = event(1851, [['a', ISSUE], ['field', 'title'], ['value', 'Peek opens fast'], ['h', FOLDER]])
  const filesWorld = [files, issue, topic, oldRename, rename]
  /** The open read answers each named file's first record and its newest change per field (SPEC §6.13). */
  const answerFiles = (_url: string, filters: Record<string, unknown>[]) => {
    const opened = filters.filter((f) => f.fields === 'newest')
    const plain = filters.filter((f) => f.fields !== 'newest')
    const roots = opened.flatMap((f) => [issue, topic].filter((e) => (f.kinds as number[]).includes(e.kind) && (f['#d'] as string[]).includes(e.tags[0][1])))
    const newest = roots.some((e) => e === issue) ? [rename] : []
    return answerFrom(filesWorld, plain).then((r) => ({ ok: true, events: [...r.events, ...roots, ...newest] }))
  }
  /** Every change asked for by `#a` naming one of the files: their whole history. */
  const historyReads = () =>
    requests()
      .flat()
      .filter((f) => (f.kinds as number[] | undefined)?.includes(1851) && ((f['#a'] as string[] | undefined) ?? []).some((a) => a === ISSUE || a === TOPIC))

  it('opens them by the relay’s open read, with each field’s current value and none of their older changes', async () => {
    queryRelay.mockImplementation(answerFiles)

    const objects = await resolveObjectsAsViewer([ISSUE, TOPIC], 'https://relay.test', token)

    expect(objects[ISSUE]?.slots.title?.value).toBe('Peek opens fast')
    expect(objects[TOPIC]?.slots.title?.value).toBe('Planning')
    const named = listReads().filter((f) => f.text === true).flatMap((f) => (f['#d'] as string[] | undefined) ?? [])
    expect(named).toEqual(expect.arrayContaining([ISSUE.split(':')[2], TOPIC.split(':')[2]]))
    expect(historyReads()).toEqual([])
  })

})
