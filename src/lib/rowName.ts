import { KIND_NAMED_FILE, type ForeignObject } from '@estiva-app/interop'

/**
 * A file's name on a Desk row: its title, and for a signal its word in front
 * ("Decision: Ship the Journal first"), so a row says what kind of entry it is
 * before you open it (THEJ-1). Every other file is its title alone.
 *
 * The word is interop's noun: the signal's current word, or "signal" for none
 * or a word Peek does not know ("Signal: …", interop 0.140.0).
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/every-app-shows-a-highlight-as-it-shows-a-conversation.md
 */
export function rowNameOf(object: Pick<ForeignObject, 'kind' | 'noun' | 'slots'>, fallback = 'File'): string {
  const title = object.slots.title?.value ?? fallback
  if (object.kind !== KIND_NAMED_FILE || !object.noun) return title
  return `${object.noun.charAt(0).toUpperCase()}${object.noun.slice(1)}: ${title}`
}
