import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { onTopicRefused, showStartedTopicWhenWritten, useFolders, useForeignObjects, type RefusedTopic } from '@/api'
import { browserDrafts, draftKeys } from '@/lib/drafts'
import { filePath } from '@/lib/objectUrl'
import { useToast } from '@/lib/toast'
import { StartTopicDialog } from './StartTopicDialog'

/**
 * A new topic the relay refused (PEE-6; decided by Miky, 12 and 15 October).
 *
 * Start opened the topic before it was written, so a refusal takes it back:
 * the person, if still in it, is back in its Folder; the note says what came
 * back — "title restored", or "title and text restored" when something was
 * typed or sent in it, which is now that topic's draft; and Start's dialog is
 * open again with the title. Starting it again writes the same topic, by the
 * same `d`, so its draft is in the composer when it opens.
 *
 * One for the whole app, because Start is offered from three places — the
 * tree's header, a Folder's menu and a file's "New topic inside" — and the
 * page that offered it may be gone by the time the relay answers.
 */
export function StartedTopicRefusals() {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const { showToast } = useToast()
  const { createTopic } = useForeignObjects()
  const [again, setAgain] = useState<RefusedTopic | null>(null)
  /*
    The private team a refused topic was started in, by its own id or by its front's for one everyone sees (PRI-6): its
    page is where the person goes back to, it says the prototype's words, and Start again asks who can see it again.
  */
  const { folders } = useFolders({ read: false })
  const privateTeams = useRef(folders)
  privateTeams.current = folders
  const privateTeamOf = (folder: string) => privateTeams.current?.find((f) => f.private && (f.id === folder || f.front === folder))
  const againTeam = again ? privateTeamOf(again.folder) : undefined

  // Where the person is when the relay answers, not where they were at Start — a page, or Desk's open pane (`?open=`).
  const at = useRef(pathname + search)
  useEffect(() => {
    at.current = pathname + search
  }, [pathname, search])

  useEffect(
    () =>
      onTopicRefused((refused) => {
        const typed = !!browserDrafts().read(draftKeys.object(refused.address))?.trim()
        const team = privateTeamOf(refused.folder)
        if (decodeURIComponent(at.current).includes(refused.fileId)) navigate(`/app/teams/${team?.id ?? refused.folder}`)
        showToast({
          label: team ? `Couldn't start ${refused.title}. Try again.` : `Topic not created — ${refused.textBack || typed ? 'title and text' : 'title'} restored`,
          type: 'error',
          failure: 'not-created',
        })
        setAgain(refused)
      }),
    [navigate, showToast],
  )

  if (!again) return null
  return (
    <StartTopicDialog
      key={again.address}
      initialTitle={again.title}
      initialSummary={again.summary}
      folderName={again.folderName}
      parent={again.parent}
      {...(againTeam ? { team: againTeam, initialReads: againTeam.front === again.folder ? ('everyone' as const) : ('team' as const) } : {})}
      onClose={() => setAgain(null)}
      onCreate={async (title, _chosen, summary, front) => {
        // In a private team the choice is asked again: Everyone on its front, else inside, whichever it was refused in.
        const folder = againTeam ? (front ?? againTeam.id) : again.folder
        const result = await createTopic({
          folder,
          title,
          summary,
          parent: again.parent?.address,
          hasState: againTeam ? (front ? true : againTeam.hasState) : again.hasState,
          ...(again.space ? { space: true } : {}),
          // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-files-id-is-unique-across-every-kind.md
          fileId: again.deleted ? undefined : again.fileId,
          folderName: again.folderName,
          parentFile: again.parent,
        })
        if (!result.ok) {
          showToast({ label: againTeam ? `Couldn't start ${title}. Try again.` : result.reason, type: 'error', failure: 'not-created' })
          return false
        }
        // A new `d` for one that was saved and deleted: what was written in it moves to the new topic's draft.
        if (result.address !== again.address) {
          const drafts = browserDrafts()
          const draft = drafts.readDraft(draftKeys.object(again.address))
          if (draft?.text.trim()) drafts.write(draftKeys.object(result.address), draft.text, draft.urgent)
          drafts.clear(draftKeys.object(again.address))
        }
        // Its row beside, once it is written this time (T-12).
        showStartedTopicWhenWritten(result.address)
        const path = filePath(result.address, title)
        if (path) navigate(path)
        return true
      }}
    />
  )
}
