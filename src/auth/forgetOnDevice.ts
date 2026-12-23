/**
 * Everything Peek keeps in this browser goes: what its signed-out page does at a sign-out anywhere (LEAFO-12).
 *
 * The tab only passes through that page, so this loads the shared copy's code and nothing of Peek's own. It names what
 * stays, never what goes: a thing Peek starts to keep later is cleared without anybody remembering to add it here.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/signing-out-clears-what-every-app-keeps-on-that-computer-what-you-read-and-what-you-typed.md
 */
import { createCaughtUpAt, createDeviceCopy, indexedDbSnapshotStorage, memorySnapshotStorage, type IdbFactoryLike } from '@estiva-app/platform'

/** Settings of this device: they say nothing of who was here. */
const KEPT = ['estiva-peek:read-state-slot', 'estiva-peek:read-state-slot-version', 'peek.sidebarFolded', 'peek.desk.openWork.sort']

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
  try {
    localStorage.removeItem('peek.estivaId.token')
    const stay = KEPT
    for (const key of Object.keys(localStorage)) if (!stay.includes(key)) localStorage.removeItem(key)
  } catch {
    // Blocked storage keeps nothing.
  }
  await copy.clear().catch(() => undefined)
}
