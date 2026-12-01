/**
 * Who each agent works for, from the workspace's profiles: the owner its
 * profile names by its verified NIP-OA tag (SPEC §6.5). What an agent creates
 * is its owner's too, a file or a topic or space (§11.8, THEJ-2), so every
 * fold of who is in something reads this.
 *
 * One stable function, kept current by the membership provider whenever the
 * profiles are read: the folds that take it (`membersOf`, `followingOf`,
 * `placeListing`) run outside React too, and its identity never changes, so
 * no memo re-runs only because the profiles were read again. Before the first
 * read it names nobody, as a reader without the agent's profile does (§11.8).
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-agents-owner-is-a-member-of-the-files-their-agent-writes.md
 */
import { ownersOf, type OwnerOf } from '@estiva-app/conversation'

let current: OwnerOf = () => undefined

/** Keep the lookup current: the membership provider calls it with each read of the profiles. */
export function setAgentOwners(profiles: Iterable<{ pubkey: string; owner?: string }>): void {
  current = ownersOf(profiles)
}

/** Who `author` works for, when it is an agent with an owner; undefined otherwise. */
export const ownerOfAgent: OwnerOf = (author) => current(author)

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
