/**
 * CONCEPT — Insights, Journal and Risks (prototype issue 009bc509). The one Mark as… and the one marked line, drawn
 * the same in Peek, Ship and Leaf: this file is copied unchanged into each app's concept folder, standing in for
 * the shared conversation menu and block menu in @estiva-app/ui that the build would add.
 *
 * Decided at kickoff (Miky, 16 Nov): Mark as… is one submenu of five words and marks at once, with the source's
 * team, its issue or project, and a title started from its first line, edited in the notice, which offers Open. A marked block or message
 * has a thin line in its type's colour; "changed since your last visit" a neutral grey one.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { renderToStaticMarkup } from 'react-dom/server'
import { IconAlertTriangle, IconBarrierBlock, IconBulb, IconHelpCircle, IconHighlight, IconNotebook, IconSquareCheck, IconX } from '@tabler/icons-react'
import { Button, Card, EditableText, IconButton, Kbd, Link, MenuItem, MenuSeparator, MenuSub, Tooltip, WithTooltip, cn, useToast, type ChipType, type PickerOption } from '@estiva-app/ui'

/**
 * TRIAL (Miky, 19 Nov, to judge on this prototype; no record yet): a fourth type, To-do (a light task anyone marks, made
 * formal later as an issue in Ship or a task in whichever app owns that work), and Highlight, a mark not sorted yet:
 * it stays a Highlight until a person, a suggestion or a loop gives it one of the seven words. Nobody has to: sorting
 * is not a chore (Miky, 19 Nov).
 */
export type ItemType = 'insight' | 'journal' | 'risk' | 'todo' | 'highlight'
/** The seven words a person picks, each making one type (Blocker added for Risks, Miky, 16 Nov; To-do, 19 Nov), and Highlight, unsorted. */
export type MarkWord = 'Insight' | 'Decision' | 'Update' | 'Concern' | 'Question' | 'Blocker' | 'To-do' | 'Highlight'
export type SortedWord = Exclude<MarkWord, 'Highlight'>

export const TYPE_OF: Record<MarkWord, ItemType> = { Insight: 'insight', Decision: 'journal', Update: 'journal', Concern: 'risk', Question: 'risk', Blocker: 'risk', 'To-do': 'todo', Highlight: 'highlight' }
/**
 * Mark as…'s order, in the colours' groups (Miky, 18 Nov): what sparks thinking, what to do, what happened, what to
 * handle. Highlight heads the menu, apart from the seven (Miky, 19 Nov: first, as its heading; To-do below Insight and
 * Question, never last).
 */
export const WORDS: SortedWord[] = ['Insight', 'Question', 'To-do', 'Decision', 'Update', 'Concern', 'Blocker']
export const isUnsorted = (word: MarkWord) => word === 'Highlight'
/**
 * What a person types alone on a message's or block's first line to mark it as they write (trial, Miky 19 Nov). Each
 * menu shows it beside its word, so the shortcut is learned by using the menu.
 */
export const SYMBOL: Record<MarkWord, string> = { Highlight: '!', Insight: '*', Question: '?', 'To-do': '[]', Decision: '=', Update: ':', Concern: '~', Blocker: '!!' }
/** The key that opens Mark as at the caret (a placeholder until the shortcut strategy), as this computer writes it. */
export const MARK_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ .' : 'Ctrl .'
/**
 * "Mark as"'s key, the kit's Kbd before the row's chevron, as Resolve shows its own (Katerina, 29 Nov: keep it, in the
 * kit's Kbd). The kit's MenuSub takes no shortcut and this prototype makes no kit release, so the concept puts the
 * Kbd into the row it is drawn in.
 */
function SubRowKey({ keys }: { keys: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const row = ref.current?.closest('button')
    const edge = row?.lastElementChild
    if (!row || !edge) return
    const el = document.createElement('span')
    el.style.display = 'flex'
    row.insertBefore(el, edge)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- concept only: the host exists only once the row has drawn.
    setHost(el)
    return () => el.remove()
  }, [])
  // @estiva-escape(no-rebuilt-behaviour): concept only, not a layer: it puts the kit's Kbd into MenuSub's row, which has no shortcut slot yet
  const placed = host ? createPortal(<Kbd>{keys}</Kbd>, host) : null
  return (
    <span ref={ref} className="hidden">
      {placed}
    </span>
  )
}
/** The symbol at a row's right edge as plain muted text, no key chip (Miky, 19 Nov: subtle, as Linear's menus). */

export const TYPE_META: Record<ItemType, { label: string; plural: string; tab: string; line: string; text: string; icon: (size?: number, stroke?: number) => ReactNode }> = {
  insight: { label: 'Insight', plural: 'Insights', tab: 'Insights', line: 'border-warning-default', text: 'text-warning-default', icon: (s = 16, w = 1.5) => <IconBulb size={s} stroke={w} /> },
  journal: { label: 'Journal entry', plural: 'Journal entries', tab: 'Journal', line: 'border-info-default', text: 'text-info-default', icon: (s = 16, w = 1.5) => <IconNotebook size={s} stroke={w} /> },
  risk: { label: 'Risk', plural: 'Risks', tab: 'Risks & questions', line: 'border-error-default', text: 'text-error-default', icon: (s = 16, w = 1.5) => <IconAlertTriangle size={s} stroke={w} /> },
  todo: { label: 'To-do', plural: 'To-dos', tab: 'To-dos', line: 'border-success-default', text: 'text-success-default', icon: (s = 16, w = 1.5) => <IconSquareCheck size={s} stroke={w} /> },
  highlight: { label: 'Highlight', plural: 'Highlights', tab: 'Highlights', line: 'border-border-strong', text: 'text-text-secondary', icon: (s = 16, w = 1.5) => <IconHighlight size={s} stroke={w} /> },
}

/**
 * Three colours for the six words, by what each asks of you (Miky, 18 Nov): amber for what sparks more thinking
 * (Insight, Question), blue for what has happened (Decision, Update), red for a risk to handle now (Concern, Blocker).
 * A Question is a Risk & question in its list but amber, not its type's red: red reads as a problem.
 */
const TYPE_COLOUR: Record<ItemType, string> = { insight: 'var(--warning-default)', journal: 'var(--info-default)', risk: 'var(--error-default)', todo: 'var(--success-default)', highlight: 'var(--text-secondary)' }
export const QUESTION_COLOUR = TYPE_COLOUR.insight
export const wordColour = (word: MarkWord): string => (word === 'Question' ? QUESTION_COLOUR : TYPE_COLOUR[TYPE_OF[word]])
/**
 * The style that paints a word in its colour. @estiva-escape: a computed palette (the lint's own allowed case): the
 * colour is picked per word, not per type, so no one token class fits; the build gives the kit a class per word.
 */
export const wordTone = (word: MarkWord, prop: 'color' | 'borderColor' | 'backgroundColor' = 'color') => ({ [prop]: wordColour(word) })

/** Each word's type, in the kit Chip's types (Katerina, 29 Nov: Jan's colours). */
export const CHIP_TYPE: Record<MarkWord, ChipType> = { Highlight: 'neutral', Insight: 'warning', Question: 'warning', 'To-do': 'success', Decision: 'info', Update: 'info', Concern: 'error', Blocker: 'error' }

/**
 * The small chip's tint per type (Katerina, 29 Nov: custom for now — much smaller than the kit's Chip, no mono, Jan's
 * icons and colours kept): the kit Chip's own muted tints and type colours, without its outline and glow.
 */
const SMALL_CHIP_CLASSES: Record<ChipType, string> = {
  neutral: 'bg-bg-inset text-text-secondary',
  brand: 'bg-accent-muted text-accent-text',
  info: 'bg-info-muted text-info-default',
  warning: 'bg-warning-muted text-warning-default',
  success: 'bg-success-muted text-success-default',
  error: 'bg-error-muted text-error-default',
}

/** The word as a small chip: 16px tall, the chip size (11px) in the body font, a 10px icon. */
function SmallChip({ word }: { word: MarkWord }) {
  return (
    <span className={cn('inline-flex h-4 shrink-0 items-center gap-1 rounded-full px-1.5 text-chip leading-none', SMALL_CHIP_CLASSES[CHIP_TYPE[word]])}>
      {/* A 2px line at 10px (the house 1.5 drew a 0.6px line here, fainter than one screen pixel): departs from Tabler at 1.5, chips only. */}
      {wordIcon(word, 10, 2)}
      {word}
    </span>
  )
}

/** A highlight's chip, small; a link that opens the item when it has one (Katerina, 29 Nov, point 5). */
export function MarkChip({ word, tooltip, onOpen }: { word: MarkWord; tooltip?: string; onOpen?: () => void }) {
  const chip = onOpen ? (
    <Link
      href="#"
      variant="plain"
      className="flex shrink-0"
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onOpen()
      }}
    >
      <SmallChip word={word} />
    </Link>
  ) : (
    <SmallChip word={word} />
  )
  return tooltip ? (
    <WithTooltip label={tooltip} wrapperClassName="flex shrink-0">
      {chip}
    </WithTooltip>
  ) : (
    chip
  )
}

/** A word's own icon where its type's would blur them (Miky, 16 Nov: Concern, Question and Blocker each need their own). */
export const wordIcon = (word: MarkWord, size = 16, stroke = 1.5): ReactNode =>
  word === 'Question' ? <IconHelpCircle size={size} stroke={stroke} /> : word === 'Blocker' ? <IconBarrierBlock size={size} stroke={stroke} /> : TYPE_META[TYPE_OF[word]].icon(size, stroke)

/** Each type's own statuses on the shared stages (record every-app-relies-on-an-items-stage…): Rejected from Proposed for all three. */
export type Status = 'proposed' | 'accepted' | 'open' | 'outdated' | 'superseded' | 'resolved' | 'rejected' | 'done' | 'dropped'
export const STATUSES: Record<ItemType, PickerOption[]> = {
  insight: [
    { value: 'proposed', label: 'Proposed', colour: 'neutral' },
    { value: 'accepted', label: 'Accepted', colour: 'green' },
    { value: 'outdated', label: 'Outdated', colour: 'muted' },
    { value: 'rejected', label: 'Rejected', colour: 'muted' },
  ],
  journal: [
    { value: 'proposed', label: 'Proposed', colour: 'neutral' },
    { value: 'accepted', label: 'Accepted', colour: 'green' },
    { value: 'superseded', label: 'Superseded', colour: 'muted' },
    { value: 'rejected', label: 'Rejected', colour: 'muted' },
  ],
  risk: [
    { value: 'proposed', label: 'Proposed', colour: 'neutral' },
    { value: 'open', label: 'Open', colour: 'blue' },
    { value: 'resolved', label: 'Resolved', colour: 'green' },
    { value: 'rejected', label: 'Rejected', colour: 'muted' },
  ],
  // A To-do ends Done (by hand, or when the issue or task made from it is done) or Dropped (stage words reuse done and dropped).
  todo: [
    { value: 'proposed', label: 'Proposed', colour: 'neutral' },
    { value: 'open', label: 'Open', colour: 'blue' },
    { value: 'done', label: 'Done', colour: 'green' },
    { value: 'dropped', label: 'Dropped', colour: 'muted' },
    { value: 'rejected', label: 'Rejected', colour: 'muted' },
  ],
  // A Highlight has one live stage; a word, when someone or a loop gives one, brings that type's statuses, from Proposed.
  highlight: [
    { value: 'proposed', label: 'Proposed', colour: 'neutral' },
    { value: 'rejected', label: 'Rejected', colour: 'muted' },
  ],
}
export const statusLabel = (type: ItemType, status: Status) => STATUSES[type].find((o) => o.value === status)?.label ?? status
export const statusOption = (type: ItemType, status: Status) => STATUSES[type].find((o) => o.value === status) ?? STATUSES[type][0]

/** What a marked source points at. A Rejected item leaves its source unmarked: no line. */
export interface Mark {
  type: ItemType
  word: MarkWord
  title: string
  href: string
  status: Status
}
export const drawsLine = (mark?: Mark) => !!mark && mark.status !== 'rejected'

/**
 * The menu rows: on an unmarked source, Mark as ▸ Highlight and the seven words; on a marked one, Open and Delete
 * highlight (Miky, 19 Nov: anyone may delete one; it narrows to its marker and its source's author, who are told).
 * `refused` is a source whose readers differ from any team's (a DM, a private team): no row at all, never a refusal after.
 */
export function MarkAsRows({ mark, onMark, onOpen, refused = false }: { mark?: Mark; onMark?: (word: MarkWord) => void; onOpen?: () => void; refused?: boolean }) {
  if (refused) return null
  // Mark as ▸ Highlight first, then the seven words; on a Highlight, Sort as ▸ the seven words.
  const words = (label: 'Mark as' | 'Sort as') => (
    <MenuSub
      label={label}
      leading={
        <span className="flex">
          <IconHighlight size={16} stroke={1.5} className="text-text-secondary" />
          {label === 'Mark as' && <SubRowKey keys={MARK_KEY} />}
        </span>
      }
    >
      {label === 'Mark as' && <MenuItem label="Highlight" shortcut={SYMBOL.Highlight} leading={<span style={wordTone('Highlight')}>{wordIcon('Highlight')}</span>} onClick={() => onMark?.('Highlight')} />}
      {label === 'Mark as' && <MenuSeparator />}
      {WORDS.map((word) => (
        <MenuItem key={word} label={word} shortcut={SYMBOL[word]} leading={<span style={wordTone(word)}>{wordIcon(word)}</span>} onClick={() => onMark?.(word)} />
      ))}
    </MenuSub>
  )
  if (drawsLine(mark) && mark)
    return (
      <>
        {isUnsorted(mark.word) && words('Sort as')}
        {/* No leading icon (Katerina, 29 Nov). */}
        <MenuItem label={`Open ${mark.word}`} onClick={onOpen} />
      </>
    )
  return words('Mark as')
}

/**
 * A marked message's Delete highlight, in the menu's last rows before Delete (the kit card's `menuAfter`): destructive
 * and without an icon, as Peek's own Delete (Katerina, 29 Nov, point 10). Anyone may delete a highlight, and it leaves
 * no trace where it was (Miky, 19 Nov).
 */
export function MarkAfterRows({ mark, onUnmark, refused = false }: { mark?: Mark; onUnmark?: () => void; refused?: boolean }) {
  if (refused || !drawsLine(mark)) return null
  return <MenuItem label="Delete highlight" destructive onClick={onUnmark} />
}

/**
 * The notice after Mark as…: it says where it went, offers Open, and holds the title, started from the source's
 * words and editable right there, with the hint that the title is the one thing the item keeps (why:
 * https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-item-shows-its-source-as-marked-and-the-relay-refuses-one-its-readers-cannot-read.md).
 * Marking stays at once (kickoff, 16 Nov): the title reads as text and a click edits it, so marking while writing
 * keeps the caret in the page and a closing menu cannot steal the field's focus.
 */
export function MarkedNotice({ word, team, about, title, onTitle, onOpen, onClose }: { word: MarkWord; team: string; about?: string; title?: string; onTitle?: (title: string) => void; onOpen?: () => void; onClose?: () => void }) {
  const where = about ?? team
  if (title === undefined) return <ToastOnce label={isUnsorted(word) ? `Highlighted in ${where}.` : `Marked as ${word} in ${where}.`} type="success" actionLabel="Open" onAction={onOpen} onClose={onClose} />
  // Jan's notice that holds the title: where the kit's toasts stand, bottom-left, 16px in (its ToastProvider's place).
  return (
    <div className="fixed bottom-4 left-4 z-[100] w-[28rem]">
      <Card>
        <div className="flex flex-col gap-2 p-3">
          {/* As the kit's toast says it (Katerina, 29 Nov): its line in body-2, not mono; Open its outlined button. */}
          <div className="flex items-center gap-2">
            <span className="flex shrink-0" style={wordTone(word)}>
              {wordIcon(word, 14)}
            </span>
            <span className="min-w-0 flex-1 truncate text-body-2 text-text-primary">{isUnsorted(word) ? `Highlighted in ${where}` : `Marked as ${word} in ${where}`}</span>
            <span className="flex shrink-0 items-center gap-1">
              <Button variant="outlined" size="small" onClick={() => (onOpen?.(), onClose?.())}>
                Open
              </Button>
              <IconButton tooltip="Close" onClick={onClose}>
                <IconX size={16} />
              </IconButton>
            </span>
          </div>
          {/* The title at the box's own size, 14px: EditableText takes the size around it. */}
          <span className="text-body-2">
            <EditableText label="Title" value={title} placeholder="Title" onCommit={(t) => (onTitle?.(t.trim() || title), true)} />
          </span>
          <span className="text-caption text-text-muted">The title is kept in the item. The rest stays with the source.</span>
        </div>
      </Card>
    </div>
  )
}

/** A toast raised once, through the kit's ToastProvider, as Peek raises every toast: bottom-left, its own timing. */
export function ToastOnce({ label, type, actionLabel, onAction, onClose }: { label: string; type: 'success' | 'neutral'; actionLabel?: string; onAction?: () => void; onClose?: () => void }) {
  const { showToast } = useToast()
  useEffect(() => {
    // A moment after the page draws: raised in the same instant, the kit's toast list is not listening yet and drops it.
    const t = setTimeout(() => showToast({ label, type, ...(actionLabel ? { actionLabel, onAction } : {}), durationMs: 0, onClose }), 50)
    return () => clearTimeout(t)
    // Raised once, when it is drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}

/** The thin line beside a marked block or message, in its type's colour; hover names it. */
export function MarkedLine({ mark, children }: { mark?: Mark; children: ReactNode }) {
  if (!drawsLine(mark) || !mark) return <>{children}</>
  return (
    <WithTooltip label={`${mark.word} · ${mark.title}`} wrapperClassName="block">
      <div className="border-l-2 pl-3" style={wordTone(mark.word, "borderColor")} data-marked={mark.type}>
        {children}
      </div>
    </WithTooltip>
  )
}

/** The neutral line beside what changed since your last visit — told apart from a mark by colour (grey) and by being dashed. */
export function ChangedLine({ children }: { children: ReactNode }) {
  return (
    <WithTooltip label="Changed since your last visit" wrapperClassName="block">
      <div className="border-l-2 border-dashed border-border-strong pl-3" data-changed>
        {children}
      </div>
    </WithTooltip>
  )
}

/**
 * The CSS for marking blocks inside a document editor, by block id — the editor draws blocks itself, so a story marks
 * them by attribute. A marked block wears its word as a small label in the right margin, level with its first line,
 * like a message's label beside its time (Miky, 16 Nov: a line on the left collided with the block handle); what
 * changed since your last visit says "Changed" in grey in the same place. The label opens the item beside the page.
 */
export function blockLineCss(marks: Record<string, ItemType | MarkWord>, changed: string[] = [], place: 'inside' | 'gutter' = 'inside'): string {
  // `gutter`: in the page's right margin, where a page has one (Leaf); `inside`: the block's own right 96px (Ship's description, whose column meets the side panel).
  // `inside` keeps a 40px column for the label at the block's right, with the edge on its inner side, so the label sits
  // right of the edge as Leaf's does in its margin (Miky, 18 Nov: Ship had it left of the edge).
  const where = place === 'gutter' ? 'position:relative}' : 'position:relative;padding-right:40px}'
  const at = place === 'gutter' ? 'left:calc(100% + 12px)' : 'right:4px'
  // What is marked (Miky, 16 Nov: "not clear what is marked"): a faint edge down the block's right side, beside the
  // label, fading as it goes down, and a wash that fades in from that edge — the block's whole height, never its left
  // side, where the handle is.
  const edge = place === 'gutter' ? 'right:-4px' : 'right:32px'
  // The label is the word's icon alone, the same line icon Ship's lists draw, in its type's colour (Miky, 18 Nov: the word
  // is not needed, people learn the icon quickly; emoji were "too realistic"). The editor draws the blocks, so the icon is
  // the React one rendered to SVG and used as a mask. Hover on the block's label opens the item, which names it.
  // "Changed" stays a grey word.
  const edgeAndWash = (id: string, c: string, wash: boolean) =>
    `[data-block-id="${id}"]{${where}` +
    `[data-block-id="${id}"]{background:linear-gradient(to left, color-mix(in srgb, ${c} ${wash ? 7 : 4}%, transparent), transparent 45%)}` +
    `[data-block-id="${id}"]::before{content:"";position:absolute;top:0;bottom:0;${edge};width:2px;border-radius:1px;pointer-events:none;background:linear-gradient(to bottom, color-mix(in srgb, ${c} ${wash ? 70 : 45}%, transparent), transparent)}`
  const icon = (id: string, svg: string, c: string) => {
    const url = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`
    return edgeAndWash(id, c, true) + `[data-block-id="${id}"]::after{content:"";position:absolute;top:3px;${at};width:16px;height:16px;background:${c};-webkit-mask:${url} center/contain no-repeat;mask:${url} center/contain no-repeat;cursor:pointer}`
  }
  const word = (id: string, text: string, c: string) =>
    edgeAndWash(id, c, false) + `[data-block-id="${id}"]::after{content:"${text}";position:absolute;top:1px;${at};font-size:12px;line-height:20px;font-weight:500;white-space:nowrap;color:${c}}`
  return [
    ...Object.entries(marks).map(([id, m]) => {
      const t = (m in TYPE_META ? m : TYPE_OF[m as MarkWord]) as ItemType
      return m in TYPE_META
        ? icon(id, renderToStaticMarkup(TYPE_META[t].icon(16)), TYPE_COLOUR[t])
        : icon(id, renderToStaticMarkup(wordIcon(m as MarkWord, 16)), wordColour(m as MarkWord))
    }),
    ...changed.filter((id) => !marks[id]).map((id) => word(id, 'Changed', 'var(--text-secondary)')),
  ].join('\n')
}

/**
 * The word above a marked block's icon while the pointer is on it (Miky, 18 Nov: hover says "Insight"), in the kit's
 * tooltip pill. The icon is drawn by CSS, so no WithTooltip can wrap it; the concept watches the pointer instead, and
 * the build gives the editor a real icon to wrap.
 */
export function useMarkHover(marks: Record<string, ItemType | MarkWord>, place: 'inside' | 'gutter' = 'inside'): ReactNode {
  const [at, setAt] = useState<{ word: string; x: number; y: number }>()
  useEffect(() => {
    const move = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-block-id]') as HTMLElement | null
      const m = el?.dataset.blockId ? marks[el.dataset.blockId] : undefined
      if (!el || !m) return setAt(undefined)
      const r = el.getBoundingClientRect()
      // The icon's centre: 20px past the block in the gutter, 12px in from its right edge inside it.
      const x = place === 'gutter' ? r.right + 20 : r.right - 12
      const onIcon = Math.abs(e.clientX - x) <= 12 && e.clientY >= r.top && e.clientY <= r.top + 24
      setAt(onIcon ? { word: m in TYPE_META ? TYPE_META[m as ItemType].label : m, x, y: r.top } : undefined)
    }
    document.addEventListener('mousemove', move)
    return () => document.removeEventListener('mousemove', move)
  }, [marks, place])
  if (!at) return null
  // @estiva-escape(no-rebuilt-behaviour): concept only: the icon is a CSS pseudo-element nothing can wrap; the build draws a real icon inside WithTooltip
  return createPortal(
    <span className="pointer-events-none fixed z-50" style={{ left: at.x, top: at.y - 4, transform: 'translate(-50%, -100%)' }}>
      <Tooltip label={at.word} />
    </span>,
    document.body,
  )
}

/** The marked block whose label was clicked, if any: a click on `::after` lands on the block, in its right 96px or past it. */
export function markedBlockAt(e: { target: EventTarget; clientX: number }, marks: Record<string, unknown>): string | undefined {
  const el = (e.target as HTMLElement).closest?.('[data-block-id]') as HTMLElement | null
  const id = el?.dataset.blockId
  if (!el || !id || !marks[id]) return undefined
  return e.clientX > el.getBoundingClientRect().right - 96 ? id : undefined
}
