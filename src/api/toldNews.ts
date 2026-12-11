/**
 * Your signal deleted by someone else, or added by someone else to a project or made into an issue (HIGH-8), as a line
 * on the row of the page it was marked on (HIGH-9; SPEC §6.1, §6.14, §11.8).
 * Pure: the events come in from `useToldMe`, the markers from the read frontier.
 *
 * - **Told** is the delete's own word (`["t","told"]`) and its `p` naming you; this checks the name is right: you
 *   marked the signal, or your agent did (its profile names you as owner), and someone else deleted it. A restore names
 *   nobody: whether it is still deleted is read from the signal's own `deleted` changes, newest first.
 * - **Where**: the page the signal was marked on (its first record's source), on every row that draws that page.
 * - **Seen** once your marker on the signal reaches the delete, as a new signal is new until your marker on it reaches
 *   it (§11.x *A signals start*): resting on the card writes it, at the delete's time.
 *
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-change-that-tells-someone-carries-the-word-told.md
 */
import { fileIdContext } from '@estiva-app/conversation'
import { listEntries } from '@estiva-app/interop'
import { HIGHLIGHT_SOURCE_TYPE, highlightSourceOf, type SignedEvent } from '@estiva-app/protocol'
import { filePath } from '@/lib/objectUrl'
import type { RowNewsItem } from './rowNews'
import { streamContextsOf } from './reactionNews'

type Event = { id: string; pubkey: string; kind: number; created_at: number; tags: string[][] }

/** A delete that tells you, with the signal it deleted as it stands. */
export interface ToldDelete {
  /** The delete's event id. */
  id: string
  /** Who deleted it. */
  by: string
  /** When, unix seconds. */
  at: number
  /** The signal's address, `30852:<marker>:<d>`. */
  signal: string
  title: string
  word?: string
  /** The id of the page it was marked on. */
  page: string
  /** The signal's team (its `h`): a link into a private team carries no title (SPEC §7.7). */
  team?: string
  /** Set when the line is an add, not a delete: the project or issue that listed the signal (HIGH-8, SPEC §6.14). */
  into?: ToldInto
}

/** The file an add listed your signal on: its title as the reader reads it, and whether it is an issue made from it. */
export interface ToldInto {
  list: string
  title: string
  issue: boolean
}

const tagOf = (event: { tags: string[][] }, name: string) => event.tags.find((tag) => tag[0] === name)?.[1]
/** When a change was made: its `ts` in milliseconds, else its `created_at`. */
const whenOf = (event: Event) => Number(tagOf(event, 'ts')) || event.created_at * 1000
const newestFirst = (a: Event, b: Event) => whenOf(b) - whenOf(a) || (a.id < b.id ? 1 : -1)

/**
 * The deletes that tell `me` and still stand: each is the signal's newest `deleted` change, set, made by someone else,
 * on a signal `me` marked (`isMine` says whether its first record's signer is `me` or `me`'s agent) from a page.
 * `told` is the `#p`+`#t` read; `roots` the signals' first records; `changes` every change on those signals.
 */
export function toldDeletes(
  told: readonly Event[],
  roots: readonly Event[],
  changes: readonly Event[],
  me: string,
  isMine: (marker: string) => boolean,
): ToldDelete[] {
  const rootOf = new Map(roots.filter((root) => root.kind === 30852).map((root) => [`30852:${root.pubkey}:${tagOf(root, 'd')}`, root]))
  const onSignal = new Map<string, Event[]>()
  for (const change of [...changes, ...told]) {
    const address = tagOf(change, 'a')
    if (change.kind !== 1851 || !address) continue
    const list = onSignal.get(address) ?? []
    if (!list.some((held) => held.id === change.id)) list.push(change)
    onSignal.set(address, list)
  }
  const out: ToldDelete[] = []
  for (const event of told) {
    const signal = tagOf(event, 'a')
    if (event.kind !== 1851 || !signal || event.pubkey === me) continue
    if (tagOf(event, 'K') !== HIGHLIGHT_SOURCE_TYPE || tagOf(event, 'field') !== 'deleted' || tagOf(event, 'value') !== 'true') continue
    if (!event.tags.some((tag) => tag[0] === 'p' && tag[1] === me)) continue
    const root = rootOf.get(signal)
    if (!root || !isMine(root.pubkey)) continue
    const page = highlightSourceOf(root)?.file
    if (!page) continue
    const fields = (onSignal.get(signal) ?? []).slice().sort(newestFirst)
    const newest = (field: string) => fields.find((change) => tagOf(change, 'field') === field)
    // Restored since, or deleted again by someone newer: this one no longer stands.
    if (newest('deleted')?.id !== event.id) continue
    const set = (field: string) => root.tags.find((tag) => tag[0] === 'set' && tag[1] === field)?.[2]
    const title = newest('title') ? tagOf(newest('title')!, 'value') : set('title')
    const word = newest('word') ? tagOf(newest('word')!, 'value') : set('word')
    const team = tagOf(root, 'h')
    out.push({ id: event.id, by: event.pubkey, at: event.created_at, signal, title: title ?? '', ...(word ? { word } : {}), page, ...(team ? { team } : {}) })
  }
  return out.sort((a, b) => b.at - a.at)
}

/** The signal ids an entry lists, by `field` or by `set`, with the value `true` (SPEC §6.14). */
export function listedSignals(event: { tags: string[][] }): string[] {
  const out: string[] = []
  const field = tagOf(event, 'field')
  if (field?.startsWith('lists:') && tagOf(event, 'value') === 'true') out.push(field.slice('lists:'.length))
  for (const tag of event.tags) if (tag[0] === 'set' && tag[1]?.startsWith('lists:') && tag[2] === 'true') out.push(tag[1].slice('lists:'.length))
  return [...new Set(out.filter(Boolean))]
}

/**
 * The adds that tell `me` and still stand (HIGH-8, SPEC §6.14 "An entry that lists someone else's signal tells
 * them"): an entry listing a signal `me` marked, or `me`'s agent did, on a project or issue, signed by someone else
 * (never `me` or `me`'s agent), filed in that file's own team, the newest entry for that signal on that file, on a
 * signal not deleted since. `roots` hold the signals' first records and the lists' (as the list read gives them);
 * `changes` the signals' changes, every entry naming the signals on those lists, and the lists' newest changes.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-change-that-tells-someone-carries-the-word-told.md
 */
export function toldAdds(
  told: readonly Event[],
  roots: readonly Event[],
  changes: readonly Event[],
  me: string,
  isMine: (pubkey: string) => boolean,
): ToldDelete[] {
  const byAddress = new Map(roots.map((root) => [`${root.kind}:${root.pubkey}:${tagOf(root, 'd') ?? ''}`, root]))
  const onFile = new Map<string, Event[]>()
  for (const change of [...changes, ...told]) {
    const address = tagOf(change, 'a')
    if (change.kind !== 1851 || !address) continue
    const list = onFile.get(address) ?? []
    if (!list.some((held) => held.id === change.id)) list.push(change)
    onFile.set(address, list)
  }
  const teamOf = (root: Event) => tagOf(root, 'h') ?? tagOf(root, 'buzz-channel')
  // A file's own value: its newest change filed in its team (§6.2), else its first record's. A change filed anywhere
  // else, by anyone, never renames or deletes it.
  const valueOf = (root: Event, address: string, field: string) => {
    const team = teamOf(root)
    const change = (onFile.get(address) ?? []).filter((c) => tagOf(c, 'field') === field && tagOf(c, 'h') === team).sort(newestFirst)[0]
    return change ? tagOf(change, 'value') : root.tags.find((tag) => tag[0] === 'set' && tag[1] === field)?.[2]
  }
  const tellsMe = new Set(told.filter((e) => !isMine(e.pubkey) && e.tags.some((tag) => tag[0] === 'p' && tag[1] === me)).map((e) => e.id))
  // The §6.14 fold, as Ship and Leaf read it: per list and signal, the newest entry filed in the list's own team, so an
  // entry filed anywhere else neither lists nor hides one. Taken off since, or added again: only the newest tells.
  const entries = listEntries([...onFile.values()].flat() as unknown as SignedEvent[], (list) => {
    const root = byAddress.get(list)
    return root ? (teamOf(root) ?? null) : null
  })
  const out: ToldDelete[] = []
  for (const entry of entries) {
    if (!entry.listed || !tellsMe.has(entry.event.id)) continue
    const { event, list, file: d } = entry
    const listRoot = byAddress.get(list)
    if (!listRoot || valueOf(listRoot, list, 'deleted') === 'true') continue
    const root = roots.find((r) => r.kind === 30852 && tagOf(r, 'd') === d && isMine(r.pubkey))
    if (!root) continue
    const page = highlightSourceOf(root)?.file
    if (!page) continue
    const signal = `30852:${root.pubkey}:${d}`
    if (valueOf(root, signal, 'deleted') === 'true') continue
    const title = valueOf(root, signal, 'title')
    const word = valueOf(root, signal, 'word')
    const team = tagOf(root, 'h')
    // A project's or issue's first record names it by `name` (or `title`); a later `title` change renames it.
    // An empty title (an issue Ship has not titled yet) falls through to the next name, then to "an issue".
    const listTitle = valueOf(listRoot, list, 'title') || tagOf(listRoot, 'title') || tagOf(listRoot, 'name') || ''
    const into = { list, title: listTitle, issue: list.startsWith('30851:') }
    // One change may list several of your signals: one line each.
    out.push({ id: `${event.id}:${d}`, by: event.pubkey, at: event.created_at, signal, title: title ?? '', ...(word ? { word } : {}), page, ...(team ? { team } : {}), into })
  }
  return out.sort((a, b) => b.at - a.at)
}

/** Where a told line opens: the signal, with its title in the link only outside a private team (SPEC §7.7). */
export function toldPath(item: Pick<RowNewsItem, 'told' | 'words'>): string | null {
  if (!item.told) return null
  return filePath(item.told.signal, item.words, item.told.team ? { team: item.told.team } : {})
}

/** Where seeing a delete is written: the signal's own marker, `file:<d>`. */
export function signalContextOf(signal: string): string[] {
  const context = fileIdContext(signal.split(':')[2])
  return context ? [context] : [signal]
}

/** Whether `me` has seen the delete: their marker on the signal, by either name (§11.6), reaches it. */
function seen(delete_: ToldDelete, merged: Readonly<Record<string, number>>): boolean {
  const at = Math.max(merged[delete_.signal] ?? 0, ...signalContextOf(delete_.signal).map((context) => merged[context] ?? 0))
  return at >= delete_.at
}

/** The unseen deletes on one page's row (`place`: the page's address), as card lines, newest first. `file` names a listed page's lines. */
export function toldNews(deletes: readonly ToldDelete[], place: string | null | undefined, merged: Readonly<Record<string, number>>, file?: string): RowNewsItem[] {
  if (deletes.length === 0) return []
  const contexts = new Set(streamContextsOf(place))
  return deletes
    .filter((delete_) => contexts.has(fileIdContext(delete_.page) ?? '') && !seen(delete_, merged))
    .map((delete_) => ({
      id: delete_.id,
      by: delete_.by,
      at: delete_.at,
      reason: 'told' as const,
      root: delete_.signal,
      words: delete_.title,
      told: {
        signal: delete_.signal,
        ...(delete_.word ? { word: delete_.word } : {}),
        contexts: signalContextOf(delete_.signal),
        ...(delete_.team ? { team: delete_.team } : {}),
        ...(delete_.into ? { into: { title: delete_.into.title, issue: delete_.into.issue } } : {}),
      },
      ...(file ? { file } : {}),
    }))
}
