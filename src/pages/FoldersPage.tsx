import { useEffect, useState, type ReactNode } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useLastSelection } from '@/lib/lastSelection'
import { usePagePicture } from '@/lib/pagePicture'
import { IconTrash } from '@tabler/icons-react'
import { EmptyState, IconButton, Panel, ArchivedNotice, SkeletonList } from '@estiva-app/ui'
import { useStillLoading } from '@/lib/stillLoading'
import { TeamPage } from '@/components/views/TeamPage'
import { TeamChat } from '@/components/views/TeamChat'
import { PeekFrame } from '@/layouts/PeekFrame'
import { FolderTree } from '@/components/views/FolderTree'
import { FileTreeView } from '@/components/views/FileTreeView'
import { reloadFoldersOnScreen, useCurrentUser, useFolderContents, useFolders, useForeignObjects, useTeams, useWorkspaceDirectory } from '@/api'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { kindNoun } from '@/lib/archiveWords'
import { useFileControls } from '@/components/views/useFileControls'
import { useToast } from '@/lib/toast'
import { filePath } from '@/lib/objectUrl'
import { channelDestination, legacyTopicByChannel } from '@/lib/legacyTopicLinks'
import { useTabTitle } from '@/lib/useTabTitle'
import { formatDateLabel } from '@/api'
import { useReportFailure } from '@/lib/failureReports'

/**
 * `/app/teams` and `/app/teams/:id` — the Folders column, with no file open.
 * It was the rail's Topics until TOP-4, and moved to Folders as it was.
 *
 * It was the Folders page: the Folders on the left and one Folder's contents
 * on the right, as cards with buttons beside them. That went on 5 October
 * (Katerina, direction A of her proposal): the column is one place, its title
 * switches between Topics (what you are a member of) and Folders (every
 * Folder), and a Folder is managed from its heading's ⋮ — Start a topic,
 * Rename, Archive… (`useFolderActions`). A file opens on the file page, as it
 * already did; this route is the column with nothing open beside it.
 *
 * A Folder's own link still lands here — notifications, other apps, old
 * bookmarks — and opens the column on Folders with that Folder open. What the
 * route still decides for itself: a DM's channel opens the DM (PEE-36), an old
 * topic's channel opens its file, and an archived Folder shows its notice
 * (FOL-46), where its owners and admins can unarchive it.
 */
export function FoldersPage({ chat = false }: { chat?: boolean } = {}) {
  const { folders, failed: foldersFailed, reload } = useFolders()
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  /*
    Where Topics is, for the rail to come back to (Katerina, 5 October): here,
    with no file open. A file closed on the way here is not brought back.
  */
  const location = useLocation()
  const { setLastFoldersPath } = useLastSelection()
  useEffect(() => {
    setLastFoldersPath(`${location.pathname}${location.search}`)
  }, [location.pathname, location.search, setLastFoldersPath])
  // A new tab or a reload showed the saved Topics until now; a plain Topics is kept for the next one (PEE-4).
  usePagePicture('topics', folders !== null, !id && !location.search)
  const { archiveFolder, dmForChannel, folderDeletable, deleteFolder, resolveFolderProject } = useForeignObjects()
  const { showToast } = useToast()
  const people = useWorkspaceDirectory()
  const me = useCurrentUser()?.id
  /*
    A row's menu, the file page's own (FOL-45): the same dialogs from either
    page, and the column re-read after each, since the rows are the only place
    the change shows here. A new topic opens, as the header's New topic does.
  */
  const refreshRows = () => void reloadFoldersOnScreen()
  const fileControls = useFileControls({
    onRenamed: refreshRows,
    onArchived: refreshRows,
    onDeleted: refreshRows,
    onMoved: () => void Promise.all([reload(), reloadFoldersOnScreen()]),
  })

  /*
    A channel that was one of Peek's old topics holds that topic's
    conversation, and a file carries it now (FOL-23, FOL-25): its link leads
    there, as the Folders page's "Open topic" did.
  */
  const topic = id ? legacyTopicByChannel(id) : undefined
  useEffect(() => {
    if (topic && channelDestination(topic.channel) !== `/app/teams/${id}`) navigate(channelDestination(topic.channel), { replace: true })
  }, [topic, id, navigate])

  /*
    A DM's channel is not a Folder (PEE-36): the viewer's own DM opens as the
    DM. Any other answer — a group DM, a channel the viewer cannot see — is
    said as "not a folder" once it is known, never guessed.
  */
  const [dmCheck, setDmCheck] = useState<{ id: string; isFolder: boolean } | null>(null)
  useEffect(() => {
    if (!id || topic) return
    let cancelled = false
    dmForChannel(id)
      .then((dm) => {
        if (cancelled) return
        if (dm && dm !== 'not-a-person') navigate(`/app/dms/${dm}`, { replace: true })
        else setDmCheck({ id, isFolder: dm === null })
      })
      .catch(() => {
        // Unanswered is not "not a folder": the column stays as it is.
      })
    return () => {
      cancelled = true
    }
  }, [id, topic, dmForChannel, navigate])

  const selected = folders?.find((folder) => folder.id === id)
  // A Folder with state is a team (TEA-5): its link opens the team's page, an archived one under its notice.
  const { teams, failed: teamsFailed } = useTeams()
  useReportFailure(teamsFailed ? 'not-loaded' : undefined)
  const team = teams?.find((candidate) => candidate.id === id)
  /*
    "Not a DM" is not "a Folder" (PEE-42): a Folder is one the relay lists to this viewer. One listed with state is a
    team, drawn before the DM question is answered (PEE-109: the page Teams goes back to waited up to 1.2 s for it);
    an answer that it is a DM still wins. A channel with no state waits, since only there is Delete offered.
  */
  const notDm = dmCheck?.id === id ? dmCheck?.isFolder : undefined
  const isFolder = !!selected && (notDm ?? selected.hasState)
  // Said only on an answer: a listing that failed is empty without meaning it.
  const notAFolder =
    !!id &&
    !topic &&
    ((dmCheck != null && dmCheck.id === id && !dmCheck.isFolder) || (folders != null && !foldersFailed && !selected))

  /*
    A channel with no folder state is in no list — the tree draws Folders with
    state — so its link is the one place it can be seen, and deleted (FOL-9).
    Delete only where it loses nothing but the Folder: a `kind:9008` hides
    everything carrying the Folder's `h`, Ship issues included, so the relay
    is asked first (`folderDeletable`), again when what the channel holds
    changes, and unanswered is a no. A Folder with state is never asked.
  */
  const stateless = isFolder && selected?.hasState === false

  /*
    A Ship project's channel is a Folder with no state, listed in its team:
    its link opens the project itself (Katerina, 5 October) — selected under
    its Folder in the column, with its issues open under it — rather than a
    list of what the channel holds. Asked once per link; a channel with no
    project, or a read that fails, keeps the list below.
  */
  const [projectCheck, setProjectCheck] = useState<{ id: string; found: boolean } | null>(null)
  useEffect(() => {
    if (!id || !stateless || !selected?.listedIn?.length) return
    let cancelled = false
    resolveFolderProject(id)
      .then((found) => {
        if (cancelled) return
        const project = found?.project
        const path = project?.address ? filePath(project.address, project.slots.title?.value) : null
        if (path) {
          navigate(path, { replace: true, state: { expandSelected: true, column: 'folders' } })
        } else setProjectCheck({ id, found: false })
      })
      .catch(() => {
        if (!cancelled) setProjectCheck({ id, found: false })
      })
    return () => {
      cancelled = true
    }
  }, [id, stateless, selected?.listedIn?.length, resolveFolderProject, navigate])
  // Still asking which project this is: nothing drawn yet, so the list does not flash before the project opens.
  const findingProject = stateless && !!selected?.listedIn?.length && !(projectCheck?.id === id)
  // As its heading says; "Folders" with none open, and nothing until the relay has said it is a Folder — nor while a
  // project's record channel is on its way to the project, whose channel name is a machine id.
  useTabTitle(isFolder && !findingProject ? (selected.name ?? 'Untitled team') : id ? undefined : 'Teams')

  const { state } = useFolderContents(stateless ? id : null)
  const contentsCount = typeof state === 'object' && 'files' in state ? state.files.length : undefined
  const [deleteCheck, setDeleteCheck] = useState<{ id: string; count?: number; ok: boolean } | null>(null)
  useEffect(() => {
    if (!id || !stateless) return
    let cancelled = false
    folderDeletable(id)
      .then((result) => {
        if (!cancelled) setDeleteCheck({ id, count: contentsCount, ok: result.ok })
      })
      .catch(() => {
        // Unanswered: Delete stays hidden, the safe side.
      })
    return () => {
      cancelled = true
    }
  }, [id, stateless, contentsCount, folderDeletable])
  const canDelete = stateless && deleteCheck != null && deleteCheck.id === id && deleteCheck.count === contentsCount && deleteCheck.ok
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  /*
    An archived Folder leaves the tree; its link still opens here, under its
    notice (FOL-46). Everyone reads that it is archived; only its owners and
    admins are offered Unarchive — every reader ignores it from anybody else.
  */
  const folderArchive = selected?.archived
  const canUnarchive = isFolder && !!selected?.channel && !!me && !!selected?.admins?.includes(me)
  async function unarchive(): Promise<boolean> {
    if (!id || !selected?.channel) return false
    const result = await archiveFolder({ folder: id, channel: selected.channel, archived: false }).catch((error: unknown) => ({
      ok: false as const,
      reason: `Nothing was unarchived: ${(error as Error)?.message ?? 'the write failed'}. Try again.`,
    }))
    if (!result.ok) {
      showToast({ label: result.reason, type: 'error', failure: 'not-restored' })
      return false
    }
    await reload()
    return true
  }
  const archivedWith = folderArchive?.with
  const folderNotice =
    folderArchive && isFolder && selected?.channel ? (
      <ArchivedNotice
        // A dash for a person nobody has named, as the kit's Person draws one: never their key.
        by={people?.[folderArchive.by]?.displayName ?? '—'}
        when={formatDateLabel(folderArchive.at * 1000)}
        resolution={folderArchive.resolution}
        withWhat={archivedWith ? (kindNoun(Number(archivedWith.split(':')[0])) ?? 'parent') : undefined}
        // The write itself, not a fire-and-forget: the card's Unarchive stays greyed until it lands, so a second click sends nothing.
        onUnarchive={archivedWith || !canUnarchive ? undefined : unarchive}
        onOpenParent={archivedWith && filePath(archivedWith) ? () => navigate(filePath(archivedWith)!) : undefined}
      />
    ) : undefined

  // The right side draws a loading shape, or "Opening…".
  useStillLoading(findingProject || (isFolder && !!selected && !stateless && !team && !teamsFailed))

  return (
    <>
      <FoldersPageView
        banner={folderNotice}
        nav={<FolderTree currentFolder={id} showFolder={!!id} chatOpen={chat} onControl={fileControls.open} />}
        rightPanel={
          findingProject ? (
            <EmptyState message="Opening…" />
          ) : isFolder && selected && !stateless ? (
            // Anyone in the company reads a team's chat until teams can be private; only its members are told about it.
            team && chat ? (
              <TeamChat team={team} />
            ) : team ? (
              <TeamPage team={team} folder={selected} folders={folders} reloadFolders={reload} />
            ) : teamsFailed ? (
              <EmptyState message="Couldn’t load this team. Reload to try again." />
            ) : (
              <SkeletonList />
            )
          ) : stateless && selected ? (
            <Panel
              title={selected.name ?? 'Untitled team'}
              // The rows' 8px inset and their 2px apart, as the column's Folders set them, on the Panel's own body.
              bodyClassName="flex flex-col gap-0.5 p-2"
              actions={
                // One button: an IconButton of its own, not a strip of one.
                canDelete && (
                  <IconButton tooltip="Delete team" aria-label="Delete team" onClick={() => setConfirmingDelete(true)}>
                    <IconTrash size={16} stroke={1.5} />
                  </IconButton>
                )
              }
            >
              {/*
                What the channel holds, as the column's rows (5 October): a
                Folder with no state is in no list, so its link is the one
                place it is seen. It used to say only that.
              */}
              <FileTreeView state={state} onControl={fileControls.open} />
            </Panel>
          ) : (
            <EmptyState message={notAFolder ? 'This is not a team.' : 'No file selected'} />
          )
        }
      />
      {fileControls.dialogs}
      {confirmingDelete && id && (
        <ConfirmDialog
          title="Delete this team?"
          confirmLabel="Delete"
          destructive
          onClose={() => setConfirmingDelete(false)}
          onConfirm={async () => {
            const result = await deleteFolder(id)
            if (!result.ok) {
              showToast({ label: result.reason, type: 'error', failure: 'not-deleted' })
              return false
            }
            await reload()
            navigate('/app/teams')
            return true
          }}
        >
          {/* What a `kind:9008` does, and only that (FOL-9): Delete is offered only on a Folder with nothing filed in it. */}
          <p>The team and every message in it disappear for everyone. Nothing is filed in it. This can’t be undone.</p>
        </ConfirmDialog>
      )}
    </>
  )
}

/**
 * The route's body, handed what it draws — the half a story can show
 * (UIG-17): the column, and the side where a file would open.
 */
export function FoldersPageView({
  banner,
  nav,
  rightPanel,
}: {
  /** An archived Folder's notice (FOL-46), at the top of the content area. */
  banner?: ReactNode
  /** The column: the page hands over its wired `FolderTree`; a story, `FolderColumn` with a fixture. */
  nav: ReactNode
  rightPanel?: ReactNode
}) {
  return <PeekFrame banner={banner} leftPanel={nav} rightPanel={rightPanel} />
}
