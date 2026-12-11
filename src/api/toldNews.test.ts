/**
 * Your signal deleted by someone else, as a line on its page's row (HIGH-9): which told deletes count, on which page,
 * and when one is seen. The events are the ones the foundation writes.
 */
import { describe, expect, it } from 'vitest'
import { highlightChangeEvent, markHighlightEvent } from '@estiva-app/protocol'
import { signed } from '@/test/wireRelay'
import { reactionsSeenOf, unreadToneOf } from './reactionNews'
import { forgetPrivateTeams, forgetRouteWords, rememberPrivateTeams, rememberRouteWords } from '@/lib/objectUrl'
import { toldDeletes, toldNews, toldPath } from './toldNews'

const ME = 'c'.repeat(64)
const KATERINA = 'b'.repeat(64)
const AGENT = 'd'.repeat(64)
const TEAM = '85db5b59-9e49-4ea1-8e93-3d2a2d78c048'
const PAGE = 'a78e60b1-0000-4000-8000-000000000002'
const PAGE_ADDRESS = `30842:${KATERINA}:${PAGE}`
const OTHER_PAGE = `30842:${KATERINA}:a78e60b1-0000-4000-8000-000000000009`
const SAVE = '63b4ae0c5ac75a748c4602727a01e468b6abfa84dfddd1535b58ec20dc682dda'
const NOW = 1_765_400_000

const mark = (by: string, d: string, word = 'concern', title = 'The relay may not hold a thousand teams') =>
  signed({ ...markHighlightEvent({ d, team: TEAM, title, word, sources: { file: PAGE, passages: [{ blocks: ['b1'], pin: SAVE }] } }, (NOW - 3600) * 1000) }, by)
const addressOf = (root: { pubkey: string; tags: string[][] }) => `30852:${root.pubkey}:${root.tags.find((t) => t[0] === 'd')![1]}`
const change = (by: string, root: { pubkey: string; tags: string[][] }, field: string, value: string, ago: number, tell?: string[]) =>
  signed(
    {
      ...highlightChangeEvent({ address: addressOf(root), d: root.tags.find((t) => t[0] === 'd')![1], team: TEAM, field, value, prev: SAVE, ...(tell ? { tell } : {}) }, (NOW - ago) * 1000),
    },
    by,
  )

const mine = mark(ME, 'f1a00000-0000-4000-8000-000000000001')
const isMine = (marker: string) => marker === ME

describe('which deletes tell you (HIGH-9)', () => {
  it('keeps someone else’s delete of your signal, with its page, word and title as they stand', () => {
    const renamed = change(KATERINA, mine, 'title', 'One relay per company', 900)
    const del = change(KATERINA, mine, 'deleted', 'true', 600, [ME])
    const out = toldDeletes([del], [mine], [renamed, del], ME, isMine)
    expect(out).toEqual([{ id: del.id, by: KATERINA, at: del.created_at, signal: addressOf(mine), title: 'One relay per company', word: 'concern', page: PAGE, team: TEAM }])
  })

  it('drops a delete restored since, and an older delete once the signal was deleted again', () => {
    const del = change(KATERINA, mine, 'deleted', 'true', 600, [ME])
    const restore = change(ME, mine, 'deleted', '', 500)
    expect(toldDeletes([del], [mine], [del, restore], ME, isMine)).toEqual([])
    const again = change(AGENT, mine, 'deleted', 'true', 400, [ME])
    expect(toldDeletes([del, again], [mine], [del, restore, again], ME, isMine).map((d) => d.id)).toEqual([again.id])
  })

  it('drops your own delete, and a delete naming you on a signal neither you nor your agent marked', () => {
    const own = change(ME, mine, 'deleted', 'true', 600, [ME])
    expect(toldDeletes([own], [mine], [own], ME, isMine)).toEqual([])
    const theirs = mark(KATERINA, 'f1a00000-0000-4000-8000-000000000002')
    const misNamed = change(AGENT, theirs, 'deleted', 'true', 600, [ME])
    expect(toldDeletes([misNamed], [theirs], [misNamed], ME, isMine)).toEqual([])
  })

  it('keeps a delete of a signal your agent marked, its profile naming you as owner', () => {
    const agents = mark(AGENT, 'f1a00000-0000-4000-8000-000000000003')
    const del = change(KATERINA, agents, 'deleted', 'true', 600, [ME])
    expect(toldDeletes([del], [agents], [del], ME, isMine)).toEqual([])
    expect(toldDeletes([del], [agents], [del], ME, (marker) => marker === ME || marker === AGENT).map((d) => d.id)).toEqual([del.id])
  })
})

describe('the line on the page’s row (HIGH-9)', () => {
  const del = change(KATERINA, mine, 'deleted', 'true', 600, [ME])
  const deletes = toldDeletes([del], [mine], [del], ME, isMine)
  const signalMarker = `file:${addressOf(mine).split(':')[2]}`

  it('lights the page’s row orange, and no other page’s', () => {
    const lines = toldNews(deletes, PAGE_ADDRESS, {})
    expect(lines.map((line) => [line.by, line.words, line.told?.word, line.told?.signal])).toEqual([[KATERINA, 'The relay may not hold a thousand teams', 'concern', addressOf(mine)]])
    expect(unreadToneOf(lines)).toBe('reaction')
    expect(toldNews(deletes, OTHER_PAGE, {})).toEqual([])
  })

  it('its link names the signal by its title, except inside a private team, where it carries no title', () => {
    const [line] = toldNews(deletes, PAGE_ADDRESS, {})
    try {
      // A signal's link word, as an app's manifest would declare it: the title goes in the link only with one.
      rememberRouteWords({ byWord: { signal: [30852] }, byKind: { 30852: 'signal' } })
      rememberPrivateTeams([])
      expect(toldPath(line)).toContain('the-relay-may-not-hold')
      rememberPrivateTeams([TEAM])
      expect(toldPath(line)).not.toContain('relay')
      expect(toldPath(line)).toContain(addressOf(mine).split(':')[2])
    } finally {
      forgetPrivateTeams()
      forgetRouteWords()
    }
  })

  it('seeing it writes your marker on the signal at the delete, after which it is gone; one made later lights again', () => {
    const lines = toldNews(deletes, PAGE_ADDRESS, {})
    const writes = reactionsSeenOf(lines, NOW * 1000)
    expect(writes).toEqual([{ context: signalMarker, atMs: del.created_at * 1000 }])
    expect(toldNews(deletes, PAGE_ADDRESS, { [signalMarker]: del.created_at })).toEqual([])
    expect(toldNews(deletes, PAGE_ADDRESS, { [signalMarker]: del.created_at - 1 })).toHaveLength(1)
  })
})
