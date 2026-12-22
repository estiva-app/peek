/**
 * The copy an earlier visit of this person left on the device, holding `events` as the relay's answer to `filters`,
 * with whose it is noted beside it as Peek notes it: a copy with no known owner is wiped, not read. The page's
 * storage is stubbed, so a test that calls this undoes it with `vi.unstubAllGlobals()`.
 */
import { vi } from 'vitest'
import { createEventSnapshot, memorySnapshotStorage, snapshotScope } from '@estiva-app/platform'
import type { SignedEvent } from '@estiva-app/protocol'
import { DEVICE_COPY_VERSION, OWNER_KEY, resetDeviceCopyForTest } from '@/nostr/deviceCopy'

export async function copyLeftHolding(
  relayUrl: string,
  pubkey: string,
  filters: Record<string, unknown>[],
  events: SignedEvent[],
): Promise<void> {
  const storage = memorySnapshotStorage()
  const scope = snapshotScope(relayUrl, pubkey)
  const earlier = createEventSnapshot({ storage, scope, version: DEVICE_COPY_VERSION })
  await earlier.ready
  earlier.absorb(filters, events)
  await earlier.flush()
  const page = new Map([[OWNER_KEY, scope]])
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => page.get(key) ?? null,
    setItem: (key: string, value: string) => void page.set(key, value),
    removeItem: (key: string) => void page.delete(key),
  })
  resetDeviceCopyForTest(storage)
}
