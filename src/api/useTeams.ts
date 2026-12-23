import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { followingOf, teamMembersOf, unreadOnPlace, type Following, type TeamMember, type TeamsList } from '@estiva-app/conversation'
import { KIND_BARE_FILE, KIND_CHANNEL_METADATA, topLevelFolders, type FolderSummary, type ForeignObject } from '@estiva-app/interop'
import type { SignedEvent } from '@estiva-app/protocol'
import { heldToken } from '@/auth/heldSession'
import { knowSpaces, resetSpacesForTests, useSpacesAsked } from '@/lib/knownSpaces'
import { rememberPrivateTeams } from '@/lib/objectUrl'
import { useRefreshTriggers } from '@/lib/useRefreshTriggers'
import { waitingOutAway } from '@/nostr/relayAway'
import { useMembership } from '@/api/internal/membership'
import type { StreamMessage } from '@/nostr/channelStreams'
import { dOfAddress, entryNames, listedOf, readTeamsAsViewer, readTeamsFromCopy, type ListedEntry, type TeamsRead } from '@/nostr/teams'
import { useReadFrontier } from '@/nostr/useReadStateSync'
import { RELAY_URL } from './relayUrl'
import { useChannelStreams } from './useChannelStreams'
import { useFolderContents, useFolders } from './useFolderContents'
import { useReadableTopics, useTopicFollowing } from './useTopicsColumn'
import { explainUnread, newestFirst, type RowNewsItem } from './rowNews'
import type { TeamFacts } from './placeDots'
import { reactionNews } from './reactionNews'
import { useReactionsToMe } from './useReactionsToMe'
import { usePersonOf, type PersonOf } from './people'
import type { UnreadDotTone } from '@estiva-app/ui'

export { entryNames, type ListedEntry }

/** One team, as Peek's Teams draws it (TEA-5). */
export interface Team {
  /** The Folder's uuid: the team's `h`, and its chat's read-state context. */
  id: string
  name: string
  archived: boolean
  /** The Company team (§3.4): nobody leaves it. */
  company: boolean
  /** Private (NIP-29): joined only by being added, never by Join. */
  private: boolean
  /** Owners and admins: who may rename and archive it. */
  admins: readonly string[]
  /** Everyone its roster lists, in the order they joined. Agents among them; the page draws them apart. */
  members: readonly TeamMember[]
  isMember: boolean
  /** The viewer follows it, privately (§11.8). Never true of a team they are in: being in it says more. */
  isFollowing: boolean
  /**
   * What its list holds, in its order, each with whether it is one of its spaces. A private team's member gets its own
   * list, then its front's, each entry there marked `front` (SPEC §3.1 "list"); someone outside, only the front's.
   */
  listed: readonly (ListedEntry & { front?: true })[]
  /** A private team's front: where what the whole company reads is stored (SPEC §3). */
  front?: string
  /** Its chat's address: the team's own `39000`, as a level on the chat names it. */
  chatAddress: string
  /**
   * How the viewer is in its chat (`a-teams-chat-is-followed-like-a-space`):
   * by the team's default for a member, at the level they chose on it, or
   * added to it — the chat's changes naming them are in the teams read.
   */
  chat: Following
  /** What the shared fold reads for a space's default (TEA-6): its roster, its list, and the viewer's teams list. */
  facts?: { roster: readonly SignedEvent[]; listing: readonly SignedEvent[]; frontListing?: readonly SignedEvent[]; teams?: TeamsList }
}

/*
  One read per tab, shared by the column and the team page: every listed team's
  roster, list and the viewer's teams list, in one `POST /query` (~25 KB on 13
  teams, 3 Nov). Read again after one of the viewer's own writes, and on the
  next mount once it is a minute old — someone else joining shows then.
*/
interface Held {
  key: string
  read?: TeamsRead
  at: number
  failed: boolean
}
const FRESH_MS = 60_000
let held: Held = { key: '', at: 0, failed: false }
let reading: Promise<void> | null = null
/** The key `reading` is for. */
let readingKey = ''
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => held
/** Every topic a team's list in this read marks as its own, as the list names it: by address, or by `d`. */
const spacesIn = (read: TeamsRead | undefined): ReadonlySet<string> =>
  new Set(Object.values(read?.listings ?? {}).flatMap((listing) => listedOf(listing).flatMap((entry) => (entry.space ? ['address' in entry ? entry.address : entry.id] : []))))
function put(next: Held) {
  held = next
  // For every link and icon in the tab, which draw such a topic with a # (PEE-127).
  knowSpaces(spacesIn(next.read))
  for (const listener of listeners) listener()
}

let lastIds: readonly string[] = []
let lastChats: readonly string[] = []
/** Which read was started last: only it may put, so a slower, older read never lands over a newer one. */
let started = 0

/** Forget the held teams: one test's read is not the next one's. */
export function resetTeamsForTests(): void {
  held = { key: '', at: 0, failed: false }
  reading = null
  readingKey = ''
  resetSpacesForTests()
  lastIds = []
  lastChats = []
}

/** Read the teams again now: after a join, leave, add, follow or mark, so the change shows where it was made. */
export function reloadTeamsOnScreen(): Promise<void> {
  if (!held.key) return Promise.resolve()
  held = { ...held, at: 0 }
  return load(held.key, lastIds, lastChats, true)
}

function load(key: string, ids: readonly string[], chats: readonly string[], again = false): Promise<void> {
  const token = heldToken()
  if (!RELAY_URL || !token) return Promise.resolve()
  lastIds = ids
  lastChats = chats
  // Somebody else's teams mark nothing for this viewer, and are not what a failed read falls back on.
  if (held.key.split('|')[0] !== key.split('|')[0]) {
    held = { key: '', at: 0, failed: false }
    knowSpaces(new Set())
  }
  // The same teams already being read are not read twice: on a reopen the Desk and the rail ask at once, before
  // any read has landed, and the second read made the first one's answer stale, so the Desk waited for it (THE-6).
  const current = reading
  if (current && readingKey === key && !again) return current
  const mine = ++started
  // No teams drawn yet in this tab (a reopen): the copy's, at once, while the relay read catches it up (10912967).
  // Drawn as stale (`at: 0`), and never over the relay's answer. Not on a new set of teams: the last read's stay drawn.
  if (!held.read) {
    readTeamsFromCopy(ids, chats, RELAY_URL, token)
      .then((read) => {
        if (read && mine === started && !(held.key === key && held.at > 0)) put({ key, read, at: 0, failed: false })
      })
      .catch(() => {})
  }
  const ask = () => readTeamsAsViewer(ids, chats, RELAY_URL!, token)
  // With no teams to draw yet it waits out a relay that gives no answer, as a file's page does (PEE-99, PEE-89): without
  // them Initiatives cannot tell a team's topics from an initiative. Asked again after it failed, it does not.
  const run = (held.read || held.failed ? ask() : waitingOutAway(ask))
    .then((read) => {
      if (mine === started) put({ key, read, at: Date.now(), failed: false })
    })
    // A failure after a good read keeps the good one: a read that failed is not "in no team".
    .catch(() => {
      if (mine === started) put({ ...held, key, failed: held.key !== key || !held.read })
    })
    .finally(() => {
      if (reading === run) reading = null
    })
  reading = run
  readingKey = key
  return run
}

/** A team's own entries, then its front's not already among them, each marked `front`. */
function bothListed(own: readonly SignedEvent[], front: readonly SignedEvent[]): (ListedEntry & { front?: true })[] {
  const mine = listedOf(own)
  const key = (entry: ListedEntry) => ('address' in entry ? entry.address : entry.id)
  const held = new Set(mine.map(key))
  return [...mine, ...listedOf(front).flatMap((entry) => (held.has(key(entry)) ? [] : [{ ...entry, front: true as const }]))]
}

/** The Folders that are teams: every top-level Folder with state, the archived ones too (the page keeps their notice). */
export function teamFolders(folders: readonly FolderSummary[]): FolderSummary[] {
  const ids = new Set(topLevelFolders(folders.map((folder) => ({ ...folder, archived: undefined }))).map((folder) => folder.id))
  return folders.filter((folder) => ids.has(folder.id))
}

/** A team's chat's address: its Folder's channel. */
const chatAddressOf = (folder: FolderSummary) => folder.channel ?? `39000::${folder.id}`

/**
 * A team from its Folder and the facts read for it. Pure, so the rules are tested without a relay.
 *
 * Its members are people only, by the one shared question (NOA-5): a row the relay still lists for a person's agent, or
 * for an agent that is nobody's, is no member and is not counted, wherever the team's list is drawn.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-persons-agent-is-with-them-wherever-they-are-and-is-never-a-member-beside-them.md
 */
export function teamOf(folder: FolderSummary, read: TeamsRead, viewer: string, personOf?: PersonOf): Team {
  const roster = read.rosters[folder.id] ?? []
  const listing = read.listings[folder.id] ?? []
  const list: TeamsList | undefined = read.teamsList.state === 'present' ? read.teamsList.list : undefined
  const members = teamMembersOf(folder.id, roster).filter((member) => !personOf || personOf(member.pubkey) === member.pubkey)
  const isMember = members.some((member) => member.pubkey === viewer)
  const archived = !!folder.archived
  const chatAddress = chatAddressOf(folder)
  const chat = followingOf(
    { address: chatAddress, team: folder.id },
    viewer,
    { events: read.changes?.[folder.id] ?? [], roster, listing, ...(list ? { teams: list } : {}), archived },
  )
  return {
    id: folder.id,
    name: folder.name ?? 'Untitled team',
    archived,
    company: !!folder.company,
    private: !!folder.private,
    admins: folder.admins ?? [],
    members,
    isMember,
    isFollowing: !isMember && list?.teams[folder.id] !== undefined,
    listed: bothListed(listing, folder.front ? (read.listings[folder.front] ?? []) : []),
    ...(folder.front ? { front: folder.front } : {}),
    chatAddress,
    chat,
    facts: { roster, listing, ...(folder.front ? { frontListing: read.listings[folder.front] ?? [] } : {}), ...(list ? { teams: list } : {}) },
  }
}

/**
 * Every team the viewer can see, with who is in it, what it marks as its
 * spaces and whether the viewer follows it. `null` while the first read is
 * in flight or signed out; `failed` when it could not be read at all.
 */
export function useTeams({ read = true }: {
  /** Off: only what this tab already holds, never a read of its own — for a row or a dialog deciding what to offer. */
  read?: boolean
} = {}): { teams: Team[] | null; failed: boolean; reload: () => Promise<void> } {
  const { folders, failed: foldersFailed, retrying } = useFolders({ read })
  const viewer = heldToken()?.pubkey
  // A listing that failed is drawn as `[]`, which is not "in no team": its teams wait for the read again, or say it failed (SHIPP-6).
  const folderList = useMemo(() => (folders && !foldersFailed ? teamFolders(folders) : null), [folders, foldersFailed])
  // A private team's front is read beside it, in the same request: its list is what the whole company reads (PRI-6).
  const ids = useMemo(() => (folderList ?? []).flatMap((folder) => (folder.front ? [folder.id, folder.front] : [folder.id])).sort(), [folderList])
  const chats = useMemo(() => (folderList ?? []).map(chatAddressOf).sort(), [folderList])
  const key = viewer && folderList ? `${viewer}|${ids.join(',')}` : ''
  const state = useSyncExternalStore(subscribe, snapshot, snapshot)

  // Which teams are private, for the link builders: a link to anything inside one carries no title (PRI-4).
  useEffect(() => {
    if (folders) rememberPrivateTeams(folders.filter((folder) => folder.private).map((folder) => folder.id))
  }, [folders])

  useEffect(() => {
    if (!key || !read) return
    if (held.key !== key || Date.now() - held.at > FRESH_MS) void load(key, ids, chats)
  }, [key, ids, chats, read])

  const failedHere = state.key === key && state.failed
  // While it says the teams could not be read, they are asked for again on the tab's refresh and on focus (PEE-89).
  const askAgain = useCallback(() => void load(key, ids, chats), [key, ids, chats])
  useRefreshTriggers(askAgain, { enabled: read && !!key && failedHere })

  const reload = useCallback(async () => {
    if (!key) return
    held = { ...held, at: 0 }
    await load(key, ids, chats, true)
  }, [key, ids, chats])

  const personOf = usePersonOf()
  const teams = useMemo(() => {
    if (!folderList || !viewer || !state.read) return null
    const read = state.read
    if (state.key === key) return folderList.map((folder) => teamOf(folder, read, viewer, personOf))
    /*
      Another set of teams is being read (one was just made, or one went): the last read's teams stay drawn meanwhile,
      and a team that read did not cover waits for its own, rather than every list going back to a skeleton (Katerina,
      17 November: on New team "the left column flickers a little and then the new team appears"). The viewer's own
      only: somebody else's teams are never drawn for them.
    */
    const [whose, idsRead = ''] = state.key.split('|')
    if (whose !== viewer) return null
    const covered = new Set(idsRead.split(','))
    return folderList.filter((folder) => covered.has(folder.id)).map((folder) => teamOf(folder, read, viewer, personOf))
  }, [folderList, viewer, state, key, personOf])

  return { teams, failed: failedHere || (foldersFailed && !retrying), reload }
}

/** In the frame: reads the teams once a link to a topic or ⌘K needs their marks, on a page that reads none itself (PEE-127). */
export function TeamsForLinks(): null {
  useTeams({ read: useSpacesAsked() })
  return null
}

/**
 * Who reads what is written under this `h`, for a member of a private team (PRI-6), from what this tab holds:
 * `reads` is what the message box says ("Everyone" or "<team> only"), and `inside` names the team and its members
 * when only they read it, so a mention of anyone else is warned of. `undefined` on an open team, or for someone outside.
 */
export function useRoomOf(h: string | undefined): { reads: string; inside?: { name: string; members: ReadonlySet<string> } } | undefined {
  const { teams } = useTeams({ read: false })
  return useMemo(() => {
    if (!h || !teams) return undefined
    const team = teams.find((candidate) => candidate.private && candidate.isMember && (candidate.id === h || candidate.front === h))
    if (!team?.front) return undefined
    if (team.front === h) return { reads: 'Everyone' }
    return { reads: `${team.name} only`, inside: { name: team.name, members: new Set(team.members.map((member) => member.pubkey)) } }
  }, [h, teams])
}

/** The list that holds a file of this team: its front's for one stored there (SPEC §3.1), else the team's own. */
export function listHolding(team: Pick<Team, 'id' | 'front'>, file: { scopedTo?: string }): string {
  return team.front && file.scopedTo === team.front ? team.front : team.id
}

/** The team whose list names this file, and whether as one of its spaces; `undefined` when none does, or none is held. */
export function listingOf(teams: readonly Team[] | null, address: string | undefined): { team: Team; space: boolean } | undefined {
  if (!teams || !address) return undefined
  for (const team of teams) {
    const entry = team.listed.find((candidate) => entryNames(candidate, address))
    if (entry) return { team, space: entry.space }
  }
  return undefined
}

/** The team that marks this file one of its spaces, from what this tab holds; `undefined` when none does, or none is held. */
export function spaceTeamOf(teams: readonly Team[] | null, address: string | undefined): Team | undefined {
  if (!teams || !address) return undefined
  return teams.find((team) => team.listed.some((entry) => entry.space && entryNames(entry, address)))
}

/**
 * Every active topic this viewer can read, by address: a team's list names
 * them, and this draws their titles. Only the topics: never the files they
 * list, whose read is the Topics screen's heaviest and which no team row draws.
 *
 * `failed` when they could not be read, `missing` the ones whose title could not: a team is never drawn as having none
 * for want of an answer (PEE-89).
 */
export function useTeamTopics(): { topics: ReadonlyMap<string, ForeignObject>; loading: boolean; failed: boolean; missing: readonly string[]; signedOut: boolean } {
  const { topics: live, loading, failed, missing, signedOut } = useReadableTopics()
  const topics = useMemo(() => new Map(live.flatMap((topic) => (topic.address ? [[topic.address, topic] as const] : []))), [live])
  return { topics, loading, failed, missing, signedOut }
}

/**
 * Whether a topic's or a space's row in a team's list offers Leave: wherever the viewer hears from it, so its switch
 * reads All or Important — a space followed only through the team included, as the dots count it — and never in an
 * archived team (§3.2), where the switch cannot change. Leave is the switch's Not following (TOPI-7), which turns a
 * team's default off as the switch does. Decided by Miky, 13 Nov, at the kickoff of "Leave a topic from its row in the
 * Teams column and on a team's page".
 *
 * Load cost: no read of its own beyond the history read the Topics column already makes for topics the membership
 * read has no word on — one request, shared per tab.
 */
export function useLeavesTopic(teams: readonly Team[] | null): (topic: ForeignObject) => boolean {
  const followingOfTopic = useTopicFollowing()
  return useCallback((topic: ForeignObject) => leavesTopicIn(teams, topic, followingOfTopic), [teams, followingOfTopic])
}

/** {@link useLeavesTopic}'s rule, handed how the viewer follows a topic (undefined: unknown, or muted). */
export function leavesTopicIn(
  teams: readonly Team[] | null,
  topic: ForeignObject,
  followingOfTopic: (topic: ForeignObject, team?: TeamFacts) => Following | undefined,
): boolean {
  const listing = listingOf(teams, topic.address ?? undefined)
  const team = listing?.team ?? teams?.find((candidate) => candidate.id === topic.folder)
  if (!team || team.archived) return false
  // The team whose list holds it brings its default, as the dots read it (`useConversationBadges`).
  const following = followingOfTopic(topic, listing ? teamFactsOf(listing.team) : undefined)
  return !!following?.in && !!following.level
}

/**
 * What the shared fold reads for a space's team default (TEA-6), from the teams read: the dots and the row's Leave alike.
 * A private team's front list comes too, so its Everyone topics reach its members and followers as its own spaces do
 * (PRI-13; Miky, 9 Dec 2026).
 */
export function teamFactsOf(team: Team): TeamFacts | undefined {
  const facts = team.facts
  return facts
    ? {
        team: team.id,
        roster: facts.roster,
        listing: [...facts.listing, ...(facts.frontListing ?? [])],
        archived: team.archived,
        ...(team.front ? { front: team.front } : {}),
        ...(facts.teams ? { teams: facts.teams } : {}),
      }
    : undefined
}

/** A team's spaces and the topics it leads, in its list's order, from the topics this viewer can read; archived ones left out. */
export function teamPlaces(team: Team, topics: ReadonlyMap<string, ForeignObject>): { spaces: ForeignObject[]; led: ForeignObject[] } {
  const byId = new Map([...topics].map(([address, topic]) => [dOfAddress(address), topic]))
  const of = (space: boolean) =>
    team.listed
      .filter((entry) => entry.space === space)
      .flatMap((entry) => ('address' in entry ? topics.get(entry.address) : byId.get(entry.id)) ?? [])
      .filter((topic) => !topic.archived)
  return { spaces: of(true), led: of(false) }
}

/**
 * Whether Move may be offered on a row's file: a space moves only by a member
 * of its team (SPEC §3.3; the relay refuses anyone else). Read from what the
 * tab holds, never a read per row: with nothing held it is offered, and a
 * refusal says why.
 */
export function useMayMove(address: string | undefined): boolean {
  return mayMove(useTeams({ read: false }).teams, address)
}

/**
 * Whether a topic's files may be added, removed and arranged from here
 * (TOPI-5: anyone who can add a file can arrange). The relay takes a change
 * in a team's Folder from a member, and from anyone in one that is not
 * private. Read from what the tab holds: with the team not held it is
 * offered, and a refusal says why. A topic everyone sees is stored on the
 * team's front, where someone outside adds and changes only their own words
 * (PRI-6): it is the team's, by the same rule.
 */
export function mayChangeTopicIn(teams: readonly Team[] | null, folder: string | null | undefined): boolean {
  const team = folder ? teams?.find((t) => t.id === folder || (!!t.front && t.front === folder)) : undefined
  return !team || team.isMember || !team.private
}

/**
 * Whether one of a team's topics (#) may be started from here: only its members mark one, and the relay refuses the
 * add from anyone else (PEE-122). An initiative carries no mark, so it goes by {@link mayChangeTopicIn}. With the team
 * not held it is offered, and a refusal says why.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/anyone-may-join-an-open-team-and-only-its-members-add-or-mark.md
 */
export function mayStartTopicIn(teams: readonly Team[] | null, folder: string | null | undefined): boolean {
  const team = folder ? teams?.find((t) => t.id === folder || (!!t.front && t.front === folder)) : undefined
  return !team || team.isMember
}

/** `useMayMove`'s rule, from the teams handed to it. */
export function mayMove(teams: readonly Team[] | null, address: string | undefined): boolean {
  const team = spaceTeamOf(teams, address)
  return !team || team.isMember
}

/**
 * What a team holds that is not a place: the first level of its list, less its topics — every project and document,
 * whichever initiative lists them. Its listing is the Folder's own read. `null` while it is read; `failed` when it
 * could not be.
 */
export function useTeamFiles(team: string | null | undefined): { files: ForeignObject[] | null; failed: boolean } {
  const { state } = useFolderContents(team)
  /*
    Every project and document the team holds, whichever initiative lists them (Katerina, 16 November, the navigation
    prototype: a team's Files and its page show where things live). Until then a file a topic listed was left out
    (Decided, 3 November), which needed a read of every topic's list; that read is gone with it.
  */
  const files = useMemo(() => (typeof state === 'object' && 'files' in state ? teamFilesOf(state.files) : null), [state])
  return { files, failed: typeof state === 'object' && 'failed' in state }
}

/**
 * The rows of a team's Files, from its listing: every live file but its topics, and never a Folder. No app makes a
 * Folder inside a team (Peek's New team, Ship's New folder and the shared create step all make a team); drawn as a
 * file, a Folder's link would open it as a team, which it is not. What it holds is listed where it lives.
 */
export function teamFilesOf(files: readonly ForeignObject[]): ForeignObject[] {
  return files.filter((file) => {
    const kind = Number(file.address?.split(':')[0])
    return !file.archived && !!file.address && kind !== KIND_BARE_FILE && kind !== KIND_CHANNEL_METADATA
  })
}


/** A stream message as the shared rule reads one: a reply names its root, as NIP-10's marked `e` does. */
const asPlaceMessage = (message: StreamMessage) => ({
  id: message.id,
  pubkey: message.by,
  kind: 9,
  created_at: message.at,
  content: message.body,
  tags: message.root !== message.id ? [['e', message.root, '', 'root']] : [],
})

/** A team chat's messages from a Folder's channel stream: those about no file (§11.1's general stream). */
export const chatMessagesOf = (messages: readonly StreamMessage[]) => messages.filter((message) => message.about.length === 0)

/**
 * When a team's chat was last written in, Unix seconds, from the stream its dot already reads: `undefined` until it is
 * read, for someone not in it, or when nothing was said there (TP-12: a dash, never a made-up date).
 */
export function useTeamChatActive(team: Team | null | undefined): number | undefined {
  const ids = useMemo(() => (team?.chat.in ? [team.id] : []), [team])
  const { streams } = useChannelStreams(ids)
  const stream = team?.chat.in ? streams[team.id] : undefined
  return useMemo(() => (stream ? chatMessagesOf(stream).reduce<number | undefined>((latest, m) => (latest === undefined || m.at > latest ? m.at : latest), undefined) : undefined), [stream])
}

/** Whether a team's chat has something new for `viewer` in its channel's stream (§11.8): only for someone in it. */
export function chatHasUnread(team: Team, stream: readonly StreamMessage[], merged: Readonly<Record<string, number>>, viewer: string): boolean {
  return chatNews(team, stream, merged, viewer).length > 0
}

/** What is new for `viewer` in a team's chat, a line each with its reason and words (ACT-3), newest first: the messages its dot lights for. */
export function chatNews(team: Team, stream: readonly StreamMessage[], merged: Readonly<Record<string, number>>, viewer: string, mine?: ReadonlySet<string>): RowNewsItem[] {
  if (!team.chat.in) return []
  const chat = chatMessagesOf(stream)
  const messages = chat.map(asPlaceMessage)
  const unread = unreadOnPlace(messages, merged, { stream: team.id, me: viewer, mine, following: team.chat })
  const byId = new Map(chat.map((m) => [m.id, m]))
  return newestFirst(explainUnread(messages, unread, viewer, (m) => ({ root: byId.get(m.id)?.root ?? m.id, words: m.content }), { mine }))
}

/**
 * Whether each team's chat has something new for the viewer, by the shared
 * rule (§11.8): at Important, a new conversation, and a reply in one they are
 * in; at All every message since they chose it; a mention always. Only a chat
 * the viewer is in can light: a member's by default, or one they chose a level
 * on or were added to. The messages are the tab's channel store's, already
 * read for the Folders' own dots: no read of its own. A team not judged yet is
 * absent.
 */
export function useTeamChatUnread(teams: readonly Team[] | null): Record<string, boolean> {
  return useTeamChatNews(teams).unread
}

/**
 * {@link useTeamChatUnread}, with each lit chat's card lines (ACT-3): the same messages, read once. `reactions`: a
 * reaction to your message lights the chat too (ACT-7), asked only by the rows that draw it orange.
 */
export function useTeamChatNews(teams: readonly Team[] | null, { reactions: withReactions = false }: { reactions?: boolean } = {}): {
  unread: Record<string, boolean>
  news: Record<string, RowNewsItem[]>
  /** A lit chat's dot colour (ACT-7): `reaction` when reactions to you are all that is new in it. */
  tones: Record<string, UnreadDotTone>
} {
  const viewer = heldToken()?.pubkey
  const ids = useMemo(() => (teams ?? []).filter((team) => team.chat.in).map((team) => team.id), [teams])
  const { streams } = useChannelStreams(ids)
  const { merged, ready } = useReadFrontier()
  const reactions = useReactionsToMe(withReactions)
  const { mine } = useMembership()
  return useMemo(() => {
    const unread: Record<string, boolean> = {}
    const news: Record<string, RowNewsItem[]> = {}
    const tones: Record<string, UnreadDotTone> = {}
    if (!viewer || !ready) return { unread, news, tones }
    for (const team of teams ?? []) {
      const stream = team.chat.in ? streams[team.id] : []
      if (!stream) continue
      const lines = chatNews(team, stream, merged, viewer, mine)
      // A reaction to your message in the chat, at the level you follow it at (ACT-7).
      const reacted = reactionNews(reactions, team.id, merged, { following: team.chat })
      const all = reacted.length > 0 ? newestFirst(lines, reacted) : lines
      unread[team.id] = all.length > 0
      if (all.length > 0) {
        news[team.id] = all
        tones[team.id] = lines.length > 0 ? 'blue' : 'reaction'
      }
    }
    return { unread, news, tones }
  }, [teams, streams, merged, ready, viewer, reactions, mine])
}
