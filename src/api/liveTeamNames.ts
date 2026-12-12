import type { FolderSummary } from '@estiva-app/interop'
import { getLiveClient } from '@/nostr/liveTopics'
import { MAX_FOLDERS_PER_SUBSCRIPTION } from '@estiva-app/platform'
import { RELAY_URL, hasRelay } from './relayUrl'

/**
 * A team somebody else renames shows its new name in this tab without a reload (BUZ-3). The relay republishes the
 * team's `kind:39000` with the new `name` and the team in its `d` tag, so no `#h` watch hears it: one request per
 * 128 teams this tab lists, `#d` on their ids, kept open from now. A name that differs from the one listed reads the
 * listing again; one watch for the tab, however many lists draw.
 */
let watch: { key: string; users: number; close: () => void } | null = null
let names = new Map<string, string | undefined>()
let reloadListing: () => Promise<void> = async () => {}

export function watchTeamNames(folders: readonly FolderSummary[], reload: () => Promise<void>): () => void {
  names = new Map(folders.map((folder) => [folder.id, folder.name]))
  reloadListing = reload
  const ids = folders.map((folder) => folder.id).sort()
  const key = ids.join(',')
  if (watch?.key === key) {
    watch.users++
  } else {
    watch?.close()
    watch = key && hasRelay ? open(key, ids) : null
  }
  const mine = watch
  return () => {
    if (!mine || watch !== mine) return
    if (--mine.users > 0) return
    mine.close()
    watch = null
  }
}

function open(key: string, ids: string[]): { key: string; users: number; close: () => void } | null {
  const client = RELAY_URL ? getLiveClient(RELAY_URL) : null
  if (!client) return null
  const since = Math.floor(Date.now() / 1000)
  const subs: { close: () => void }[] = []
  for (let i = 0; i < ids.length; i += MAX_FOLDERS_PER_SUBSCRIPTION) {
    const filter = { kinds: [39000], '#d': ids.slice(i, i + MAX_FOLDERS_PER_SUBSCRIPTION), since }
    subs.push(
      client.relay.subscribe([filter], (event) => {
        if (event.kind !== 39000) return
        const team = event.tags.find((tag) => tag[0] === 'd')?.[1]
        const name = event.tags.find((tag) => tag[0] === 'name')?.[1]
        if (team && name !== undefined && names.has(team) && names.get(team) !== name) void reloadListing()
      }),
    )
  }
  return { key, users: 1, close: () => subs.forEach((sub) => sub.close()) }
}
