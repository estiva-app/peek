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
