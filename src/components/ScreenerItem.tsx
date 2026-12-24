import { useState, type ReactNode } from 'react'
import { IconX } from '@tabler/icons-react'
import { Card, Chip, PreviewCard, MetaText, Person } from '@estiva-app/ui'
import { ScreenerPreviewContent } from './ScreenerPreviewCard'
import { ScreenerLaterMenu } from './ScreenerLaterMenu'
import { TopicState } from './ui/TopicState'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { formatReplyTimestamp, hasRelay, useAvatarSrc } from '@/api'
import { previewText } from '@/lib/textParsing'
import { fileGlyph } from '@/lib/fileGlyph'
import type { ScreenerItem as ScreenerItemData } from '@/api'

interface ScreenerItemProps {
  item: ScreenerItemData
  /** "Open work" → add to Open work. */
  onOpen?: (id: string) => void
  /** "Later" → snooze until the chosen absolute timestamp. */
  onLater?: (id: string, untilMs: number) => void
  onDismiss?: (id: string) => void
  /**
   * A click on the row, or on its hover card: the item on its own page, to be
   * read (Katerina, 30 October). Leave it out and neither answers a click.
   */
  onRead?: (id: string) => void
  /**
   * What the hover card shows. The app leaves it out and gets
   * `ScreenerPreviewContent`, which reads the conversation. A story passes
   * `ScreenerPreviewCardView` with fixture rows — the only way the hover card
   * can be seen outside the app, since the read needs a backend (UIG-17).
   */
  preview?: ReactNode
}

/**
 * A single incoming item in the Desk Screener, who first (Katerina, 30 October,
 * look A4): who wrote and when, what they said, and — for a file — where, as a
 * chip under the words. Then Open work / Later / ✕ Dismiss. Rendered by
 * ScreenerSection.
 */
export function ScreenerItem({ item, onOpen, onLater, onDismiss, onRead, preview }: ScreenerItemProps) {
  // The Later menu opens outside the row, so the row would go dark under its own menu.
  const [menuOpen, setMenuOpen] = useState(false)
  const avatarSrcFor = useAvatarSrc()
  // Never a key: a writer the page cannot name yet is a silhouette and an em dash.
  const who = item.authorName
  // A person's agent wears its person's picture, carried on the item (WHA-5); anyone else's is found by name.
  const avatarSrc = item.kind === 'dm' || item.authorAgent ? item.authorAvatarSrc : who ? avatarSrcFor(who) : undefined

  const row = (
    /*
      A card in a feed (the package's `hover="fill"`): it lights when pointed at, and opens when pressed — the kit's
      press (C16): the row's buttons keep their own clicks, and so does the Later menu, a portal outside the row that
      React still hands its clicks up to; a Tab stop too, opened by Enter or Space.
    */
    <Card
      fill="none"
      quietUntilHover
      hover={onRead ? 'fill' : 'none'}
      hovered={menuOpen}
      onPress={onRead ? () => onRead(item.id) : undefined}
      // What a press opens, so one made on Desk as last seen opens the same item once the live Desk is there (savedPage.ts).
      data-opens={onRead ? item.id : undefined}
      className="flex flex-col p-2"
    >
      {/* Who wrote, and when: the name truncates, the time stays. */}
      <div className="flex items-center gap-2">
        {/* The kit's face beside a name, cut short, a dash for no name; the name's type on a box of Peek's around it (gotcha 4). */}
        <div className="flex min-w-0 flex-1 text-body-2-strong text-text-primary">
          <Person size={16} name={who} picture={avatarSrc} bot={item.kind === 'file' ? item.authorBot : undefined} agent={item.authorAgent} />
        </div>
        {/* A bare time means today; older names its day (Peek's rule). */}
        {item.at !== undefined && <MetaText className="shrink-0">{formatReplyTimestamp(item.at)}</MetaText>}
      </div>

      {/* What they said */}
      <div className="pl-6 pr-2 pt-1">
        <p className="text-caption text-text-secondary line-clamp-2">{previewText(item.preview)}</p>
      </div>

      {/* Where: a file, as a chip under the words, its glyph the tree's (`fileGlyph`). A DM is the person. */}
      {item.kind === 'file' && (
        <div className="flex min-w-0 items-center gap-1 pl-6 pt-2">
          <Chip type="neutral" leadingIcon={<TopicState type={fileGlyph(item.fileKind)} />} label={item.title} className="min-w-0" />
          {/* The chip Open work shows on an archived file (peek#515), always in sight here. */}
          {item.archived && <Chip type="neutral" label="Archived" className="shrink-0" />}
        </div>
      )}

      {/* Actions */}
      {/* Previous leading icons (dropped for visual calm): Open → IconPlus, Later → IconHistory */}
      <div className="flex items-center justify-between pl-6 pt-3">
        <div className="flex items-center gap-2">
          {/* It says where the item goes: "Open" read as "open it" (Katerina, 30 October). */}
          <Button variant="primary" size="small" onClick={() => onOpen?.(item.id)}>
            Open work
          </Button>
          <ScreenerLaterMenu onPick={(untilMs) => onLater?.(item.id, untilMs)} onOpenChange={setMenuOpen} />
        </div>
        <IconButton
          variant="outlined"
          tooltip="Dismiss"
          aria-label="Dismiss"
          onClick={() => onDismiss?.(item.id)}
        >
          <IconX size={16} stroke={1.5} />
        </IconButton>
      </div>
    </Card>
  )

  /*
    The preview needs a backend: with none, `useScreenerPreview` returns an
    empty list and the card would open on an empty box. Offered only where it
    can say something — the rule `AttachFileButton` already follows. A caller
    that brings its own `preview` has something to say, so the card opens for
    it whatever the backend: that is how the stories show the hover at all
    (UIG-17).

    The 350ms wait, the portal, the prefer-right-flip-left and the clamp against
    the bottom edge were all written here; they are `PreviewCard`'s now (P27),
    and 350ms is its default, so the number is not repeated. `block w-full` on
    the wrapper because the trigger is a row, and the component's own wrapper is
    an inline span.
  */
  /*
    Both kinds open a card, read from the relay (CON-14): a DM row's thread from
    the channel store, a file row's comment and its replies. With no backend
    there is nothing to read — unless a caller brings its own rows, which is how
    a story draws the card at all (UIG-17).
  */
  if (!hasRelay && !preview) return row
  const content = preview ?? <ScreenerPreviewContent itemId={item.id} />
  return (
    <PreviewCard
      /*
        The card opens the item too (Katerina, 30 October). It departs from
        PreviewCard's own page, which keeps a preview a read: here it is the
        same click as the row's, and the row stays the way to reach it.
      */
      content={
        onRead ? (
          <Card fill="none" quietUntilHover hover="fill" onClick={() => onRead(item.id)} className="flex flex-col gap-3 p-2">
            {content}
          </Card>
        ) : (
          content
        )
      }
      contentClassName={onRead ? 'p-1' : undefined}
      wrapperClassName="block w-full"
    >
      {row}
    </PreviewCard>
  )
}
