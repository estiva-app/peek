/**
 * Desk and Topics as they were last seen, shown the moment a new tab arrives, before Peek has loaded, and replaced by the
 * live page once that has drawn (Miky, 13 Oct: "A new Peek tab draws Desk within 200 ms"; Topics the same, PEE-4). The
 * rules are the shared package's, the same as Ship's and Leaf's (LEAFO-5). `vite.config.ts` writes the script that shows
 * it into `index.html`; `nostr/deviceCopy.ts` clears it with the copy.
 */
import { createSavedScreen } from '@estiva-app/platform/saved-screen'
import { useEffect } from 'react'
import { SAVED_PAGE } from './savedPageNames'

declare global {
  interface Window {
    /** What the page notes while a saved one stands in: when it showed, for the page-open timing. */
    __peekPicture?: { shownAt: number; path?: string; click?: { x: number; y: number }; drawnAt?: number; liveAt?: number }
  }
}

/** The addresses of the two pages: a save made while Peek is on its way elsewhere never lands under another address. */
const PAGES = new Set(['/', '/app', '/app/desk', '/app/teams'])
/** The page on screen is one of the two, loaded, with nothing open beside it. */
let plain = false
/** Parts of it that say they could not load. */
let failures = 0

export const savedPage = createSavedScreen({
  ...SAVED_PAGE,
  isScreen: () => plain && failures === 0 && PAGES.has(location.pathname) && location.search === '',
})

/** Desk's and Topics' part: the page may be kept for the next tab while `isPlain`, loaded with nothing open. */
export function useSavedPage(isPlain: boolean): void {
  useEffect(() => {
    if (!isPlain) return
    plain = true
    return () => {
      plain = false
    }
  }, [isPlain])
}

/** A part of the page that could not load: the next tab must not open on "Couldn't load…" in place of the last good page. */
export function useNotSavedWhile(failed: boolean): void {
  useEffect(() => {
    if (!failed) return
    failures++
    return () => {
      failures--
    }
  }, [failed])
}

/** Where Peek kept the two pages before: nothing reads them, and they hold what the person read. */
export function dropOldSavedPages(): void {
  try {
    for (const key of ['peek-desk-picture', 'peek-topics-picture']) localStorage.removeItem(key)
  } catch {
    // Nothing kept without storage.
  }
}
