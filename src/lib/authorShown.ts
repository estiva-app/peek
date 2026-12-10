import type { AgentOf } from '@estiva-app/ui'

/** Who a message or a row is drawn as: its author, or for a person's agent the person, with the agent named on the mark. */
export interface AuthorShown {
  name: string
  picture?: string
  /** An agent that works for nobody: the kit's robot. */
  bot?: boolean
  /** A person's agent wrote it: `name` and `picture` are its person's, and the face carries the mark. */
  agent?: AgentOf
}

/** What a profile says about a key, as any of Peek's people reads give it. */
export interface ProfileFacts {
  name?: string
  picture?: string
  bot?: boolean
  /** The person this agent works for, verified from its profile's NIP-OA tag (SPEC §6.5). */
  owner?: string
}

/**
 * A person's agent is drawn as its person: their picture and name, with the kit's agent mark naming the agent. The
 * person is the owner its profile names by a verified NIP-OA tag (SPEC §6.5), so no agent can wear someone else's
 * face. Your own agent reads as `nameOf` names you ("You"), as Peek names your own messages (Miky, WHA-4 kickoff).
 * Until the person's profile is read, the agent's own name and the mark, never a blank face; an agent that works for
 * nobody keeps the robot.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-persons-agent-is-with-them-wherever-they-are-and-is-never-a-member-beside-them.md
 */
export function authorShown(
  pubkey: string,
  viewerPubkey: string | null | undefined,
  profileOf: (pubkey: string) => ProfileFacts | undefined,
  nameOf: (pubkey: string) => string,
): AuthorShown {
  const profile = profileOf(pubkey)
  const owner = profile?.owner
  if (!owner) return { name: nameOf(pubkey), picture: profile?.picture, bot: profile?.bot === true }
  // An agent that has not named itself yet is still named as one when you point at its mark, never "—".
  const own = nameOf(pubkey)
  const agent: AgentOf = { name: own === '—' ? 'An agent' : own }
  const person = profileOf(owner)
  if (owner !== viewerPubkey && !person?.name) return { name: agent.name, bot: false, agent }
  return { name: nameOf(owner), picture: person?.picture, bot: false, agent }
}
