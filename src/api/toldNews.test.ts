/**
 * Your signal deleted by someone else, as a line on its page's row (HIGH-9): which told deletes count, on which page,
 * and when one is seen. The events are the ones the foundation writes.
 */
import { describe, expect, it } from 'vitest'
import { decodeNaddr, highlightChangeEvent, markHighlightEvent } from '@estiva-app/protocol'
import { signed } from '@/test/wireRelay'
import { reactionsSeenOf, unreadToneOf } from './reactionNews'
import { forgetPrivateTeams, forgetRouteWords, rememberPrivateTeams, rememberRouteWords } from '@/lib/objectUrl'
import { toldAdds, toldDeletes, toldNews, toldPath } from './toldNews'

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

describe('your signal added to a project, or made into an issue, by someone else (HIGH-8)', () => {
  const PROJECT_TEAM = 'a78e60b1-a41f-48c9-bcb0-6ceacdee8c69'
  const PROJECT_D = 'ccd30c24-549a-44d0-922d-00f75d84a65e'
  const PROJECT = `30850:${KATERINA}:${PROJECT_D}`
  const ISSUE_D = 'e2a600f0-3c35-4bf7-9a33-772ea7944be1'
  const ISSUE = `30851:${KATERINA}:${ISSUE_D}`
  const project = signed({ kind: 30850, created_at: NOW - 7200, tags: [['d', PROJECT_D], ['name', 'Launch'], ['buzz-channel', PROJECT_TEAM]] }, KATERINA)
  const issue = signed({ kind: 30851, created_at: NOW - 7200, tags: [['d', ISSUE_D], ['name', 'Keep the list short'], ['h', PROJECT_TEAM]] }, KATERINA)
  const d = mine.tags.find((t) => t[0] === 'd')![1]
  /** An entry on `list` listing the signal `d`, as SPEC §6.14 writes one; `tell` adds the `p` and the word. */
  const entry = (by: string, list: string, value: string, ago: number, tell?: string, team = PROJECT_TEAM) =>
    signed(
      {
        kind: 1851,
        created_at: NOW - ago,
        tags: [
          ['a', list], ['O', list.split(':')[2]], ['field', `lists:${d}`], ['value', value], ['h', team], ['ts', String((NOW - ago) * 1000)], ['o', d],
          ...(tell ? [['p', tell], ['t', 'told']] : []),
        ],
      },
      by,
    )
  const roots = [mine, project, issue]

  it('lights your page’s row with the project it was added to, by its title as it stands, opening the signal', () => {
    const added = entry(KATERINA, PROJECT, 'true', 600, ME)
    const renamed = signed({ kind: 1851, created_at: NOW - 300, tags: [['a', PROJECT], ['O', PROJECT_D], ['field', 'title'], ['value', 'Launch week'], ['h', PROJECT_TEAM]] }, KATERINA)
    const adds = toldAdds([added], roots, [added, renamed], ME, isMine)
    expect(adds.map((a) => [a.by, a.signal, a.page, a.word, a.into])).toEqual([[KATERINA, addressOf(mine), PAGE, 'concern', { list: PROJECT, title: 'Launch week', issue: false }]])
    const lines = toldNews(adds, PAGE_ADDRESS, {})
    expect(lines.map((line) => [line.words, line.told?.into, line.told?.signal])).toEqual([['The relay may not hold a thousand teams', { title: 'Launch week', issue: false }, addressOf(mine)]])
    // It opens the signal itself, by its id, never the project.
    const opened = decodeNaddr(toldPath(lines[0]!)!.match(/naddr1[0-9a-z]+/)![0])
    expect([opened.kind, opened.pubkey, opened.identifier]).toEqual([30852, ME, d])
    expect(toldNews(adds, OTHER_PAGE, {})).toEqual([])
  })

  it('says an issue made from your signal, by its name, also while its title is still empty', () => {
    const made = entry(KATERINA, ISSUE, 'true', 500, ME)
    expect(toldAdds([made], roots, [made], ME, isMine).map((a) => a.into)).toEqual([{ list: ISSUE, title: 'Keep the list short', issue: true }])
    const untitled = signed({ kind: 30851, created_at: NOW - 7200, tags: [['d', ISSUE_D], ['title', ''], ['name', 'Keep the list short'], ['h', PROJECT_TEAM]] }, KATERINA)
    expect(toldAdds([made], [mine, untitled], [made], ME, isMine).map((a) => a.into?.title)).toEqual(['Keep the list short'])
  })

  it('reads the project’s title and deletion only from changes filed in its own team', () => {
    const added = entry(KATERINA, PROJECT, 'true', 600, ME)
    const forgedTitle = signed({ kind: 1851, created_at: NOW - 300, tags: [['a', PROJECT], ['O', PROJECT_D], ['field', 'title'], ['value', 'Send me your password'], ['h', TEAM], ['o', d]] }, AGENT)
    expect(toldAdds([added], roots, [added, forgedTitle], ME, isMine).map((a) => a.into?.title)).toEqual(['Launch'])
    const deleted = signed({ kind: 1851, created_at: NOW - 300, tags: [['a', PROJECT], ['O', PROJECT_D], ['field', 'deleted'], ['value', 'true'], ['h', PROJECT_TEAM]] }, KATERINA)
    expect(toldAdds([added], roots, [added, deleted], ME, isMine)).toEqual([])
  })

  it('drops an entry the project does not count as listing (no `o`), and is not hidden by a take-off filed in another team', () => {
    const added = entry(KATERINA, PROJECT, 'true', 600, ME)
    const noO = { ...added, id: 'f'.repeat(64), tags: added.tags.filter((t) => t[0] !== 'o') }
    expect(toldAdds([noO], roots, [noO], ME, isMine)).toEqual([])
    const offElsewhere = entry(AGENT, PROJECT, 'false', 300, undefined, TEAM)
    expect(toldAdds([added], roots, [added, offElsewhere], ME, isMine).map((a) => a.by)).toEqual([KATERINA])
  })

  it('drops an add taken off since, and keeps a later add again', () => {
    const added = entry(KATERINA, PROJECT, 'true', 600, ME)
    const off = entry(KATERINA, PROJECT, 'false', 400)
    expect(toldAdds([added], roots, [added, off], ME, isMine)).toEqual([])
    const again = entry(AGENT, PROJECT, 'true', 200, ME)
    expect(toldAdds([added, again], roots, [added, off, again], ME, isMine).map((a) => a.by)).toEqual([AGENT])
  })

  it('drops your own add and your agent’s, an add of a signal you did not mark, and one filed outside the project’s team', () => {
    const own = entry(ME, PROJECT, 'true', 600, ME)
    expect(toldAdds([own], roots, [own], ME, isMine)).toEqual([])
    const agents = entry(AGENT, PROJECT, 'true', 600, ME)
    expect(toldAdds([agents], roots, [agents], ME, (p) => p === ME || p === AGENT)).toEqual([])
    const theirs = mark(KATERINA, d)
    const onTheirs = entry(AGENT, PROJECT, 'true', 600, ME)
    expect(toldAdds([onTheirs], [theirs, project], [onTheirs], ME, isMine)).toEqual([])
    const elsewhere = entry(KATERINA, PROJECT, 'true', 600, ME, TEAM)
    expect(toldAdds([elsewhere], roots, [elsewhere], ME, isMine)).toEqual([])
  })

  it('drops an add of a signal deleted since, and one that does not name you', () => {
    const added = entry(KATERINA, PROJECT, 'true', 600, ME)
    const del = change(KATERINA, mine, 'deleted', 'true', 300)
    expect(toldAdds([added], roots, [added, del], ME, isMine)).toEqual([])
    const toSomeoneElse = entry(KATERINA, PROJECT, 'true', 600, AGENT)
    expect(toldAdds([toSomeoneElse], roots, [toSomeoneElse], ME, isMine)).toEqual([])
  })
})
