import { useEffect, useSyncExternalStore } from 'react'

/*
  Whether the page on screen still loads something, so the frame can say it waits on the signer only then (PEEKS-26).
  Said by the loading part itself: "the server answered" is another question, since a page may draw from the copy on
  the device with nothing answered, or open a new part long after.
*/
let loading = 0
const listeners = new Set<() => void>()
const change = (by: 1 | -1) => {
  loading += by
  for (const listener of listeners) listener()
}

/** Called by a part of the page while it draws its loading shape. */
export function useStillLoading(on = true): void {
  useEffect(() => {
    if (!on) return
    change(1)
    return () => change(-1)
  }, [on])
}

/** Whether any part of the page on screen still loads. */
export const useAnyStillLoading = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    () => loading > 0,
  )
