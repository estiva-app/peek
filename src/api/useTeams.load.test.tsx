/**
 * The teams a tab holds (TEA-5): read once and shared, and read again after the
 * person's own join, leave, add, follow or mark. Reads can come back out of
 * order — a slower read landing after the one a Join started — and only the
 * read started last may decide what is drawn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { FolderSummary } from '@estiva-app/interop'
import { signed } from '@/test/wireRelay'
import type { TeamsRead } from '@/nostr/teams'
import { reloadTeamsOnScreen, resetTeamsForTests, useTeams } from './useTeams'

const ME = '1'.repeat(64)
const RELAY = 'b'.repeat(64)
const TEAM = '33333333-3333-4333-8333-333333333333'
const FOLDER: FolderSummary = { id: TEAM, name: 'Steer', hasState: true, channel: `39000:${RELAY}:${TEAM}`, admins: [] }

/** Each read the hook starts, answered by the test when it chooses. */
const reads = vi.hoisted(() => [] as { resolve: (read: TeamsRead) => void; reject: (error: Error) => void }[])
/** The copy on the device's answer: none unless a test leaves one. */
const fromCopy = vi.hoisted(() => [] as { resolve: (read: TeamsRead | null) => void; reject: (error: Error) => void }[])
const copyHolds = vi.hoisted(() => ({ on: false }))
vi.mock('@/nostr/teams', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/nostr/teams')>()),
  readTeamsAsViewer: () => new Promise<TeamsRead>((resolve, reject) => reads.push({ resolve, reject })),
  readTeamsFromCopy: () =>
    copyHolds.on ? new Promise<TeamsRead | null>((resolve, reject) => fromCopy.push({ resolve, reject })) : Promise.reject(new Error('not in the copy')),
}))
/** Who is signed in. */
const session = vi.hoisted(() => ({ pubkey: '1'.repeat(64) }))
vi.mock('@/auth/heldSession', () => ({ heldToken: () => ({ accessToken: 't', pubkey: session.pubkey }), useSessionResumed: () => 0 }))
vi.mock('./relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))
/** The Folders the tab lists: one team unless a test makes another. */
const listed = vi.hoisted(() => ({ folders: null as FolderSummary[] | null, failed: false, retrying: false }))
vi.mock('./useFolderContents', () => ({
  // A listing that failed is `[]`, as useFolders draws it (PEE-42).
  useFolders: () => ({ folders: listed.failed ? [] : (listed.folders ?? [FOLDER]), failed: listed.failed, retrying: listed.retrying }),
  useFolderContents: () => ({ state: 'loading' }),
}))

const rosterOf = (...people: string[]): TeamsRead => ({
  rosters: { [TEAM]: [signed({ kind: 39002, created_at: 1_700_000_500, tags: [['d', TEAM], ...people.map((p) => ['p', p])] }, RELAY)] },
  listings: { [TEAM]: [] },
  teamsList: { state: 'absent' },
})

beforeEach(() => {
  reads.length = 0
  fromCopy.length = 0
  copyHolds.on = false
  session.pubkey = ME
  listed.folders = null
  listed.failed = false
  listed.retrying = false
  resetTeamsForTests()
})

describe('a team listing that failed is not "in no team" (SHIPP-6: "No teams yet." while the server was busy)', () => {
  it('while the listing is read again, the teams are still being read, not none', async () => {
    listed.failed = true
    listed.retrying = true
    const hook = renderHook(() => useTeams())
    // Any read the hook started meanwhile lands: none of it may draw as no teams.
    await act(async () => reads.forEach((read) => read.resolve(rosterOf())))
    expect(hook.result.current.teams).toBeNull()
    expect(hook.result.current.failed).toBe(false)

    // The listing's next read answers: the teams draw by themselves.
    listed.failed = false
    listed.retrying = false
    hook.rerender()
    await act(async () => reads.at(-1)!.resolve(rosterOf(ME)))
    expect(hook.result.current.teams?.map((team) => team.name)).toEqual(['Steer'])
  })

  it('a listing that will not be read again says the teams could not be read', () => {
    listed.failed = true
    const hook = renderHook(() => useTeams())
    expect(hook.result.current.teams).toBeNull()
    expect(hook.result.current.failed).toBe(true)
  })
})

/** The tab's first read has landed, with the viewer in no team; then a slower read is started, and a Join's read after it. */
async function twoReadsInFlight() {
  const hook = renderHook(() => useTeams())
  await act(async () => reads[0].resolve(rosterOf()))
  let slow!: Promise<void>
  let afterJoin!: Promise<void>
  act(() => {
    slow = reloadTeamsOnScreen()
    afterJoin = reloadTeamsOnScreen()
  })
  expect(reads).toHaveLength(3)
  // The read the Join started comes back first.
  await act(async () => {
    reads[2].resolve(rosterOf(ME))
    await afterJoin
  })
  expect(hook.result.current.teams?.[0].isMember).toBe(true)
  return { hook, slow }
}

describe('a team just made (Katerina, 17 November: "the left column flickers a little and then the new team appears")', () => {
  const NEW = '44444444-4444-4444-8444-444444444444'
  const NEW_FOLDER: FolderSummary = { id: NEW, name: 'Launch', hasState: true, channel: `39000:${RELAY}:${NEW}`, admins: [] }

  it('while the new set of teams is read, the teams already read stay drawn; the new one joins once its read lands', async () => {
    const hook = renderHook(() => useTeams())
    await act(async () => reads[0].resolve(rosterOf(ME)))
    expect(hook.result.current.teams?.map((team) => team.id)).toEqual([TEAM])
    // New team: the Folders list now holds it, and its read is out.
    listed.folders = [FOLDER, NEW_FOLDER]
    hook.rerender()
    expect(reads).toHaveLength(2)
    // Never back to nothing (the column's skeleton): the team already read, as it was.
    expect(hook.result.current.teams?.map((team) => team.id)).toEqual([TEAM])
    expect(hook.result.current.teams?.[0].isMember).toBe(true)
    await act(async () =>
      reads[1].resolve({
        rosters: { ...rosterOf(ME).rosters, [NEW]: [signed({ kind: 39002, created_at: 1_700_000_600, tags: [['d', NEW], ['p', ME]] }, RELAY)] },
        listings: { [TEAM]: [], [NEW]: [] },
        teamsList: { state: 'absent' },
      }),
    )
    expect(hook.result.current.teams?.map((team) => team.id)).toEqual([TEAM, NEW])
  })
})

describe('another person signs in on the same tab', () => {
  it('and their first read fails: they are told so, and never drawn the teams the last person read', async () => {
    const hook = renderHook(() => useTeams())
    await act(async () => reads[0].resolve(rosterOf(ME)))
    expect(hook.result.current.teams?.map((team) => team.name)).toEqual(['Steer'])

    session.pubkey = '2'.repeat(64)
    hook.rerender()
    expect(reads).toHaveLength(2)
    await act(async () => reads[1].reject(new Error('relay down')))
    expect(hook.result.current.teams).toBeNull()
    expect(hook.result.current.failed).toBe(true)
  })
})

describe('reads that come back out of order', () => {
  it('a slower read landing after a newer one does not undo it', async () => {
    const { hook, slow } = await twoReadsInFlight()
    await act(async () => {
      reads[1].resolve(rosterOf())
      await slow
    })
    expect(hook.result.current.teams?.[0].isMember).toBe(true)
  })
})

describe('a reopen, where the Desk and the rail ask for the teams at once (THE-6)', () => {
  it('asks the relay once, and draws its answer as soon as it lands', async () => {
    const desk = renderHook(() => useTeams())
    const rail = renderHook(() => useTeams())
    expect(reads).toHaveLength(1)
    await act(async () => reads[0].resolve(rosterOf(ME)))
    expect(desk.result.current.teams?.[0].isMember).toBe(true)
    expect(rail.result.current.teams?.[0].isMember).toBe(true)
  })

  it('draws the teams from the copy on the device while the relay catches it up, then the relay’s answer (10912967)', async () => {
    copyHolds.on = true
    const hook = renderHook(() => useTeams())
    expect(hook.result.current.teams).toBeNull()
    expect(fromCopy).toHaveLength(1)
    await act(async () => fromCopy[0].resolve(rosterOf()))
    expect(hook.result.current.teams?.[0].isMember).toBe(false)
    await act(async () => reads[0].resolve(rosterOf(ME)))
    expect(hook.result.current.teams?.[0].isMember).toBe(true)
  })

  it('a new set of teams keeps the last read drawn, never the copy’s, while it is read (10912967)', async () => {
    copyHolds.on = true
    const NEW = '44444444-4444-4444-8444-444444444444'
    const hook = renderHook(() => useTeams())
    await act(async () => reads[0].resolve(rosterOf(ME)))
    listed.folders = [FOLDER, { id: NEW, name: 'Launch', hasState: true, channel: `39000:${RELAY}:${NEW}`, admins: [] }]
    hook.rerender()
    expect(reads).toHaveLength(2)
    expect(fromCopy).toHaveLength(1)
    expect(hook.result.current.teams?.map((team) => team.id)).toEqual([TEAM])
  })

  it('never draws the copy over the relay’s answer when the copy is slower (10912967)', async () => {
    copyHolds.on = true
    const hook = renderHook(() => useTeams())
    expect(fromCopy).toHaveLength(1)
    await act(async () => reads[0].resolve(rosterOf(ME)))
    await act(async () => fromCopy[0].resolve(rosterOf()))
    expect(hook.result.current.teams?.[0].isMember).toBe(true)
  })
})

describe('the teams while the relay gives no answer (PEE-89)', () => {
  const pass = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  /** Every read out now fails as one the relay never answered; again until `ms` have passed. */
  const awayFor = async (ms: number) => {
    for (let gone = 0; gone < ms; gone += 500) {
      reads.splice(0).forEach((read) => read.reject(new TypeError('Failed to fetch')))
      await pass(500)
    }
  }
  beforeEach(() => void vi.useFakeTimers())
  afterEach(async () => {
    cleanup()
    await vi.advanceTimersByTimeAsync(120_000)
    vi.useRealTimers()
  })

  it('a restart is waited out, and never said as a failure', async () => {
    const hook = renderHook(() => useTeams())
    await awayFor(19_000)
    expect(hook.result.current).toMatchObject({ teams: null, failed: false })
    await pass(10_000)
    await act(async () => reads.at(-1)!.resolve(rosterOf(ME)))
    expect(hook.result.current.teams?.map((team) => team.name)).toEqual(['Steer'])
  })

  it('still away after half a minute it says so, and asks again by itself', async () => {
    const hook = renderHook(() => useTeams())
    await awayFor(33_000)
    expect(hook.result.current.failed).toBe(true)
    await pass(31_000)
    expect(reads).toHaveLength(1)
    await act(async () => reads[0].resolve(rosterOf(ME)))
    expect(hook.result.current).toMatchObject({ failed: false })
    expect(hook.result.current.teams).toHaveLength(1)
  })
})
