/**
 * The workspace's apps changed (ANE-4): one was added, removed, or published its manifest again. Said once the new
 * manifests are held, so whatever drew from the old ones asks again and gets the new answer.
 */
import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()
let version = 0

export function sayAppsChanged(): void {
  version += 1
  for (const listener of [...listeners]) listener()
}

/** Called after each change. A cache marks what it holds stale here, before anything on screen asks again. */
export function onAppsChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const current = () => version

/** How many times they have changed since the tab opened. */
export function useAppsVersion(): number {
  return useSyncExternalStore(onAppsChanged, current, current)
}
