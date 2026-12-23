/**
 * Where a reference chip leads — RIC-16.
 *
 * > **Miky, 2026-09-12**, after the first pointer mention on production: *"It's
 * > kinda there, but not clickable. It only creates a label, but not really a
 * > link to the mentioned thing."*
 *
 * A chip that names a thing and goes nowhere is half a mention. This decides
 * the other half from what the projection layer resolved — never from the
 * caller knowing in advance, which is the same rule the chip's label follows.
 *
 * Three answers, in the order they are tried:
 *
 * - **Peek's own objects open in Peek**, at the path the app already owns for
 *   them: a Convex topic at `/topic-old/<slug>-<uuid>` (RFC 0.5 §7,
 *   `topicPath`, moved by FOL-37), a message at `/message/<id>` (§7.6,
 *   `shareableMessageUrl`), a bare file at `/topic/<slug>-<d>` (`filePath`,
 *   FOL-37 — `/o/<naddr>` when it resolved without an address, which lands on
 *   the same page). These are in-app links, wired
 *   through the router by the chip so a click does not reload the app.
 * - **Another app's object opens in that app**, at the URL its manifest's
 *   `web` template produced — `openUrl`, the same field the attachment card
 *   reads, so the chip and the card cannot disagree about where a thing lives.
 * - **Nothing, for a reference nothing resolved.** An unresolved chip is not
 *   something a reader can act on, and a link into "that link does not point
 *   at anything" would be a promise the app already knows it cannot keep.
 *
 * Pure, so the grammar is testable without a document; the router and the
 * thread opener are the chip's business.
 */
import { addressToPointer } from '@estiva-app/protocol'
import { KIND_BARE_FILE, KIND_NAMED_FILE, objectRef, writtenOpenerOf, type ForeignObject } from '@estiva-app/interop'
import { currentRouteWords, filePath, isInsidePrivateTeam } from '@/lib/objectUrl'
import { MESSAGE_KIND, TOPIC_KIND } from '@/nostr/manifest'

export type ReferenceLink =
  | { place: 'topic'; href: string }
  /** `eventId` is carried so the chip can land on the message when it is on screen. */
  | { place: 'message'; href: string; eventId: string }
  | { place: 'file'; href: string }
  /** Another app's URL — followed by the browser, in a new tab. */
  | { place: 'app'; href: string }

const EVENT_ID = /^[0-9a-f]{64}$/i

/**
 * Whether a link's target is one an app can name (http or https). `linksIn`
 * hands back every target, a `mailto:` and a relative one too; only a web
 * link may count toward a message's or a box's cap on links asked about, or
 * a few `mailto:` links would leave a later app link with no chip or card.
 */
export const isWebLink = (url: string): boolean => /^https?:\/\//i.test(url)

export function referenceLink(
  uri: string,
  object: ForeignObject | null | undefined,
  origin: string = typeof window === 'undefined' ? '' : window.location.origin,
): ReferenceLink | null {
  if (!object || object.unreachable) return null

  if (object.kind === TOPIC_KIND && object.address) {
    let identifier: string | undefined
    try {
      identifier = addressToPointer(object.address).identifier
    } catch {
      return null
    }
    if (!identifier) return null
    // Inside a private team a link carries no title (PRI-4, SPEC §7.7).
    const title = isInsidePrivateTeam(object.scopedTo) ? undefined : object.slots.title
    return { place: 'topic', href: `/topic-old/${objectRef(identifier, title && !title.isPubkey ? title.value : undefined)}` }
  }

  if (object.kind === MESSAGE_KIND && EVENT_ID.test(object.eventId)) {
    const eventId = object.eventId.toLowerCase()
    return { place: 'message', href: `/message/${eventId}`, eventId }
  }

  if (object.kind === KIND_BARE_FILE) {
    const title = object.slots.title
    if (!object.address) return { place: 'file', href: `/o/${uri.replace(/^nostr:/i, '')}` }
    // An address no file can have (a `d` that is not a random lowercase uuid) has no link (LIN-3).
    const href = filePath(object.address, title && !title.isPubkey ? title.value : undefined, { inside: isInsidePrivateTeam(object.scopedTo) })
    return href ? { place: 'file', href } : null
  }

  /*
    A highlight opens where interop says, and while no app is made for highlights that is Peek itself (THEJ-1): its
    link is then a route here, which the router takes without a reload or a second tab.
  */
  // The path is Peek's own `/o/<naddr>`, never the opener's: a template such as `https://<here>//elsewhere/…` is
  // this origin and still a link to another site (review on peek#735).
  if (object.kind === KIND_NAMED_FILE && object.openUrl && object.naddr) {
    try {
      if (new URL(object.openUrl).origin === origin) return { place: 'file', href: `/o/${object.naddr}` }
    } catch {
      return null
    }
  }

  // No app the workspace added opens it (fb6e45f8): its page here, which says so. Never the host its link was written on.
  if (object.unclaimed) return object.naddr ? { place: 'file', href: `/o/${object.naddr}` } : null

  return object.openUrl ? { place: 'app', href: object.openUrl } : null
}

/**
 * Where a chip written as a URL opens: the address as written, in the app it
 * names (SPEC §7.7, LTX-6) — so `leaf.estiva.app/issue/…` opens Leaf, not Ship,
 * and a link to one block lands on the block, not the top of its file
 * (§13.6.1, WBM-11). Undefined for anything but https — an `http://` link
 * stays a link — and for a host no app declares, which open where
 * {@link referenceLink} says: a chip that draws one file never opens a site no
 * app serves from (WBM-11 security review). The rule is interop's
 * `writtenOpenerOf`, the same in every app (PEEKM-7). `opens` is where the file
 * itself opens, and its origin counts as declared. Peek's own URL is a route,
 * so the router takes it without a reload.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-files-path-is-the-same-on-every-apps-host.md
 */
export function writtenLinkOf(
  url: string | undefined,
  opens: string | undefined,
  origin = window.location.origin,
  declared: readonly string[] = currentRouteWords().origins ?? [],
): ReferenceLink | undefined {
  if (!url || !opens || !writtenOpenerOf(url, opens, origin, new Set(declared))) return undefined
  let parsed: URL
  let opensHere: boolean
  try {
    parsed = new URL(url)
    opensHere = new URL(opens, origin).origin === origin
  } catch {
    return undefined
  }
  // Peek's own object written on Peek's host already opens here, at the route that can land on a message on screen;
  // only a block (not `#/…`, an old hash route) changes where.
  if (opensHere && parsed.origin === origin && (parsed.hash.length < 2 || parsed.hash.startsWith('#/'))) return undefined
  if (parsed.origin !== origin) return { place: 'app', href: url }
  // A path that starts `//` (`/\` parses the same) would read as another host once it is a route: it opens where its file opens.
  const route = `${parsed.pathname}${parsed.search}${parsed.hash}`
  return new URL(route, origin).origin === origin ? { place: 'file', href: route } : undefined
}
