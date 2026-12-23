import { useEffect, useSyncExternalStore } from 'react'

/**
 * The topics the teams mark as theirs, from the team lists this tab holds (`useTeams` hands them over): what a link and
 * ⌘K draw with a #, where an initiative, the same kind of file, keeps ◎ (PEE-127). Apart from `useTeams`, so a link
 * can ask without building every team. A page that reads no teams of its own (a DM) reads them once such a link or
 * ⌘K is on screen: `useSpacesAsked`, which the frame answers with the tab's one shared read.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-space-is-the-teams-own-mark-on-a-topic-it-lists.md
 */

/** Each one's address, or its `d` alone where a list names it so. */
let spaces: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => spaces
/** Whether anything drawn in this tab has needed the marks. */
let asked = false
const askedNow = () => asked

/** The marks of the teams' read this tab now holds. The same marks again wake nobody. */
export function knowSpaces(next: ReadonlySet<string>): void {
  if (next.size === spaces.size && [...next].every((one) => spaces.has(one))) return
  spaces = next
  for (const listener of listeners) listener()
}

/** Whether a team marks this file as one of its topics; `false` before the teams are read. */
export function isKnownSpace(address: string): boolean {
  return spaces.has(address) || spaces.has(address.split(':').slice(2).join(':'))
}

/**
 * For a component that draws a link or a file's icon: draws again when the teams' marks change. `asks` when what it
 * draws may be a topic, so the teams are read if no page has read them.
 */
export function useKnownSpaces(asks: boolean): typeof isKnownSpace {
  useSyncExternalStore(subscribe, snapshot, snapshot)
  useEffect(() => {
    if (!asks || asked) return
    asked = true
    for (const listener of listeners) listener()
  }, [asks])
  return isKnownSpace
}

/** Whether a link to a topic, or ⌘K, has been drawn in this tab, so the teams must be read. */
export const useSpacesAsked = (): boolean => useSyncExternalStore(subscribe, askedNow, askedNow)

/** For tests: nothing known and nothing asked. */
export function resetSpacesForTests(): void {
  spaces = new Set()
  asked = false
}
