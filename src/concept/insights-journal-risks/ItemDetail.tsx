/**
 * CONCEPT — Insights, Journal and Risks (prototype issue 009bc509). An item's detail, beside its list or on its own
 * page, drawn from the same parts as the list it was opened from (Miky, 16 Nov: the details felt "out of touch"):
 * an Insight's category and its tool's chart or customer quote; an Update's measures and what it leaves open; a
 * Decision's brief; a Question's phase, options and decider; a Blocker's wait; a severity as its icon. Copied
 * unchanged into Leaf.
 */
import { useState, type ReactNode } from 'react'
import { IconArchive, IconExternalLink, IconHourglass, IconSparkles, IconUsers } from '@tabler/icons-react'
import { Button, Card, Link, LinkPickers, Select, cn } from '@estiva-app/ui'
import { PanelSection, Quiet } from './PanelParts'
import { STATUSES, type Status } from './MarkAs'
import { AcceptReject, ItemTag, JournalExtras, SourceAsMarked, acceptedStatus } from './ItemParts'
import { DecideDialog, InsightVisual, QuestionOptions, SeverityMark, needs, waited } from './ItemKinds'
import { CATEGORIES, SEVERITIES, PEOPLE, type Item } from './fixtures'

/** An Insight sent by another tool on the protocol: its chart or quote is the source, live. */
export const fromTool = (item: Item) => item.source?.app === 'PostHog' || item.source?.app === 'Intercom'

/**
 * Where an item was used (Miky, 19 Nov: "memory shows where it was used"): each answer, summary or loop run that read
 * it into what it did, newest first, so a person sees why the AI said what it said and can fix the memory behind it.
 */
export interface Use { by: string; what: string; where: string; days: number }
export function usesOf(item: Item): Use[] {
  if (item.id.startsWith('peek-')) return []
  if (item.status === 'proposed')
    return item.category === 'Customer' ? [{ by: 'Claude', what: 'Answer to Katerina about the sidebar', where: 'Peek · Design', days: 2 }] : []
  if (fromTool(item)) return [{ by: 'Claude', what: 'Answer to Miky about activation', where: 'Peek · Direct messages', days: 1 }]
  if (item.type === 'journal')
    return [
      { by: 'Claude', what: 'Plan for Teams in Ship', where: 'Ship · Teams stage', days: 3 },
      { by: 'Leaf’s review loop', what: 'Checked Universal Navigation against it', where: 'Leaf · Estiva HQ', days: 6 },
    ]
  if (item.type === 'risk') return [{ by: 'Claude', what: 'Friday summary', where: 'Peek · Friday Meetings', days: 0 }]
  return [
    { by: 'Claude', what: 'Friday summary', where: 'Peek · Friday Meetings', days: 1 },
    { by: 'Ship’s triage loop', what: 'Filed “Sidebar folders collapse” under it', where: 'Ship · Bugs', days: 4 },
  ]
}
const ago = (days: number) => (days === 0 ? 'today' : `${days}d ago`)

/**
 * Proposed items fade (Miky, 19 Nov, as Linear archives what nobody touches): one nobody used or added for this long is
 * archived, out of every list and of what agents read, and anyone can restore it. Accepted items never fade; a person
 * or a dreaming loop marks them Outdated.
 */
export const FADE_DAYS = 30
const daysSince = (day: string) => Math.floor((Date.parse('2026-11-19') - Date.parse(day)) / 86_400_000)
const fadesIn = (item: Item) => FADE_DAYS - Math.min(daysSince(item.day), ...usesOf(item).map((u) => u.days))

/**
 * A highlight's notice — archived, deleted, changed by a loop — in the look of the kit's ArchivedNotice and DeletedNotice
 * (Katerina, 29 Nov, point 9: one look, Jan's words kept): the inset card, 12px on all four sides (the kit's own are
 * 16px at the sides, and an icon's drawing, narrower than its 16px box, then stood further in from the left than from
 * the top — Katerina, 29 Nov), a muted 16px icon, the line in body-2-strong,
 * what follows in its own words, and the way back as a small outlined button. The kit's two say "Unarchive" and have no
 * place for a reason, so the concept draws the same card with Jan's words.
 */
export function HighlightNotice({ icon, title, children, action }: { icon: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <Card fill="inset" className="flex items-start gap-3 p-3">
      <span className="mt-0.5 flex shrink-0 text-text-muted">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body-2-strong text-text-primary">{title}</span>
        {children}
      </span>
      {action && <span className="flex shrink-0">{action}</span>}
    </Card>
  )
}

/**
 * A loop's change to the item (Miky, 19 Nov: a loop may change an Accepted item, and someone is told to review it):
 * who changed it, what and why, with Undo. Whoever added the item gets an Activity line that opens it here.
 */
function LoopChange({ change }: { change: NonNullable<Item['changed']> }) {
  const [undone, setUndone] = useState(false)
  if (undone) return <Quiet>Undone: it is back as it was.</Quiet>
  return (
    <HighlightNotice
      icon={<IconSparkles size={16} stroke={1.5} />}
      title={
        <>
          {change.by} <span className="text-body-2 text-text-secondary">{change.what}</span>
        </>
      }
      action={
        <Button variant="outlined" size="small" onClick={() => setUndone(true)}>
          Undo
        </Button>
      }
    >
      <span className="text-caption text-text-muted">
        {/* The time held to the last word (a no-break space): a line never starts with its dot. */}
        {change.why}
        <span className="whitespace-nowrap">{' '}· {change.ago}</span>
      </span>
    </HighlightNotice>
  )
}

/** Days a Proposed item has left before it fades (Miky, 19 Nov); 0 or less: archived. */
const leftOf = (item: Item, restored: boolean) => (restored ? FADE_DAYS : fadesIn(item))

/** A Proposed item that faded: archived, and the way back (Jan's words), in the notice look. */
function Archived({ left, onRestore }: { left: number; onRestore: () => void }) {
  return (
    <HighlightNotice
      icon={<IconArchive size={16} stroke={1.5} />}
      title={`Archived ${-left} days ago`}
      action={
        <Button variant="outlined" size="small" onClick={onRestore}>
          Restore
        </Button>
      }
    >
      <span className="text-caption text-text-muted">{`Nobody used or added it in ${FADE_DAYS} days, so agents no longer read it.`}</span>
    </HighlightNotice>
  )
}

/** The item's receipts, under its content: every use, each a link to where it happened. */
export function ItemUses({ item }: { item: Item }) {
  const uses = usesOf(item)
  return (
    <PanelSection title="Used" count={uses.length}>
      {uses.length ? (
        <div className="flex flex-col gap-2">
          {uses.map((u) => (
            <span key={u.what} className="flex min-w-0 flex-col gap-0.5 text-body-2">
              <Link href="#" variant="quiet">
                {u.what}
              </Link>
              <Quiet>
                {u.by} · {u.where} · {ago(u.days)}
              </Quiet>
            </span>
          ))}
        </div>
      ) : (
        <Quiet>Not used yet</Quiet>
      )}
    </PanelSection>
  )
}

/** What the detail is, as the list labels it: the word or category with its icon, and a risk's severity icon before it. */
export function ItemIdentity({ item }: { item: Item }) {
  return (
    <span className="flex items-center gap-2">
      {item.type === 'risk' && item.word !== 'Blocker' && <SeverityMark severity={item.severity} />}
      <ItemTag item={item} />
    </span>
  )
}

/** One row of an item's details: its label, quiet, in a fixed column, and the value beside it — a list the reader scans. */
function DetailRow({ label, top = false, children }: { label: string; top?: boolean; children: ReactNode }) {
  return (
    <div className={cn('flex min-h-8 gap-3', top ? 'items-start py-1.5' : 'items-center')}>
      <span className="w-16 shrink-0 text-caption text-text-muted">{label}</span>
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
    </div>
  )
}

/** An item's words under its title: its summary, then its details (Update's measures stand for its summary). */
export function ItemWords({ item }: { item: Item }) {
  const quote = item.visual?.kind === 'quote'
  return (
    <>
      {item.summary && !quote && !(item.word === 'Update' && item.details) && <span className="text-body-2 text-text-secondary">{item.summary}</span>}
      {item.details && <span className="whitespace-pre-line text-body-2 text-text-secondary">{item.details}</span>}
    </>
  )
}

/**
 * An item's head and fields, in the order a reader needs them (Katerina, 29 Nov: a layout, spacing and hierarchy):
 * - what it is: its title, who suggested it and when (a byline), its words, and its pickers — the status with its type's
 *   words, the person a kind turns on, an Insight's category, a Concern's or a Question's severity;
 * - what it asks of you, while it is Proposed: when it fades, and Add or Reject — or whom it waits for;
 * - its details as label and value: its team, what it is about, and why an agent marked it.
 * Archived, a loop's change: the notice, in the one notice look. Jan's words throughout.
 */
export function ItemFields({ item, title, words, me = 'miky' }: { item: Item; title: ReactNode; words?: ReactNode; me?: string }) {
  const [status, setStatus] = useState<Status>(item.status)
  const person = item.word === 'Decision' ? { p: item.decidedBy, label: 'Decided by' } : item.word === 'Question' ? { p: item.decider, label: 'Decides' } : item.word === 'Blocker' ? { p: item.waitingOn, label: 'Waiting on' } : undefined
  const [who, setWho] = useState(person?.p?.key)
  const [category, setCategory] = useState<string>(item.category ?? '')
  const [severity, setSeverity] = useState<string>(item.severity ?? '')
  const people = PEOPLE.map((p) => ({ value: p.key, label: p.name }))
  const waitingOn = status === 'proposed' && item.decidedBy && item.decidedBy.key !== me ? item.decidedBy.name : undefined
  const [restored, setRestored] = useState(false)
  const left = leftOf(item, restored)
  const archived = status === 'proposed' && left <= 0
  return (
    <div className="flex flex-col gap-6">
      {/* What it is. */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          {title}
          <span className="min-w-0 truncate">
            <Quiet>
              Suggested by {item.markedBy.name}, {item.at}
              {item.acceptedBy && status !== 'proposed' ? ` · added by ${item.acceptedBy.name}` : ''}
            </Quiet>
          </span>
        </div>
        {words}
        <div className="flex flex-wrap items-center gap-2">
          <LinkPickers
            status={{ value: status, options: STATUSES[item.type], onChange: (v) => setStatus(v as Status) }}
            {...(person ? { owner: { value: who, options: people, onChange: setWho }, ownerLabel: person.label } : {})}
          />
          {/* The kit's small Select on the wash, at its own width: the status beside it is drawn the same (LinkPickers). */}
          {item.type === 'insight' && <Select size="small" fill="wash" className="w-auto" ariaLabel="Category" placeholder="Category" value={category} onChange={setCategory} options={CATEGORIES.map((c) => ({ value: c, label: c }))} />}
          {item.type === 'risk' && item.word !== 'Blocker' && <Select size="small" fill="wash" className="w-auto" ariaLabel="Severity" placeholder="Severity" value={severity} onChange={setSeverity} options={SEVERITIES.map((s) => ({ value: s, label: s }))} />}
        </div>
      </div>
      {/* What it asks of you, while it is Proposed: one notice, its way forward in it. */}
      {status === 'proposed' && !archived && (
        <HighlightNotice icon={<IconHourglass size={16} stroke={1.5} />} title={`Fades in ${left} days unless used or added`}>
          {waitingOn ? (
            <span className="text-caption text-text-muted">Waiting for {waitingOn} to add it</span>
          ) : (
            // Whoever may answer a suggested item answers it here too, not only in the list (review, 17 Nov).
            <span className="mt-2 flex">
              <AcceptReject onAnswer={(yes) => setStatus(yes ? acceptedStatus(item) : 'rejected')} />
            </span>
          )}
        </HighlightNotice>
      )}
      {archived && <Archived left={left} onRestore={() => setRestored(true)} />}
      {item.changed && <LoopChange change={item.changed} />}
      {/* Its details, as label and value, under the kit's section header. */}
      <PanelSection title="Details">
        <div className="flex flex-col">
          <DetailRow label="Team">
            <span className="flex min-w-0 items-center gap-1.5 text-body-2 text-text-primary">
              <IconUsers size={14} stroke={1.5} className="shrink-0 text-text-secondary" aria-hidden />
              <span className="truncate">{item.team}</span>
            </span>
          </DetailRow>
          <DetailRow label="About">
            <span className="min-w-0 truncate text-body-2 text-text-primary">{item.about ? item.about.title : 'the team’s own'}</span>
          </DetailRow>
          {/* Why the AI marked it, in its own words: the black box opened (Miky, 19 Nov). */}
          {item.why && (
            <DetailRow label="Why" top>
              <span className="flex min-w-0 items-start gap-1.5 text-body-2 text-text-secondary">
                <IconSparkles size={14} stroke={1.5} className="mt-0.5 shrink-0 text-text-muted" />
                {item.why}
              </span>
            </DetailRow>
          )}
        </div>
      </PanelSection>
    </div>
  )
}

/**
 * A Question's phase and next step, as its box's footer says it (Miky, 16 Nov), with Decide for its decider. Once
 * decided, the Decision it ended in.
 */
function QuestionPhase({ item, me, onDecide, deciding = false }: { item: Item; me: string; onDecide?: (choice: number, why: string) => void; deciding?: boolean }) {
  const [open, setOpen] = useState(deciding)
  if (item.decidedIn)
    return (
      <Card fill="inset" className="flex flex-col gap-0.5 p-3">
        <span className="text-body-2 text-text-muted">Decided, in the Journal</span>
        <Link href="#" variant="quiet">
          {item.decidedIn}
        </Link>
      </Card>
    )
  return (
    <Card fill="inset" className="flex items-center justify-between gap-3 p-3">
      <span className="text-body-2 font-medium text-text-primary">{needs(item, me)}</span>
      {item.step === 'decide' && item.decider?.key === me && (
        <Button variant="primary" size="small" onClick={() => setOpen(true)}>
          Decide
        </Button>
      )}
      {(item.step ?? 'raised') === 'raised' && (
        <Button variant="outlined" size="small" leadingIcon={<IconSparkles size={14} stroke={1.5} />} onClick={() => undefined}>
          Research options
        </Button>
      )}
      {open && <DecideDialog item={item} onDecide={(c, why) => onDecide?.(c, why)} onClose={() => setOpen(false)} />}
    </Card>
  )
}

/** A Blocker's wait: what stops, and who has to act, for how long. */
function BlockerWait({ item }: { item: Item }) {
  return (
    <Card fill="inset" className="flex flex-col gap-1 p-3">
      {item.blocks && (
        <span className="text-body-2">
          <span className="text-text-muted">Stops: </span>
          {item.blocks}
        </span>
      )}
      {item.waitingOn && <span className="text-body-2 text-text-muted">Waiting {waited(item.day)}</span>}
    </Card>
  )
}

/**
 * The item's own content under its fields, kind by kind, as its list shows it. `words`: draw the summary and details
 * here (the side panel); the item page leaves them to its header and description.
 */
export function ItemContent({ item, me = 'miky', words = true, onDecide, deciding }: { item: Item; me?: string; words?: boolean; onDecide?: (choice: number, why: string) => void; deciding?: boolean }) {
  const tool = fromTool(item)
  const quote = item.visual?.kind === 'quote'
  return (
    <div className="flex flex-col gap-6">
      {item.word === 'Question' && item.status !== 'proposed' && <QuestionPhase item={item} me={me} onDecide={onDecide} deciding={deciding} />}
      {item.word === 'Blocker' && item.status !== 'proposed' && <BlockerWait item={item} />}
      {item.visual && (
        <Card fill="inset" className="flex flex-col p-3">
          <InsightVisual visual={item.visual} />
        </Card>
      )}
      {words && item.summary && !quote && !(item.word === 'Update' && item.details) && <span className="text-body-2 text-text-primary">{item.summary}</span>}
      {words && item.details && <span className="whitespace-pre-line text-body-2 text-text-secondary">{item.details}</span>}
      <JournalExtras item={item} />
      {item.word === 'Question' &&
        (item.options ? (
          <div className="flex flex-col gap-2">
            <span className="text-caption font-medium text-text-primary">Options{item.optionsBy ? ` · researched by ${item.optionsBy.name}` : ''}</span>
            <QuestionOptions options={item.options} full />
          </div>
        ) : (
          <Quiet>No options yet.</Quiet>
        ))}
      {/* A tool's insight: its chart or quote is the source, so a link to it, not a copy as marked. */}
      {tool && item.source ? (
        <Quiet>
          <span className="inline-flex items-center gap-1">
            {item.source.app} · {item.source.place}
            {!quote && ' · Updated 5 min ago'}
            <IconExternalLink size={12} stroke={1.5} />
          </span>
        </Quiet>
      ) : item.decision ? null : (
        <PanelSection title="Source">
          <SourceAsMarked source={item.source} />
        </PanelSection>
      )}
      <ItemUses item={item} />
    </div>
  )
}
