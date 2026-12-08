/**
 * Teams (TEA-5): who is in each team, which topics it marks as its spaces,
 * and which teams the viewer follows — read for every listed team at once —
 * and the writes that change them: join, leave, add someone, follow, mark a
 * space.
 *
 * A team is a Folder (`a-team-is-the-folder…`), so its id is the Folder's
 * uuid: the `d` of its `39002` roster and its `30890` list, and the `h` on
 * its commands. Who is in a team is public; who follows one is the
 * follower's own encrypted `kind:30078` (§11.8), last write wins.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-team-holds-three-kinds-of-place-and-add-puts-you-in-one.md
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/anyone-may-join-an-open-team-and-only-its-members-add-or-mark.md
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-team-has-members-and-followers-and-a-place-is-followed-at-a-level.md
 */
import { buildAddMember, buildJoinGroup, buildLeaveGroup, KIND, type SignedEvent, type UnsignedEvent } from '@estiva-app/protocol'
import { buildTeamsEvent, parseTeamsBlob, serializeTeamsBlob, teamsFilter, type TeamsList } from '@estiva-app/conversation'
import { KIND_BARE_FILE, KIND_FOLDER_STATE, listEntries, planMarkSpace, type QueryFn } from '@estiva-app/interop'
import type { StoredToken } from '@/auth/estivaId'
import { publishSigned, signViaEstivaId } from './bridge'
import { decryptBlob, encryptBlob } from './appData'
import { copyQuery, firstReadQuery, viewerQuery } from './foreign'
import { plaintextFromCopy } from './deviceCopy'

/** A team's roster as the relay keeps it: `kind:39002`, relay-signed, `d` the team. */
export const KIND_ROSTER = 39002

/** The stored commands a member's start is read from: put, remove, join, leave, and the team's creation. */
const ROSTER_COMMANDS = [KIND.NIP29_PUT_USER, KIND.NIP29_REMOVE_USER, KIND.NIP29_JOIN, KIND.NIP29_LEAVE, KIND.NIP29_CREATE_GROUP]

/** A change to a file: its list entries among them. */
const KIND_CHANGE = 1851

/** Buzz's ceiling per filter; a team's commands over its whole life stay far below it (54 across 13 teams, 3 Nov). */
const COMMANDS_LIMIT = 1_000

/**
 * One read for every team listed: rosters, the commands behind them, each
 * team's list, the viewer's teams list, and the changes naming the viewer on
 * each team's chat — their level on it (TEA-6). The changes are asked for by
 * the chats' addresses, not by the teams: every level and Add naming the
 * viewer on a team's topics is filed in the team too, and those, sharing one
 * limit, could crowd a chat's own out.
 */
export function teamsFilters(teams: readonly string[], chats: readonly string[], viewer: string): Record<string, unknown>[] {
  return [
    { kinds: [KIND_ROSTER], '#d': [...teams] },
    { kinds: ROSTER_COMMANDS, '#h': [...teams], limit: COMMANDS_LIMIT },
    { kinds: [KIND_FOLDER_STATE], '#d': [...teams] },
    teamsFilter(viewer),
    ...(chats.length ? [{ kinds: [KIND_CHANGE], '#a': [...chats], '#p': [viewer], limit: COMMANDS_LIMIT }] : []),
  ]
}

/**
 * The viewer's teams list: kept, none kept yet, or there and unreadable (never
 * overwritten from a guess). `unparsed`: a list is there and decrypts, but is
 * not one this version reads — drawn as following nothing, and never written
 * over by a place's switch, which would replace every team it follows.
 */
export type TeamsListRead = { state: 'present'; list: TeamsList } | { state: 'absent'; unparsed?: true } | { state: 'unreachable' }

export interface TeamsRead {
  /** Per team: its `39002` and the stored commands naming it — `teamMembersOf`'s and `followingOf`'s roster. */
  rosters: Record<string, SignedEvent[]>
  /** Per team: its `30890` — what it lists, and which of those are its spaces. */
  listings: Record<string, SignedEvent[]>
  /** Per team: the `kind:1851` changes filed in it that name the viewer — a level or an Add on its chat among them. */
  changes?: Record<string, SignedEvent[]>
  teamsList: TeamsListRead
}

const tagOf = (event: SignedEvent, name: string) => event.tags.find((t) => t[0] === name)?.[1]

/** The events by team, and the viewer's list decrypted. Throws when the read fails, so a failure never draws as "in no team". */
export async function readTeams(
  teams: readonly string[],
  /** The teams' chats' addresses (`39000:…:<team>`), whose changes naming the viewer are read. */
  chats: readonly string[],
  viewer: string,
  query: QueryFn,
  decrypt: (ciphertext: string) => Promise<string | undefined>,
): Promise<TeamsRead> {
  const rosters: Record<string, SignedEvent[]> = {}
  const listings: Record<string, SignedEvent[]> = {}
  const changes: Record<string, SignedEvent[]> = {}
  for (const team of teams) {
    rosters[team] = []
    listings[team] = []
    changes[team] = []
  }
  if (teams.length === 0) return { rosters, listings, changes, teamsList: await readTeamsList(viewer, query, decrypt) }
  const events = await query(teamsFilters(teams, chats, viewer))
  let own: SignedEvent | undefined
  for (const event of events) {
    if (event.kind === KIND.APP_DATA) {
      if (event.pubkey === viewer && (!own || event.created_at > own.created_at)) own = event
      continue
    }
    const team = event.kind === KIND_ROSTER || event.kind === KIND_FOLDER_STATE ? tagOf(event, 'd') : tagOf(event, 'h')
    if (!team) continue
    if (event.kind === KIND_FOLDER_STATE) listings[team]?.push(event)
    else if (event.kind === KIND_CHANGE) changes[team]?.push(event)
    else rosters[team]?.push(event)
  }
  return { rosters, listings, changes, teamsList: await listOf(own, decrypt) }
}

async function readTeamsList(viewer: string, query: QueryFn, decrypt: (ciphertext: string) => Promise<string | undefined>): Promise<TeamsListRead> {
  const events = await query([teamsFilter(viewer)])
  const newest = events.filter((e) => e.pubkey === viewer).sort((a, b) => b.created_at - a.created_at)[0]
  return listOf(newest, decrypt)
}

async function listOf(event: SignedEvent | undefined, decrypt: (ciphertext: string) => Promise<string | undefined>): Promise<TeamsListRead> {
  if (!event) return { state: 'absent' }
  const plaintext = await decrypt(event.content)
  if (plaintext === undefined) return { state: 'unreachable' }
  const list = parseTeamsBlob(plaintext)
  // A list this version cannot read is no list: drawn as following nothing, and replaced only by the person's own Follow.
  return list ? { state: 'present', list } : { state: 'absent', unparsed: true }
}

/** One entry of a team's list: a file named by its address (`a`), or by its id alone (`o`, as the relay also takes), and whether it is one of the team's spaces. */
export type ListedEntry = { space: boolean } & ({ address: string } | { /** The file's `d`. */ id: string })

/** What a team's newest `30890` lists, each with whether it is one of the team's spaces (the `space` role). */
export function listedOf(listing: readonly SignedEvent[]): ListedEntry[] {
  const newest = [...listing].sort((a, b) => b.created_at - a.created_at)[0]
  if (!newest) return []
  return newest.tags.flatMap((t) => {
    if (!t[1] || (t[0] !== 'a' && t[0] !== 'o')) return []
    const space = t[3] === 'space'
    return [t[0] === 'a' ? { address: t[1], space } : { id: t[1], space }]
  })
}

/** Whether a list entry names the file at this address: by the address, or by its id when the list names it by id. */
export const entryNames = (entry: ListedEntry, address: string) => ('address' in entry ? entry.address === address : entry.id === dOfAddress(address))

/** An address's `d`: what an id-form entry names. */
export const dOfAddress = (address: string) => address.split(':').slice(2).join(':')

/** The teams list after following or unfollowing one; `undefined` when nothing changes. */
export function followedList(current: TeamsList | undefined, team: string, follow: boolean, nowMs: number): Pick<TeamsList, 'teams' | 'off'> | undefined {
  const teams = { ...(current?.teams ?? {}) }
  if (follow === team in teams) return undefined
  if (follow) teams[team] = nowMs
  else delete teams[team]
  return { teams, off: current?.off ?? [] }
}

export type TeamWrite = { ok: true } | { ok: false; reason: string }

async function publish(unsigned: UnsignedEvent, relayUrl: string, token: StoredToken, refused: string): Promise<TeamWrite> {
  const signed = await signViaEstivaId(unsigned, token.accessToken, token.pubkey)
  const result = await publishSigned(relayUrl, signed, token.accessToken, token.pubkey)
  // In Peek's words, never the relay's: "blocked: not a channel member" says nothing to a person.
  if (!result.ok) console.warn(`[teams] kind:${unsigned.kind} refused:`, result.reason)
  return result.ok ? { ok: true } : { ok: false, reason: `${refused} Try again.` }
}

/** Join a team: a `kind:9021` the viewer signs (§3.3). The relay refuses it on a team that is not open. */
export function joinTeamAsViewer(team: string, relayUrl: string, token: StoredToken): Promise<TeamWrite> {
  return publish(buildJoinGroup(token.pubkey, Date.now(), { channelUuid: team }), relayUrl, token, 'You did not join the team.')
}

/** Leave a team: a `kind:9022` the viewer signs. Its last owner may leave too; the relay keeps the Company team's. */
export function leaveTeamAsViewer(team: string, relayUrl: string, token: StoredToken): Promise<TeamWrite> {
  return publish(buildLeaveGroup(token.pubkey, Date.now(), { channelUuid: team }), relayUrl, token, 'You are still in the team.')
}

/**
 * Add someone to a team the viewer is in: a `kind:9000` naming them. With `owner`, they are added as its owner: what a
 * workspace owner or admin who is not a member does on a team with no owner (SPEC §3.3 add), and stays outside it.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-team-with-no-owner-is-looked-after-by-the-workspaces-admins.md
 */
export function addToTeamAsViewer(team: string, person: string, relayUrl: string, token: StoredToken, role?: 'owner'): Promise<TeamWrite> {
  return publish(
    buildAddMember(token.pubkey, Date.now(), { channelUuid: team, targetPubkey: person, ...(role ? { role } : {}) }),
    relayUrl,
    token,
    'They were not added.',
  )
}

/** Mark a topic one of a team's spaces, or take the mark off: one `kind:1852 add` (§3.3). Only the team's members may. */
export function markSpaceAsViewer(team: string, address: string, space: boolean, relayUrl: string, token: StoredToken): Promise<TeamWrite> {
  return publish(planMarkSpace(token.pubkey, Date.now(), { team, address, space }), relayUrl, token, space ? 'It is still an initiative.' : 'It is still one of the team’s topics.')
}

/**
 * Follow a team, or stop: the whole teams list, read again just before, with
 * one team changed (§12.3, last write wins). A list that is there and cannot
 * be read is never written over.
 */
export async function followTeamAsViewer(team: string, follow: boolean, relayUrl: string, token: StoredToken): Promise<TeamWrite> {
  const decrypt = (ciphertext: string) => decryptBlob(ciphertext, token.accessToken)
  const read = await readTeamsList(token.pubkey, viewerQuery(relayUrl, token), decrypt)
  if (read.state === 'unreachable') return { ok: false, reason: 'Your followed teams could not be read, so nothing was changed. Try again.' }
  const now = Date.now()
  const next = followedList(read.state === 'present' ? read.list : undefined, team, follow, now)
  if (!next) return { ok: true }
  const ciphertext = await encryptBlob(serializeTeamsBlob(next, now), token.accessToken)
  return publish(buildTeamsEvent(token.pubkey, now, ciphertext), relayUrl, token, follow ? 'You don’t follow it yet.' : 'You still follow it.')
}

/**
 * Which of these files some topic lists (§6.14), by id — the `d` a topic's
 * `lists:<d>` names: one read of every entry naming them, folded to the
 * newest per topic and file. What is left is what a team holds outside any
 * topic, drawn on its page as Files (Decided, 3 November).
 */
export async function listedByTopics(fileIds: readonly string[], query: QueryFn): Promise<Set<string>> {
  if (fileIds.length === 0) return new Set()
  const events = await query([{ kinds: [KIND_CHANGE], '#o': [...fileIds], limit: COMMANDS_LIMIT }])
  return new Set(listEntries(events).filter((entry) => entry.listed && entry.list.startsWith(`${KIND_BARE_FILE}:`)).map((entry) => entry.file))
}

/** {@link listedByTopics} as the viewer. */
export function listedByTopicsAsViewer(fileIds: readonly string[], relayUrl: string, token: StoredToken): Promise<Set<string>> {
  return listedByTopics(fileIds, viewerQuery(relayUrl, token))
}

/** The viewer's teams list alone, read now: what a write of it starts from. */
export function readTeamsListAsViewer(relayUrl: string, token: StoredToken): Promise<TeamsListRead> {
  return readTeamsList(token.pubkey, viewerQuery(relayUrl, token), (ciphertext) => decryptBlob(ciphertext, token.accessToken))
}

/**
 * {@link readTeams} as the viewer: what Teams draws, so the first-page lane (PEE-7) — it is asked once the Folders
 * are listed, when a cold open's other reads fill the second's frames (ALO-14: 0.8–1.1 s held there otherwise).
 */
export function readTeamsAsViewer(teams: readonly string[], chats: readonly string[], relayUrl: string, token: StoredToken): Promise<TeamsRead> {
  return readTeams(teams, chats, token.pubkey, firstReadQuery(relayUrl, token), (ciphertext) => decryptBlob(ciphertext, token.accessToken))
}

/**
 * {@link readTeams} from the copy on the device, with no round trip: what Teams draws on a reopen while the relay read
 * catches the copy up (10912967). Throws when the copy has not answered every part of it; `null` when it holds the
 * viewer's teams list but not its plaintext, which would draw as following nothing.
 */
export async function readTeamsFromCopy(teams: readonly string[], chats: readonly string[], relayUrl: string, token: StoredToken): Promise<TeamsRead | null> {
  const read = await readTeams(teams, chats, token.pubkey, copyQuery(relayUrl, token), async (ciphertext) => plaintextFromCopy(ciphertext))
  return read.teamsList.state === 'unreachable' ? null : read
}
