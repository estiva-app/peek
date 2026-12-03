/**
 * How fast Peek opens, on production, as QA-1 and QA-2 — the measure every issue in "Peek opens instantly" proves
 * its Done when with. Run it before and after a change, the same way.
 *
 *   node scripts/probe-first-load.mjs [--as qa1,qa2] [--legs open,first,long,new,tabs] [--runs 1] [--json out.json]
 *
 * Each leg is one headless browser (scripts/probe.mjs), with scripts/first-load-recorder.js running in every page
 * from its first byte (`--init`):
 *
 * - `open`: a browser with nothing stored opens Desk; then reload → Desk; Topics, then reload → Topics; then a new
 *   tab → Desk, in the same browser — the reloads and the new tab are what a copy on the device speeds up, the
 *   first open is what it cannot.
 * - `first`: a browser with nothing stored opens Desk, waits 10 s, then opens for the first time an Open work topic,
 *   a Starred DM and Topics, back to Desk between each — what loading ahead from Desk speeds up. The Starred DM and
 *   Topics wait until Desk's loader has reached them (PEE-5's Done when), at most 30 s.
 * - `first-off` (PEE-5): `first` with Desk's loader turned off (`localStorage['peek.ahead']`), the same build's before.
 * - `click1s`, `click1s-off` (PEE-5): Desk, then the Open work topic 1 s after it drew — while the loader is busiest —
 *   with the loader on and off. Run with `--runs 5` and compare the medians. Prints `window.__loadAhead`.
 * - `topics10`, `topics10-off` (PEE-5): Desk, then Topics 10 s after it drew, with the loader on and off.
 * - `long`: Topics, then a 200-message topic never opened in this browser: when its messages show, and how many
 *   times the list jumped while nobody scrolled.
 * - `new`: New topic in the QA Folder, Start → a composer in the new topic, and a message sent at once; the other
 *   identity then looks for it in Topics and for the message in it; then the topic is deleted again.
 * - `new-folder`, `new-inside` (PEE-6): the same from the QA Folder's menu and from a topic's "New topic inside".
 * - `new-refuse` (PEE-6): the relay refuses the new topic while text is typed in it; where Peek lands, its note,
 *   Start's field and the stored draft are printed, and the topic is looked for after a fresh load. `new-refuse-sent`
 *   sends what it typed while the topic is pending, and prints how many messages the tab posted (none, if it works).
 * - `tabs` (PEE-3, not in the default list): Desk; a second tab and a new window → Desk, with every page each
 *   loaded on the way in (an Estiva ID `/authorize` is a sign-in it had to do); Sign out in the first tab, then
 *   what the second shows and holds, before and after a reload. It ends the identity's Estiva ID session.
 *
 * Every leg prints the socket REQs sent in the 5 s after each action (the relay allows 50 per 5 s per connection),
 * the most in any 5 s, and anything the relay refused: a CLOSED, a NOTICE, an OK false or an HTTP 429.
 * `node scripts/first-load-analyze.mjs out.json <identity> <leg> <phase>` prints one phase's requests in order.
 *
 * Times are ms from the action (a click, a reload, the tab opening) to the moment its rows were on screen with no
 * placeholder left. "new tab" and "fresh" include the sign-in bounce through Estiva ID before Peek's own page.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const run = promisify(execFile)
const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
const PROBE = new URL('./probe.mjs', import.meta.url).pathname
const RECORDER = new URL('./first-load-recorder.js', import.meta.url).pathname
const scratch = mkdtempSync(join(tmpdir(), 'first-load-'))

/**
 * What each identity's workspace holds. Desk's rows are its Open work and Starred; the topics are the QA Folder's
 * 200-message "Switch probe" fixtures, whose newest message reads "Message 200 of 200 in <title>.". If `first` finds
 * nothing to click for the Open work topic, put it back: Desk → Screener → Open on its row, as that identity.
 */
const WORKSPACES = {
  qa1: { desk: ['Switch probe A', 'Switch probe B', 'QA-2'], openWork: 'Switch probe A', dm: 'QA-2', long: 'Switch probe B' },
  qa2: { desk: ['Switch probe B', 'QA-1'], openWork: 'Switch probe B', dm: 'QA-1', long: 'Switch probe A' },
}
const TREE = ['Switch probe A', 'Switch probe B']
const newest = (title) => `200 of 200 in ${title}`

// Steps, as probe.mjs arguments.
// PEE-5: until Desk's loader has done the step whose label starts so (or has finished, or is off), at most `ms` — the
// Done when times a Starred DM and Topics "once the loader has reached them", not at a fixed moment.
// A step's record is pushed when it ends ("Starred: QA-2"); Topics also records laps ("Topics: listing"), so it is
// matched by its exact label.
const reached = (prefix, ms = 30000) => ['--until', `(() => { const a = window.__loadAhead; return !a || !!a.outcome || a.steps.some((s) => ${prefix === 'Topics' ? `s.label === 'Topics'` : `s.label.startsWith(${JSON.stringify(prefix + ':')})`}) || performance.now() - a.startedAt > ${ms} })()`]
const settled = (mark = 'allTextsNoPulse', ms = 20000) => ['--until', `(() => { const p = __fl.phases.at(-1); return !!p.marks[${JSON.stringify(mark)}] || performance.now() - p.at > ${ms} })()`]
const leaf = (text) => `[...document.querySelectorAll('main *')].find((e) => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(text)})`
/*
  Unfolds a topic's row so what is under it is drawn: its chevron, not its title. The title is a link that opens the
  topic and leaves its row closed (PEE-55: clicking it read as "not listed" while the sub-topic was there). Topics
  draws an author's sub-topic flat, with no chevron on its parent, so there is nothing to press. The chevron is waited
  for, not only the row: a listing read before the child was added draws the row first and the chevron after.
*/
const chevron = (title) => `[...document.querySelectorAll('main [aria-label^="Show what is under "]')].find((b) => b.getAttribute('aria-label') === ${JSON.stringify(`Show what is under ${title}`)})`
const unfold = (title) => [
  '--until', `!!${chevron(title)} || performance.now() > 15000`,
  '--eval', `(() => { const b = ${chevron(title)}; if (!b) return ${JSON.stringify(`${title}: no chevron`)}; if (b.getAttribute('aria-expanded') !== 'true') b.click(); return 'opening parent' })()`,
  '--wait', '1500',
]
// A press, then the click, as a person's click arrives: Desk's loader gives way on the press (PEE-5).
const act = (label, texts, find, path = null) =>
  ['--eval', `(() => { const el = ${find}; if (!el) throw new Error('nothing to click for ${label}'); __fl.phase(${JSON.stringify(label)}, ${JSON.stringify(texts)}, ${JSON.stringify(path)}); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); el.click(); return 'clicked' })()`]
// The row under one of Desk's headings: QA-2's "QA-1" is in the Screener as well as in Starred.
const under = (heading, text) =>
  `[...document.querySelectorAll('main *')].find((e) => e.children.length === 0 && e.textContent.trim() === ${JSON.stringify(text)} && ${leaf(heading)}?.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)`
const topicsLink = `document.querySelector('a[href="/app/teams"]')`
// A reload is no sign-in bounce: the next document starts the count again (the recorder's `fl.first`).
const reload = (texts) => ['--eval', `(() => { sessionStorage.setItem('fl.texts', ${JSON.stringify(JSON.stringify(texts))}); sessionStorage.removeItem('fl.first'); setTimeout(() => location.reload(), 20); return 'reloading' })()`, '--wait', '1500']
const report = ['--eval', '__fl.report()']
// Opening a path as a new document, like a reload: the next document starts the count again.
const open = (path, texts) => ['--eval', `(() => { sessionStorage.setItem('fl.texts', ${JSON.stringify(JSON.stringify(texts))}); sessionStorage.removeItem('fl.first'); setTimeout(() => location.assign(${JSON.stringify(path)}), 20); return 'opening' })()`, '--wait', '1500']
const liveDesk = ['--until', '(() => !window.__peekPicture || window.__peekPicture.liveAt !== undefined)()']
/**
 * The page has finished loading: nothing in it pulses (PEE-4). Drawn from the copy, the tree's texts are there at
 * once and `allTextsNoPulse` is met before anything starts pulsing — but the page is kept, and the copy written, only
 * once its reads are done.
 */
const loaded = (ms = 20000) => ['--wait', '500', '--until', `(() => !document.querySelector('main [class*=animate-pulse], main [aria-busy=true]') || performance.now() - __fl.phases.at(-1).at > ${ms})()`]
/**
 * The Topics tree's rows and unread dots (PEE-4): `picture` keeps what is drawn now — the saved picture while it
 * shows — and any later moment reads the live tree against it, so a row that moved or a dot that went is printed.
 */
const treeDrawn = (moment) =>
  `(() => {
    const of = (root) => { const m = root?.querySelector('main'); return m ? { text: m.textContent.replace(/\\s+/g, ' ').trim(), dots: m.querySelectorAll('[data-unread]').length } : null }
    const shown = of(document.getElementById('peek-picture')) ?? of(document.getElementById('root'))
    if (${JSON.stringify(moment)} === 'picture') { window.__treeFirst = shown; return JSON.stringify({ tree: 'first drawn', dots: shown?.dots }) }
    const first = window.__treeFirst
    return JSON.stringify({ tree: ${JSON.stringify(moment)}, dots: shown?.dots, sameRows: first?.text === shown?.text, sameDots: first?.dots === shown?.dots })
  })()`

/**
 * What a tab holds after signing out (PEE-3): the session in `localStorage`, the copy on the device in IndexedDB
 * (opened only if it exists, so reading it cannot create it), and whether the sign-in screen is up. `records` counts
 * every row but the store's sign-out counter (`meta` key "\0sign-outs"), which clearing writes on purpose so a copy
 * opened before it, in any tab, writes nothing again — it holds no events and nothing about the person.
 */
const signedOutState = `(async () => {
  const keys = Object.keys(localStorage).filter((k) => k.startsWith('peek'))
  const dbs = (await indexedDB.databases()).map((d) => d.name)
  // Platform 0.19 keeps the copy in 'peek-device-copy.2' (blocks), and a build before it in 'peek-device-copy': each one
  // there is counted, so an old copy whose delete a tab on an older build holds up still shows. null: neither exists.
  const there = ['peek-device-copy.2', 'peek-device-copy'].filter((name) => dbs.includes(name))
  const countIn = (name) => new Promise((done) => {
    const open = indexedDB.open(name)
    open.onerror = () => done('error')
    open.onsuccess = () => {
      const db = open.result
      const names = [...db.objectStoreNames]
      if (!names.length) return db.close(), done({})
      const tx = db.transaction(names)
      const counts = {}
      let left = names.length
      for (const name of names) {
        const all = tx.objectStore(name).getAllKeys()
        all.onsuccess = () => {
          counts[name] = all.result.filter((key) => key !== '\\u0000sign-outs').length
          if (--left === 0) db.close(), done(counts)
        }
      }
    }
  })
  const records = there.length ? Object.fromEntries(await Promise.all(there.map(async (name) => [name, await countIn(name)]))) : null
  return JSON.stringify({ session: localStorage.getItem('peek.estivaId.token') !== null, keys, dbs, records, signInScreen: /Continue with your passkey/.test(document.body.innerText) })
})()`

/** A new topic's file (`@estiva-app/interop`'s KIND_BARE_FILE): the write `new-refuse` has the relay refuse. */
const KIND_BARE_FILE = 30840
/** What `new-refuse` types into the topic while it is pending, to find again in a stored draft. */
const TYPED = 'Typed while the topic was pending'
/** What `new` sends in the topic the moment its composer is there, for QA-2 to find. */
const FIRST = 'First message, sent while the topic was new'
const type = (text) => ['--eval', `(() => { const el = document.querySelector('main [contenteditable=true]'); if (!el) return 'no composer'; el.focus(); document.execCommand('insertText', false, ${JSON.stringify(text)}); return 'typed' })()`]
const fromHeader = ['--click', 'New topic', '--wait', '600']
// A Folder heading's or a row's own ⋮, found from its text: the nearest ancestor that holds one.
const menuOf = (text) => [
  '--eval', `(() => { let el = ${leaf(text)}; while (el && !el.querySelector('button[aria-label^="More options"]')) el = el.parentElement; const b = el?.querySelector('button[aria-label^="More options"]'); if (!b) throw new Error('no menu for ${text}'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b.click(); return 'menu' })()`,
  '--wait', '600',
]
/**
 * Start's dialog, from wherever it opened: the title, the QA Folder when the dialog asks for one, then Start, which
 * opens the phase. probe's --fill times out on this dialog's field; the value is set the way React expects instead.
 */
const start = (title) => [
  '--eval', `(() => { const el = document.querySelector('input[aria-label="Topic title"]'); if (!el) throw new Error('no Start dialog'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(title)}); el.dispatchEvent(new Event('input', { bubbles: true })); return el.value })()`,
  '--wait', '300',
  '--eval', `(async () => { const box = document.querySelector('[role=combobox][aria-label=Folder]'); if (!box) return 'no choice'; box.click(); await new Promise((r) => setTimeout(r, 600)); const o = [...document.querySelectorAll('[role=option]')].find((e) => e.textContent.trim() === 'QA'); if (!o) throw new Error('no QA Folder to start a topic in'); o.click(); await new Promise((r) => setTimeout(r, 600)); const f = box.textContent.replace('▼', '').trim(); if (f !== 'QA') throw new Error('Folder is ' + f); return f })()`,
  '--eval', `(() => { __fl.phase('start', [${JSON.stringify(title)}]); document.querySelector('button[type=submit][form]').click(); return 'started' })()`,
]
// Long enough after the composer for a redraw to show as a second composer or a second path.
const startSettled = ['--until', `(() => { const p = __fl.phases.at(-1); return (p.marks.allTextsNoPulse && p.marks.composer && performance.now() - p.at > 6000) || performance.now() - p.at > 20000 })()`]
// Where the leg ended — the new topic's page — for QA-2's read and the clean-up.
const at = ['--eval', 'JSON.stringify({ at: location.pathname })']

// Desk's loader off from the page's first byte, on every page the leg loads: a URL's query does not survive sign-in (PEE-5).
const AHEAD_OFF = `try { localStorage.setItem('peek.ahead', 'off') } catch {}\n`

/*
  PEE-6: the relay refuses the new topic's file (probe.mjs `--refuse-kind`, a broken signature, so the refusal is
  the relay's own), held 1.5 s so there is time to type in the topic while it is pending — and, with `send`, to send
  it. What it ends on: where the page is, the note, Start's field, which stored draft holds the typed text, and how
  many messages (`events 1111`) this tab posted — beside the refused topic's own `events 30840`, the control that
  the meter saw the writes at all.
*/
const refuseLeg = (title, send) => ({
  url: '/app/teams',
  first: TREE,
  probe: ['--refuse-kind', String(KIND_BARE_FILE), '--refuse-hold', '1500'],
  steps: [
    ...settled('allTextsNoPulse', 30000), '--wait', '3000', ...fromHeader, ...start(title),
    ...settled('composer', 5000),
    ...type(TYPED),
    ...(send ? ['--press', 'Enter'] : []),
    '--until', `(() => /^\\/app\\/folders(\\/[^/]+)?$/.test(location.pathname) && performance.now() - __fl.phases.at(-1).at > 3000 || performance.now() - __fl.phases.at(-1).at > 15000)()`,
    '--wait', '500',
    '--eval', `JSON.stringify({ refused: location.pathname, note: [...document.querySelectorAll('[role=status],[role=alert],[data-sonner-toast],li[data-type]')].map((e) => e.textContent.trim()).filter(Boolean), field: document.querySelector('input[aria-label="Topic title"]')?.value ?? null, draft: Object.keys(localStorage).filter((k) => (localStorage.getItem(k) ?? '').includes(${JSON.stringify(TYPED)})), posted: JSON.stringify(window.__relayReads?.(5)?.byShape ?? 'no meter').match(/events (30840|1111)[^}\\]]*/g) ?? [] })`,
    ...report,
  ],
  phases: [[send ? 'Refused, sent while pending' : 'Refused, Start → composer', 0, 'start', 'composer']],
})

const legs = {
  open: (w) => ({
    url: '/app/desk',
    first: w.desk,
    steps: [
      ...settled('allTextsNoPulse', 30000), '--wait', '3000', ...report,
      ...reload(w.desk), ...settled(), '--wait', '3000', ...report,
      ...act('desk→topics', TREE, topicsLink, '/app/teams'), ...settled(), '--wait', '3000',
      ...reload(TREE), ...settled(), '--wait', '3000', ...report,
      // A new tab has an empty sessionStorage: the recorder's texts are Desk's again, from __flDefault.
      '--tab', '/app/desk', ...settled('allTextsNoPulse', 30000), '--wait', '3000', ...report,
    ],
    phases: [['fresh → Desk', 0, 'load'], ['reload → Desk', 1, 'load'], ['reload → Topics', 2, 'load'], ['new tab → Desk', 3, 'load']],
  }),
  // PEE-3: a second tab and a new window open signed in, with no Estiva ID `/authorize` on the way; signing out in
  // one tab drops the other to the sign-in screen without a reload, and leaves no session and no copy behind.
  // Signing out ends the identity's Estiva ID session, so the next run as it signs in from scratch.
  tabs: (w) => ({
    url: '/app/desk',
    first: w.desk,
    // Tab A; a window opened from A (`noopener`: nothing of A's sessionStorage); back to A; tab B; back to A to
    // sign out; then B. `--switch` goes back to the page the last `--also` or `--window` left.
    steps: [
      ...settled('allTextsNoPulse', 30000), '--wait', '3000', ...report,
      '--window', '/app/desk', ...settled('allTextsNoPulse', 30000), '--wait', '3000', ...report,
      '--switch', '-',
      '--also', '/app/desk', ...settled('allTextsNoPulse', 30000), '--wait', '3000', ...report,
      '--switch', '-', '--click', 'Account menu', '--wait', '600', '--click', 'Sign out', '--wait', '6000',
      '--switch', '-', '--eval', signedOutState,
      '--eval', `(() => { setTimeout(() => location.reload(), 20); return 'reloading' })()`, '--wait', '8000',
      '--eval', signedOutState,
    ],
    phases: [['fresh → Desk', 0, 'load'], ['new window → Desk', 1, 'load'], ['second tab → Desk', 2, 'load']],
  }),
  first: (w) => ({
    url: '/app/desk',
    first: w.desk,
    steps: [
      ...settled('allTextsNoPulse', 30000), '--wait', '10000',
      // What Desk's loader had done by now (PEE-5); null with it off.
      '--eval', 'JSON.stringify({ ahead: window.__loadAhead ?? null, reads: window.__socketReads?.(1) })',
      // Desk's rows open in Desk's own pane since OPT-12, and stay on screen beside it.
      ...act('Open work topic', [newest(w.openWork)], under('Open work', w.openWork)), ...settled(), '--wait', '3000',
      ...reached('Starred'), ...act('Starred DM', [w.dm], under('Starred', w.dm)), ...settled('composer'), '--wait', '3000',
      ...reached('Topics'), ...act('Topics', TREE, topicsLink, '/app/teams'), ...settled(), '--wait', '3000',
      '--eval', 'JSON.stringify({ ahead: window.__loadAhead ?? null })',
      ...report,
    ],
    phases: [['Open work topic, first open', 0, 'Open work topic'], ['Starred DM, first open', 0, 'Starred DM'], ['Topics, first open', 0, 'Topics']],
  }),
  // PEE-5: `first` with Desk's loader off — the same build, for the before.
  'first-off': (w) => ({ ...legs.first(w), init: AHEAD_OFF }),
  // PEE-5: a click 1 s after Desk draws, while the loader is at its busiest, against the same click with it off.
  click1s: (w) => ({
    url: '/app/desk',
    first: w.desk,
    steps: [
      ...settled('allTextsNoPulse', 30000), '--wait', '1000',
      ...act('Open work topic', [newest(w.openWork)], under('Open work', w.openWork)), ...settled(), '--wait', '3000',
      '--eval', 'JSON.stringify({ ahead: window.__loadAhead ?? null, reads: window.__socketReads?.(1) })', ...report,
    ],
    phases: [['Open work topic, 1 s after Desk', 0, 'Open work topic']],
  }),
  'click1s-off': (w) => ({ ...legs.click1s(w), init: AHEAD_OFF }),
  // PEE-5: Topics first, 10 s after Desk drew — in `first` it opens third, ~20 s in.
  topics10: (w) => ({
    url: '/app/desk',
    first: w.desk,
    steps: [
      ...settled('allTextsNoPulse', 30000), '--wait', '10000',
      ...act('Topics', TREE, topicsLink, '/app/teams'), ...settled(), '--wait', '3000',
      '--eval', 'JSON.stringify({ ahead: window.__loadAhead ?? null })', ...report,
    ],
    phases: [['Topics, 10 s after Desk', 0, 'Topics']],
  }),
  'topics10-off': (w) => ({ ...legs.topics10(w), init: AHEAD_OFF }),
  // PEE-5: a Screener row (an unread DM from `w.dm`, sent first with SCREENER_TEXT), once the loader reached it: Open on
  // the row moves it to Open work, and the click on it there is what is timed. Each run needs a fresh DM (opening marks
  // it read) and the row taken out of Open work again after (hover it → "Remove from list"), or it no longer screens.
  screener: (w) => ({
    url: '/app/desk',
    first: w.desk,
    steps: [
      ...settled('allTextsNoPulse', 30000), ...reached('Screener'),
      // The Open on `w.dm`'s own row: the nearest ancestor of its name that holds an Open button.
      '--eval', `(() => { let n = ${under('Screener', w.dm)}; const open = (e) => [...e.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Open'); while (n && !open(n)) n = n.parentElement; if (!n) throw new Error('no Open on ${w.dm}\\'s Screener row'); open(n).click(); return 'moved to Open work' })()`, '--wait', '1500',
      ...act('Screener item', [process.env.SCREENER_TEXT ?? w.dm], under('Open work', w.dm)), ...settled('messages'), '--wait', '3000',
      '--eval', 'JSON.stringify({ ahead: window.__loadAhead ?? null })', ...report,
    ],
    phases: [['Screener item, once loaded', 0, 'Screener item']],
  }),
  // PEE-4: after a visit, a reload at Topics draws the tree at once, with the rows and dots it keeps once the relay
  // answers; after a reload at Desk the Open work topic and the Starred DM draw from the copy — right away, and a
  // minute later, since the copy answers at any time.
  again: (w) => ({
    url: '/app/desk',
    first: { '/app/desk': w.desk, '/app/teams': TREE },
    steps: [
      ...settled('allTextsNoPulse', 30000), '--wait', '3000',
      ...act('Open work topic', [newest(w.openWork)], under('Open work', w.openWork)), ...settled(), '--wait', '3000',
      ...act('Starred DM', [w.dm], under('Starred', w.dm)), ...settled('messages'), '--wait', '3000',
      ...act('Topics', TREE, topicsLink, '/app/teams'), ...settled(), ...loaded(), '--wait', '3000', ...report,
      // The tree's rows and unread dots as first drawn (the saved picture), and once the relay has answered: the same.
      ...reload(TREE), ...settled(), '--eval', treeDrawn('picture'), '--wait', '3000', '--eval', treeDrawn('after the relay'), ...report,
      '--eval', `(() => { document.querySelector('a[href="/app/desk"]').click(); return 'desk' })()`, '--wait', '2000',
      // A click on the saved Desk is dropped (the project's Later list): click once the live Desk has taken over.
      ...reload(w.desk), ...settled(), ...liveDesk,
      ...act('Open work topic', [newest(w.openWork)], under('Open work', w.openWork)), ...settled(), '--wait', '1000',
      ...act('Starred DM', [w.dm], under('Starred', w.dm)), ...settled('messages'), '--wait', '3000', ...report,
      // A minute after opening Peek: the copy still answers a first open (Miky, 13 Oct).
      ...open('/app/desk', w.desk), ...settled(), ...liveDesk, '--wait', '60000',
      ...act('Open work topic', [newest(w.openWork)], under('Open work', w.openWork)), ...settled(), '--wait', '1000',
      ...act('Starred DM', [w.dm], under('Starred', w.dm)), ...settled('messages'), '--wait', '3000', ...report,
      // A new tab at Topics (Miky, 13 Oct: in this ticket); its recorder takes the tree's texts by path.
      '--tab', '/app/teams', ...settled('allTextsNoPulse', 30000), '--wait', '3000', ...report,
    ],
    phases: [
      ['visit: Topics, first open', 0, 'Topics'], ['reload → Topics', 1, 'load'], ['reload → Desk', 2, 'load'],
      ['Open work topic, after reload', 2, 'Open work topic'], ['Starred DM, after reload', 2, 'Starred DM', 'messages'],
      ['Open work topic, a minute on', 3, 'Open work topic'], ['Starred DM, a minute on', 3, 'Starred DM', 'messages'],
      ['new tab → Topics', 4, 'load'],
    ],
  }),
  long: (w) => ({
    url: '/app/teams',
    first: TREE,
    steps: [
      ...settled('allTextsNoPulse', 30000), '--wait', '3000',
      ...act('long topic', [newest(w.long)], leaf(w.long)), ...settled(), '--wait', '5000',
      ...report,
    ],
    /*
      PEE-7: when its messages show — the newest first, with the older ones' placeholder above them, printed apart.
      Not "200 of 200": the topics hold messages sent after it (QA-2's "Switch probe A" has ~430 comments), so the
      newest page need not carry it.
    */
    phases: [['200-message topic, first open', 0, 'long topic', 'messages']],
  }),
  new: (w, title) => ({
    url: '/app/teams',
    first: TREE,
    // PEE-6: a message sent as soon as the composer is there, while the topic may still be publishing.
    steps: [...settled('allTextsNoPulse', 30000), '--wait', '3000', ...fromHeader, ...start(title), ...settled('composer', 5000), ...type(FIRST), '--press', 'Enter', ...startSettled, ...at, ...report],
    phases: [['New topic, Start → composer', 0, 'start', 'composer']],
  }),
  // PEE-6: the same, from the QA Folder's own menu.
  'new-folder': (w, title) => ({
    url: '/app/teams',
    first: TREE,
    steps: [...settled('allTextsNoPulse', 30000), '--wait', '3000', ...menuOf('QA'), '--click', 'Start a topic', '--wait', '600', ...start(title), ...startSettled, ...at, ...report],
    phases: [['Folder menu, Start → composer', 0, 'start', 'composer']],
  }),
  // PEE-6: "New topic inside" a fixture topic; its dialog read the team first before PEE-6.
  'new-inside': (w, title) => ({
    url: '/app/teams',
    first: TREE,
    steps: [...settled('allTextsNoPulse', 30000), '--wait', '3000', ...menuOf(w.long), '--click', 'New topic inside', '--until', `!!document.querySelector('input[aria-label="Topic title"]') || performance.now() > 60000`, ...start(title), ...startSettled, ...at, ...report],
    phases: [['Inside a topic, Start → composer', 0, 'start', 'composer']],
  }),
  /*
    PEE-6: the relay refuses the new topic's file (probe.mjs `--refuse-kind`, a broken signature, so the refusal is
    the relay's own), held 1.5 s so there is time to type in the topic while it is pending. What it ends on: where the
    page is, the note, Start's field, and which stored draft holds the typed text.
  */
  'new-refuse': (w, title) => refuseLeg(title, false),
  // The same, with what was typed sent while the topic is pending: it must not be posted (no `events 1111`).
  'new-refuse-sent': (w, title) => refuseLeg(title, true),
}

const ALL_VIEW = join(scratch, 'all-view.js')
writeFileSync(ALL_VIEW, `try { localStorage.setItem('peek.tree.view', 'all') } catch {}\n`)

const identities = option('as', 'qa1,qa2').split(',')
const chosen = option('legs', 'open,first,long,new').split(',')
const runs = Number(option('runs', '1'))
const results = []
let failed = false
// `--delete "<title>"` [--parent "<title>"]: only remove a topic a run left behind, as the first identity in `--as`.
if (option('delete')) {
  await deleteTopic(identities[0], option('delete'), option('parent', null))
  process.exit(failed ? 1 : 0)
}
for (const as of identities) if (!WORKSPACES[as]) throw new Error(`no workspace described for ${as}: add it to WORKSPACES`)
// Identities take turns, leg by leg: about three runs in a row as one identity trip Estiva ID's /nip44/decrypt
// limit, and a Desk whose lists cannot be decrypted is not a number worth keeping.
for (const name of chosen) {
  for (let i = 0; i < runs; i++) {
    for (const as of identities) {
      const w = WORKSPACES[as]
      const title = name.startsWith('new') ? `First-load probe ${as} ${new Date().toISOString().slice(0, 19)}` : null
      const leg = legs[name](w, title)
      const init = join(scratch, `${as}-${name}.js`)
      writeFileSync(init, `${leg.init ?? ''}window.__flDefault = ${JSON.stringify(leg.first)};\n${readFileSync(RECORDER, 'utf8')}`)
      const probe = await probeRun([PROBE, '--as', as, '--url', leg.url, '--init', init, '--timeout', '45000', ...(leg.probe ?? []), ...leg.steps])
      const docs = probe.steps.filter((s) => s.eval === '__fl.report()' && s.result).map((s) => JSON.parse(s.result))
      const http429 = [...new Set(docs.flatMap((d) => d.res.filter(([, , , status]) => status === 429).map(([, , what]) => what)))]
      // Every page a `--tab` or `--also` loaded on its way in, and what the leg's own reads returned (PEE-3).
      const opened = probe.steps.filter((s) => s.documents).map((s) => ({ how: s.window ? 'new window' : 'new tab', documents: s.documents }))
      const reads = probe.steps.filter((s) => s.eval && s.eval !== '__fl.report()' && String(s.result).startsWith('{')).map((s) => s.result)
      const result = { as, leg: name, run: i + 1, docs, http429, opened, reads, errors: probe.errors }
      results.push(result)
      if (probe.failure || probe.steps.some((s) => s.error)) {
        failed = true
        console.log(`${as} ${name}: failed — ${probe.failure ?? ''} ${JSON.stringify(probe.steps.filter((s) => s.error).map((s) => s.error))}`)
      }
      print(result, leg.phases)
      if (!title || !probe.steps.some((s) => s.result === 'started')) continue
      const page = reads.map((r) => JSON.parse(r)).find((r) => r.at)?.at
      // PEE-6: someone else in the Folder sees the topic, from its own link.
      const refusing = name.startsWith('new-refuse')
      if (page && !refusing) await seenBy(as === 'qa1' ? 'qa2' : 'qa1', page, title, name === 'new' ? FIRST : null, name === 'new-inside' ? w.long : null)
      // Whatever the leg's outcome: a run that failed after Start may still have published the topic. A refused
      // one is looked for too, so a refusal that did not happen is not left behind.
      // `--keep`: leave it, to look at by hand; `--delete` removes it after.
      if (args.includes('--keep')) console.log(`  kept "${title}"`)
      else await deleteTopic(as, title, name === 'new-inside' ? w.long : null, refusing)
    }
  }
}
if (option('json')) writeFileSync(option('json'), JSON.stringify(results))
process.exit(failed ? 1 : 0)

function print({ as, leg, run, docs, http429, opened, reads }, phases) {
  console.log(`\n${as} · ${leg}${runs > 1 ? ` · run ${run}` : ''}`)
  // The first page signs in from nothing; every later tab or window should not have to (PEE-3).
  // On the way in only: a window's first page is not listed (its request comes before its frame).
  for (const { how, documents } of opened) {
    const authorize = documents.filter((url) => url.endsWith('/authorize')).length
    console.log(`  ${how}: /authorize ${authorize}× on the way in · loaded ${documents.map((url) => new URL(url).host + new URL(url).pathname).join(' → ') || 'only its first page'}`)
  }
  for (const read of reads) console.log(`  read: ${read}`)
  for (const [label, index, phaseLabel, markName = 'allTextsNoPulse'] of phases) {
    const doc = docs[index]
    const phase = doc?.phases.find((p) => p.label === phaseLabel)
    if (!phase) {
      console.log(`  ${label.padEnd(32)} not measured`)
      continue
    }
    // A document's own load starts at its navigation; a tab's first document also waited for the sign-in bounce.
    const before = phaseLabel === 'load' ? doc.beforeThisDoc : 0
    const at = phase.marks[markName] ?? phase.marks.allTexts
    const took = at === undefined ? 'never' : `${before + at - phase.at} ms${phase.marks[markName] === undefined ? ' (placeholders left)' : ''}`
    const extra = []
    // A page's own load, counted from its navigation start rather than the recorder's first script: what the
    // 200 ms new-tab target is measured against.
    if (phaseLabel === 'load' && at !== undefined) extra.push(`from navigation start ${at} ms`)
    if (phaseLabel === 'load' && doc.picture) extra.push(`saved ${doc.picture.page === 'topics' ? 'Topics' : 'Desk'} shown ${doc.picture.shownAt} ms, live ${doc.picture.liveAt ?? 'never'} ms`)
    if (before) extra.push(`sign-in bounce ${before} ms`)
    if (phase.marks.composer !== undefined && markName !== 'composer') extra.push(`composer ${phase.marks.composer - phase.at} ms`)
    if (phase.marks.messages !== undefined) extra.push(`first message ${phase.marks.messages - phase.at} ms`)
    if (markName !== 'allTextsNoPulse') extra.push(`no placeholder left ${phase.marks.allTextsNoPulse === undefined ? 'never' : `${phase.marks.allTextsNoPulse - phase.at} ms`}`)
    if (phase.jumps.length) extra.push(`jumps ${JSON.stringify(phase.jumps.map(([t, what]) => [t - phase.at, what]))}`)
    if ((phase.editors ?? []).filter(([, e]) => e === 'composer').length > 1) extra.push(`composer mounted ${phase.editors.filter(([, e]) => e === 'composer').length}×`)
    if ((phase.paths ?? []).length > 1) extra.push(`paths ${phase.paths.length}`)
    const next = doc.phases[doc.phases.indexOf(phase) + 1]?.at ?? Infinity
    const reqs = doc.subs.filter(([t]) => t >= phase.at && t < Math.min(next, phase.at + 5000)).length
    const http = doc.res.filter(([t]) => t >= phase.at && t < Math.min(next, phase.at + 5000)).length
    console.log(`  ${label.padEnd(32)} ${took.padEnd(12)} | REQ ${String(reqs).padStart(2)} in 5 s, http ${http}${extra.length ? ` | ${extra.join(', ')}` : ''}`)
  }
  const refusals = docs.flatMap((d) => d.refusals)
  const most = Math.max(0, ...docs.map((d) => mostIn5s(d.subs.map(([t]) => t))))
  const statuses = docs.flatMap((d) => d.res.filter(([, , , status]) => status === 429))
  console.log(`  socket: most REQs in any 5 s ${most} (relay allows 50) · refused ${refusals.length}${refusals.length ? ` ${JSON.stringify(refusals.slice(0, 3))}` : ''} · HTTP 429 ${statuses.length}${http429.length ? ` on ${http429.join(', ')}` : ''}`)
  if (http429.some((what) => what.includes('/nip44/'))) {
    failed = true
    console.log('  ↑ not a valid measure: Estiva ID refused decrypts, so lists may be missing. Wait ~4 min and run it again.')
  }
}

/** One probe.mjs run's report; a run that printed nothing (the browser never started) is a failure, not a crash. */
async function probeRun(argv) {
  const { stdout, stderr } = await run(process.execPath, argv, { maxBuffer: 64 << 20 }).catch((e) => ({ stdout: e.stdout, stderr: e.stderr }))
  try {
    return JSON.parse(stdout)
  } catch {
    return { failure: `probe.mjs printed no report: ${String(stdout ?? '').slice(0, 200)} ${String(stderr ?? '').slice(-400)}`, steps: [], errors: [] }
  }
}

function mostIn5s(times) {
  let most = 0
  for (let i = 0, j = 0; i < times.length; i++) {
    while (times[i] - times[j] >= 5000) j++
    most = Math.max(most, i - j + 1)
  }
  return most
}

/**
 * PEE-6's "QA-2 sees the topic": listed in the Topics tree (so the Folder's list took it, not only the relay), and,
 * for `new`, the message sent while it was pending is in it.
 */
async function seenBy(as, page, title, message, parent = null) {
  const steps = [
    // "All" lists the Folders; the QA Folder's topics are under it.
    '--until', `!!${leaf('QA')}`, '--eval', `(() => { ${leaf('QA')}.click(); return 'opening QA' })()`,
    // A sub-topic shows once its parent's row is unfolded, as in `deleteTopic`.
    ...(parent ? unfold(parent) : []),
    '--until', `!!${leaf(title)} || performance.now() > 15000`, '--eval', `${leaf(title)} ? 'listed' : 'not listed'`,
    ...(message ? ['--eval', `(() => { location.assign(${JSON.stringify(page)}); return 'opening' })()`, '--wait', '1500', '--until', `document.body.innerText.includes(${JSON.stringify(message)}) || performance.now() > 15000`, '--eval', `document.body.innerText.includes(${JSON.stringify(message)}) ? 'message there' : 'no message'`] : []),
  ]
  // Topics in "All": a fresh browser opens on "Mine", which lists only the topics this identity has joined.
  const probe = await probeRun([PROBE, '--as', as, '--url', '/app/teams', '--init', ALL_VIEW, '--timeout', '45000', ...steps])
  const outcomes = probe.steps.filter((s) => s.eval && !String(s.result).startsWith('opening')).map((s) => s.result ?? s.error)
  console.log(`  ${as} in Topics: ${outcomes.join(', ') || probe.failure}`)
  // A parent with no chevron is printed among them ("…: no chevron"), so the verdicts are found, not indexed.
  if (!outcomes.includes('listed') || (message && !outcomes.includes('message there'))) failed = true
}

/**
 * Deletes the topic a `new` leg created, from its row's menu in Topics, and says whether it is gone. `parent`: the
 * topic it was started inside, whose row is opened first. `absent`: the relay should have refused it, so not finding
 * it within 8 s is the outcome wanted.
 */
async function deleteTopic(as, title, parent = null, absent = false) {
  if (absent) {
    const probe = await probeRun([PROBE, '--as', as, '--url', '/app/teams', '--timeout', '45000', '--until', `!!${leaf(title)} || performance.now() > 8000`, '--eval', `${leaf(title)} ? 'listed' : 'absent'`])
    const outcome = probe.steps.at(-1)?.result ?? probe.failure
    console.log(`  refused "${title}" after a fresh load: ${outcome}`)
    if (outcome === 'absent') return
    failed = true
  }
  const steps = [
    '--until', `!!${leaf(title)}`,
    '--eval', `(() => { let el = ${leaf(title)}; while (el && !el.querySelector('button[aria-label^="More options"]')) el = el.parentElement; const b = el?.querySelector('button[aria-label^="More options"]'); if (!b) throw new Error('no row menu'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b.click(); return 'menu' })()`,
    '--wait', '600', '--click', 'Delete', '--wait', '800',
    '--eval', `(() => { const d = document.querySelector('[role=dialog],[role=alertdialog]'); const b = d && [...d.querySelectorAll('button')].find((x) => /^Delete/.test(x.textContent.trim())); if (!b) throw new Error('no confirm'); b.click(); return 'confirmed' })()`,
    '--wait', '3000',
    '--eval', `${leaf(title)} ? 'still listed' : 'gone'`,
  ]
  // A sub-topic shows once its parent's row is unfolded.
  const probe = await probeRun([PROBE, '--as', as, '--url', '/app/teams', '--timeout', '45000', ...(parent ? unfold(parent) : []), ...steps])
  const outcome = probe.steps.at(-1)?.result ?? probe.failure ?? probe.steps.find((s) => s.error)?.error
  console.log(`  deleted "${title}": ${outcome}${outcome === 'gone' ? '' : ` ${JSON.stringify(probe.steps.filter((s) => s.eval).map((s) => s.result ?? s.error))}`}`)
  if (outcome !== 'gone') failed = true
}
