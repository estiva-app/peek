import { MembersDialog, type MembersDialogCandidate, type MembersDialogProps } from '@estiva-app/ui'
import { useMembership, useMentionNames, usePeekActions, usePeople, usePersonOf, type Team } from '@/api'
import { useToast } from '@/lib/toast'

/**
 * A team's Members, the same wherever it opens: the team's page and, for someone outside a private team, the Members
 * row under it in the Teams column (PRI-4's story "its members").
 *
 * Today's members: people only, as the relay lists them (a person's agent is with its person, never a row; NOA-3).
 * Add for a member, offering the company's people not on the team, never an agent, an app's or the server's own key,
 * and never the viewer (TEA-11). Someone outside a
 * private team is told whom to ask: there is no Ask to join (Journal, 7 December). A workspace owner or admin who is
 * not a member, on a team with no owner, adds its owner and stays outside; interop names them among the team's
 * `admins` exactly then.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-service-key-is-let-in-but-is-not-in-the-company.md
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-team-with-no-owner-is-looked-after-by-the-workspaces-admins.md
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-private-team-has-a-front-room-and-an-inside-room.md
 */
export function TeamMembersDialog({
  team,
  self,
  initialView,
  onClose,
}: {
  team: Team
  /** The viewer's own row: Leave, or Join on an open team. */
  self?: MembersDialogProps['self']
  initialView?: 'list' | 'add'
  onClose: () => void
}) {
  const { addToTeam } = usePeekActions()
  const { showToast } = useToast()
  const names = useMentionNames()
  const roster = usePeople()
  const personOf = usePersonOf()
  const { me } = useMembership()
  const nameOf = new Map((names ?? []).map((person) => [person.pubkey, person]))
  const faceOf = (pubkey: string) => ({
    name: nameOf.get(pubkey)?.name ?? '—',
    picture: roster?.find((person) => person.pubkey === pubkey)?.avatarSrc,
  })
  const inTeam = new Set(team.members.map((member) => member.pubkey))
  const candidates: MembersDialogCandidate[] = (roster ?? []).flatMap((person) =>
    // People only, by the one shared question (NOA-5): the relay refuses a person's agent on a team (CLAU-1, CLAU-7).
    person.pubkey && !inTeam.has(person.pubkey) && personOf(person.pubkey) === person.pubkey ? [{ id: person.pubkey, label: person.name, picture: person.avatarSrc }] : [],
  )
  // Looking after a team with no owner: a workspace owner or admin interop names among its admins, not in it.
  const stewardOutside = !team.isMember && !!me && team.admins.includes(me)
  const canAdd = !team.archived && candidates.length > 0 && (team.isMember || stewardOutside)

  const add = async (chosen: MembersDialogCandidate[]) => {
    // Looking after it, an admin gives the team one owner; once it has one, the owner adds the rest.
    if (stewardOutside && chosen.length > 1) {
      showToast({ label: 'Add one person as its owner. They can add the rest.', type: 'error', failure: 'not-added' })
      return false
    }
    for (const person of chosen) {
      const result = stewardOutside ? await addToTeam(team.id, person.id, 'owner') : await addToTeam(team.id, person.id)
      if (!result.ok) {
        showToast({ label: result.reason, type: 'error', failure: 'not-added' })
        return false
      }
    }
    // Said, with no Undo: they may already have seen it (Q-10).
    showToast({ label: `Added to ${team.name}`, type: 'success' })
    return true
  }

  const note = stewardOutside ? 'No owner yet. As an admin, you can add one.' : !team.isMember && team.private ? 'Ask a member to add you.' : undefined

  return (
    <MembersDialog
      // Its owners say so: someone outside asks one of them (PRI-4's story "its members").
      members={team.members.map((member) => ({
        id: member.pubkey,
        ...faceOf(member.pubkey),
        ...(team.admins.includes(member.pubkey) ? { caption: 'Owner' } : {}),
      }))}
      count={team.members.length}
      {...(self ? { self } : {})}
      {...(canAdd ? { candidates, onAdd: add } : {})}
      {...(note ? { note } : {})}
      {...(initialView ? { initialView } : {})}
      onClose={onClose}
    />
  )
}
