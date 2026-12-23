import { useEffect, useSyncExternalStore } from 'react'
import { knownSpaces } from '@estiva-app/conversation'

/**
 * The topics the teams mark as theirs, from the team lists this tab holds (`useTeams` hands them over), in the store
 * every app shares (PEE-126): what `[`, a link and ⌘K draw with a #, where an initiative, the same kind of file, keeps ◎ (PEE-127). Apart from `useTeams`, so a link
 * can ask without building every team. A page that reads no teams of its own (a DM) reads them once such a link or
 * ⌘K is on screen: `useSpacesAsked`, which the frame answers with the tab's one shared read.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-space-is-the-teams-own-mark-on-a-topic-it-lists.md
 */

export const spaces = knownSpaces()
/** The marks of the teams' read this tab now holds. The same marks again wake nobody. */
export const knowSpaces = spaces.know
/** Whether a team marks this file as one of its topics; `false` before the teams are read. */
export const isKnownSpace = spaces.has

/** Whether anything drawn in this tab has needed the marks. */
let asked = false
const askedNow = () => asked
const askedListeners = new Set<() => void>()
const onAsked = (listener: () => void) => {
  askedListeners.add(listener)
  return () => askedListeners.delete(listener)
}

/**
 * For a component that draws a link or a file's icon: draws again when the teams' marks change. `asks` when what it
 * draws may be a topic, so the teams are read if no page has read them.
 */
export function useKnownSpaces(asks: boolean): typeof isKnownSpace {
  useSyncExternalStore(spaces.subscribe, spaces.snapshot, spaces.snapshot)
  useEffect(() => {
    if (!asks || asked) return
    asked = true
    for (const listener of askedListeners) listener()
  }, [asks])
  return isKnownSpace
}

/** Whether a link to a topic, or ⌘K, has been drawn in this tab, so the teams must be read. */
export const useSpacesAsked = (): boolean => useSyncExternalStore(onAsked, askedNow, askedNow)

/** For tests: nothing known and nothing asked. */
export function resetSpacesForTests(): void {
  spaces.know(new Set())
  asked = false
}
