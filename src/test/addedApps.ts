import type { SignedEvent } from '@estiva-app/protocol'

/**
 * What a relay holds (`events`), with every manifest's signer on the workspace's list (`kind:13534`) as an app: a manifest
 * counts only while its signer is there (SPEC §2.1), so a fake relay without the list has no app at all. A list already
 * among the events is left as it is, so a test can take an app off it.
 */
export function withAddedApps<E extends { kind: number; pubkey: string }>(events: readonly E[]): (E | SignedEvent)[] {
  if (events.some((e) => e.kind === 13534)) return [...events]
  const keys = new Set(events.filter((e) => e.kind === 31990).map((e) => e.pubkey))
  const tags = [...keys].map((key) => ['member', key, 'app', 'service'])
  return [...events, { id: '13534'.padEnd(64, '0'), pubkey: 'f'.repeat(64), created_at: 1, kind: 13534, tags, content: '', sig: '' }]
}
