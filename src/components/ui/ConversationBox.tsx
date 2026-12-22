import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor, JSONContent } from '@tiptap/react'
import { MAX_LINKS_ASKED, type ForeignObject } from '@estiva-app/interop'
import {
  boxReadOf,
  composerDocument,
  composerDraft,
  composerText,
  embedsToEdit,
  embedsToSend,
  namedBefore,
  withoutNewUrgency,
  type ComposerLabels,
} from '@estiva-app/conversation'
import { referenceOfLink, type EditorDocument, type Embed } from '@estiva-app/protocol'
import { Kbd } from '@estiva-app/ui'
import {
  CommentBox,
  commentBoxRows,
  LinkChips,
  type BoxFile,
  type BoxSentUnder,
  type BoxUnder,
  type SendAnswer,
  type UploadAnswer,
} from '@estiva-app/ui/editor'
import {
  askLinks,
  knownBlockOfUrl,
  knownCardValue,
  knownLinkTarget,
  onLinksChanged,
  mentionsVersion,
  personByPubkey,
  referenceSections,
  subscribeMentions,
  subscribeReferences,
  useCanUpload,
  useUploadActions,
  type FileAttachment,
  type HighlightType,
  type UploadedFile,
} from '@/api'
import { heldToken } from '@/auth/heldSession'
import { registerActiveComposer, unregisterComposer, type ComposerHandle } from '@/lib/composerRegistry'
import { browserDrafts, type DraftStore } from '@/lib/drafts'
import { referenceOfValue } from '@/lib/embedValue'
import { isWebLink } from '@/lib/referenceLink'
import type { RefusedEdit } from '@/lib/refusedEdits'
import { HighlightTag } from '@/extensions/highlight'
import { extractResolutionFromText, ResolutionBlock, resolutionOfDocument } from '@/extensions/resolution'
import { mentionDirectory } from './MentionMenu'
import { MessageCard, MessagePart } from './MessageLinks'
import { PartCard } from './PartCard'
import { BoxReference } from './BoxReference'
import { BoxSupplied, suppliedFor } from './boxSupplied'
import { PEEK_INSERT_ROWS } from './SlashMenu'
import { useReportFailure } from '@/lib/failureReports'

/**
 * Peek's comment box: estiva-ui's `CommentBox`, the one box every app writes a
 * comment, a reply, a DM and a Folder's chat line in (PEEKM-3). What Peek adds
 * is only what Peek knows: its people for `@` and `!@`, its `[` sections, its
 * `/` row (Resolve; the Highlights wait for stage 2, `SlashMenu.tsx`), its upload, its drafts, its chips,
 * the launcher writing into the box last used, and a send through its own
 * actions that answers whether the relay took it.
 *
 * - **Shown at once** (Decided 2026-10-17): a send is drawn in the list before
 *   the relay answers (OPT-6), so the box empties at once; a refusal puts the
 *   words back with a line under the box saying why — no toast.
 * - **Under the box** while a message is written: the one file it names as the
 *   card it will be sent with, ✕ to take it off, and the live part of a block
 *   link, read by `boxReadOf` as Ship and Leaf read theirs.
 * - **Closed** (an archived file): a line saying why takes the box's place
 *   (Decided 2026-10-17).
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/every-app-writes-and-reacts-with-one-shared-box.md
 */

/**
 * What a send carries to the conversation: the marker text, and what only
 * Peek's own nodes say beside it.
 */
export interface SendPayload {
  text: string
  resolution?: { message: string }
  highlightType?: HighlightType
  /** The pubkeys the `!@` mentions name (CON-17): the only place the urgency survives to the wire. */
  urgent?: string[]
  /** The files, already on the relay (CON-12). */
  files?: UploadedFile[]
  /** The one file's card, unless ✕ took it off (SPEC §13.6.2). */
  embeds?: Embed[]
}

/**
 * What the relay said about a send: `{ accepted: false, reason }` puts the words back with "Not sent: <reason>.", the
 * reason as it came (the relay's words, or `{ cause }` for Peek's own), said by the box in the shared words (ONE-4).
 */
export type { SendAnswer }

export type BoxKind = 'conversation' | 'reply'

// Every app link reads as its chip, pasted, typed or inside a passage, and is sent as the URL it was (OPT-19).
// why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-link-is-stored-as-the-url-a-person-wrote.md
// No `LinkPlaces`: in a message's box every link is a chip while it is written, alone on its line too; its row, or
// nothing behind its card, comes once it is sent (the kit's `LinkPlaces` page; Katerina, 30 Oct).
// A module constant, so the editor `keepCommentBoxWarm` built ahead is the one the next empty box takes.
export const BOX_EXTENSIONS = [
  LinkChips.configure({ referenceOf: (url: string) => referenceOfLink(url, knownLinkTarget), ask: askLinks }),
  ResolutionBlock,
  HighlightTag,
]

// The kit's triggers, then Peek's own (Katerina's order of 2026-09-04): Resolve. A highlight tag can still be
// read from a draft, but `/` no longer offers one until stage 2 gives it a place on the relay (PEEKM-3).
const INSERT = [commentBoxRows.file, commentBoxRows.mention, commentBoxRows.urgent, commentBoxRows.reference, ...PEEK_INSERT_ROWS]

const DEFAULT_DRAFTS = browserDrafts()

/*
  Ask what a box's links name, the first `MAX_LINKS_ASKED` — `LinkChips`' own
  limit. `read` runs on every keystroke and again on each answer: the link
  reader asks each URL once, so a known one answers nothing new, and one whose
  read failed is asked again only once the reader says it may be.
*/
const askAbout = (urls: readonly string[]) => {
  const web = urls.filter(isWebLink)
  if (web.length) askLinks(web.slice(0, MAX_LINKS_ASKED)).catch(() => {})
}

type DocumentNode = { type?: string; attrs?: Record<string, unknown>; content?: DocumentNode[] }

/** The document without Peek's own nodes, which the message's text does not carry: the resolution and the highlight ride beside it. */
function withoutOwnNodes(node: DocumentNode): DocumentNode {
  if (!node.content) return node
  return { ...node, content: node.content.filter((child) => child.type !== 'resolutionBlock' && child.type !== 'highlightTag').map(withoutOwnNodes) }
}

function highlightOf(node: DocumentNode): HighlightType | undefined {
  if (node.type === 'highlightTag') return node.attrs?.highlightType as HighlightType
  for (const child of node.content ?? []) {
    const found = highlightOf(child)
    if (found) return found
  }
  return undefined
}

const hasHighlight = (editor: Editor) => {
  let found = false
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'highlightTag') found = true
    return !found
  })
  return found
}

/** A file's card under the box, drawn as a sent message draws it. */
function BoxCard({ uri }: { uri: string }) {
  const resolved = suppliedFor(useContext(BoxSupplied), uri)
  return <MessageCard uri={uri} resolved={resolved} />
}

const LINK_CONTEXT = { resolveLink: knownCardValue, blockOf: knownBlockOfUrl }

/** An edit's: what the message named before, and its cards as they stand (its folded `embed` set). */
interface EditLinks {
  previous: readonly string[]
  folded?: readonly Embed[]
}

/**
 * What a box's document names, read as it will be sent. `edit` makes it an
 * edit's: the message's own card shows while the edit names its file, a card
 * taken off before never comes back, and a file named first gets its card
 * (conversation's `boxLinksOf`; Katerina, 30 Oct).
 */
const linksOfBox = (body: JSONContent, here: string | undefined, edit?: EditLinks) =>
  boxReadOf(withoutOwnNodes(body as DocumentNode) as EditorDocument, { ...LINK_CONTEXT, here, ...edit })

/** What shows under the box while a message is written, read as it will be sent (why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-link-on-words-counts-toward-the-card.md). */
function boxUnder(here: string | undefined, edit?: EditLinks): BoxUnder {
  return {
    read: (body) => {
      const links = linksOfBox(body, here, edit)
      askAbout(links.urls)
      const uri = links.card ? referenceOfValue(links.card) : undefined
      return {
        card: links.card && uri ? { value: links.card, view: <BoxCard uri={uri} /> } : undefined,
        parts: links.parts.map((part) => ({
          key: `${part.address}#${part.block}`,
          view: (
            <MessagePart>
              <PartCard address={part.address} block={part.block} />
            </MessagePart>
          ),
        })),
        names: [...links.values, ...links.parts.map((part) => part.address)],
      }
    },
    changed: onLinksChanged,
  }
}

export interface ConversationBoxProps {
  kind?: BoxKind
  /**
   * Send it; answers whether the relay took it. `away` says, when the answer
   * comes, whether this box is gone — the person moved on, so a line under it
   * would go unseen.
   */
  onSend: (payload: SendPayload, away: () => boolean) => Promise<SendAnswer>
  /** Where an unsent message belongs — CON-10, built with `draftKeys`. Omitted, nothing is kept. */
  draftKey?: string
  /** The store. Injected so a test needs no browser; defaults to `localStorage`. */
  drafts?: DraftStore
  /** What the box writes to: its accessible name, and the command launcher's context chip. */
  contextLabel?: string
  /** Who reads what is written here, in a private team: "Everyone" or "<team> only" (PRI-6). */
  reads?: string
  /** Only this team's members read what is written here: a mention of anyone else is warned of, and still sent. */
  inside?: { name: string; members: ReadonlySet<string> }
  /** The file whose conversation this box writes in: linking it adds no card here (§13.6.2). */
  here?: string
  /** Why nothing can be written here: the line in the box's place. */
  closed?: string
  /** Objects already resolved, by address — a story's or a test's seam. */
  resolvedObjects?: Record<string, ForeignObject>
  className?: string
}

/**
 * The box for writing a new message or reply, with text formatting, files,
 * highlights and Send; unsent text is kept for later.
 *
 * @registry namesake: Peek's wrapper of the package's CommentBox (PEEKM-3), as Ship's ConversationBox is.
 */
/** Who `@` and `!@` offer, and how a `nostr:npub…` in marker text is named again as a chip. */
function usePeople() {
  const version = useSyncExternalStore(subscribeMentions, mentionsVersion)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the directory is replaced wholesale and counted by `version`
  const people = useMemo(() => mentionDirectory(), [version])
  const latestPeople = useRef(people)
  latestPeople.current = people
  // Anyone Peek can name, not only those `@` offers: a message may name somebody seen only on the relay.
  const labels = useMemo<ComposerLabels>(
    () => ({ personLabel: (pubkey) => latestPeople.current.find((p) => p.pubkey === pubkey)?.name ?? personByPubkey(pubkey)?.name }),
    [],
  )
  return { people, labels }
}

/** Peek's upload, as the box asks for one; absent where nothing can be uploaded. */
function useUpload(): ((file: File) => Promise<UploadAnswer>) | undefined {
  const canUpload = useCanUpload()
  const { uploadFile } = useUploadActions()
  if (!canUpload) return undefined
  return async (file) => {
    try {
      return { accepted: true, value: await uploadFile(file) }
    } catch (error) {
      // As it came: the file's card says it in the shared words (`uploadRefusal`, ONE-4).
      return { accepted: false, reason: error }
    }
  }
}

/** Where a message or a reply is written in Peek: the kit's CommentBox, with Peek's drafts, its `[` and `@` lists and its Resolve row. */
export function ConversationBox({ kind = 'conversation', onSend, draftKey, drafts = DEFAULT_DRAFTS, contextLabel, reads, inside, here, closed, resolvedObjects, className }: ConversationBoxProps) {
  const { people, labels } = usePeople()
  // A message cut short by a trip to sign in is kept for whoever sent it, and nobody else signing in on the tab sends it
  // (PEEKS-18). Read from the held sign-in, which is there at once: the box reads its held sends only when it opens.
  const me = heldToken()?.pubkey
  const outside = useMentionedOutside(inside)
  const draft = useMemo(() => (draftKey ? composerDraft(drafts, draftKey, labels) : undefined), [draftKey, drafts, labels])
  const under = useMemo(() => boxUnder(here), [here])
  const upload = useUpload()

  const send = async (body: JSONContent, files: BoxFile[], shown: BoxSentUnder): Promise<SendAnswer> => {
    const doc = body as DocumentNode
    const resolution = resolutionOfDocument(doc)
    const { text, urgent } = composerText(withoutOwnNodes(doc) as EditorDocument)
    const uploaded = files.flatMap((f) => (f.value ? [f.value as UploadedFile] : []))
    // A highlight alone is no message.
    if (!text && !resolution.hasResolution && uploaded.length === 0) return { accepted: false, reason: { cause: 'unknown' } }
    const embeds = embedsToSend({ card: shown.card }, new Set())
    // Gone once the box hands its editor back (`onEditor(null)`): the editor itself may live on, kept warm for the next box.
    const handle = registered.current
    const away = () => !handle || registered.current !== handle
    return onSend({
      text,
      resolution: resolution.hasResolution ? { message: resolution.resolutionMessage } : undefined,
      highlightType: highlightOf(doc),
      urgent,
      files: uploaded.length > 0 ? uploaded : undefined,
      embeds: embeds.length > 0 ? embeds : undefined,
    }, away)
  }

  /* The command launcher inserts into the box last used: focus wins, and the
     most recently drawn box is the fallback. A box going away hands back null. */
  const registered = useRef<(ComposerHandle & { onFocus: () => void }) | null>(null)
  const latestLabel = useRef(contextLabel)
  latestLabel.current = contextLabel
  const onEditor = (editor: Editor | null) => {
    outside.watch(editor)
    const was = registered.current
    if (was) {
      was.editor.off('focus', was.onFocus)
      unregisterComposer(was.editor)
      registered.current = null
    }
    if (!editor) return
    // The label read when the launcher opens, so a topic renamed while its box is open is named as it is now.
    const handle = {
      editor,
      get label() {
        return latestLabel.current
      },
      onFocus: () => registerActiveComposer(handle),
    }
    editor.on('focus', handle.onFocus)
    registerActiveComposer(handle)
    registered.current = handle
  }

  return (
    <BoxSupplied.Provider value={resolvedObjects}>
      <CommentBox
        key={draftKey}
        label={contextLabel ?? (kind === 'reply' ? 'Reply' : 'Message')}
        // In a private team the box says who will read it (PRI-6): "Message Budget 2027 · Leadership only".
        placeholder={reads && kind !== 'reply' ? <span>{`Message ${contextLabel ?? 'this topic'} · ${reads}`}</span> : <Placeholder kind={kind} />}
        {...(outside.names.length && inside
          ? { top: <p className="px-3 pt-2 text-caption text-text-secondary">{outsideLine(outside.names, inside.name)}</p> }
          : {})}
        people={people}
        references={referenceSections}
        referencesChanged={subscribeReferences}
        referenceView={BoxReference}
        insert={INSERT}
        code="inline"
        draft={draft}
        sendKey={me && draftKey ? `${me}:${draftKey}` : undefined}
        extensions={BOX_EXTENSIONS}
        upload={upload}
        send={send}
        showsAtOnce
        reply={kind === 'reply'}
        under={under}
        closed={closed ? { reason: closed } : undefined}
        marked={hasHighlight}
        onEditor={onEditor}
        autoFocus
        className={className}
      />
    </BoxSupplied.Provider>
  )
}

/** What an edit saved, for the card to show at once; the card's handlers write it as one edit. */
export interface EditSaved {
  /** The new text, only when it changed. */
  text?: string
  /** The resolution the box was saved with. */
  resolution: { hasResolution: boolean; resolutionMessage: string }
  highlightType?: HighlightType
  /** The whole file list, only when this edit changed it (PEE-16). */
  files?: FileAttachment[]
  /** The card set, only when this edit changed it: a file named first gets its card, ✕ took the message's own off (§13.6.2). */
  embeds?: Embed[]
}

export interface EditBoxProps {
  kind?: BoxKind
  /** The message as it stands. `resolution` when it is resolved (or, for a reply, when it resolved its conversation). */
  message: {
    body: string
    urgent?: readonly string[]
    highlightType?: HighlightType
    resolution?: { message: string }
    files?: readonly FileAttachment[]
    embeds?: readonly Embed[]
  }
  /** A save the relay refused, to open with instead (OPT-8): its text, its files, and why, said under the box. */
  refused?: RefusedEdit
  /** The file whose conversation it is in: linking it adds no card (§13.6.2). */
  here?: string
  /** Called with what was saved, at once: the card shows it before the relay answers. */
  onSave: (saved: EditSaved) => void
  onCancel: () => void
  /** Objects already resolved, by address — a story's or a test's seam. */
  resolvedObjects?: Record<string, ForeignObject>
  className?: string
}

const sameFiles = (a: readonly FileAttachment[], b: readonly FileAttachment[]) =>
  a.length === b.length && a.every((f, i) => (f.sha256 ?? f.name) === (b[i].sha256 ?? b[i].name))

/** The box's record of a file: a message's own `FileAttachment`, or what `uploadFile` answered. */
function attachmentOf(value: unknown): FileAttachment {
  const f = value as UploadedFile
  return { name: f.name, contentType: f.contentType, size: f.size, previewUrl: f.previewUrl, sha256: f.sha256, mediaUrl: f.mediaUrl, thumbUrl: f.thumbUrl }
}

/**
 * Editing a comment or a reply you wrote: the shared box's edit mode (PEEKM-4),
 * with Peek's people, `[`, chips and upload. It shows at once, as a send does
 * (why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-refused-action-is-undone-and-your-text-comes-back.md):
 * Save hands the card what changed and the box closes; a refusal reopens it,
 * as a new box, with what was saved and "Not saved: …" under it. A file can be
 * added while editing (Miky, 26 Oct), and the highlight and the resolution the
 * message has open in the box and are kept.
 */
export function EditBox({ kind = 'conversation', message, refused, here, onSave, onCancel, resolvedObjects, className }: EditBoxProps) {
  useReportFailure(refused ? 'not-saved' : undefined)
  const { people, labels } = usePeople()
  const upload = useUpload()
  // What the message named before and its cards, read once as the box opens: its own card shows with its ✕, a card
  // taken off before stays off, and a file named first gets its card.
  const [edited] = useState<EditLinks>(() => ({ previous: namedBefore(message.body, LINK_CONTEXT), folded: message.embeds }))
  const under = useMemo(() => boxUnder(here, edited), [here, edited])

  // Read once, as the box opens: a re-read of the message while editing does not reset what is typed.
  const [edit] = useState(() => {
    const doc = composerDocument(refused?.text ?? message.body, labels, message.urgent) as DocumentNode
    const content = [...(doc.content ?? [])]
    const first = content[0]
    if (message.highlightType && first?.type === 'paragraph') {
      content[0] = { ...first, content: [{ type: 'highlightTag', attrs: { highlightType: message.highlightType } }, { type: 'text', text: ' ' } as DocumentNode, ...(first.content ?? [])] }
    }
    // Taking the block out reopens it; emptying its words keeps it resolved with none.
    if (message.resolution) {
      content.push({ type: 'resolutionBlock', content: [{ type: 'text', text: `→ ${message.resolution.message}` } as DocumentNode] })
    }
    const files: BoxFile[] = (refused?.files ?? message.files ?? []).map((f, i) => ({
      id: `kept-${i}`,
      name: f.name,
      size: f.size,
      contentType: f.contentType,
      state: 'ready',
      value: f,
    }))
    return { body: { ...doc, content } as JSONContent, files }
  })

  const save = async (body: JSONContent, files: BoxFile[], shown: BoxSentUnder): Promise<SendAnswer> => {
    const doc = body as DocumentNode
    let resolution = resolutionOfDocument(doc)
    let { text } = composerText(withoutOwnNodes(doc) as EditorDocument)
    // A start-of-line "-> words" the input rule did not turn into the block (pasted) still resolves; mid-line arrows are prose.
    if (!resolution.hasResolution) {
      const fromText = extractResolutionFromText(text)
      if (fromText) {
        text = fromText.body
        resolution = { hasResolution: true, resolutionMessage: fromText.resolutionMessage }
      }
    }
    const kept = files.flatMap((f) => (f.value ? [attachmentOf(f.value)] : []))
    // The kit's Save is off while the box holds nothing (ONE-4); a box of only a highlight lands here.
    if (!text && kept.length === 0 && !resolution.hasResolution) return { accepted: false, reason: { cause: 'unknown' } }
    // An edit makes nobody urgent (CON-24).
    text = withoutNewUrgency(text, message.body)
    const links = linksOfBox(body, here, edited)
    onSave({
      text: text !== message.body.trim() ? text : undefined,
      resolution,
      highlightType: highlightOf(doc),
      files: sameFiles(kept, message.files ?? []) ? undefined : kept,
      embeds: embedsToEdit(links, new Set(links.card && links.card !== shown.card ? [links.card] : []), message.embeds),
    })
    return { accepted: true }
  }

  return (
    <BoxSupplied.Provider value={resolvedObjects}>
      <CommentBox
        label={kind === 'reply' ? 'Edit reply' : 'Edit message'}
        placeholder="Edit message"
        people={people}
        references={referenceSections}
        referencesChanged={subscribeReferences}
        referenceView={BoxReference}
        insert={INSERT}
        code="inline"
        extensions={BOX_EXTENSIONS}
        upload={upload}
        send={save}
        under={under}
        edit={{ body: edit.body, files: edit.files, writesFiles: true, refused: refused?.reason, onCancel, onSave: save }}
        marked={hasHighlight}
        className={className}
      />
    </BoxSupplied.Provider>
  )
}

const NO_PEOPLE: readonly [] = []
const SENDS_NOTHING = async (): Promise<SendAnswer> => ({ accepted: false, reason: { cause: 'no-access' } })

/** The box's place where nothing can be written (an archived file): the line saying why, as the box draws it in every app. */
export function ClosedBox({ reason }: { reason: string }) {
  return <CommentBox label="Message" placeholder={null} people={NO_PEOPLE} send={SENDS_NOTHING} closed={{ reason }} />
}

/**
 * The people mentioned in the box who are not in `inside`'s team, by name, as the box is typed in (PRI-6; the
 * Accepted Journal Decision "@ offers anyone, the box warns"). Nothing is refused: the message still sends.
 */
function useMentionedOutside(inside: { members: ReadonlySet<string> } | undefined) {
  const [names, setNames] = useState<readonly string[]>([])
  const off = useRef<(() => void) | null>(null)
  const reread = useRef<(() => void) | null>(null)
  const members = useRef(inside?.members)
  members.current = inside?.members
  // The team's members can arrive after a mention was typed: read the box again then, not on the next keystroke.
  useEffect(() => reread.current?.(), [inside?.members])
  const watch = useCallback((editor: Editor | null) => {
    off.current?.()
    off.current = null
    reread.current = null
    if (!editor) return
    const read = () => {
      const team = members.current
      if (!team) return setNames((was) => (was.length ? [] : was))
      const found: string[] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name !== 'mention' && node.type.name !== 'urgentMention') return
        const pubkey = node.attrs.pubkey as string | null | undefined
        const label = String(node.attrs.label ?? '')
        if (pubkey && !team.has(pubkey) && !found.includes(label)) found.push(label)
      })
      setNames((was) => (was.join('\n') === found.join('\n') ? was : found))
    }
    read()
    reread.current = read
    editor.on('update', read)
    off.current = () => editor.off('update', read)
  }, [])
  useEffect(() => () => off.current?.(), [])
  return { names, watch }
}

/** "Juan Foley isn't in Leadership and won't see this." — or, for several, "Juan Foley and Ana Duarte aren't in…". */
export function outsideLine(names: readonly string[], team: string): string {
  if (names.length === 1) return `${names[0]} isn't in ${team} and won't see this.`
  const list = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `${list} aren't in ${team} and won't see this.`
}

/** What the empty box says. */
function Placeholder({ kind }: { kind: BoxKind }) {
  if (kind === 'reply') return <span>Reply...</span>
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span>Start a new conversation or type</span>
      <Kbd>/</Kbd>
      <span>for commands</span>
    </span>
  )
}
