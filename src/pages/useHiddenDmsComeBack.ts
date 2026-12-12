import { useEffect } from 'react'

/**
 * A hidden DM the other person writes in is no longer hidden on the relay: it
 * clears the hide for everyone in the DM (BUZ-3). Their message reaches this tab
 * live as unread news, so that is when to read what is hidden again. The key is
 * each hidden DM's newest news: a further message in a DM that was hidden while
 * already unread reads again, and a DM the relay still keeps hidden is read
 * once per message, not on every render.
 */
export function useHiddenDmsComeBack(
  partners: readonly string[],
  isDmHidden: (pubkey: string) => boolean,
  dmHasUnread: (pubkey: string) => boolean,
  dmNews: (pubkey: string) => readonly { id: string; at: number }[],
  refreshHidden: () => Promise<void>,
): void {
  const hiddenWithNews = partners
    .filter((pubkey) => isDmHidden(pubkey) && dmHasUnread(pubkey))
    .map((pubkey) => `${pubkey}:${newest(dmNews(pubkey))}`)
    .sort()
    .join(',')
  useEffect(() => {
    if (hiddenWithNews) void refreshHidden()
  }, [hiddenWithNews, refreshHidden])
}

function newest(news: readonly { id: string; at: number }[]): string {
  let best: { id: string; at: number } | undefined
  for (const item of news) if (!best || item.at > best.at || (item.at === best.at && item.id > best.id)) best = item
  return best?.id ?? ''
}
