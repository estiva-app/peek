/**
 * People reads — the workspace directory, from the relay.
 *
 * One read answers all of it: the roster (`kind:13534`) and every profile
 * (`kind:0`), shared by every caller on screen. People (REM-3), the @-mention
 * and invite list, the names mentions render with and the viewer's own name and
 * face (REM-6) are each a view over that one answer — Convex's `users` table,
 * which used to be the copy all of these read, is not consulted.
 *
 * Demo mode (no relay) answers from the mock cast, whose ids are its own.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { SignedEvent } from '@estiva-app/protocol'
import { personOfFrom, type PersonOf } from '@estiva-app/conversation'
import { PEOPLE as MOCK_PEOPLE } from '@/data/peopleData'
import { validToken, type StoredToken } from '@/auth/estivaId'
import { heldToken, useSessionResumed } from '@/auth/heldSession'
import { queryRelay } from '@/nostr/bridge'
import { readFromCopy } from '@/nostr/deviceCopy'
import { waitingOutAway } from '@/nostr/relayAway'
import {
  mentionablePeopleOf,
  profilesOf,
  workspaceFilters,
  workspacePeopleOf,
  type WorkspacePerson,
  type WorkspaceProfile,
} from '@/nostr/workspacePeople'
import { useRefreshTriggers } from '@/lib/useRefreshTriggers'
import { authorShown, type AuthorShown } from '@/lib/authorShown'
import { CURRENT_USER_NAME } from './currentUser'
import { RELAY_URL, hasRelay } from './relayUrl'
import type { Person } from './types'

/** One read per minute, shared by every caller on screen. */
let workspaceCache: { at: number; events: SignedEvent[] } | null = null
let workspaceInFlight: Promise<SignedEvent[]> | null = null
/** The last read failed, and none has answered since (PEEKS-26). */
let workspaceFailed = false
const workspaceListeners = new Set<() => void>()
const listenToWorkspace = (listener: () => void) => {
  workspaceListeners.add(listener)
  return () => void workspaceListeners.delete(listener)
}
function settleWorkspace(failed: boolean) {
  workspaceFailed = failed
  for (const listener of [...workspaceListeners]) listener()
}

function readWorkspace(relayUrl: string, token: StoredToken): Promise<SignedEvent[]> {
  if (workspaceCache && Date.now() - workspaceCache.at < 60_000) return Promise.resolve(workspaceCache.events)
  const ask = async () => {
    const result = await queryRelay(relayUrl, workspaceFilters(), token.accessToken, token.pubkey)
    if (!result.ok) throw new Error(result.reason ?? 'the server did not answer')
    return result
  }
  // The first read waits out a relay that gives no answer, as a file's page does (PEE-99): DMs has nobody to draw without it.
  workspaceInFlight ??= (workspaceCache || workspaceFailed ? ask() : waitingOutAway(ask))
    .then((result) => {
      workspaceCache = { at: Date.now(), events: result.events }
      settleWorkspace(false)
      return result.events
    })
    .catch((error: unknown) => {
      settleWorkspace(true)
      throw error
    })
    .finally(() => {
      workspaceInFlight = null
    })
  return workspaceInFlight
}

/**
 * The roster and every profile, as the relay last answered. `undefined` until
 * the first read lands, and in demo mode, which has no relay to ask.
 *
 * Read on mount and again on the app's refresh triggers (focus, reconnect), so
 * a rename in Estiva ID shows on the next load at the latest. After a read that
 * failed, every 30 s too, one request for every caller: a list with no names to
 * draw would load for good (PEEKS-26).
 */
function useWorkspaceEvents(): SignedEvent[] | undefined {
  // Read again once a renewal ends a stretch on an expired token, as Open work and Starred are (AUT-3).
  const resumed = useSessionResumed()
  const [events, setEvents] = useState<SignedEvent[] | undefined>(() => workspaceCache?.events)

  const refresh = useCallback(() => {
    const token = validToken()
    if (!hasRelay || !RELAY_URL || !token) return
    readWorkspace(RELAY_URL, token)
      .then(setEvents)
      .catch((error) => console.warn('[people] could not read the workspace from the relay:', error))
  }, [])
  useEffect(() => {
    // The names the copy on the device holds, until the relay's land (PEE-2).
    const token = heldToken()
    if (hasRelay && RELAY_URL && token && !workspaceCache) {
      void readFromCopy(RELAY_URL, workspaceFilters(), token.pubkey).then((cached) => {
        if (cached?.length) setEvents((current) => current ?? cached)
      })
    }
    refresh()
  }, [refresh, resumed])
  const failed = useSyncExternalStore(listenToWorkspace, () => workspaceFailed)
  useRefreshTriggers(refresh, { enabled: hasRelay, interval: failed })
  // Another caller's read answered: nobody waits for their own turn.
  useEffect(() => listenToWorkspace(() => workspaceCache && setEvents((current) => current ?? workspaceCache?.events)), [])

  return events
}

/** The person's "Try again": no longer failed, and asked afresh. */
function retryWorkspace() {
  // The held token too: pressed on an expired one, it asks and fails again rather than doing nothing.
  const token = validToken() ?? heldToken()
  if (!RELAY_URL || !token) return
  settleWorkspace(false)
  readWorkspace(RELAY_URL, token).catch((error) => console.warn('[people] could not read the workspace from the relay:', error))
}

/** Asks for the workspace's people again, while the last read of them failed; undefined otherwise. */
export function usePeopleRetry(): (() => void) | undefined {
  return useSyncExternalStore(listenToWorkspace, () => workspaceFailed) ? retryWorkspace : undefined
}

/** Parsed once per answer, however many hooks ask. */
const profilesByAnswer = new WeakMap<readonly SignedEvent[], Map<string, WorkspaceProfile>>()

function profilesFor(events: readonly SignedEvent[]): Map<string, WorkspaceProfile> {
  let profiles = profilesByAnswer.get(events)
  if (!profiles) {
    profiles = profilesOf(events)
    profilesByAnswer.set(events, profiles)
  }
  return profiles
}

const toPerson = (p: WorkspacePerson & { bot?: true }): Person => ({
  id: p.pubkey,
  name: p.name,
  role: '',
  avatarSrc: p.picture,
  pubkey: p.pubkey,
  ...(p.bot ? { bot: true } : {}),
})

/**
 * Everyone the viewer can DM, from the relay — REM-3.
 *
 * The workspace's roster, named by each member's profile, humans only and
 * never the viewer (`workspacePeopleOf` says why each). A person's `id` **is**
 * their pubkey: it is what a DM route, a star and an open-work entry are keyed
 * by, and the one key every app can read.
 *
 * `include` keeps people the viewer already has a DM with on the list after
 * they leave the roster. `undefined` while the first read is in flight; demo
 * mode answers from the mock cast, whose ids are its own.
 */
export function useWorkspacePeople(include: readonly string[] = NONE): Person[] | undefined {
  const events = useWorkspaceEvents()
  const includeKey = include.join(',')
  return useMemo(() => {
    if (!hasRelay) return MOCK_PEOPLE
    if (events === undefined) return undefined
    const extra = includeKey ? includeKey.split(',') : []
    return workspacePeopleOf(events, heldToken()?.pubkey, extra).map(toPerson)
  }, [events, includeKey])
}

const NONE: readonly string[] = []

/** A person's DM id is their pubkey (REM-3): 64 lowercase hex. */
export function isPersonKey(id: string): boolean {
  return /^[0-9a-f]{64}$/.test(id)
}

/**
 * Everyone the viewer can @-mention or invite: the roster, agents included,
 * never the viewer (`mentionablePeopleOf`). Ids are pubkeys, as on People.
 *
 * `undefined` while the first read is in flight — callers guard or render a
 * skeleton (the kit's `SkeletonList`).
 */
export function usePeople(): Person[] | undefined {
  const events = useWorkspaceEvents()
  return useMemo(() => {
    if (!hasRelay) return MOCK_PEOPLE
    if (events === undefined) return undefined
    return mentionablePeopleOf(events, heldToken()?.pubkey).map(toPerson)
  }, [events])
}

/**
 * Pubkey to name for everyone Peek can name, for resolving mentions.
 *
 * Deliberately not {@link usePeople}: that one is the suggestion list and
 * excludes the viewer and anyone off the roster, which is right for "who can I
 * @" and wrong for "who is this key".
 */
export function useMentionNames(): Array<{ pubkey: string; name: string; bot?: true }> | undefined {
  const profiles = useWorkspaceProfiles()
  return useMemo(() => {
    if (!hasRelay) return MOCK_PEOPLE.flatMap((p) => (p.pubkey ? [{ pubkey: p.pubkey, name: p.name }] : []))
    // An agent's profile says so (NIP-24 `bot`): a face drawn for it is the kit's robot.
    return profiles?.map(({ pubkey, name, bot }) => ({ pubkey, name, ...(bot ? { bot } : {}) }))
  }, [profiles])
}

/**
 * Who a key is drawn as on a row (WHA-5): a person's agent as that person, with the agent named on the mark
 * (`authorShown`). Read from the same profiles as {@link useMentionNames}, so it adds no read. A row passes the
 * answer's `agent` on, and keeps its own naming for everyone else: the answer names the viewer "You" and a nameless
 * key "—", which a row may say differently.
 */
export function useShownAs(): (pubkey: string) => AuthorShown {
  const profiles = useWorkspaceProfiles()
  return useMemo(() => {
    const byKey = new Map((profiles ?? []).map((p) => [p.pubkey, p] as const))
    const me = heldToken()?.pubkey
    // Only the viewer is "You": someone who calls themselves that is a dash, as `project` draws them.
    const nameOf = (key: string) => {
      if (key === me) return CURRENT_USER_NAME
      const name = byKey.get(key)?.name
      return name && name.trim().toLowerCase() !== CURRENT_USER_NAME.toLowerCase() ? name : '—'
    }
    return (pubkey: string) => authorShown(pubkey, me, (key) => byKey.get(key), nameOf)
  }, [profiles])
}

/**
 * Every named profile on the relay — the viewer, agents and people off the
 * roster included. `undefined` while loading and in demo mode.
 */
export function useWorkspaceProfiles(): WorkspaceProfile[] | undefined {
  const events = useWorkspaceEvents()
  return useMemo(() => (hasRelay && events ? [...profilesFor(events).values()] : undefined), [events])
}

/** The same question from profiles in hand, for a list drawn from a directory passed as props. */
export { personOfProfiles } from '@/nostr/agentOwners'
export type { PersonOf }

/**
 * Whom each key stands for (§11.8): a person, a person's agent's person, or
 * `null` for an agent that is nobody's. The one question every member list and
 * Add picker asks; a list holds `k` only when `personOf(k) === k`.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-persons-agent-is-with-them-wherever-they-are-and-is-never-a-member-beside-them.md
 */
export function usePersonOf(): PersonOf {
  const profiles = useWorkspaceProfiles()
  return useMemo(() => personOfFrom(profiles ?? []), [profiles])
}

/**
 * The signed-in pubkey and its profile, if it has one (REM-6).
 *
 * `undefined` until the first read lands, or with no session; `profile` is
 * absent for a key that has never published a name. Demo mode has no viewer
 * key and answers `undefined` — `useCurrentUser` owns the demo's viewer.
 */
export function useViewerProfile(): { pubkey: string; profile?: WorkspaceProfile } | undefined {
  const events = useWorkspaceEvents()
  const pubkey = heldToken()?.pubkey
  return useMemo(() => {
    if (!hasRelay || !pubkey || events === undefined) return undefined
    const profile = profilesFor(events).get(pubkey)
    return profile ? { pubkey, profile } : { pubkey }
  }, [events, pubkey])
}

/**
 * A person's face as a members pill draws it — their name and their picture — by their key: the team page's own,
 * shared with Explore (Katerina, 17 November: "the members and their avatars is known already"). Members are people
 * only (NOA-5), so no face here is an agent's. Someone Peek cannot name yet is a dash, as the team page drew them.
 */
export function useFaceOf(): (pubkey: string) => { name: string; picture?: string } {
  const names = useMentionNames()
  const roster = usePeople()
  return useMemo(() => {
    const named = new Map((names ?? []).map((person) => [person.pubkey, person]))
    const pictured = new Map((roster ?? []).flatMap((person) => (person.pubkey && person.avatarSrc ? [[person.pubkey, person.avatarSrc] as const] : [])))
    return (pubkey: string) => {
      const picture = pictured.get(pubkey)
      return { name: named.get(pubkey)?.name ?? '—', ...(picture ? { picture } : {}) }
    }
  }, [names, roster])
}
