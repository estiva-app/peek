/**
 * Everything Peek keeps in this browser goes: what its signed-out page does at a sign-out anywhere (LEAFO-12).
 *
 * The tab only passes through that page, so this loads the shared copy's code and nothing of Peek's own.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/signing-out-clears-what-every-app-keeps-on-that-computer-what-you-read-and-what-you-typed.md
 */
import { forgetKept } from './forgetKept'
import { createCaughtUpAt, createDeviceCopy, indexedDbSnapshotStorage, memorySnapshotStorage, type IdbFactoryLike } from '@estiva-app/platform'

const copy = createDeviceCopy({
  storage: () =>
    typeof indexedDB === 'undefined' ? memorySnapshotStorage() : indexedDbSnapshotStorage(indexedDB as unknown as IdbFactoryLike, 'peek-device-copy'),
  ownerStorage: () => localStorage,
  ownerKey: 'peek-device-copy-owner',
  version: 1,
  caughtUpAt: createCaughtUpAt({ storageKey: 'peek.caughtUpAt', storage: () => localStorage }),
})

/** Never throws. What does not finish while the page holds the tab is finished when Peek is next opened. */
export async function forgetOnDevice(): Promise<void> {
  forgetKept()
  try {
    // This tab may have shown the app before.
    sessionStorage.clear()
  } catch {
    // Blocked storage keeps nothing.
  }
  await copy.clear().catch(() => undefined)
}
