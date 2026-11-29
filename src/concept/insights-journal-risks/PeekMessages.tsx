/**
 * CONCEPT — Peek's part of Insights, Journal and Risks (prototype issue 009bc509). Peek's real frame, Topics column and
 * message card, with Mark as… in each message's ⋯ (the kit card's `menu` slot, after Resolve) and a marked message's
 * line, handed in through `ConceptMessage` — the one concept-only hook in `ConversationCard.tsx`. Draws only what a
 * person sees; nothing here reads or writes the relay. Never merged.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconArrowNarrowRight, IconBell, IconBellOff, IconBellRinging, IconDotsVertical, IconSparkles, IconUsers } from '@tabler/icons-react'
import { ActivityLine, Avatar, Button, Chip, ConversationLayout, EmptyState, KindIcon, MembersPill, Menu, MenuItem, MenuSection, MetaText, PageHeader, Thread, Toolbar, ToolbarButton, WithTooltip } from '@estiva-app/ui'
import { ConversationCard, ConceptMessage } from '@/components/ConversationCard'
import { ReplyCard } from '@/components/ReplyCard'
import { TopicState } from '@/components/ui/TopicState'
import { ConversationBox } from '@/components/ui/ConversationBox'
import { TopicMoreMenu } from '@/components/ui/TopicMoreMenu'
import { OpenWorkButton } from '@/components/OpenWorkButton'
import { SidePanelButton } from '@/components/SidePanelButton'
import { PageListDot } from '@/components/PageListDot'
import { TopicsColumnView } from '@/components/views/TopicsColumn'
import { ConceptRowCard } from '@/components/views/conceptRowCard'
import { PeekFrame } from '@/layouts/PeekFrame'
import { formatActive, formatDateLabel, formatTimestamp } from '@/api'
import { MarkAfterRows, MarkAsRows, MarkChip, MarkedNotice, ToastOnce, drawsLine, wordTone, type MarkWord } from './MarkAs'
import { CLAUDE, KATERINA, MIKY, TEAM, type Item, type Person as Who } from './fixtures'
import { ItemBeside, itemOf } from './ItemBeside'
import { SURE, suggestFor, useTypedMark } from './TypedMark'
import { NOW, TOPICS, marked, titleOf as topicTitle, type StoryMark, type StoryMessage } from './messages'

/**
 * Hands Peek's message card its Mark as… rows and its chip. `privateRoom` is a place whose readers differ from any
 * team's (a DM): no Mark row at all. Marking is at once, with a notice; Delete highlight takes the chip away.
 */
function MarkingProvider({ messages, privateRoom, me, about, notice: startNotice, onOpenItem, children }: { messages: StoryMessage[]; privateRoom: boolean; me: Who; about?: string; notice?: MarkWord; onOpenItem?: (mark: StoryMark, message: StoryMessage) => void; children: ReactNode }) {
  // A sure suggestion that arrived after sending marks the message at once; an unsure one is only offered under it.
  const titleOf = (text: string) => text.split('\n')[0].split(/(?<=[.!?])\s/)[0].slice(0, 80)
  const [marks, setMarks] = useState<Record<string, StoryMark | undefined>>(() =>
    Object.fromEntries(messages.map((m) => [m.id, m.mark ?? (m.suggested?.sure ? marked(m.suggested.word, titleOf(m.text), me) : undefined)])),
  )
  const [notice, setNotice] = useState<MarkWord | undefined>(startNotice)
  const [last, setLast] = useState<string>()
  const autoMarked = messages.find((m) => m.suggested?.sure)
  const [undoable, setUndoable] = useState(autoMarked?.id)
  const [offers, setOffers] = useState(() => Object.fromEntries(messages.filter((m) => m.suggested && !m.suggested.sure).map((m) => [m.id, m.suggested!.word])))
  // An offer nobody takes fades (here after 12 s); nothing was marked, so nothing is left behind.
  useEffect(() => {
    if (!Object.keys(offers).length) return
    const t = setTimeout(() => setOffers({}), 12_000)
    return () => clearTimeout(t)
  }, [offers])
  const mark = (id: string, text: string, word: MarkWord) => {
    // The title starts from the message's first line and is edited in the notice; filed in the message's team, about
    // its topic's project (Decided, kickoff).
    setMarks((all) => ({ ...all, [id]: marked(word, titleOf(text), me) }))
    setNotice(word)
    setLast(id)
  }
  const unmark = (id: string) => setMarks((all) => ({ ...all, [id]: undefined }))
  const openItem = (id: string | undefined) => {
    const m = id ? marks[id] : undefined
    const message = messages.find((x) => x.id === id)
    if (m && message) onOpenItem?.(m, message)
  }
  const value = {
    menu: (id: string, text: string) => (
      <MarkAsRows mark={marks[id]} refused={privateRoom} onMark={(word) => mark(id, text, word)} onOpen={() => openItem(id)} />
    ),
    // Delete highlight among the menu's last rows, before Delete (Katerina, 29 Nov, point 10).
    // Only a marked message has it: an element that draws nothing still counts as rows to the kit's menu, which then
    // draws a divider with nothing under it (Katerina, 29 Nov).
    menuAfter: (id: string) => (drawsLine(marks[id]) && !privateRoom ? <MarkAfterRows mark={marks[id]} onUnmark={() => unmark(id)} /> : null),
    // A thread's marked replies, inside the message under its words: the whole message, lines and all, is one press that
    // opens the thread, as every message's is (Katerina, 29 Nov).
    below: (id: string) => {
      const replies = messages.find((x) => x.id === id)?.replies ?? []
      return replies.some((r) => drawsLine(r.mark)) ? <MarkedLines replies={replies} me={me} onOpenItem={(r) => r.mark && onOpenItem?.(r.mark, r)} /> : null
    },
    wrap: (id: string, card: ReactNode) => {
      const m = marks[id]
      // The word as the kit's Chip after the time, as Resolved stands there (Katerina, 29 Nov, points 2 and 5).
      return (
        <InHeader label={drawsLine(m) && m ? <MarkChip word={m.word} tooltip={tipOf(m, me)} onOpen={onOpenItem && (() => openItem(id))} /> : null}>
          {card}
          {offers[id] && !m && (
            // An unsure guess, offered under the message: one press marks it. One icon, a quiet button (finding 24).
            <span className="flex pb-1 pl-10">
              <Button size="small" variant="muted" leadingIcon={<IconSparkles size={14} stroke={1.5} />} onClick={() => (mark(id, messages.find((x) => x.id === id)?.text ?? '', offers[id]), setOffers({}))}>
                {offers[id]}?
              </Button>
            </span>
          )}
        </InHeader>
      )
    },
  }
  return (
    <ConceptMessage.Provider value={value}>
      {children}
      {notice && (
        <MarkedNotice
          word={notice}
          team={TEAM}
          about={about}
          title={last ? marks[last]?.title : undefined}
          onTitle={(title) => last && setMarks((all) => (all[last] ? { ...all, [last]: { ...all[last], title } } : all))}
          onOpen={() => openItem(last)}
          onClose={() => setNotice(undefined)}
        />
      )}
      {undoable && autoMarked?.suggested && (
        // The sure suggestion that marked a sent message says so once, with Undo: a delete, so nothing is left behind.
        // The kit's toast, where Peek's toasts stand; neutral, as the app's suggestion is no success (finding 22).
        <ToastOnce
          label={`Suggested: marked as ${autoMarked.suggested.word}.`}
          type="neutral"
          actionLabel="Undo"
          onAction={() => (unmark(undoable), setUndoable(undefined))}
        />
      )}
    </ConceptMessage.Provider>
  )
}

/** A mark's chip's tooltip, in Jan's words: the word, the title, who marked it. */
const tipOf = (mark: StoryMark, me: Who) => `${mark.word} · ${mark.title} · marked by ${mark.by.key === me.key ? 'you' : mark.by.name}`

/**
 * Puts `label` into the card's head row as its own item, after the time and "(edited)", where the kit card puts
 * Resolved — not inside the time, whose mono font it took (findings 2 and 3). The kit card has no slot there yet and
 * this prototype makes no kit release, so the concept places it.
 */
function InHeader({ label, children }: { label: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const head = ref.current?.querySelector('[data-head]')
    if (!head || !label) return
    const el = document.createElement('span')
    el.style.display = 'flex'
    el.style.flexShrink = '0'
    head.appendChild(el)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- concept only: the host exists only once the card has drawn.
    setHost(el)
    return () => el.remove()
  }, [label])
  // @estiva-escape(no-rebuilt-behaviour): concept only, not a layer: it puts the chip into the kit card's head row, where the kit card has no slot yet
  const placed = host && label ? createPortal(label, host) : null
  return (
    <div ref={ref}>
      {children}
      {placed}
    </div>
  )
}

/**
 * A thread's marked replies inside its message, under the words (Katerina, 29 Nov): each one line drawn as the kit card
 * draws who resolved it — on the thread's line a dot, here in the word's colour, then the face, "Name → the words", the
 * time exactly as the message's own, and the word's chip at the end. One line each. The kit's RepliesRow follows, the
 * card's own, from the message's replies. The face's line runs down to the last dot as one bar, measured, as the kit
 * card measures its own (useFaceLine): one element, so it never breaks. The kit draws its resolution line inside the
 * card with no place for more, and this prototype makes no kit release, so the concept draws these lines in the card's
 * words through Peek's card (ConceptMessage `below`).
 */
function MarkedLines({ replies, me, onOpenItem }: { replies: StoryMessage[]; me: Who; onOpenItem: (reply: StoryMessage) => void }) {
  const root = useRef<HTMLOListElement>(null)
  const marked = replies.filter((r) => drawsLine(r.mark))
  const [at, setAt] = useState<{ dot: number; bar: { top: number; height: number; left: number } }>()
  useLayoutEffect(() => {
    const list = root.current
    const face = list?.closest('[data-comment-body]')?.querySelector('[data-face]')
    if (!list || !face) return
    const measure = () => {
      const dots = list.querySelectorAll('[data-mark-dot]')
      const lastDot = dots[dots.length - 1]
      const l = list.getBoundingClientRect()
      const f = face.getBoundingClientRect()
      const centre = f.left + f.width / 2 - l.left
      const end = lastDot ? lastDot.getBoundingClientRect() : undefined
      setAt({ dot: centre - 4, bar: { top: f.bottom - l.top, height: end ? end.top + end.height / 2 - f.bottom : 0, left: centre - 1 } })
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(list)
    return () => watch.disconnect()
  }, [])
  return (
    <ol ref={root} className="relative flex flex-col" aria-label="Marked in this thread">
      {marked.map((r) => (
        <li key={r.id} data-marked-line className="relative flex min-w-0 items-center gap-1.5 py-0.5">
          {/* The dot on the thread's line, under the face, as the kit's resolution line has it. */}
          <span data-mark-dot className="absolute top-1/2 z-10 flex size-2 -translate-y-1/2 items-center justify-center rounded-full bg-bg-surface" style={{ left: at?.dot ?? -24 }}>
            <span className="size-1 rounded-full" style={wordTone(r.mark!.word, 'backgroundColor')} />
          </span>
          <Avatar name={r.author.name} size={16} bot={r.author.bot} />
          <span className="min-w-0 truncate text-h5 leading-snug">
            <span className="text-text-primary">{r.author.name}</span>
            <IconArrowNarrowRight size={12} stroke={1.5} className="mx-1.5 -mt-px inline shrink-0 text-text-primary" />
            <span className="text-text-secondary">{r.text}</span>
          </span>
          <MetaText className="shrink-0">{formatTimestamp(NOW - r.ago, NOW)}</MetaText>
          <MarkChip word={r.mark!.word} tooltip={tipOf(r.mark!, me)} onOpen={() => onOpenItem(r)} />
        </li>
      ))}
      {at && at.bar.height > 0 && <span aria-hidden className="pointer-events-none absolute w-0.5 bg-border-default" style={at.bar} />}
    </ol>
  )
}

/** A message's whole thread in the right column, as Peek's ThreadPanel draws it: the message pinned on top, then every reply. */
function WholeThread({ message, me, onClose, onOpenItem }: { message: StoryMessage; me: Who; onClose: () => void; onOpenItem?: (mark: StoryMark, reply: StoryMessage) => void }) {
  return (
    <Thread
      title="Thread"
      onClose={onClose}
      closeLabel="Close thread"
      start={{ id: message.id, author: { name: message.author.name }, time: formatTimestamp(NOW - message.ago, NOW), at: NOW - message.ago, words: message.text }}
      box={<ConversationBox kind="reply" onSend={async () => ({ accepted: true })} contextLabel={`Reply to ${message.author.name}`} />}
    >
      {message.replies?.map((r) => (
        <InHeader key={r.id} label={drawsLine(r.mark) && r.mark ? <MarkChip word={r.mark.word} tooltip={tipOf(r.mark, me)} onOpen={onOpenItem && (() => onOpenItem(r.mark!, r))} /> : null}>
          <ReplyCard messageId={r.id} authorName={r.author.name} timestamp={formatTimestamp(NOW - r.ago, NOW)} createdAtMs={NOW - r.ago} body={r.text} canEditAndDelete={r.author.key === me.key} />
        </InHeader>
      ))}
    </Thread>
  )
}

/** A topic's or a DM's conversation as Peek's file page draws it: the kit's ConversationLayout, two columns, under the page's bar. */
export function Conversation({ title, messages, me = MIKY, privateRoom = false, about, dm = false, notice, openThread, openItem, typedStart, typedAbove, deleted, openWith }: {
  title: string
  /** The message box starts already marked, as after typing a symbol and Enter. */
  typedStart?: MarkWord
  /** The mark's heading sits above the box, which takes its colour, instead of inside it (Miky's second trial). */
  typedAbove?: boolean
  messages: StoryMessage[]
  /** Who is signed in: their own messages offer Edit and Delete. */
  me?: Who
  privateRoom?: boolean
  /** What its items are about: the topic's project. */
  about?: string
  dm?: boolean
  /** Start with the notice of a mark just made. */
  notice?: MarkWord
  /** Start with this message's thread open in the right column. */
  openThread?: string
  /** Start with this message's item open in the right column, as after a press on its label. */
  openItem?: string
  /** Start with a deleted highlight open, as its Activity line opens it for its marker and its message's author. */
  deleted?: { message: string; mark: StoryMark; by: Who; reason?: string }
  /** Start with this item open beside the topic, as a line in Activity opens it (a loop's change, a faded one). */
  openWith?: Item
}) {
  const [open, setOpen] = useState<string | undefined>(openThread)
  // The item a label opened, in the thread's column; `from` is the thread it was opened from, which ← brings back.
  const [item, setItem] = useState<{ item: Item; from?: string; deleted?: { by: Who; reason?: string } } | undefined>(() => {
    if (openWith) return { item: openWith }
    if (deleted) {
      const m = messages.find((x) => x.id === deleted.message)
      return m && { item: itemOf(deleted.mark, m, title), deleted }
    }
    const m = messages.find((x) => x.id === openItem)
    return m?.mark ? { item: itemOf(m.mark, m, title) } : undefined
  })
  const showItem = (mark: StoryMark, message: StoryMessage, from?: string) => (setItem({ item: itemOf(mark, message, title), from }), setOpen(undefined))
  const items = messages.map((m) => ({
    id: m.id,
    day: formatDateLabel(NOW - m.ago, NOW),
    // The whole thread, every reply, each marked one wearing its label beside its time as in the feed.
    thread: m.replies ? () => <WholeThread message={m} me={me} onClose={() => setOpen(undefined)} onOpenItem={(mark, r) => showItem(mark, r, m.id)} /> : undefined,
    card: (
      <ConversationCard
        messageId={m.id}
        {...(m.replies?.length
          ? {
              replyCount: m.replies.length,
              replyAuthors: [...new Map(m.replies.map((r) => [r.author.key, r.author])).values()].map((p) => ({ name: p.name, ...(p.bot ? { bot: true } : {}) })),
              lastReplyTime: formatTimestamp(NOW - m.replies[m.replies.length - 1].ago, NOW),
            }
          : {})}
        authorName={m.author.name}
        timestamp={formatTimestamp(NOW - m.ago, NOW)}
        createdAtMs={NOW - m.ago}
        body={m.text}
        canEditAndDelete={m.author.key === me.key}
        onDelete={() => {}}
        onResolvedChange={() => {}}
        onReactionsChange={() => {}}
        onBodyChange={() => {}}
      />
    ),
  }))
  return (
    <MarkingProvider messages={messages} privateRoom={privateRoom} me={me} about={about} notice={notice} onOpenItem={(mark, m) => showItem(mark, m)}>
      <ConversationLayout
        threads="beside"
        open={open}
        onOpenChange={(id) => (setItem(undefined), setOpen(id))}
        aside={item && <ItemBeside item={item.item} deleted={item.deleted} onBack={item.from ? () => (setOpen(item.from), setItem(undefined)) : undefined} onClose={() => setItem(undefined)} />}
        title={title}
        header={dm ? <PageHeader title={title} leading={<TopicState type="DM" status="default" />} /> : <InitiativeHeader title={title} />}
        items={items}
        box={<TypedBox contextLabel={title} start={typedStart} above={typedAbove} />}
        empty={<EmptyState message="No messages yet" />}
      />
    </MarkingProvider>
  )
}

/**
 * The real message box with marking as you write (trial, Miky 19 Nov): `?` alone on the first line and Enter, or
 * Ctrl/⌘ + . and a symbol, marks the message being written. The mark shows in the box's own strip above it, the kit
 * CommentBox's `about`, as Leaf shows the block a comment is on (Katerina, 29 Nov, Q2): the word's chip, and its ✕.
 * `above` was the model's-guess trial (Miky, 19 Nov); its guess now shows in the same strip.
 */
function TypedBox({ contextLabel, start, above = false }: { contextLabel: string; start?: MarkWord; above?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [word, setWord] = useState<MarkWord | undefined>(start)
  const has = useRef(word)
  has.current = word
  const picker = useTypedMark(box, { block: '.ProseMirror > p', firstOnly: true, onMark: (w) => setWord(w), onUnmark: () => (has.current ? (setWord(undefined), true) : false) })
  // The model's guess while you write (Miky, 19 Nov), read when you pause; a ✕ on it keeps that word away for this draft.
  const [guess, setGuess] = useState<{ word: MarkWord; confidence: number }>()
  const [dropped, setDropped] = useState<MarkWord>()
  useEffect(() => {
    const r = box.current
    if (!above || !r) return
    let t: ReturnType<typeof setTimeout>
    const read = () => (clearTimeout(t), (t = setTimeout(() => setGuess(suggestFor(r.querySelector('.ProseMirror')?.textContent ?? '')), 600)))
    r.addEventListener('input', read)
    return () => (r.removeEventListener('input', read), clearTimeout(t))
  }, [above])
  const offered = !word && guess && guess.word !== dropped ? guess : undefined
  const sure = offered && offered.confidence >= SURE
  const shown = word ?? (sure ? offered.word : undefined)
  const strip = shown
    ? {
        view: (
          <span className="flex items-center gap-2">
            <MarkChip word={shown} />
            {/* A sure guess marks by default; the sparkle says it was suggested, and ✕ drops it before anything is sent. */}
            {!word && (
              <WithTooltip label="Suggested from what you wrote" wrapperClassName="flex">
                <IconSparkles size={14} stroke={1.5} className="text-text-muted" />
              </WithTooltip>
            )}
          </span>
        ),
        remove: { label: 'Remove the mark', onRemove: () => (word ? setWord(undefined) : setDropped(shown)) },
      }
    : offered && !sure
      ? {
          // An unsure guess is only offered: one press marks it; ignored, the message goes unmarked.
          view: (
            <Button size="small" variant="muted" leadingIcon={<IconSparkles size={14} stroke={1.5} />} onClick={() => setWord(offered.word)}>
              {offered.word}?
            </Button>
          ),
        }
      : undefined
  return (
    <div ref={box} data-typed-box>
      <ConversationBox about={strip} onSend={async () => (setWord(undefined), setGuess(undefined), setDropped(undefined), { accepted: true })} contextLabel={contextLabel} />
      {picker}
    </div>
  )
}

/**
 * An initiative's header as Peek's page draws it today (useFilePane; Katerina, 29 Nov, point 1): the kit's PageHeader
 * with the initiative's icon and name, its team's chip and its page dot, who follows it, Open work, and the strip of
 * the bell, the Overview and ⋮. Peek's own parts where they draw without the relay (OpenWorkButton, SidePanelButton,
 * TopicMoreMenu, PageListDot); the follow pill and the bell in the kit parts and words PlaceFollow draws them with.
 */
function InitiativeHeader({ title, followers = [MIKY, KATERINA, CLAUDE] }: { title: string; followers?: Who[] }) {
  const [overview, setOverview] = useState(false)
  const [openWork, setOpenWork] = useState(true)
  return (
    <PageHeader
      title={title}
      leading={<KindIcon kind="topic" tone="inherit" />}
      after={
        <>
          <Chip label={TEAM} leadingIcon={<IconUsers size={12} stroke={1.5} aria-hidden />} href="#" />
          <PageListDot lit={false} list={<EmptyState scope="section" message="Nothing new here" />} />
        </>
      }
      members={<MembersPill members={followers.map((p) => ({ name: p.name, ...(p.bot ? { bot: true } : {}) }))} count={followers.length} onClick={() => undefined} />}
      button={<OpenWorkButton inIt={openWork} onToggle={() => setOpenWork((v) => !v)} />}
      actions={
        <Toolbar aria-label="File actions" surface={false}>
          <Menu
            align="right"
            trigger={
              <ToolbarButton tooltip="Notifications: Important" aria-label={`Notifications for ${title}: Important`}>
                <IconBell size={16} stroke={1.5} aria-hidden />
              </ToolbarButton>
            }
          >
            <MenuSection label="Notify me about">
              <MenuItem label="Everything" description="Every message, including on its files" leading={<IconBellRinging size={16} stroke={1.5} aria-hidden />} />
              <MenuItem label="Important" description="New conversations, replies to you, and mentions" leading={<IconBell size={16} stroke={1.5} aria-hidden />} selected />
              <MenuItem label="Not following" description="You are only notified when someone names you." leading={<IconBellOff size={16} stroke={1.5} aria-hidden />} />
            </MenuSection>
          </Menu>
          <SidePanelButton open={overview} onToggle={() => setOverview((v) => !v)} />
          <TopicMoreMenu
            trigger={
              <ToolbarButton tooltip="More actions" aria-label="More actions">
                <IconDotsVertical size={16} stroke={1.5} />
              </ToolbarButton>
            }
            onOpenDetails={() => undefined}
            onCopyLink={() => undefined}
            archiveAction="archive"
            onToggleArchive={() => undefined}
            onRename={() => undefined}
            onMove={() => undefined}
            onDeleteTopic={() => undefined}
            archiveApart
          />
        </Toolbar>
      }
    />
  )
}

/** Peek's real frame with its real Topics column, a topic open on the right. */
export function TopicFrame({ selected = 0, children }: { selected?: number; children: ReactNode }) {
  return <PeekFrame leftPanel={<TopicsColumnView state={{ mine: TOPICS, others: [], archived: [] }} selectedRef={TOPICS[selected].ref} onNewTopic={() => undefined} />} rightPanel={children} />
}

/**
 * The decider's notice where Peek tells her today (Katerina, 29 Nov, point 11): the lit row in the Initiatives column,
 * whose card opens while it is rested on, drawn as Peek's RowNewsCard draws it — "New" over the lines (the kit's
 * MenuSection, 4px in) and each line the kit's ActivityLine — in Jan's words. The real card reads names from the
 * relay's directory, which a story has not, so the concept hands the column this card (FileTreeView's ConceptRowCard).
 */
function DeciderCard({ by, title, place, at, verb }: { by: Who; title: string; place: string; at: number; verb: string }) {
  return (
    <div className="p-1">
      <MenuSection label="New">
        <ActivityLine href="#" person={{ name: by.name, ...(by.bot ? { bot: true } : {}) }} did={verb} time={formatActive(at)} where={place} words={title} />
      </MenuSection>
    </div>
  )
}

/**
 * Peek's real Initiatives column as the person told sees it: `lit` is the row whose dot is blue and whose card holds the
 * line, `open` the initiative open beside it (Katerina, 29 Nov, point 9: the column selects what is open).
 */
export function DeciderTopicsColumn({ title, ago, by = MIKY, verb = 'wrote a decision in your name', lit = 0, open = 1 }: { title: string; ago: number; by?: Who; verb?: string; lit?: number; open?: number }) {
  const litRef = TOPICS[lit].ref
  const card = <DeciderCard by={by} title={title} place={topicTitle(TOPICS[lit])} at={NOW - ago} verb={verb} />
  return (
    <ConceptRowCard.Provider value={(ref) => (ref === litRef ? card : undefined)}>
      <TopicsColumnView state={{ mine: TOPICS, others: [], archived: [] }} unread={{ [litRef]: true }} selectedRef={TOPICS[open].ref} onNewTopic={() => undefined} />
    </ConceptRowCard.Provider>
  )
}
