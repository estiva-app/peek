import { useState } from 'react'
import type { FolderSummary, ForeignObject } from '@estiva-app/interop'
import { EmptyState, FormDialog, RadioGroup } from '@estiva-app/ui'
import { Field } from './ui/Field'
import { Select } from './ui/Select'
import { TextInput } from './ui/TextInput'
import { SummaryField } from './SummaryField'
import { summaryText } from '@/lib/summary'

/**
 * Start a topic — a bare file inside this Folder, SPEC §6.7.
 *
 * A title, and a conversation that every file already has. There is no body
 * to ask for; the day somebody wants a brief at the top they type it into the
 * file, and nothing converts. The summary under the title is optional (SPEC
 * §6.12, the short-summary prototype's `PeekStartTopic`): one or two
 * sentences, read on the Desk and on cards, changed later in Details.
 *
 * `parent` is the file the topic sits under, when it was started from a row —
 * a project, an issue, another topic, or a kind this app has never met. Said
 * plainly in the dialog, because "under" is a real relation with a real
 * consequence: Ship draws the topic on that file's page as *Related*, and it
 * is what makes the topic nest in both apps' folder views rather than sit as
 * a peer. Nesting organises and never grants access (RFC 0.4): the topic's
 * readers are the team's, whatever it sits under.
 *
 * ## Where it goes
 *
 * Two modes, and the difference is whether the caller already knows. Started
 * from a Folder or a row, the destination is that Folder and the dialog only
 * names it. Started from the column header (FOL-41) there is no Folder in
 * hand, so `folders` is passed and the dialog asks — a `Select`, the same
 * shape and for the same reason as `MoveDialog`'s: one value out of a list
 * that runs to dozens.
 *
 * **Not the old Start topic dialog** ([CreateTopicDialog]), whose second field
 * invites people. That one makes a Convex topic, where membership is the
 * topic's own; a bare file has no invitee list on the wire and could not honour
 * one — its readers are the Folder's, which is what choosing the Folder
 * decides. So the layout is that dialog's and the second field is the
 * destination.
 */
export function StartTopicDialog({
  folderName,
  folders,
  defaultFolder,
  parent,
  initialTitle = '',
  initialSummary = '',
  noun = 'topic',
  team,
  initialReads = 'team',
  onCreate,
  onClose,
}: {
  /** Who can see it, chosen first: a topic started again after a refusal keeps the choice it was started with. */
  initialReads?: 'team' | 'everyone'
  /** The team it goes in, when the caller already knows it: a private one asks who can see the topic. Ignored if `folders` is passed. */
  team?: FolderSummary
  /** What it starts, by its word: a team's topic, or an initiative (today's topic in the new word, Katerina, 16 November). The data is the same. */
  noun?: 'topic' | 'initiative'
  /** The Folder it goes in, when the caller already knows — ignored if `folders` is passed. */
  folderName?: string
  /**
   * The Folders to choose between. Present only when the caller has no Folder
   * in hand; every one of them has folder state, which is what `topLevelFolders`
   * selects on, so the write's `hasState` is read rather than guessed.
   */
  folders?: FolderSummary[]
  /** Which of `folders` starts chosen — the open Folder, when there is one. Not among them, none is, unless there is only one. */
  defaultFolder?: string
  parent?: ForeignObject
  /** The title it opens with: a refused topic's, restored (PEE-6). */
  initialTitle?: string
  /** The summary it opens with: a refused topic's, restored with its title. */
  initialSummary?: string
  /**
   * `folder` is the chosen Folder's id, and is absent unless `folders` was
   * passed. `summary` is on one line and trimmed; blank is `''`, no summary.
   * `front` is the private team's front when the person chose Everyone: the
   * topic is stored and listed there, so the whole company reads it.
   */
  onCreate: (title: string, folder: string | undefined, summary: string, front?: string) => Promise<boolean>
  onClose: () => void
}) {
  const [title, setTitle] = useState(initialTitle)
  const [summary, setSummary] = useState(initialSummary)
  const [folder, setFolder] = useState(() => {
    if (!folders) return ''
    if (folders.some((f) => f.id === defaultFolder)) return defaultFolder ?? ''
    // The open team is not one they may start in: another picked for them would put the topic before the wrong people.
    return defaultFolder && folders.length > 1 ? '' : (folders[0]?.id ?? '')
  })
  const parentTitle = parent?.slots.title?.value ?? 'this file'
  const trimmed = title.trim()
  const choosing = folders !== undefined
  /*
    A Folder with no state event carries only its channel's name, and an
    app-created channel may carry none — so the id is the ordinary fallback
    here, as it is in the tree and in `MoveDialog`, not a defensive branch.
  */
  const chosen = folders?.find((f) => f.id === folder)
  const where = choosing ? (chosen?.name ?? chosen?.id ?? 'the team') : (folderName ?? 'this team')
  const ready = !!trimmed && (!choosing || !!folder)
  /*
    In a private team the maker says who can see it: the team only, already chosen, or Everyone, stored on the team's
    front (PRI-6, the prototype Miky approved on 7 December). It stays where it was made (SPEC §3.3, other-room). A
    topic under a file goes where its file is, so it is not asked.

    why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-private-team-has-a-front-room-and-an-inside-room.md
  */
  const privateTeam = parent ? undefined : choosing ? chosen : team
  const front = privateTeam?.private ? privateTeam.front : undefined
  const teamWord = privateTeam?.name ?? where
  const [reads, setReads] = useState<'team' | 'everyone'>(initialReads)

  return (
    // The kit's FormDialog (C10): Enter in the title and the footer's Start send it the same way, and it closes once that went through.
    <FormDialog
      title={parent ? `Start a topic under ${parentTitle}` : noun === 'initiative' ? 'Start an initiative' : 'Start a topic'}
      submitLabel="Start"
      busyLabel="Starting…"
      ready={ready}
      onSubmit={() => onCreate(trimmed, choosing ? folder : undefined, summaryText(summary), front && reads === 'everyone' ? front : undefined)}
      onClose={onClose}
    >
      {choosing && folders.length === 0 ? (
        <EmptyState scope="section" message="There is nowhere to start one yet — make a team first." />
      ) : (
        <>
          {/*
            A topic is a conversation in its team, and says so. An initiative says nothing here (Katerina, 17 November:
            "it's more for topics dialog. We need to remove that text altogether").
          */}
          {/* A private team's says nothing here either: the choice below says who reads it (Journal Decision, 7 December: no explaining lines). */}
          {(parent || noun === 'topic') && !front && (
            <p className="text-body-2 text-text-secondary">
              {parent
                ? `A conversation about one part of ${parentTitle}. Everyone in ${where} can read it, and ${parent.appName ?? 'its app'} shows it there as related.`
                : `A conversation in ${where}. Everyone in the team can read it.`}
            </p>
          )}
          <Field label="Title">
            <TextInput
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="What is it about?"
              autoFocus
            />
          </Field>
          <SummaryField value={summary} onChange={setSummary} helper={!front} />
          {choosing && (
            <Field label="Team">
              <Select
                value={folder}
                onChange={setFolder}
                options={folders.map((candidate) => ({
                  value: candidate.id,
                  label: candidate.name ?? candidate.id,
                }))}
                ariaLabel="Team"
                placeholder="Choose a team"
              />
            </Field>
          )}
          {front && (
            <Field label="Who can see it">
              <RadioGroup
                value={reads}
                onChange={setReads}
                options={[
                  { value: 'team', label: `${teamWord} only`, description: 'Only members see it.' },
                  { value: 'everyone', label: 'Everyone', description: 'Anyone can see it and comment.' },
                ]}
              />
            </Field>
          )}
        </>
      )}
    </FormDialog>
  )
}
