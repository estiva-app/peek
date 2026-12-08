import { useState } from 'react'
import { FormDialog, RadioGroup } from '@estiva-app/ui'
import { Field } from './ui/Field'
import { TextInput } from './ui/TextInput'

/**
 * Make a Folder — the header's action, FOL-41.
 *
 * **A dialog, not the row that was there.** The Folders column carried the
 * create inline: a text field and a Create button wedged above the tree, which
 * is a 290px column asked to hold a form as well as the navigation. It had
 * already been clipped once for exactly that reason (Katerina, 2026-09-11),
 * and it put a permanent write control above a list somebody reads all day.
 * The header's three actions are the Topics column's pattern (`TopicsPage`),
 * and a modal is where the workspace's other creates live.
 *
 * Its name, and who can see it: Open, already chosen, or Private (PRI-4). The
 * relay mints the channel and its state (§4.1), and for a private team its
 * front. No line explaining the dialog (PRI-1: no explaining lines in create
 * dialogs).
 */
export function CreateFolderDialog({
  rename,
  onCreate,
  onClose,
}: {
  /**
   * The Folder's name today: the dialog renames it instead — "Rename folder",
   * the name filled in, a Rename button (Katerina, 5 October): with the
   * Folders page gone, a Folder is renamed from its heading's ⋮
   * (`useFolderActions`), and Peek had no dialog for it — the page renamed in
   * place.
   */
  rename?: string
  /** Resolves false to keep the dialog open — the caller has said why. A rename passes no `visibility`. */
  onCreate: (name: string, visibility?: TeamVisibility) => Promise<boolean>
  onClose: () => void
}) {
  const [name, setName] = useState(rename ?? '')
  const [visibility, setVisibility] = useState<TeamVisibility>('open')
  const trimmed = name.trim()
  // A rename to the name it already has would write and change nothing (5 October).
  const unchanged = rename !== undefined && trimmed === rename.trim()

  return (
    // The kit's FormDialog (C10): Enter in the field and the footer's button send it the same way, and it closes once that went through.
    <FormDialog
      title={rename !== undefined ? 'Rename team' : 'New team'}
      submitLabel={rename !== undefined ? 'Rename' : 'Create'}
      busyLabel={rename !== undefined ? 'Renaming…' : 'Creating…'}
      ready={!!trimmed && !unchanged}
      onSubmit={() => (rename !== undefined ? onCreate(trimmed) : onCreate(trimmed, visibility))}
      onClose={onClose}
    >
      {/*
        "Folder name", the label the row above the list carried — `Field`
        wires `aria-labelledby`, which wins over an `aria-label`, so the
        label *is* the accessible name and a second one would only be the
        name that loses.
      */}
      <Field label="Team name">
        <TextInput
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="What is it for?"
          autoFocus
        />
      </Field>
      {/*
        Who can see a new team: Open, already chosen, or Private (PRI-4, the prototype Miky approved on 7 December). A
        team never changes between the two (SPEC §3.3, visibility-kept), so a rename does not ask.

        why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-private-team-has-a-front-room-and-an-inside-room.md
        why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-private-teams-id-is-its-inside-room.md
      */}
      {rename === undefined && (
        <Field label="Who can see it">
          <RadioGroup value={visibility} onChange={setVisibility} options={TEAM_VISIBILITY} />
        </Field>
      )}
    </FormDialog>
  )
}

/** Open or private: what `kind:9007`'s `visibility` says for a new team. */
export type TeamVisibility = 'open' | 'private'

const TEAM_VISIBILITY = [
  { value: 'open', label: 'Open', description: 'Anyone can join.' },
  { value: 'private', label: 'Private', description: 'Only members see inside.' },
] as const satisfies readonly { value: TeamVisibility; label: string; description: string }[]
