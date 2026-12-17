import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { FolderSummary } from '@estiva-app/interop'
import { ArchiveDialog } from '@estiva-app/ui'
import { showStartedTopicWhenWritten, useForeignObjects } from '@/api'
import { CreateFolderDialog } from '@/components/CreateFolderDialog'
import { StartTopicDialog } from '@/components/StartTopicDialog'
import type { FolderAction } from '@/components/views/useFolderActions'
import { ARCHIVE_WORDS, PRIVATE_TEAM_GET_BACK, archiveImpactWords } from '@/lib/archiveWords'
import { filePath } from '@/lib/objectUrl'
import { useToast } from '@/lib/toast'

/**
 * The dialog of the action chosen. Beside the tree, not inside a section: a
 * section is unmounted by the re-read that follows a write, and a dialog
 * unmounted mid-flight takes its own "did this work" reporting with it.
 */
export function FolderActionDialog({
  action,
  folders,
  reload,
  onClose,
}: {
  action: FolderAction
  folders: FolderSummary[] | null
  reload: () => Promise<unknown>
  onClose: () => void
}) {
  const navigate = useNavigate()
  const { createTopic, renameFolder, archiveFolder, archiveImpact } = useForeignObjects()
  const { showToast } = useToast()
  const { folder } = action
  const name = folder.name ?? 'Untitled team'

  /* What archiving would hide, read once as the dialog opens (FOL-46): a warning with no counts would say it hides nothing. */
  const [impact, setImpact] = useState<{ hides: string[]; staysVisible: string[] } | null>(null)
  // Asked once per dialog; an answer after it closed is dropped.
  const asked = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  /*
    Archive and Unarchive say what happened, and Archive can be undone from
    the toast (Katerina, 5 October): the Folder leaves the list it was in,
    and Undo — or Unarchive in the Archive view — brings it back.
  */
  const setArchived = async (archived: boolean, resolution?: string): Promise<boolean> => {
    const result = await archiveFolder({ folder: folder.id, channel: folder.channel!, archived, resolution }).catch((error: unknown) => ({
      ok: false as const,
      reason: `Nothing was ${archived ? 'archived' : 'unarchived'}: ${(error as Error)?.message ?? 'the write failed'}. Try again.`,
    }))
    if (!result.ok) {
      showToast({ label: result.reason, type: 'error', failure: archived ? 'not-archived' : 'not-restored' })
      return false
    }
    await reload()
    showToast(
      archived
        ? { label: `Archived “${name}”`, type: 'success', actionLabel: 'Undo', onAction: () => void setArchived(false) }
        // Unarchive has Undo too, as Archive has (Katerina, 16 November, Q-10).
        : { label: `Unarchived “${name}”`, type: 'success', actionLabel: 'Undo', onAction: () => void setArchived(true) },
    )
    return true
  }

  // Unarchive asks nothing: it hides nothing, and runs as it is chosen.
  const unarchived = useRef(false)
  useEffect(() => {
    if (action.kind !== 'unarchive' || !folder.channel || unarchived.current) return
    unarchived.current = true
    void setArchived(false).finally(onClose)
  })

  useEffect(() => {
    if (action.kind !== 'archive' || !folder.channel || asked.current) return
    asked.current = true
    archiveImpact(folder.channel, folders ?? undefined)
      .then((read) => {
        if (alive.current) setImpact(archiveImpactWords(read))
      })
      .catch(() => {
        if (!alive.current) return
        showToast({ label: 'What archiving would hide could not be read, so nothing was archived. Try again.', type: 'error', failure: 'not-archived' })
        onClose()
      })
  }, [action.kind, folder.channel, folders, archiveImpact, showToast, onClose])

  if (action.kind === 'topic') {
    return (
      <StartTopicDialog
        folderName={name}
        defaultFolder={folder.id}
        team={folder}
        onClose={onClose}
        onCreate={async (title, _chosen, summary, front) => {
          /*
            Started from its team, it is one of the team's topics (#): today's space mark, carried by the add that lists
            it, as the + on its row and the column's New topic do (Katerina, 16 November, T-12, Q-16). One write: as a
            second one it lost to the add, and the topic came out an initiative (17 November).
          */
          // Everyone: stored and listed on the private team's front, which the relay made with state (SPEC §3).
          const result = await createTopic({ folder: front ?? folder.id, title, summary, hasState: front ? true : folder.hasState, folderName: name, space: true })
          if (!result.ok) {
            showToast({ label: folder.private ? `Couldn't start ${title}. Try again.` : result.reason, type: 'error', failure: 'not-created' })
            return false
          }
          // Its row in Teams once it is written: shown and marked, as the open page's (T-12).
          showStartedTopicWhenWritten(result.address)
          // Into the topic, with Teams beside it: under a filter the tree may not be showing it.
          const path = filePath(result.address, title)
          if (path) navigate(path, { state: { column: 'folders' } })
          return true
        }}
      />
    )
  }
  if (action.kind === 'rename') {
    return (
      <CreateFolderDialog
        rename={folder.name ?? ''}
        onClose={onClose}
        onCreate={async (next) => {
          const result = await renameFolder(folder.id, next)
          if (!result.ok) {
            showToast({ label: result.reason, type: 'error', failure: 'not-renamed' })
            return false
          }
          await reload()
          return true
        }}
      />
    )
  }
  if (action.kind === 'unarchive' || !folder.channel) return null
  /*
    Open at once, counting (5 October): it used to appear only once the count
    was in, and an Archive… chosen on another Folder meanwhile showed the first
    one's numbers under the second's name. The dialog is keyed by its Folder
    (`FolderTree`), so a count belongs to the dialog that asked for it.
  */
  return (
    <ArchiveDialog
      title={name}
      what="team"
      hides={impact?.hides ?? null}
      staysVisible={impact?.staysVisible}
      apps={ARCHIVE_WORDS.apps}
      getBack={folder.private ? PRIVATE_TEAM_GET_BACK : ARCHIVE_WORDS.getBack}
      onClose={onClose}
      // A refused sign throws (a 429 under load); `setArchived` says so rather than closing silently.
      onArchive={(resolution) => setArchived(true, resolution || undefined)}
    />
  )
}
