import '@testing-library/jest-dom/vitest'
import { configure } from '@testing-library/react'
import { beforeEach, vi } from 'vitest'
import { clearListingCaches } from '@/platform/listingCache'
import { resetConversationsForTests } from '@/api/conversations'
import { resetBadgeMemoryForTest } from '@/api/badgeMemory'
import { clearRailMemory } from '@/lib/railMemory'
import { rememberRouteWords, routeWordsOf } from '@/lib/objectUrl'
import { PRODUCTION_MANIFESTS } from '@/test/manifests'

// `findBy…`, `waitFor` and `vi.waitFor` give up after 1 s by default, which a
// starved worker on a busy box misses with nothing wrong (2164b3d5). A real
// miss still fails. `vi.waitFor` has no config option, so its default is set here.
configure({ asyncUtilTimeout: 5_000 })
const waitFor = vi.waitFor
vi.waitFor = ((callback, options = {}) =>
  waitFor(callback, typeof options === 'number' ? options : { timeout: 5_000, ...options })) as typeof vi.waitFor

// The listing caches are module state (SID-2); one case's answers must not be the next one's.
beforeEach(() => {
  clearListingCaches()
  // So are the held conversations (OPT-3).
  resetConversationsForTests()
  // And the tab's last answer for each file's dot (PEE-73).
  resetBadgeMemoryForTest()
  // What a tab holds for its visit only — the column's view a Folder link chose.
  if (typeof window !== 'undefined') window.sessionStorage.clear()
  // Where the rail's items come back to is also kept for the next tab, in localStorage (17 November).
  if (typeof window !== 'undefined') clearRailMemory()
  // Signed in, the apps' manifests are read first thing (`App`): each case starts with production's words, as a
  // session does (LIN-3). A case about the moment before they arrive forgets them itself.
  rememberRouteWords(routeWordsOf(PRODUCTION_MANIFESTS))
})
