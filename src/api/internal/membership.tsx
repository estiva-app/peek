/**
 * What the viewer is told about — the one seam the unread dots are judged over
 * (SPEC §11.8, CON-19). It replaces following (FOL-30).
 *
 * The relay is the source (`useMembershipSync`); this is the seam the app reads
 * it through, so a row, a page header and both unread hooks agree on it, and a
 * change in one place moves the others in the same render. Nothing is seeded
 * from Convex and nothing is written there.
 *
 * ## Keys
 *
 * A **file** is a key by its address; a **Folder's general stream** by its
 * uuid. A file's membership is the fold over its events. A Folder has nothing
 * to read (Miky, 2026-10-01), so nobody is a member of its own chat and it
 * lights only for a message that names the viewer. `termsOf` answers both the
 * same way for a judge: member or not, since when, muted or not.
 *
 * ## Read it, do not interpret `unknown`
 *
 * While `state` is `unknown` every answer is "not a member", which is right
 * for a control and wrong for a gate: the unread hooks must read `state` and
 * judge nothing before it leaves `unknown`, or every dot goes out on load and
 * comes back a second later.
 *
 * ## Outside the provider
 *
 * A story or a test that mounts a row without `PeekDataProvider` gets an inert
 * value — `unknown`, nobody a member, controls that do nothing — rather than a
 * throw, so the rows can be drawn on their own.
 */
import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react'
import { membershipJudges, ownAgentsOf, streamTermsOf, type StreamTerms } from '@estiva-app/conversation'
import type { SignedEvent } from '@estiva-app/protocol'
import { useWorkspaceProfiles } from '@/api/people'
import { rememberedOwnAgents, rememberOwnAgents, setAgentOwners } from '@/nostr/agentOwners'
import { heldToken } from '@/auth/heldSession'
import { type MembershipState, useMembershipSync } from '@/nostr/useMembershipSync'
import { RELAY_URL } from '@/api/relayUrl'

export interface MembershipSeam {
  state: MembershipState
  /** The viewer's pubkey, or undefined with no live token. */
  me: string | undefined
  /**
   * The viewer's own agents, by the verified owner tag on each agent's profile:
   * their messages count as the viewer's own, so they light no dot and no
   * Screener row for the viewer (PEE-79). Every unread judge takes it as `mine`.
   * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-agents-profile-says-whose-it-is.md
   */
  mine: ReadonlySet<string>
  /** Whether the viewer is a member of a file. For a control; a gate reads `termsOf`. */
  isMember: (key: string) => boolean
  /**
   * Whether the read has a word on the viewer in this file: an event naming
   * them within the horizon, or the file is theirs. Without one, `isMember` is
   * false even for a file joined before the horizon; the Topics screen reads
   * those over all history (7525c414).
   */
  judges: (key: string) => boolean
  termsOf: (key: string) => StreamTerms
  /** Whether a message's content names the viewer: it counts through a mute (§11.8). */
  isMentioned: (messageId: string) => boolean
  /** Whether a message names the viewer urgently (SPEC §13.1, CON-17) — Desk's Urgent for a file. */
  isUrgent: (messageId: string) => boolean
  /** File addresses the viewer is a member of — what the Screener asks the relay about. */
  memberFiles: readonly string[]
  /** The changes naming the viewer on one place — a level, an Add, a join, a leave — for the shared `followingOf` (TEA-6). */
  changesOf: (address: string) => readonly SignedEvent[]
  /**
   * The comments the viewer wrote or that tag them, within the read's horizon, oldest first: what a topic's dot
   * judges on the files it lists beside the Topics column's own (ACT-2), with no read of its own.
   */
  namedComments: readonly SignedEvent[]
  /** Unix seconds the read reaches back to: a place the viewer made is theirs from here. */
  floor: number
  /** Join or leave a file; local at once, then published. */
  /** Resolves `true` once the relay holds the change; otherwise why nothing changed — no seam, no answer yet, no Folder, or the relay's refusal — in words a toast can show. */
  setMember: (file: string, folder: string, member: boolean, person?: string) => Promise<true | string>
  /** Re-read the relay, e.g. after the viewer wrote in a file. */
  refresh: () => Promise<void>
}

const NOT_A_MEMBER: StreamTerms = { member: false, muted: false }
const NO_CHANGES: readonly SignedEvent[] = []

const INERT: MembershipSeam = {
  state: 'unknown',
  me: undefined,
  mine: new Set(),
  isMember: () => false,
  judges: () => false,
  termsOf: () => NOT_A_MEMBER,
  isMentioned: () => false,
  isUrgent: () => false,
  memberFiles: [],
  changesOf: () => [],
  namedComments: NO_CHANGES,
  floor: 0,
  setMember: async () => 'Peek is not connected to the relay here.',
  refresh: async () => {},
}

const MembershipContext = createContext<MembershipSeam | null>(null)

/*
  The held token, expired or not (AUT-3), so it is null only once signed out;
  `validToken()` was null during every silent renewal (PEEK-108). A render in
  such a window must not read the viewer as nobody, or every dot goes out and
  comes back: the last pubkey seen stands until a token says otherwise.
*/
let lastPubkey: string | undefined
function viewerPubkey(): string | undefined {
  const pubkey = heldToken()?.pubkey
  if (pubkey) lastPubkey = pubkey
  return lastPubkey
}

export function MembershipProvider({ children }: { children: ReactNode }) {
  // Where the relay lives: a build-time value since REM-2, so membership works
  // with Convex unreachable.
  const me = viewerPubkey()
  const profiles = useWorkspaceProfiles()
  // The same set while its keys are the same: the profiles are re-read on every focus, and a new set would re-judge every dot.
  const held = useRef<{ me: string | undefined; agents: ReadonlySet<string> } | undefined>(undefined)
  const mine = useMemo(() => {
    const kept = held.current && held.current.me === me ? held.current.agents : rememberedOwnAgents(me)
    held.current = { me, agents: kept }
    // Until the profiles are read, the agents this device last saw: the first membership read then asks
    // for their files with everything else, rather than a second read once the profiles land.
    if (profiles === undefined) return kept
    // Every agent's owner, for the folds of who is in a file or a place (THEJ-2).
    setAgentOwners(profiles)
    const next = ownAgentsOf(profiles, me)
    if (next.size === kept.size && [...next].every((k) => kept.has(k))) return kept
    held.current = { me, agents: next }
    rememberOwnAgents(me, next)
    return next
  }, [profiles, me])
  // What the viewer's own agents created is the viewer's too: read for, and judged as theirs (THEJ-2).
  const sync = useMembershipSync(RELAY_URL, mine)

  // The rule is `@estiva-app/conversation`'s, so Ship's Topics judges a topic as Peek does (SHIPS-2).
  const read = useMemo(() => ({ files: sync.files, floor: sync.floor }), [sync.files, sync.floor])
  const termsOf = useCallback((key: string): StreamTerms => streamTermsOf(key, read, me, sync.muted, mine), [read, me, sync.muted, mine])
  const judges = useCallback((key: string) => membershipJudges(key, read, me, mine), [read, me, mine])
  const isMentioned = useCallback((id: string) => sync.mentioned.has(id), [sync.mentioned])
  const isUrgent = useCallback((id: string) => sync.urgent.has(id), [sync.urgent])
  const memberFiles = useMemo(
    () =>
      [...sync.files]
        .filter(([, membership]) => membership.member)
        .map(([file]) => file)
        .sort(),
    [sync.files],
  )

  const value = useMemo<MembershipSeam>(
    () => ({
      state: sync.state,
      me,
      mine,
      isMember: (key) => termsOf(key).member,
      judges,
      termsOf,
      isMentioned,
      isUrgent,
      memberFiles,
      changesOf: (address) => sync.changes.get(address) ?? NO_CHANGES,
      namedComments: sync.named,
      floor: sync.floor,
      setMember: sync.setMember,
      refresh: sync.refresh,
    }),
    [sync.state, sync.setMember, sync.refresh, sync.changes, sync.named, sync.floor, me, mine, termsOf, judges, isMentioned, isUrgent, memberFiles],
  )
  return <MembershipContext.Provider value={value}>{children}</MembershipContext.Provider>
}

export function useMembership(): MembershipSeam {
  return useContext(MembershipContext) ?? INERT
}
