import { DOCUMENT_TYPE, ISSUE_TYPE, PROJECT_TYPE, TOPIC_TYPE, relayFileReadsOf } from '@estiva-app/protocol'
import { forgetRelayInfo, relayInfo } from './relayInfo'

/** The kind a project is written as: protocol's `PROJECT_TYPE` (TYPES.md). */
export const PROJECT_KIND = 30850
/** The kind an issue is written as: protocol's `ISSUE_TYPE`. */
export const ISSUE_KIND = 30851
/** The kind a topic is written as: protocol's `TOPIC_TYPE`. */
export const TOPIC_KIND = 30840
/** The kind a page is written as: protocol's `DOCUMENT_TYPE`. */
export const DOCUMENT_KIND = 30842

const KIND_OF_TYPE: Readonly<Record<string, number>> = {
  [PROJECT_TYPE]: PROJECT_KIND,
  [ISSUE_TYPE]: ISSUE_KIND,
  [TOPIC_TYPE]: TOPIC_KIND,
  [DOCUMENT_TYPE]: DOCUMENT_KIND,
  // Every highlight (a Decision, a To-do, a passage marked in a page), found by its title (HIGH-4, Miky 2026-12-10).
  'osnova.highlight': 30852,
  // An Artifact, found by its title, summary and the words on its page (6d75ae75).
  'osnova.artifact': 30852,
}

/** The kind every named type (a highlight, an Artifact) is written as. */
const NAMED_FILE_KIND = 30852

let held: Promise<readonly number[]> | undefined

/**
 * The base kinds the relay finds by the words of their current fields (NIP-11 `file_search.types`), for `[`'s search
 * tier. The relay's NIP-11 is read once per page; a read that fails answers none and is asked again next time.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/search-finds-a-file-by-the-words-of-its-current-fields.md
 */
export function searchedKinds(): Promise<readonly number[]> {
  if (held) return held
  const asked = Promise.resolve()
    .then(relayInfo)
    .then(
      (info) => {
        if (info === null) held = undefined
        return [...new Set(relayFileReadsOf(info).search.flatMap((type) => (type in KIND_OF_TYPE ? [KIND_OF_TYPE[type]] : [])))]
      },
      () => {
        held = undefined
        return []
      },
    )
  held = asked
  return asked
}

/**
 * The named types (`30852`'s `k`) the relay finds by their words: what a search of named files asks by `#k` (SPEC
 * §6.13), so `[` and ⌘K find an Artifact by its page as well as a highlight by its title. None when the relay is not read.
 */
export async function searchedNamedTypes(): Promise<string[]> {
  const info = await Promise.resolve().then(relayInfo).catch(() => null)
  return relayFileReadsOf(info).search.filter((type) => KIND_OF_TYPE[type] === NAMED_FILE_KIND)
}

/** Forget the relay's answer, so a test can change it. */
export function forgetSearchedKinds(): void {
  held = undefined
  forgetRelayInfo()
}
