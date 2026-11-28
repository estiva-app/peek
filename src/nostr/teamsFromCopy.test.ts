/**
 * Teams drawn from the copy on the device on a reopen (10912967): never as following nothing because the copy holds
 * the person's teams list but not its plaintext.
 */
import { describe, expect, it } from 'vitest'
import { TEAMS_D_TAG } from '@estiva-app/conversation'
import { createEventSnapshot, memorySnapshotStorage, snapshotScope } from '@estiva-app/platform'
import { signed } from '@/test/wireRelay'
import { DEVICE_COPY_VERSION, resetDeviceCopyForTest } from './deviceCopy'
import { readTeamsFromCopy, teamsFilters } from './teams'

const ME = '1'.repeat(64)
const RELAY = 'b'.repeat(64)
const TEAM = '33333333-3333-4333-8333-333333333333'
const TOKEN = { accessToken: 't', pubkey: ME } as Parameters<typeof readTeamsFromCopy>[3]

async function copyLeftHolding(filters: Record<string, unknown>[], events: ReturnType<typeof signed>[]) {
  const storage = memorySnapshotStorage()
  const earlier = createEventSnapshot({ storage, scope: snapshotScope('https://relay', ME), version: DEVICE_COPY_VERSION })
  await earlier.ready
  earlier.absorb(filters, events)
  await earlier.flush()
  resetDeviceCopyForTest(storage)
}

describe('Teams from the copy on a reopen (10912967)', () => {
  it('draws nothing when the copy holds the teams list but not its plaintext, rather than following no team', async () => {
    const roster = signed({ kind: 39002, created_at: 1_700_000_500, tags: [['d', TEAM], ['p', ME]] }, RELAY)
    const list = signed({ kind: 30078, created_at: 1_700_000_600, tags: [['d', TEAMS_D_TAG]], content: 'ciphertext-never-decrypted-here' }, ME)
    await copyLeftHolding(teamsFilters([TEAM], [], ME), [roster, list])

    await expect(readTeamsFromCopy([TEAM], [], 'https://relay', TOKEN)).resolves.toBeNull()
  })

  it('draws the copy’s rosters when the person keeps no teams list', async () => {
    const roster = signed({ kind: 39002, created_at: 1_700_000_500, tags: [['d', TEAM], ['p', ME]] }, RELAY)
    await copyLeftHolding(teamsFilters([TEAM], [], ME), [roster])

    const read = await readTeamsFromCopy([TEAM], [], 'https://relay', TOKEN)
    expect(read?.rosters[TEAM]).toHaveLength(1)
    expect(read?.teamsList.state).toBe('absent')
  })
})
