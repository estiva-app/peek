import type { AgentOf } from '@estiva-app/ui'

/*
  A DM or a followed file. A Convex topic was the third kind until FOL-23.
*/
export type ScreenerItem =
  | {
      id: string
      kind: 'dm'
      /** The partner's person key — the DM's id (§2.4). */
      dmId: string
      authorName: string
      authorAvatarSrc?: string
      /** The DM is with a person's agent: `authorName` and `authorAvatarSrc` are its person's, and the face carries the mark. */
      authorAgent?: AgentOf
      preview: string
      /** When the message that brought it in was sent, ms. */
      at?: number
    }
  | {
      id: string
      /** A followed file with a comment the viewer has not read (FOL-34). */
      kind: 'file'
      /** `kind:pubkey:d`. */
      address: string
      /** The file's kind, for the glyph: a bare-file topic draws as a topic. */
      fileKind: number
      title: string
      preview: string
      /** When the comment that brought it in was made, ms. */
      at?: number
      /** Who made it — a pubkey, never shown: the page names it (`authorName`). */
      authorPubkey?: string
      /** Their name, as the page has it; absent while it is not known. */
      authorName?: string
      /** An agent made it (NIP-24 `bot`), as the page has it: its face is the kit's robot. */
      authorBot?: boolean
      /** A person's agent made it: `authorName` and `authorAvatarSrc` are its person's, and the face carries the mark. */
      authorAgent?: AgentOf
      /** The person's picture, with `authorAgent` only: never looked up by name, which would find the agent's own. */
      authorAvatarSrc?: string
      /** Archived by someone while still unread here: it stays, marked (PEE-68, Miky 19 Oct). */
      archived?: boolean
      /** The comment that brought it in, a thread's root: the Screener opens the file at its thread, which lands in view (U-07). */
      thread?: string
    }

// No file rows: a file resolves from the relay, which mock mode has none of.
export const SCREENER_ITEMS: Exclude<ScreenerItem, { kind: 'file' }>[] = [
  {
    id: 'sc_2',
    // Three hours ago, so the demo shows a time.
    at: Date.now() - 3 * 60 * 60 * 1000,
    kind: 'dm',
    dmId: 'amie',
    authorName: 'Amie Miles',
    preview:
      "Q4 platform allocation needs your sign-off by Friday - we're trading two weeks of payments work for the auth migration. Want to make sure it lands with you before I bring it to leadership.",
  },
]
