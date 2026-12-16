import { useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { IconBellOff, IconDotsVertical, IconHash } from '@tabler/icons-react'
import {
  EmptyState,
  IconButton,
  KindIcon,
  ListTable,
  ListTableRow,
  MembersPill,
  Menu,
  PageHeader,
  ScrollArea,
  SectionHeader,
  SkeletonList,
  UnreadDot,
  WithTooltip,
  thingKindOf,
  type ListTableColumn,
  type UnreadDotTone,
} from '@estiva-app/ui'
import { ARTIFACT_TYPE, type FolderSummary, type ForeignObject } from '@estiva-app/interop'
import {
  formatActive,
  teamPlaces,
  useConversationBadges,
  useMembership,
  useMentionNames,
  usePeekActions,
  usePeople,
  usePlaceFollow,
  useTeamChatActive,
  useTeamChatNews,
  useTeamFiles,
  useTeamPageDot,
  useTeamTopics,
  useTopicFacts,
  type Team,
} from '@/api'
import { PageDot } from '@/components/PageListDot'
import { Button } from '@/components/ui/Button'
import { chatLabel, TeamIcon, teamChatPath } from '@/components/views/TeamsColumn'
import { useFolderActions } from '@/components/views/useFolderActions'
import { useNotFollowing } from '@/components/views/useNotFollowing'
import { FolderActionDialog } from '@/components/views/FolderActionDialog'
import { TeamMembersDialog } from '@/components/views/TeamMembersDialog'
import { openInAppUrl } from '@/lib/appName'
import { filePath } from '@/lib/objectUrl'
import { rememberOpenedFrom } from '@/lib/openedFrom'
import { useToast } from '@/lib/toast'
import { useReportFailure } from '@/lib/failureReports'
import type { Failure } from '@estiva-app/platform'

const ICON = { size: 16, stroke: 1.5 } as const

/** Who is in it and when it was last active, as Explore lists them; both give way first in a narrow window (TP-11). */
const PLACE_COLUMNS: ListTableColumn[] = [
  // The members pill's width: three faces and the number (Katerina, 17 November).
  { label: 'Members', width: 'large', keep: 'low' },
  { label: 'Active', width: 'medium', keep: 'low' },
]

/** One place on the page, as Explore lists it (TP-09): faces and how many follow it, when anything last happened, its dot. */
interface PlaceLine {
  key: string
  href: string
  label: string
  description?: string
  icon: ReactNode
  /** How many follow it, at All or Important (Q-31); absent until read. */
  members?: number
  faces?: { name: string; picture?: string }[]
  /** Unix seconds; absent until read, or when nothing was said (a dash, TP-12). */
  active?: number
  lit: boolean
  tone?: UnreadDotTone
  /** You picked Not following on it: the one level a row shows (Q-22), as its row in the column shows it. */
  notFollowing?: boolean
  onClick?: () => void
}

/**
 * A team's page (TEA-5) with today's content in the navigation prototype's look (Katerina, 16 November, the decisions'
 * step 4). Its header: the team's icon, its name, its dot, and the Members pill, whose dialog holds Add for a member and
 * your own Leave, or Join (TP-02); Follow and Join beside it only while you are not in it (TP-04); the team's own ⋮
 * (Start a topic, Rename, Archive…) as today (TP-05). Its body takes the page's whole width (TP-07): Topics — its chat,
 * for a member, and its topics (#, today's spaces) — then the Initiatives it leads, then Files, everything it holds
 * (TP-08), each a list like Explore's, with no ⋮ and no headings on screen (TP-09, TP-10). Its people are in the Members
 * dialog, not on the page (TP-14).
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/anyone-may-join-an-open-team-and-only-its-members-add-or-mark.md
 */
export function TeamPage({
  team,
  folder,
  folders,
  reloadFolders,
}: {
  team: Team
  /** The team's Folder, for its own menu. */
  folder: FolderSummary
  folders: FolderSummary[] | null
  reloadFolders: () => Promise<unknown>
}) {
  const { joinTeam, leaveTeam, followTeam } = usePeekActions()
  const { showToast } = useToast()
  const names = useMentionNames()
  const { topics } = useTeamTopics()
  const { files, failed: filesFailed } = useTeamFiles(team.id)
  useReportFailure(filesFailed ? 'not-loaded' : undefined)
  const { menuFor, action, close } = useFolderActions()
  const [busy, setBusy] = useState(false)
  const [membersAsked, setMembers] = useState<'list' | 'add' | null>(null)
  // `?members` opens Members: the Teams column's Members row under a private team, for someone outside it (PRI-4).
  const [params, setParams] = useSearchParams()
  const linkedMembers = params.has('members')
  const members = membersAsked ?? (linkedMembers ? 'list' : null)
  const closeMembers = () => {
    setMembers(null)
    if (linkedMembers)
      setParams(
        (next) => {
          next.delete('members')
          return next
        },
        { replace: true },
      )
  }
  // The viewer, whose own row in Members holds Leave, or Join.
  const { me } = useMembership()

  const nameOf = useMemo(() => new Map((names ?? []).map((person) => [person.pubkey, person])), [names])
  const roster = usePeople()
  const faceOf = (pubkey: string) => ({
    name: nameOf.get(pubkey)?.name ?? '—',
    picture: roster?.find((person) => person.pubkey === pubkey)?.avatarSrc,
  })

  const { spaces, led } = teamPlaces(team, topics)
  const places = useMemo(() => [...spaces, ...led], [spaces, led])
  /*
    The dot beside the team's name (ACT-4): lit when its chat, a topic or an initiative it leads is, and its list is
    theirs together, each line naming where it was said.
  */
  const pageDot = useTeamPageDot(team, places, { chatHref: teamChatPath(team.id), chatWhere: `# ${chatLabel(team)}` })
  // Each place's dot, orange when reactions to you are all that is new there (ACT-7), as their rows in the column have it.
  const { unread, tones } = useConversationBadges(places, { reactions: true })
  const teams = useMemo(() => [team], [team])
  const chatNews = useTeamChatNews(teams, { reactions: true })
  const facts = useTopicFacts(places)
  const chatActive = useTeamChatActive(team)
  // Who follows the chat, as its own pill counts them (Q-31): read once the page opens, for a member, who sees the chat.
  const chatTarget = useMemo(
    () => (team.isMember ? { place: { address: team.chatAddress, team: team.id }, folder: team.id, archived: team.archived } : undefined),
    [team.isMember, team.chatAddress, team.id, team.archived],
  )
  const chatFollow = usePlaceFollow(chatTarget)
  // Not following, as the team's rows in the column say it (Katerina, 17 November: "everywhere it appears").
  const notFollowing = useNotFollowing()

  /*
    Every member may leave, a team's last owner too; nobody leaves the Company team (§3.4). A team left with no owner is
    looked after by the workspace's owners and admins.

    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-teams-last-owner-may-leave-and-the-company-teams-owners-look-after-it.md
    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-team-with-no-owner-is-looked-after-by-the-workspaces-admins.md
  */
  const canLeave = team.isMember && !team.company

  /*
    One write, and what it changed said with Undo (Katerina, 16 November, Q-10; the prototype's words): the reverse
    write, when there is one.
  */
  const run = async (
    write: () => Promise<{ ok: true } | { ok: false; reason: string }>,
    said?: { label: string; undo?: () => Promise<{ ok: true } | { ok: false; reason: string }> },
    failure: Failure = 'not-saved',
    undoFailure: Failure = 'not-saved',
  ) => {
    setBusy(true)
    const result = await write()
    setBusy(false)
    if (!result.ok) showToast({ label: result.reason, type: 'error', failure })
    else if (said) {
      const undo = said.undo
      showToast({
        label: said.label,
        type: 'success',
        ...(undo
          ? { actionLabel: 'Undo', onAction: () => void undo().then((back) => !back.ok && showToast({ label: back.reason, type: 'error', failure: undoFailure })) }
          : {}),
      })
    }
    return result.ok
  }
  const join = () => run(() => joinTeam(team.id), { label: `You joined ${team.name}`, undo: () => leaveTeam(team.id) }, 'not-joined', 'not-left')
  const leave = () => run(() => leaveTeam(team.id), { label: `You left ${team.name}`, undo: () => joinTeam(team.id) }, 'not-left', 'not-joined')
  const follow = (on: boolean) =>
    run(() => followTeam(team.id, on), { label: on ? `You follow ${team.name}` : `You stopped following ${team.name}`, undo: () => followTeam(team.id, !on) })

  // Follow and Join, side by side, only while you are not in it (TP-04); a member's Leave is on their own row in Members.
  const buttons =
    team.archived || team.isMember ? undefined : (
      <>
        <Button variant="muted" size="small" disabled={busy} onClick={() => void follow(!team.isFollowing)}>
          {team.isFollowing ? 'Unfollow' : 'Follow'}
        </Button>
        {/* A private team is joined only by being added: the relay refuses a Join there. */}
        {!team.private && (
          <Button size="small" disabled={busy} onClick={() => void join()}>
            Join
          </Button>
        )}
      </>
    )
  const menu = menuFor(folder)

  const placeLine = (topic: ForeignObject, initiative: boolean): PlaceLine => ({
    key: topic.ref,
    href: (topic.address && filePath(topic.address, topic.slots.title?.value, { team: topic.scopedTo })) || '#',
    label: topic.slots.title?.value ?? 'Untitled',
    ...(topic.slots.subtitle?.value?.trim() ? { description: topic.slots.subtitle.value.trim() } : {}),
    // One icon per kind, as its row in the column wears it: # a team's topic, ◎ an initiative.
    icon: initiative ? <KindIcon kind="topic" tone="inherit" /> : <IconHash {...ICON} aria-hidden />,
    ...(topic.address && facts.members.get(topic.address) !== undefined ? { members: facts.members.get(topic.address) } : {}),
    // Who they are, as the chat's row shows them: up to three faces in its members pill (17 November).
    ...(topic.address && facts.people.get(topic.address) ? { faces: facts.people.get(topic.address)!.slice(0, 3).map(faceOf) } : {}),
    ...(topic.address && facts.active.get(topic.address) ? { active: facts.active.get(topic.address) } : {}),
    lit: unread[topic.ref] === true,
    ...(tones?.[topic.ref] ? { tone: tones[topic.ref] } : {}),
    ...(notFollowing(team, topic) ? { notFollowing: true } : {}),
    // Opened from its team's page, a topic or an initiative keeps Teams beside it, as from the team's rows in the column
    // (Katerina, 17 November: TP-08, "Initiatives under the team, opened in the team page").
    onClick: () => topic.address && rememberOpenedFrom(topic.address, 'folders'),
  })
  const chatListed = chatFollow.listed
  const chatLine: PlaceLine | undefined = team.isMember
    ? {
        key: `chat:${team.id}`,
        href: teamChatPath(team.id),
        label: chatLabel(team),
        icon: <IconHash {...ICON} aria-hidden />,
        ...(chatListed ? { members: chatListed.length, faces: chatListed.slice(0, 3).map((l) => faceOf(l.pubkey)) } : {}),
        ...(chatActive ? { active: chatActive } : {}),
        lit: chatNews.unread[team.id] === true,
        ...(chatNews.tones[team.id] ? { tone: chatNews.tones[team.id] } : {}),
      }
    : undefined
  const rooms = [...(chatLine ? [chatLine] : []), ...spaces.map((topic) => placeLine(topic, false))]
  const initiatives = led.map((topic) => placeLine(topic, true))
  const nothingShared = team.private && !team.isMember && rooms.length === 0 && initiatives.length === 0 && files?.length === 0
  const [now] = useState(() => Date.now())

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        leading={<TeamIcon team={team} />}
        title={team.name}
        after={<PageDot dot={pageDot} />}
        members={<MembersPill members={team.members.slice(0, 3).map((member) => faceOf(member.pubkey))} count={team.members.length} onClick={() => setMembers('list')} />}
        // The buttons with words in the header's own place, 8px before the ⋮ (kit, 16 November).
        button={buttons}
        actions={
          menu ? (
            <Menu
              align="right"
              trigger={
                <IconButton aria-label="More" tooltip="More">
                  <IconDotsVertical {...ICON} />
                </IconButton>
              }
            >
              {menu}
            </Menu>
          ) : undefined
        }
      />
      {/* The page's whole width, 24px in, its parts 24px apart, as Explore's (TP-07). */}
      <ScrollArea className="min-h-0 flex-1" contentClassName="flex flex-col gap-6 px-6 py-5">
        {/* Someone outside a private team that shares nothing sees only that (PRI-4's story "nothing shared yet"). */}
        {nothingShared ? (
          <EmptyState scope="rows" message="Nothing shared yet." />
        ) : (
          <section className="flex flex-col gap-1">
            <SectionHeader title="Topics" count={rooms.length} hover="none" />
            {rooms.length === 0 ? <EmptyState scope="rows" message="No topics yet." /> : <PlaceTable label={`${team.name}’s topics`} lines={rooms} now={now} />}
          </section>
        )}
        {initiatives.length > 0 && (
          <section className="flex flex-col gap-1">
            <SectionHeader title="Initiatives" count={initiatives.length} hover="none" />
            <PlaceTable label={`${team.name}’s initiatives`} lines={initiatives} now={now} />
          </section>
        )}
        {/* A team holding no files shows no Files at all: an empty heading tells nobody anything. */}
        {(filesFailed || files === null || files.length > 0) && (
          <section className="flex flex-col gap-1">
            <SectionHeader title="Files" {...(files ? { count: files.length } : {})} hover="none" />
            {filesFailed ? (
              <EmptyState scope="rows" message="Couldn’t load its files. Reload to try again." />
            ) : files === null ? (
              <SkeletonList />
            ) : (
              // No ⋮ on the page (Katerina, 16 November): a file's is on its row in the column.
              <ListTable aria-label={`${team.name}’s files`} columns={[]}>
                {files.map((file) => {
                  /*
                    An Artifact has no page in Peek: the document app draws the whole page (Leaf), and its row opens
                    there in a new tab, as another app's file does from a heading (`ListedFileHeading`).
                    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-artifact-is-shared-like-a-signal-and-the-document-app-draws-the-whole-page.md
                  */
                  const elsewhere = file.namedType === ARTIFACT_TYPE ? openInAppUrl(file) : undefined
                  return (
                    <ListTableRow
                      key={file.ref}
                      href={elsewhere ?? ((file.address && filePath(file.address, file.slots.title?.value, { team: file.scopedTo })) || '#')}
                      external={!!elsewhere}
                      label={file.slots.title?.value ?? 'Untitled'}
                      icon={<KindIcon kind={thingKindOf(file.kind, file.namedType)} tone="inherit" />}
                      {...(elsewhere ? {} : { onClick: () => file.address && rememberOpenedFrom(file.address, 'folders') })}
                      cells={[]}
                    />
                  )
                })}
              </ListTable>
            )}
          </section>
        )}
      </ScrollArea>
      {members && (
        // Today's members, people and agents (an agent's face says so); Add for a member; your own Leave or Join on your row.
        <TeamMembersDialog
          team={team}
          {...(team.archived || !me
            ? {}
            : canLeave
              ? { self: { action: 'leave' as const, id: me, onToggle: leave } }
              : !team.isMember && !team.private
                ? { self: { action: 'join' as const, id: me, onToggle: join } }
                : {})}
          initialView={members}
          onClose={closeMembers}
        />
      )}
      {action && <FolderActionDialog key={`${action.kind}:${action.folder.id}`} action={action} folders={folders} reload={reloadFolders} onClose={close} />}
    </div>
  )
}

/** A team's places as Explore lists them (TP-09): no ⋮, no headings on screen (TP-10), Members and Active give way first. */
function PlaceTable({ label, lines, now }: { label: string; lines: PlaceLine[]; now: number }) {
  return (
    <ListTable aria-label={label} columns={PLACE_COLUMNS} end headings={false}>
      {lines.map((line) => (
        <ListTableRow
          key={line.key}
          href={line.href}
          label={line.label}
          {...(line.description ? { description: line.description } : {})}
          icon={line.icon}
          {...(line.onClick ? { onClick: line.onClick } : {})}
          cells={[
            // The kit's members pill, nothing to press: the row opens its place (Katerina, 17 November).
            line.members === undefined ? undefined : line.members === 0 ? '0' : <MembersPill readOnly members={line.faces ?? []} count={line.members} />,
            // Nothing said yet, or not read: a dash, never a made-up date (TP-12).
            line.active ? formatActive(line.active * 1000, now) : undefined,
          ]}
          {...(line.lit || line.notFollowing
            ? {
                end: (
                  /*
                    Its row's end: the crossed-out bell while you are not following it, as the header's bell wears it,
                    its words in the tooltip (Katerina, 17 November); then its dot while it lights.
                  */
                  <span className="flex items-center gap-2">
                    {line.notFollowing && (
                      <WithTooltip label="Not following: you are only notified when someone names you">
                        <IconBellOff {...ICON} className="text-text-muted" role="img" aria-label="Not following" />
                      </WithTooltip>
                    )}
                    {line.lit && <UnreadDot {...(line.tone ? { tone: line.tone } : {})} />}
                  </span>
                ),
              }
            : {})}
        />
      ))}
    </ListTable>
  )
}
