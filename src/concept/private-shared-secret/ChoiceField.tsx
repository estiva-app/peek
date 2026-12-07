// @estiva-escape(no-rebuilt-behaviour): concept branch, never merged; the kit has no radio, and one goes to @estiva-app/ui once Miky approves this look.
import { Radio } from '@base-ui/react/radio'
// @estiva-escape(no-rebuilt-behaviour): the same radio, its group; concept branch only, never merged.
import { RadioGroup } from '@base-ui/react/radio-group'
import { Field } from '@estiva-app/ui'

/*
  Concept (Private, Shared, Secret), never merged: who can see a new team, or who reads a new thing in a private team,
  as one choice between named options with the usual one already chosen (Miky, 7 December: "radio buttons between
  different options with something default, but it should be clear from what you are choosing"). The kit has no radio
  yet: drawn on Base UI's RadioGroup, the way the kit's Checkbox is drawn on Base UI's Checkbox, with its colours. New
  here; a RadioGroup part in the kit when it is built.
*/

/** One option: its name, and one line saying what it means. */
export interface Choice<V extends string> {
  value: V
  label: string
  description: string
}

/** A named choice between a few options, each saying what it means; one is always chosen. */
export function ChoiceField<V extends string>({ label, value, onChange, choices }: { label: string; value: V; onChange: (value: V) => void; choices: Choice<V>[] }) {
  return (
    // @estiva-escape(no-field-outside-a-form): drawn inside each create dialog's own form, which the lint cannot see from here.
    <Field label={label}>
      <RadioGroup value={value} onValueChange={(next) => onChange(next as V)} aria-label={label} className="flex flex-col gap-1">
        {choices.map((choice) => (
          // @estiva-escape(no-raw-element): concept only; the row is the radio's label so the whole row picks it, until the kit's radio exists.
          <label key={choice.value} className="flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-bg-hover">
            <Radio.Root
              value={choice.value}
              className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-border-strong transition-colors data-[checked]:border-accent-primary"
            >
              <Radio.Indicator className="size-2 rounded-full bg-accent-primary" />
            </Radio.Root>
            <span className="flex flex-col">
              <span className="text-body-2 text-text-primary">{choice.label}</span>
              <span className="text-body-2 text-text-secondary">{choice.description}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </Field>
  )
}

/** Who can see a new team: Open by default. */
export const TEAM_CHOICES: Choice<'open' | 'private'>[] = [
  { value: 'open', label: 'Open', description: 'Everyone in the company reads it and can join.' },
  { value: 'private', label: 'Private', description: 'Everyone sees the team, who is in it and what it shares. Only members read the rest.' },
]

/** Who reads something new in a private team: the team only by default. */
export const readsChoices = (team: string): Choice<'team' | 'company'>[] => [
  { value: 'team', label: `${team} only`, description: `Only members of ${team} read it.` },
  { value: 'company', label: 'Whole company reads', description: `Anyone in the company reads it and adds to it; only ${team} changes it.` },
]
