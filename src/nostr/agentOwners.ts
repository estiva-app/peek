/**
 * Whom each key stands for, from the workspace's profiles — Peek's one answer
 * to "is this key a person's agent, and whose?" (§11.8, the shared
 * `personOfFrom`): a person stands for themselves, a person's agent for the
 * owner its profile names by its verified NIP-OA tag (§6.5), and an agent
 * whose profile names no person, such as the relay's own, for nobody (`null`).
 * What an agent creates or writes is its person's (THEJ-2, NOA-4), so every
 * fold of who is in something reads this, and no list draws an agent's row.
 *
 * One stable function, kept current by the membership provider whenever the
 * profiles are read: the folds that take it (`membersOf`, `followingOf`,
 * `placeListing`) run outside React too, and its identity never changes, so
 * no memo re-runs only because the profiles were read again. Before the first
 * read every key is a person, as for a reader without the agent's profile (§11.8).
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-agents-owner-is-a-member-of-the-files-their-agent-writes.md
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/naming-a-persons-agent-places-its-person.md
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-persons-agent-is-with-them-wherever-they-are-and-is-never-a-member-beside-them.md
 */
import { personOfFrom, type PersonOf } from '@estiva-app/conversation'

/** A profile as far as this question reads it: NIP-24 `bot`, and the verified owner. */
export type StandingProfile = { pubkey: string; bot?: boolean; owner?: string }

let current: PersonOf = (key) => key

/** Keep the lookup current: the membership provider and the directory read call it with each read of the profiles. */
export function setAgentOwners(profiles: Iterable<StandingProfile>): void {
  current = personOfFrom(profiles)
}

/** Whom `key` stands for: itself (a person), its person (an agent), or `null` (an agent that is nobody's). */
export const personOf: PersonOf = (key) => current(key)

/** The same question, answered from profiles in hand (a component's directory), for lists drawn from props. */
export function personOfProfiles(...sources: ReadonlyArray<Readonly<Record<string, { bot?: boolean; owner?: string }>> | undefined>): PersonOf {
  const merged = new Map<string, StandingProfile>()
  for (const source of sources) for (const [pubkey, p] of Object.entries(source ?? {})) if (!merged.has(pubkey)) merged.set(pubkey, { pubkey, ...(p.bot ? { bot: true } : {}), ...(p.owner ? { owner: p.owner } : {}) })
  return personOfFrom(merged.values())
}

/**
 * The viewer's own agents as this device last read them, so a reopened Peek
 * asks for their files in its first membership read instead of a second one
 * once the profiles land (~7 s later on Miky's workspace). Kept per viewer;
 * what it holds is public (each agent's profile names its owner), and a wrong
 * copy only widens or narrows that first read until the profiles correct it.
 */
const OWN_AGENTS_KEY = 'peek-own-agents:'

export function rememberedOwnAgents(me: string | undefined): ReadonlySet<string> {
  if (!me) return new Set()
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(OWN_AGENTS_KEY + me) ?? '[]')
    return new Set(Array.isArray(kept) ? kept.filter((k): k is string => typeof k === 'string') : [])
  } catch {
    return new Set()
  }
}

/** Set by sign-out: this tab writes none again, whatever profiles still arrive. */
let signedOut = false

/**
 * Remove every person's remembered agents from this browser: it names who used Peek here, and what Peek
 * kept goes at sign-out or when someone else signs in (record peek-keeps-a-plain-copy-on-the-device-until-sign-out).
 * `signOut`: this tab writes none again.
 */
export function clearOwnAgents({ signOut = false }: { signOut?: boolean } = {}): void {
  if (signOut) signedOut = true
  try {
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(OWN_AGENTS_KEY)) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
  } catch {
    // Without storage nothing was kept.
  }
}

/** A new page load, for tests: an earlier test's sign-out stays with its own page. */
export function resetOwnAgentsForTest(): void {
  signedOut = false
}

export function rememberOwnAgents(me: string | undefined, agents: ReadonlySet<string>): void {
  if (!me || signedOut) return
  try {
    if (agents.size === 0) localStorage.removeItem(OWN_AGENTS_KEY + me)
    else localStorage.setItem(OWN_AGENTS_KEY + me, JSON.stringify([...agents]))
  } catch {
    // Without storage the next open reads the agents' files once the profiles land, as before.
  }
}
