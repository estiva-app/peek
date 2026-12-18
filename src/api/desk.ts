/**
 * Desk + Screener reads — all of them from the relay since CON-14.
 *
 * The Screener and open work are their providers'; Urgent is the DM dots'
 * urgent flag (§4.4), read off the same fold. Static mocks without a relay.
 */
import { useMemo } from 'react'
import { URGENT_ITEMS } from '@/data/deskData'
import { useOpenWork, useOpenWorkIfMounted } from './internal/openWork'
import { useScreener } from './internal/screener'
import { useDmChannels } from './internal/dms'
import { useWorkspacePeople } from './people'
import { useUnread } from './unread'
import { hasRelay } from './relayUrl'
import type { ScreenerItem, OpenWorkItem, UrgentItem } from './types'

/** The Screener's rows — both halves folded from the relay by `ScreenerProvider`. */
export function useScreenerItems(): ScreenerItem[] {
  return useScreener().items
}

/**
 * Open work from the relay blob, and Urgent from the relay's DM channels (CON-14).
 *
 * Urgent used to be `desk.urgentList`, which walked every message and reply in
 * every DM on the server against Convex's readState watermark — the reason SHR-9
 * gave for leaving it there. The walk was already being done on the device: the
 * sidebar's urgent indicator is `useUnread().dmIsUrgent`, the channel fold over
 * every DM channel's messages against the NIP-RS markers, with the same rule
 * (an unread urgent message or reply by somebody else, per message — ruling
 * 2026-07-16). So Urgent is that flag, listed, and a DM is in Urgent exactly
 * when its sidebar row shows the indicator.
 *
 * Files follow the DMs (CON-17, FOL-43): a file with an unread comment urgent
 * for the viewer, folded by the Screener's provider from the files it holds.
 */
export function useDeskItems(): { openWork: OpenWorkItem[]; urgent: UrgentItem[] } {
  const openWork = useOpenWork()
  const { partners } = useDmChannels()
  const { dmIsUrgent } = useUnread({ reactions: false })
  const { urgentFiles } = useScreener()
  const people = useWorkspacePeople(partners)

  const urgent = useMemo<UrgentItem[]>(() => {
    if (!hasRelay) return URGENT_ITEMS
    const byKey = new Map((people ?? []).map((p) => [p.id, p]))
    const dms = partners.flatMap((dmId) => {
      const person = byKey.get(dmId)
      if (!person || !dmIsUrgent(dmId)) return []
      return [{ id: `urg_dm_${dmId}`, kind: 'dm' as const, dmId, name: person.name, avatarSrc: person.avatarSrc }]
    })
    const files = urgentFiles.map((file) => ({
      id: `urg_file_${file.address}`,
      kind: 'file' as const,
      address: file.address,
      fileKind: file.kind,
      title: file.title,
      ...(file.summary ? { summary: file.summary } : {}),
      news: file.news,
    }))
    return [...dms, ...files]
  }, [partners, dmIsUrgent, people, urgentFiles])

  return { openWork: openWork.items, urgent }
}

/** Which files are in Open work, and the toggle — FOL-34. */
export interface OpenWorkFiles {
  /** File addresses in the list, read off the list rather than the rendered
   *  rows: a file the relay has not resolved yet is still in Open work. */
  has: (address: string) => boolean
  add: (address: string) => void
  remove: (address: string) => void
}

const NO_FILES = new Set<string>()
const INERT_FILES: OpenWorkFiles = { has: () => false, add: () => {}, remove: () => {} }

/**
 * Open work for files — the file page's and the tree row's Add/Remove (FOL-34).
 *
 * Its own seam, like `useMembership`, rather than two more `usePeekActions` verbs:
 * the list is the relay's alone (no Convex dual-write for a file), and a tree
 * row mounted without the provider — a story, a test — gets an inert value
 * instead of a throw, so the row can still be drawn on its own.
 */
export function useOpenWorkFiles(): OpenWorkFiles {
  const openWork = useOpenWorkIfMounted()
  const addresses = openWork?.fileAddresses ?? NO_FILES
  const add = openWork?.addFile
  const remove = openWork?.removeFile
  return useMemo(
    () => (add && remove ? { has: (a: string) => addresses.has(a), add, remove } : INERT_FILES),
    [addresses, add, remove],
  )
}

/** Which people's DMs are in Open work, and the toggle. */
export interface OpenWorkDms {
  /** By the partner's pubkey, off the list (PEE-6), as the Screener reads it. */
  has: (dmId: string) => boolean
  add: (dmId: string) => void
  remove: (dmId: string) => void
}

/**
 * Open work for DMs — the DM's own menu, on its header and its People row
 * (Katerina, 30 October). Until then the Screener's Open was the only way in,
 * so a DM read before it was triaged could never be added.
 *
 * Null where adding could not succeed: without the provider (a story, a test)
 * or without a relay, whose list is the only one there is.
 */
export function useOpenWorkDms(): OpenWorkDms | null {
  const openWork = useOpenWorkIfMounted()
  const dmIds = openWork?.dmIds
  const add = openWork?.addDm
  const remove = openWork?.removeDm
  return useMemo(
    () => (hasRelay && dmIds && add && remove ? { has: (dmId: string) => dmIds.has(dmId), add, remove } : null),
    [dmIds, add, remove],
  )
}

/**
 * When each Open work item last had something said in it, unix seconds — the
 * "Recent activity" sort (Katerina, 30 October). A file's newest top-level
 * comment, from the copy Open work already holds; a DM's newest message, from
 * the channel store the Screener reads. Undefined while not known.
 */
export function useOpenWorkActivity(): (item: OpenWorkItem) => number | undefined {
  const { dmNewestAt } = useScreener()
  return useMemo(
    () => (item: OpenWorkItem) => {
      if (item.kind === 'dm') return dmNewestAt(item.dmId)
      // A team's chat has no comments of its own to time: under Recent activity it sorts after the rest.
      // Nor has a file still on its way: it waits after the rest.
      if (item.kind === 'chat' || item.kind === 'loading') return undefined
      const comments = item.object.comments ?? []
      return comments.length ? Math.max(...comments.map((c) => c.createdAt)) : undefined
    },
    [dmNewestAt],
  )
}

/** Open work could not be read and there is none to draw, so the Desk cannot be; undefined otherwise. Asks again when called. */
export function useDeskRetry(): (() => void) | undefined {
  const { failed, retry } = useOpenWork()
  return failed ? retry : undefined
}

/** True while any Desk list is still unsettled (drives the sidebar skeleton). */
export function useDeskLoading(): boolean {
  const openWorkLoading = useOpenWork().isLoading
  // The Screener's loading is the decisions blob: it is subtractive, so
  // rendering before it arrives shows rows the person has already dismissed.
  // Urgent is not waited on — like the sidebar indicator it lists, a DM joins
  // it when its channel has been read, rather than holding the Desk for the
  // slowest channel.
  const screenerLoading = useScreener().isLoading
  return hasRelay && (screenerLoading || openWorkLoading)
}
