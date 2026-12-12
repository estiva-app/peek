import { useEffect } from 'react'

/**
 * A hidden DM the other person writes in is no longer hidden on the relay: it
 * clears the hide for everyone in the DM (BUZ-3). Their message reaches this tab
 * live as an unread one, so that is when to read what is hidden again. The key
 * changes only when the set of hidden DMs with news does, so a DM the relay
 * still keeps hidden is read once, not on every render.
 */
export function useHiddenDmsComeBack(
  partners: readonly string[],
  isDmHidden: (pubkey: string) => boolean,
  dmHasUnread: (pubkey: string) => boolean,
  refreshHidden: () => Promise<void>,
): void {
  const hiddenWithNews = partners
    .filter((pubkey) => isDmHidden(pubkey) && dmHasUnread(pubkey))
    .sort()
    .join(',')
  useEffect(() => {
    if (hiddenWithNews) void refreshHidden()
  }, [hiddenWithNews, refreshHidden])
}
