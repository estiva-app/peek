/**
 * The desk-reopen leg's summary (app-speed.mjs --legs desk-reopen): from every question the reopen asked over the
 * socket and HTTP (the recorder's `wire`), when the Desk's own rows were current, when the relay went quiet, how many
 * questions, and the megabytes both ways.
 *
 * "The Desk's rows are current" is the last answer to a question one of the Desk's own stores asks — Open work, the
 * Screener and the stars (their blobs), the read state behind the dots, the direct-message channels, and the topics'
 * listed news — not the relay going quiet. A store's question is told by its filter, below. Run it again on a saved
 * run with `node scripts/app-speed-reopen.mjs <app-speed.json>`.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const filtersOf = (ask) => {
  try {
    const parsed = JSON.parse(ask.filter ?? '')
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[xs.length >> 1] : null)
const has = (f, kind) => (f.kinds ?? []).includes(kind)

/** The Desk's own questions, each by the store that asks it. */
export const DESK_STORES = {
  // openWork.ts, screener.ts, stars.ts, readState.ts: one 30078 blob each, by its `d`.
  'open work': (f) => has(f, 30078) && (f['#d'] ?? []).some((d) => /:open-work:/.test(d)),
  screener: (f) => has(f, 30078) && (f['#d'] ?? []).some((d) => /:screener:/.test(d)),
  stars: (f) => has(f, 30078) && (f['#d'] ?? []).some((d) => /:stars:/.test(d)),
  // readState.ts: every slot of the person's read state, by #t (asked again every 30 s; only the first ask counts).
  'read state': (f) => has(f, 30078) && (f['#t'] ?? []).includes('read-state'),
  // dms.ts dmChannelFilters: the person's DM channels, by #p or #t dm.
  'direct messages': (f) => has(f, 39000) && (f['#p'] !== undefined || (f['#t'] ?? []).includes('dm')),
}

const storeOf = (ask) => {
  for (const f of filtersOf(ask)) for (const [name, test] of Object.entries(DESK_STORES)) if (test(f)) return name
  return null
}

/** One reopen: the Desk's stores with their last answer, the relay's quiet, the questions and the megabytes. */
export function reopenSummary(report) {
  const wire = report.wire
  if (!wire) return null
  // Each store's first question and its answer: a later ask is a refresh, not the reopen catching up.
  const stores = {}
  for (const ask of wire.asks) {
    const name = storeOf(ask)
    if (!name) continue
    const answer = ask.closed ? null : ask.done
    if (!stores[name]) stores[name] = { asks: 1, asked: ask.at, answered: answer, ...(ask.closed ? { closed: ask.closed } : {}) }
    else {
      stores[name].asks++
      // A first question the relay refused (its quota, THE-15) is answered by the store's next one that is; never
      // answered leaves the store unanswered.
      if (stores[name].answered === null && stores[name].closed && answer != null) stores[name].answered = answer
    }
  }
  const unanswered = Object.keys(stores).filter((n) => stores[n].answered === null)
  const answered = Object.values(stores).map((s) => s.answered).filter((t) => t !== null)
  // The last change of the Desk on screen up to the relay's quiet: rows, their text and their dots.
  const changes = (wire.changes ?? []).filter((t) => wire.quietAt === null || t <= wire.quietAt + 1000)
  const missing = Object.keys(DESK_STORES).filter((n) => !stores[n])
  const http = wire.asks.filter((a) => a.via === 'http')
  const mbHttp = http.reduce((n, a) => n + a.bytes, 0) / 1e6
  const keys = new Set(wire.asks.map((a) => a.filter))
  return {
    deskOnScreen: report.marks?.allTexts ?? null,
    storesAnswered: answered.length && !unanswered.length ? Math.max(...answered) : null,
    unansweredStores: unanswered,
    rowsCurrent: changes.at(-1) ?? null,
    // How many moments the Desk changed after it was first on screen, and in which seconds: a Desk that redraws for 20 s.
    changesAfterPaint: changes.filter((t) => t > (report.marks?.allTexts ?? 0)).length,
    changeSeconds: [...new Set(changes.map((t) => Math.floor(t / 1000)))],
    missingStores: missing,
    quiet: wire.quietAt,
    questions: wire.asks.length,
    socketQuestions: wire.asks.length - http.length,
    httpQuestions: http.length,
    askedTwice: wire.asks.length - keys.size,
    mb: +(wire.socket.mbIn + wire.socket.mbOut + mbHttp).toFixed(1),
    mbSocket: +(wire.socket.mbIn + wire.socket.mbOut).toFixed(1),
    mbHttp: +mbHttp.toFixed(1),
    copy: report.copy ?? null,
    firstOpen: report.firstOpen ?? null,
    // The Desk's own draw from the copy: from Peek starting to read the copy to the live Desk first drawn (under the
    // saved picture, which stays until it settles; the Desk's texts when no picture showed), and the copy's read alone, in ms.
    copyRead: ms(report.copyDraw?.ready, report.copyDraw?.read),
    // With a picture shown, the Desk's texts are the picture's: no `drawn` then means the draw was not seen (the picture
    // left at its stand-in limit first), never a fast draw.
    copyToDesk: ms(report.copyDraw?.picture == null ? report.marks?.allTexts : report.copyDraw?.drawn, report.copyDraw?.read),
    // Events that came over the socket for the reopen's questions, against the copy's events (HTTP answers are
    // counted in bytes only).
    socketEvents: wire.asks.reduce((n, a) => n + (a.events ?? 0), 0),
    // What one catch-up round costs: a question answered with under 2 KB (an unchanged set's answer is that small),
    // its median time from asked to answered. A catch-up of an unchanged set is one such round per question.
    roundMs: median(wire.asks.filter((a) => a.done !== null && a.bytes < 2048).map((a) => a.done - a.at)),
    stores,
  }
}

const ms = (end, start) => (typeof end === 'number' && typeof start === 'number' ? Math.round(end - start) : null)

const s1 = (ms) => (ms == null ? '–' : `${(ms / 1000).toFixed(1)} s`)

/** The reopen runs as a table: one row per run. */
export function reopenTable(runs) {
  const lines = [
    '| Run | Desk on screen | Copy → live Desk (copy read) | Stores answered | Rows last changed | Relay quiet | Questions (socket + HTTP) | Asked twice | MB (socket + HTTP) | Copy at +5 s → +15 s → after |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  runs.forEach((r, i) => {
    const s = reopenSummary(r)
    if (!s) return lines.push(`| ${i + 1} | ${r.failure ?? 'no wire'} | | | | | | | | |`)
    const lost = s.firstOpen && (s.firstOpen.refused || s.firstOpen.failed) ? ` (first open: ${s.firstOpen.refused} refused, ${s.firstOpen.failed} failed)` : ''
    const copy = (s.copy ? s.copy.map((c) => (c.events === undefined ? c.error : `${c.events} ev`)).join(' → ') : '–') + lost
    lines.push(`| ${i + 1} | ${s1(s.deskOnScreen)} | ${s.copyToDesk ?? '–'} ms (${s.copyRead ?? '–'} ms) | ${s.unansweredStores.length ? `never (${s.unansweredStores.join(', ')})` : s1(s.storesAnswered)}${s.missingStores.length ? ` (not asked: ${s.missingStores.join(', ')})` : ''} | ${s1(s.rowsCurrent)} | ${s1(s.quiet)} | ${s.questions} (${s.socketQuestions} + ${s.httpQuestions}) | ${s.askedTwice} | ${s.mb} (${s.mbSocket} + ${s.mbHttp}) | ${copy} |`)
  })
  return lines.join('\n')
}

/** The copy's limits (@estiva-app/platform event-snapshot.ts SNAPSHOT_MAX_EVENTS, SNAPSHOT_MAX_LISTS). */
const COPY_MAX_EVENTS = 20000
const COPY_MAX_LISTS = 500

/**
 * One Ship reopen ("Ship opens instantly", milestone 1), times from the first document of the tab's sign-in as the
 * other legs': when the screen's texts were drawn, when its page area last changed before the relay went quiet, the
 * questions both doors and the megabytes both ways, what it would put in a copy, and what the relay refused in Ship
 * and, with --with-peek, in the Peek tab beside it.
 */
export function shipReopenSummary(report) {
  const wire = report.wire
  if (!wire) return null
  const bounce = report.bounceMs ?? 0
  const at = (t) => (t == null ? null : t + bounce)
  const changes = (wire.changes ?? []).filter((t) => wire.quietAt === null || t <= wire.quietAt + 1000)
  const http = wire.asks.filter((a) => a.via === 'http').length
  const mbSocket = wire.socket.mbIn + wire.socket.mbOut
  return {
    drawn: at(report.marks?.allTexts),
    // The page's texts with the sidebar drawn too, no placeholder left anywhere: what "reopened" means (Miky, 2 Dec).
    whole: at(report.marks?.wholeScreen),
    settled: at(changes.at(-1) ?? report.marks?.allTexts),
    quiet: at(wire.quietAt),
    reads: wire.asks.length,
    socketReads: wire.asks.length - http,
    httpReads: http,
    // HTTP: every relay read's answer (report.mb); the socket: every frame both ways.
    mb: mbSocket + (report.mb ?? 0),
    mbSocket,
    mbHttp: report.mb ?? 0,
    events: report.kept?.length ?? null,
    lists: report.lists?.length ?? null,
    refusedShip: report.refusals?.length ?? 0,
    refusedPeek: report.peekRefusals?.length ?? null,
    // --lived-in: the copy the reopen started from, counted just before it.
    copyEvents: report.copy?.[0]?.events ?? null,
    copyMb: report.copy?.[0]?.mb ?? null,
  }
}

const mid = (xs) => median(xs.filter((x) => typeof x === 'number'))
const mb1 = (x) => (x == null ? '–' : `${x.toFixed(1)} MB`)

/** Ship's reopen legs as a table, medians per screen, then one visit to every screen measured against the copy's limits. */
export function shipReopenTable(result) {
  return reopenLegsTable(result, 'ship')
}

/**
 * Leaf's reopen legs ("Leaf opens instantly", milestone 1): each screen opened, then again in a new tab (`-reopen`)
 * and by a reload (`-reload`), as Ship's, with what Leaf's own timing said it kept.
 */
export function leafReopenTable(result) {
  return reopenLegsTable(result, 'leaf')
}

export function peekReopenTable(result) {
  return reopenLegsTable(result, 'peek')
}

/** One app's reopen and reload legs, `<app>-<screen>-reopen|reload`. */
const isReopenLeg = (app) => (l) => l.startsWith(`${app}-`) && /-(reopen|reload)$/.test(l)

function reopenLegsTable(result, app) {
  const legs = Object.keys(result.rows).filter(isReopenLeg(app))
  const keptSaid = app === 'leaf'
  const withPeek = legs.some((l) => result.rows[l].some((r) => r.peekRefusals))
  const livedIn = legs.some((l) => result.rows[l].some((r) => r.copy))
  const App = { leaf: 'Leaf', peek: 'Peek' }[app] ?? 'Ship'
  const lines = [
    `| Screen | Runs | Drawn | Whole screen | Stopped changing | Reads (socket + HTTP) | MB (socket + HTTP) | Into a copy: events / lists | Refused: ${App}${withPeek ? ' / Peek' : ''} |${livedIn ? ' Reopened from a copy of |' : ''}${keptSaid ? ' Leaf said kept |' : ''}`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- |${livedIn ? ' --- |' : ''}${keptSaid ? ' --- |' : ''}`,
  ]
  for (const leg of legs) {
    const runs = result.rows[leg]
    const ss = runs.map(shipReopenSummary).filter(Boolean)
    const never = ss.filter((s) => s.drawn === null).length
    const refused = `${ss.reduce((n, s) => n + s.refusedShip, 0)}${withPeek ? ` / ${ss.reduce((n, s) => n + (s.refusedPeek ?? 0), 0)}` : ''}`
    // What the app's own page-open timing said about the copy on this open: false, true, or not said (an old bundle).
    const said = keptSaid ? ` ${[...new Set(runs.map((r) => (r.app?.kept === undefined ? 'not said' : String(r.app.kept))))].join(', ')} |` : ''
    const screen = app === 'ship' ? leg.replace(/^ship-|-reopen$/g, '') : leg.replace(/^(leaf|peek)-/, '').replace(/-reopen$/, ', new tab').replace(/-reload$/, ', reload')
    lines.push(`| ${screen} | ${runs.length}${ss.length < runs.length ? ` (${runs.length - ss.length} failed)` : ''} | ${s1(mid(ss.map((s) => s.drawn)))}${never ? `, ${never} never` : ''} | ${s1(mid(ss.map((s) => s.whole)))} | ${s1(mid(ss.map((s) => s.settled)))} | ${mid(ss.map((s) => s.reads)) ?? '–'} (${mid(ss.map((s) => s.socketReads)) ?? '–'} + ${mid(ss.map((s) => s.httpReads)) ?? '–'}) | ${mb1(mid(ss.map((s) => s.mb)))} (${mb1(mid(ss.map((s) => s.mbSocket)))} + ${mb1(mid(ss.map((s) => s.mbHttp)))}) | ${mid(ss.map((s) => s.events)) ?? '–'} / ${mid(ss.map((s) => s.lists)) ?? '–'} | ${refused} |${livedIn ? ` ${mid(ss.map((s) => s.copyEvents))?.toLocaleString('en') ?? '–'} events, ${mb1(mid(ss.map((s) => s.copyMb)))} |` : ''}${said}`)
  }
  // One visit to every screen measured: the same run of each leg, its sets joined, the largest run.
  const runCount = Math.max(0, ...legs.map((l) => result.rows[l].length))
  let visit = null
  for (let i = 0; i < runCount; i++) {
    const kept = new Set(), lists = new Set()
    for (const l of legs) for (const k of result.rows[l][i]?.kept ?? []) kept.add(k)
    for (const l of legs) for (const k of result.rows[l][i]?.lists ?? []) lists.add(k)
    if (!visit || kept.size > visit.events) visit = { events: kept.size, lists: lists.size }
  }
  if (visit) lines.push('', `One visit to these ${legs.length} screens would put ${visit.events.toLocaleString('en')} events and ${visit.lists} lists in a copy, against its limits of ${COPY_MAX_EVENTS.toLocaleString('en')} and ${COPY_MAX_LISTS}${visit.events > COPY_MAX_EVENTS || visit.lists > COPY_MAX_LISTS ? ': OVER' : ''}. (Events counted as the copy keeps them, a replaceable one once; lists as distinct \`#d\` filters asked, an upper bound.)`)
  for (const leg of legs) for (const r of result.rows[leg]) {
    if (r.failure) lines.push(`- ${leg} failed: ${String(r.failure).slice(0, 200)}`)
    for (const f of r.refusals ?? []) lines.push(`- ${leg}: ${App} refused at ${s1(f.at)}: ${(f.body ?? f.path ?? '').slice(0, 100)}`)
    for (const f of r.peekRefusals ?? []) lines.push(`- ${leg}: Peek refused at ${s1(f.wall - r.origin)}: ${(f.body ?? f.path ?? '').slice(0, 100)}`)
  }
  return lines.join('\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  if (Object.keys(result.rows).some(isReopenLeg('ship'))) console.log(shipReopenTable(result))
  if (Object.keys(result.rows).some(isReopenLeg('leaf'))) console.log(leafReopenTable(result))
  if (Object.keys(result.rows).some(isReopenLeg('peek'))) console.log(peekReopenTable(result))
  const runs = result.rows['desk-reopen'] ?? []
  if (runs.length) console.log(reopenTable(runs))
  for (const [i, r] of runs.entries()) {
    const s = reopenSummary(r)
    console.log(`run ${i + 1} stores:`, JSON.stringify(s?.stores), 'Desk changed in seconds:', JSON.stringify(s?.changeSeconds), `socket events ${s?.socketEvents}, small round ${s?.roundMs} ms`)
  }
}
