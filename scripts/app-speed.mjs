/**
 * How long Leaf, Ship and the Estiva agent take to show a page, on production — the measure every issue in "Apps
 * read only what they show" proves its Done when with (APP-1). Run it before and after a change, the same way.
 *
 *   node scripts/app-speed.mjs [--legs weekly,weekly-from-peek,ship-project,ship-issue,agent|ship-projects,ship-issues,ship-topics,ship-topic,peek,teams,topics,desk,desk-cmdk,peek-topic-all,peek-topic-important,page-topic,page-team,page-chat,page-dm,desk-reopen,peek-chat-reopen,peek-page-reopen,ship-*-reopen,leaf-home,leaf-{home,doc,topic,from-peek}-{reopen,reload},ship-move,desk-move,leaf-move] [--runs 5]
 *     [--json /tmp/before.json] [--agent <estiva-agent dir>] [--as miky --session <session.json>] [--reads]
 *     [--squeeze <n>@<ms>]   (desk-reopen, and ship-*-reopen or leaf-*-reopen with --with-peek: spend n of the person's relay quota <ms> before the reopen, THE-15)
 *     [--squeeze-leaf <n>@<ms>]   (leaf-*: spend n on Leaf's own socket as it signs in, again every 2 s for <ms>, LEAFO-7)
 *     [--squeeze-for <ms>]   (with --squeeze: n again every 2 s for that long, so the reopen itself is refused, LEAFO-7)
 *     [--away <minutes>]     (desk-reopen, ship-*-reopen: the app closed that long before the reopen, THE-6, SPD-6)
 *     [--lived-in <pages>]   (ship-*-reopen: the copy grown by opening that many projects and issues first, as weeks of use do)
 *   `--as`/`--session`: the browser legs signed in as someone else than QA-1, with a delegated session (probe.mjs),
 *   to measure at Miky's scale (ALO-17). `--reads`: each run also keeps every relay read (when, ms, bytes, filter),
 *   every other request (Estiva ID's renewal and decrypts), the socket's frames out, the page's resources, and where
 *   each placeholder sits on the page (`placeholderWhere`).
 *   `--ship-query <q>`: every Ship leg opens with `?<q>`, such as `issueFields=on`, a tab's opt-in to a switch (ISS-4).
 *   node scripts/app-speed.mjs --legs ship-topics-reopen,ship-projects-reopen,ship-issues-reopen,ship-project-reopen,ship-issue-reopen,ship-topic-reopen
 *     --as miky --session <session.json> --runs 1 --pause 75 [--with-peek] --json <file>
 *     ("Ship opens instantly": each Ship screen opened, then reopened in a new tab; the reopen's draw, when it stopped
 *     changing, reads and MB both doors, what a copy would hold, and with --with-peek, Peek's Desk open beside it and
 *     which app the relay refused. Its table again: node scripts/app-speed-reopen.mjs <file>.)
 *   node scripts/app-speed.mjs --together [--runs 5]   (APP-9: Leaf, Ship, Peek and the agent cold at the same moment)
 *   node scripts/app-speed.mjs --table /tmp/before.json
 *   node scripts/app-speed.mjs --compare /tmp/before.json /tmp/after.json   (exits 1 when a leg's longest freeze grew)
 *
 * Longest freeze (EVE-10): how long the page could not respond in one stretch, during which no answer can be read, so it
 * looks like a slow relay. A leg whose median is over half a second is opened again with the profiler on, and the
 * functions behind the freeze are printed (app-speed-freeze.mjs); `--no-profile` leaves that open out. Not for a move
 * inside an app or a tab the app opened itself, which the profile does not cover.
 *
 * Keep the JSON, and the .cpuprofile files beside it, out of this repository: it holds lines of Weekly Plans, a private Estiva HQ page, and with
 * `--reads` the filters each read sent (pubkeys, private teams' ids).
 *
 * Each browser leg is one headless browser with nothing stored, signed in as QA-1 (or `--as`) (scripts/probe.mjs), with
 * scripts/app-speed-recorder.js running in every page from its first byte:
 *
 * - `weekly`: Miky's Weekly Plans (Estiva HQ) opened in Leaf at its own link.
 * - `weekly-from-peek`: the same page from Peek — its conversation, then "Open ↗", which opens Leaf in a new tab.
 * - `ship-project`, `ship-issue`: a Ship project ("Ship: Feedback & Bugs", its Overview) and one of its issues.
 * - `ship-issues`, `ship-topics`: Ship's Issues and Topics pages, the whole load each, so a Topics read is weighed
 *   against the Issues open it sits beside (SHIPS-3). `ship-topic`: one topic's page in Ship, opened cold at its
 *   link, the whole load (SHIPS-4). `ship-projects`: Ship's Projects page, the whole load (SHIPS-7). Not in the
 *   default set: name them in `--legs`.
 * - `agent`: the agent's `ship_get_issue` on "Peek opens instantly" and `peek_read_topic` on "Planning and
 *   sequencing", each through a fresh MCP server (the pinned runtime, `~/.estiva-agent-runtime`, what Claude
 *   sessions run; `--agent <dir>` for a worktree with a fix), signed in as the agent's own key.
 * - `peek`: Weekly Plans' conversation in Peek.
 * - `teams`: Peek's Teams column, opened cold at /app/teams (TEA-5): every team's roster, list and chat in one
 *   read, beside the Folders it replaced. Not in the default set.
 * - `topics`: Peek's Topics column, opened cold at /app/topics (TOPI-7): QA-1's topics, and since TOPI-7 the teams
 *   read too, for the row menu's Make it a space and Leave. Not in the default set. `--topics-await <a topic's title>`
 *   measures it as someone else (`--as`), waiting on one of their topics (ACT-9).
 * - `desk`: Peek's Desk, opened cold at /app/desk (ACT-9): the whole load, with the Topics read a topic in Open work
 *   keeps going for its listed files' news. Not in the default set.
 * - `peek-topic-all`, `peek-topic-important`: a QA topic that lists a Leaf page in another team, opened cold in Peek
 *   (TOPI-3): at All it also reads and watches the page's conversation, at Important only its own. Text is its own
 *   message; the whole load counts the files' read. The kit does not set the level: set QA-1's on that topic with its
 *   follow switch first, and the leg fails when the level on screen is not its own. Not in the default set.
 * - `peek-chat-reopen`, `peek-page-reopen`, as Miky only: a conversation and a topic page opened, then reopened from the
 *   copy in a new tab (7b1eb4c8). Not in the default set.
 * - `leaf-home`: Leaf's Home opened cold, its Recent list (EVE-6). Not in the default set.
 * - `ship-move`, `desk-move`, `leaf-move` (EVE-6), as Miky only: Ship's Topics, Peek's Desk or Weekly Plans opened cold
 *   and left to go quiet, then one click to a project, a conversation in the Desk's pane, or Miky's call of 7 Dec,
 *   timed from the click (`MOVES` below). Not in the default set.
 * - Every leg also reports the app's own timing of the open it measured (the body its timer posts to Estiva ID's
 *   /timing: the wait and its steps), kept by the recorder and never sent, so kit runs leave Estiva ID's hourly allowance of timings to real opens.
 * - `--together` starts Weekly Plans in Leaf (QA-1), the Ship project (QA-2), Peek (QA-1) and the agent's
 *   `ship_get_issue` at the same moment, then reads the relay's log on the box for "pool timed out" in that window:
 *   the relay must keep answering when several people load at once (APP-9). "Relay failed" counts answers that are
 *   not a quota refusal: a 404 "no community is configured", a 5xx, a socket that never opened, a subscription
 *   closed with an error.
 *
 * Per browser leg: when every awaited text was on screen ("text") and when the page also had no placeholder
 * outside the sidebar ("ready"), both from the first document of the app's sign-in, so the bounce through Estiva ID
 * is in ("never": not within 150 s in Leaf, 60 s in Ship); then, once no relay read has run for 5 s (at most 180 s
 * from the page's start), the whole load: relay reads, MB they answered,
 * and anything the relay refused. Per agent call: ms to answer, relay reads, MB read, and the bytes handed to Claude.
 *
 * The awaited texts: Weekly Plans' title and its last plain heading, read through the agent before the Leaf legs,
 * because Miky rewrites the page every week; Ship's are below. A leg that prints "never" waited on a text that is no
 * longer on that page: change it here.
 */
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { freezeBehind, freezeGrew, freezeInProfile, freezeLines, longestFreeze, LONG_FREEZE_MS } from './app-speed-freeze.mjs'
import { leafReopenTable, peekReopenTable, reopenTable, shipReopenTable } from './app-speed-reopen.mjs'

const run = promisify(execFile)
const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
const PROBE = new URL('./probe.mjs', import.meta.url).pathname
const RECORDER = new URL('./app-speed-recorder.js', import.meta.url).pathname
const FETCHLOG = new URL('./app-speed-fetchlog.mjs', import.meta.url).href
const AGENT = option('agent', `${homedir()}/.estiva-agent-runtime`)
const ENV_FILE = `${homedir()}/.estiva-agent.env`
/** Who opens the browser legs (not `--together`'s): QA-1, or anyone with a delegated session (`--as miky --session <file>`). */
const AS = option('as', 'qa1')
const SESSION = option('session', undefined)
if (SESSION && AS === 'qa1') throw new Error('--session needs --as <name>: the session file signs in as its owner, not QA-1')
if (!SESSION && AS !== 'qa1') throw new Error(`--as ${AS} needs --session <file>: only QA-1 signs in by itself here`)
if (SESSION && args.includes('--together')) throw new Error('--together opens each leg as its own person: no --as/--session')
/** Legs that read QA-1's own fixtures, measured only as QA-1. */
const QA1_ONLY = ['teams', 'topics', 'peek-topic-all', 'peek-topic-important', 'desk-cmdk']
/** `--reads`: keep every relay read of a run (when, bytes, filter), to tell which part of the app asked for it. */
const READS = args.includes('--reads')
/** The box the relay runs on, for its log (`--together`). */
const BOX = process.env.ESTIVA_BOX ?? 'root@167.233.252.136'
/** The CLI that reads Weekly Plans' text: the checkout the `ship` and `peek` wrappers run, at origin/main. */
const CLI = process.env.ESTIVA_AGENT_DIR ?? `${homedir()}/estiva/estiva-agent-main`

const WEEKLY = {
  address: '30842:f3a38fa646debd4162125e0aed87b6d2393fb1ed9702b6875dcbc0c6529d64d1:52a3269d-afc9-4476-a058-9c71c3d92ee9',
  path: '/document/weekly-plans-52a3269d-afc9-4476-a058-9c71c3d92ee9',
}
/**
 * Miky's call of 7 Dec in Estiva HQ, 402 blocks (`--as miky`): the page highlights are drawn on (589dd295). Awaited on
 * its Transcript heading, which comes after the summary. By its id alone: Leaf writes the title's slug in front of it
 * on open, so a rename does not break the leg.
 */
const MEETING = { id: '02acef7d-997f-47e4-81e8-643073cde197', path: '/document/02acef7d-997f-47e4-81e8-643073cde197', texts: ['Transcript'] }
/** A Ship path with `--ship-query`'s opt-in, so a switch can be measured before the relay turns it on for everyone. */
const SHIP_QUERY = option('ship-query', '')
const ship = (path) => (SHIP_QUERY ? `${path}${path.includes('?') ? '&' : '?'}${SHIP_QUERY}` : path)
const SHIP_PROJECT = ship('/project/cf23dbca-64fb-4802-a804-e0119b0d8584')
const SHIP_ISSUE = ship('/issue/4fbbf7db-3007-4d38-ae7c-817bd9988480')
/** A topic QA-1 reads that lists Ship work, first on QA-1's Topics on 3 Nov (SHIPS-4). */
const SHIP_TOPIC = ship('/topic/de0f339b-f24e-4d3c-8932-459a11fc9f71')
/**
 * A team QA-1 is in, not archived: a row of the old Folders column's Joined view, then a My teams section of Teams,
 * which waits on the roster read. ("TEA-3 probe A" was archived, so neither column ever drew it.)
 */
const TEAMS_AWAIT = 'Topic-list probe (QA-1 only)'
/** A topic QA-1 follows, a row of Peek's Topics column (TOPI-7). */
const TOPICS_AWAIT = 'Switch probe A'
/** "9127e281 All probe topic" (team QA), listing "9127e281 probe page (other team)" in TEA-8 probe team (TOPI-3). */
const QA_TOPIC = {
  address: '30840:b38fd2687b17bbde2e8079577cba601936acfe1b731d2d2ba7cdef29a063db46:433a5e04-a7ed-4cec-9845-c0df36485ae1',
  path: '^/topic/9127e281-all-probe-topic-',
  own: 'TOPI-3 land check 1794250125 topic own message by QA-1',
}
/**
 * Pages with the dot beside their title (ACT-4), opened cold at their own link, Miky's by default (`--as miky`): a
 * topic's page, a team's page, its chat and a DM. `--page-<leg> <path>|<awaited text>` measures another. The whole load
 * is the measure: the awaited text is also a row of the column beside, so "text" is reached early.
 */
const PAGES = {
  'page-topic': ['/topic/planning-and-sequencing-fd4257be-1ace-4710-9284-c620507c3278', 'Planning and sequencing'],
  'page-team': ['/app/teams/05bebd5b-b699-4bd4-af50-f5377df0fd67', 'Estiva HQ'],
  'page-chat': ['/app/teams/05bebd5b-b699-4bd4-af50-f5377df0fd67/chat', 'general'],
  'page-dm': ['/app/people/a8a7d739dda599143ec2e88a1c3b2d69808cd2a50001179c786f51d00dc3c697', 'Katerina Kelepouri'],
}
for (const leg of Object.keys(PAGES)) if (option(leg, undefined)) PAGES[leg] = option(leg).split('|')
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The leg's level must be QA-1's on the topic: a run at the wrong level measures the other leg. */
const atLevel = (word) => [
  '--until', `!!document.querySelector('[aria-label*="change how you follow"]')`,
  '--eval', `(() => { const now = document.querySelector('[aria-label*="change how you follow"]').getAttribute('aria-label'); if (!now.startsWith('You follow it at ${word}')) throw new Error('QA-1 is not at ${word} on the QA topic (' + now.split(':')[0] + '): set it with the topic follow switch'); return now.split(':')[0] })()`,
]
/**
 * [host, path, texts] per page: a project counts its issues once they are loaded, as "3/7" beside its ring (ship#362)
 * and on each project of the Projects page (SHIPS-7).
 */
const SHIP_AWAIT = [
  ['^ship\\.', '^/project/', ['The inbox for bugs and feedback on Ship', { re: '\\d+/\\d+' }]],
  // Projects opens on Active, each row's ring counting "7/11" (SHIPS-7; the kit's ItemList since ship#462).
  ['^ship\\.', '^/projects$', ['Active', { re: '\\d+ ?/ ?\\d+' }]],
  ['^ship\\.', '^/issue/', ["Ship's address for a file opens it only when one author holds its d", 'Who, when']],
  ['^ship\\.', '^/issues$', ['Assigned to me']],
  // Topics' tabs, drawn once its lists are read (ship#445 renamed "Other topics").
  ['^ship\\.', '^/topics$', ['Other initiatives', 'Archived']],
  // A topic's page: its title, and a conversation in its column once that is read (TOPI-8).
  ['^ship\\.', '^/topic/', ['Conversation across apps', 'Other suggestions and requirements for conversations']],
]
const AGENT_CALLS = [
  ['ship_get_issue', { ref: 'Peek opens instantly' }],
  ['peek_read_topic', { topic: 'Planning and sequencing' }],
]

const agentEnv = () => {
  const env = { ...process.env, ESTIVA_AGENT_SOURCE: 'pinned' }
  for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(line)
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
  }
  return env
}

/** Weekly Plans' title and its last heading that draws as plain words (no link, chip or mark). */
async function weeklyTexts(tries = 4) {
  let stdout
  try {
    ;({ stdout } = await run('npx', ['tsx', 'scripts/agent.ts', 'file', 'show', WEEKLY.address], { cwd: CLI, env: agentEnv(), maxBuffer: 1 << 26 }))
  } catch (error) {
    // A run straight after another can find the agent's quota spent; the relay says when to come back.
    const wait = /rate-limited.*retry in (\d+)s/.exec(error.stderr ?? '')?.[1]
    if (!wait || tries <= 1) throw error
    await new Promise((r) => setTimeout(r, (Number(wait) + 1) * 1000))
    return weeklyTexts(tries - 1)
  }
  const file = JSON.parse(stdout)
  const headings = file.text.split('\n').map((l) => /^#{1,3} (.+)$/.exec(l)?.[1]).filter((h) => h && !/[[\]()<>:*_`]/.test(h))
  if (!headings.length) throw new Error('Weekly Plans has no plain heading to wait for')
  return [file.title, headings.at(-1)]
}

const settle = (ms) => ['--until', `'allNoPlaceholder' in __sp.marks || performance.now() > ${ms}`]
const whole = ['--wait', '1000', '--until', '__sp.quiet() > 5000 || performance.now() > 180000']
const report = (label) => ['--eval', `__sp.report(${JSON.stringify(label)}, ${READS})`]

// desk-reopen: the open waits until the socket is quiet too, not only HTTP (Peek reads mostly over its socket).
// 12 s of quiet, not 5: in a browser holding no key (Miky's delegated sign-in) the first question comes about 5 s after
// the copy is drawn, and a shorter wait ended the run before it and read as "asked nothing" (EVE-10).
const wholeAll = ['--wait', '1000', '--until', '__sp.quietAll() > 12000 || performance.now() > 120000']
// What the copy on the device holds, read from IndexedDB: signed events (counted by their `sig`) and bytes, whatever
// the platform's snapshot keeps them in. Kinds are counted by every `"kind":N` in the stored JSON: for comparing two
// counts of one run, not a total that must equal `events`. Platform 0.19 keeps the events as JSON text in blocks
// (`peek-device-copy.2`), counted as that text; a build before it keeps one row per event (`peek-device-copy`).
// Only a database that exists is opened, so counting never creates one. On Ship's origin it is Ship's copy
// (`ship-device-copy.2`), the one that had grown to 15,177 events and 20 MB in Miky's browser (8 Dec).
const COPY_COUNT = `(async () => { const there = (await indexedDB.databases()).map((d) => d.name);
  const name = ['peek-device-copy.2', 'peek-device-copy', 'ship-device-copy.2'].find((n) => there.includes(n)) ?? null;
  if (!name) return '{"events":0,"mb":0}';
  return new Promise((done) => { const open = indexedDB.open(name); open.onerror = () => done('{"error":"no copy"}');
  open.onsuccess = () => { const db = open.result; const names = [...db.objectStoreNames]; if (!names.length) return db.close(), done('{"events":0,"mb":0}');
    const tx = db.transaction(names); let events = 0, bytes = 0, left = names.length; const kinds = {};
    for (const n of names) tx.objectStore(n).getAll().onsuccess = (e) => {
      const text = e.target.result.map((row) => (typeof row.text === 'string' ? row.text : JSON.stringify(row))).join(''); bytes += text.length;
      events += text.split('"sig":"').length - 1; for (const m of text.matchAll(/"kind":(\\d+)/g)) kinds[m[1]] = (kinds[m[1]] ?? 0) + 1;
      if (!--left) db.close(), done(JSON.stringify({ events, mb: bytes / 1e6, kinds })) } } }) })()`

// desk-reopen: what the first open, the one that fills the copy, had refused or failed: an answer that never came is
// missing from the copy, and the reopen then asks it plainly (THE-6, the 2.2 MB run of 26 Nov).
const FIRST_OPEN = `JSON.stringify({ firstOpen: { refused: __sp.refusals.length, failed: __sp.failed.length,
  refusals: __sp.refusals.slice(0, 5), failures: __sp.failed.slice(0, 5),
  catchUps: typeof __catchUps === 'function' ? (({ recent, ...total }) => total)(__catchUps()) : null } })`

// desk-reopen: the Desk's own draw from the copy, in ms since the tab opened: Peek starting to read the copy and having
// it (deviceCopy.ts's marks), the saved picture shown, and the live Desk, drawn from the copy, replacing it.
const COPY_DRAW = `JSON.stringify({ copyDraw: { read: performance.getEntriesByName('peek-copy-read')[0]?.startTime ?? null,
  ready: performance.getEntriesByName('peek-copy-ready')[0]?.startTime ?? null,
  picture: window.__peekPicture?.shownAt ?? null, drawn: window.__peekPicture?.drawnAt ?? null,
  live: window.__peekPicture?.liveAt ?? null } })`

// What the reopen caught up from the copy with NIP-77 and what it asked plainly (THE-6); nothing on a build before it.
const CATCH_UPS = `JSON.stringify({ catchUps: typeof __catchUps === 'function' ? __catchUps() : null })`
// desk-reopen `--squeeze <n>@<ms>` (THE-15): just before the reopen, the first tab's signed-in socket spends n of the
// person's relay quota with throwaway questions, as their other apps do (app-speed-recorder.js), and the reopen opens
// <ms> later. A reopen that meets the quota on demand; the relay's 5 s window says how long its pause is: about
// 5 s less the gap and the reopen's sign-in.
const SQUEEZE = option('squeeze', undefined)
const SQUEEZE_LEAF = (() => {
  const asked = option('squeeze-leaf', undefined)
  if (!asked) return ''
  const [n, forMs = 0] = asked.split('@').map(Number)
  if (!(n > 0) || !(forMs >= 0)) throw new Error('--squeeze-leaf <n>@<ms>, e.g. 50@12000')
  return `window.__spSqueezeLeaf = ${JSON.stringify({ n, forMs })};\n`
})()
const SQUEEZE_NEXT = (() => {
  if (!SQUEEZE) return []
  const [n, gap = '0'] = SQUEEZE.split('@')
  const forMs = Number(option('squeeze-for', '0'))
  if (!(Number(n) > 0) || !(Number(gap) >= 0)) throw new Error('--squeeze <n>@<ms>, e.g. 45@1500')
  return ['--eval', `__spSqueezeNow(${Number(n)}, ${forMs})`, ...(Number(gap) > 0 ? ['--wait', String(Number(gap))] : [])]
})()
// desk-reopen and ship-*-reopen `--away <minutes>` (THE-6, SPD-6): the app is closed that long before the reopen, as
// when someone comes back after an hour. The tab moves to the app's own /version.json, a page on the same origin that
// runs no app, so the sign-in stays and nothing keeps the copy current; the reopen then catches up what changed.
const LEGS_ASKED = (option('legs', '') ?? '').split(',')
const AWAY = args.includes('--away') ? option('away', '') : undefined
const AWAY_NEXT = (() => {
  if (AWAY === undefined) return []
  if (!(Number(AWAY) > 0)) throw new Error('--away <minutes>, e.g. 60')
  if (!LEGS_ASKED.every((leg) => leg === 'desk-reopen' || /^ship-[a-z]+-reopen$/.test(leg))) throw new Error('--away measures desk-reopen and ship-*-reopen only')
  if (SQUEEZE) throw new Error('--away and --squeeze: the squeeze spends the quota from a Peek tab, which --away closes')
  return ['--tab', '/version.json', '--wait', String(Math.round(Number(AWAY) * 60000))]
})()

/**
 * A reopen of a Ship screen ("Ship opens instantly", milestone 1): open it, let it go quiet on both doors, then open
 * it again in a new tab of the same browser with the first one closed, as Miky does. The report is the reopen's
 * alone. `--with-peek`: Peek's Desk is opened in a second tab as the same person once Ship's first open is quiet, and
 * stays open through the reopen; its refusals in that time are read from it afterwards (`peekRefusals`), so a run
 * says which app the relay's quota refused.
 */
const SHIP_SCREENS = {
  'ship-topics': () => ship('/topics'),
  'ship-projects': () => ship('/projects'),
  'ship-issues': () => ship('/issues'),
  'ship-project': () => SHIP_PROJECT,
  'ship-issue': () => SHIP_ISSUE,
  'ship-topic': () => SHIP_TOPIC,
}
/*
  `--peek-reloaded` (SPD-7, with --with-peek): Peek's tab is reopened just before Ship's, so both reopens spend the
  person's allowance in the same seconds — the busy case. `--squeeze <n>@<ms>` with --with-peek spends the quota from
  the Peek tab before Ship's reopen. Ship keeps no count of the questions it asked whole: that it asked none is read
  from the wire, its refusals (NEG-ERR included) and no HTTP read the size of a whole question.
*/
const WITH_PEEK = args.includes('--with-peek')
const PEEK_RELOADED = args.includes('--peek-reloaded')
if (PEEK_RELOADED && !WITH_PEEK) throw new Error('--peek-reloaded needs --with-peek')
// The squeeze is spent from a Peek tab: a Ship reopen has one only with --with-peek, and the Desk-beside-Ship leg none.
if (SQUEEZE && LEGS_ASKED.some((leg) => /^(ship|leaf)-[a-z-]+-reopen$/.test(leg)) && !WITH_PEEK) throw new Error('--squeeze on a ship-*-reopen or leaf-*-reopen leg needs --with-peek')
if (SQUEEZE && LEGS_ASKED.includes('desk-reopen-beside-ship')) throw new Error('--squeeze does not apply to desk-reopen-beside-ship')
const PEEK_DESK = 'https://peek.estiva.app/app/desk'
const PEEK_REFUSALS = `JSON.stringify({ peekRefusals: __sp.refusals.map((r) => ({ ...r, wall: __sp.origin + r.at })) })`
// The Desk opened beside the app measured, before its reopen, and its refusals read after.
const PEEK_BESIDE = WITH_PEEK ? ['--also', PEEK_DESK, ...settle(60000), ...wholeAll, ...(PEEK_RELOADED ? ['--tab', PEEK_DESK] : []), ...SQUEEZE_NEXT, '--switch', '-'] : []
const PEEK_AFTER = WITH_PEEK ? ['--switch', '-', '--eval', PEEK_REFUSALS] : []
// ship-*-reopen `--lived-in <pages>`: the copy a person's browser holds after weeks of use, not the one a single open
// fills. Miky's had grown to 15,177 events and 20 MB by reading issues and projects (8 Dec), where a fresh open fills
// about 8,000, and its reading and folding is what made his new tabs slower than the kit's. Before the reopen, the
// first tab opens up to <pages> of the workspace's projects, then its issues, each until both doors are quiet (at
// most 10 s), in 20-page steps; the copy is counted before the reopen and after it.
const LIVED_IN = args.includes('--lived-in') ? Number(option('lived-in', '')) : 0
if (args.includes('--lived-in') && !(LIVED_IN > 0)) throw new Error('--lived-in <pages>, e.g. 200')
if (LIVED_IN && !LEGS_ASKED.every((leg) => /^ship-[a-z]+-reopen$/.test(leg))) throw new Error('--lived-in measures ship-*-reopen only')
const LIVED_IN_STEP = (from, count) => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const go = async (path) => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate'));
    const start = Date.now(); await sleep(800); while (__sp.quietAll() < 1500 && Date.now() - start < 10000) await sleep(250) };
  const links = (part) => [...new Set([...document.querySelectorAll('a[href*="' + part + '"]')].map((a) => new URL(a.href).pathname))];
  if (!window.__livedIn) { await go(${JSON.stringify(ship('/projects'))}); const projects = links('/project/');
    await go(${JSON.stringify(ship('/issues'))}); window.__livedIn = [...projects, ...links('/issue/')] }
  const pages = window.__livedIn.slice(${from}, ${from + count}); for (const p of pages) await go(p);
  return JSON.stringify({ livedIn: { opened: ${from} + pages.length, of: window.__livedIn.length } }) })()`
const LIVED_IN_NEXT = LIVED_IN
  ? [...Array.from({ length: Math.ceil(LIVED_IN / 20) }, (_, i) => ['--eval', LIVED_IN_STEP(i * 20, Math.min(20, LIVED_IN - i * 20))]).flat(),
      '--wait', '5000', '--eval', COPY_COUNT]
  : []
// The walk opens each page past Ship's read dwell (1.5 s), and as Miky that would mark his projects and issues read
// for good (read state only moves forward): with --lived-in every read-state write (kind 30078) is refused at the
// relay (probe.mjs --refuse-kind), so nothing the run opens turns read.
const shipReopen = (leg, path) => [
  ...(LIVED_IN ? ['--refuse-kind', '30078'] : []),
  '--base', 'https://ship.estiva.app', '--url', path(), ...settle(60000), ...wholeAll, ...LIVED_IN_NEXT, '--wait', '5000',
  ...PEEK_BESIDE,
  ...AWAY_NEXT, '--tab', path(), ...settle(60000), ...wholeAll, ...(LIVED_IN ? ['--eval', COPY_COUNT] : []), ...report(`${leg}-reopen`),
  ...PEEK_AFTER,
]
/*
  `desk-reopen-beside-ship` (SPD-7): the other order. Ship's Topics and Peek's Desk opened as the same person, then
  Ship reopened and Peek's Desk reopened straight after it; the report is the Desk's, against its 3 s and 2 MB.
*/
const deskBesideShip = () => [
  '--base', 'https://ship.estiva.app', '--url', ship('/topics'), ...settle(60000), ...wholeAll, '--wait', '5000',
  '--also', PEEK_DESK, ...settle(60000), ...wholeAll, '--wait', '5000', '--switch', '-',
  '--tab', ship('/topics'), '--switch', '-',
  '--tab', PEEK_DESK, ...settle(60000), ...wholeAll, '--eval', CATCH_UPS, '--eval', COPY_DRAW, ...report('desk-reopen-beside-ship'),
]

/*
  A move inside each app (EVE-6), as Miky moves: the first screen opened cold and left until the relay goes quiet,
  then one click to another screen, timed from the click (the recorder's `__sp.move`). The targets are Miky's: run
  them `--as miky --session <file>`. Read state is refused at the relay (probe --refuse-kind 30078): the kit's opens
  never mark his files read. A target gone from the first screen fails the leg: change it here.
*/
const MOVES = {
  // Ship: Topics, then a project of the Performance initiative, from the sidebar. Its title and tabs are drawn from what
  // Ship already holds (text ~0.1 s): the project's own read shows in Page ready.
  'ship-move': { base: 'https://ship.estiva.app', from: () => ship('/topics'), settle: 60000, area: 'aside, nav', link: 'ef4834fb-e16a-4b23-bffa-907930c063d8', texts: ['Peek stays fast', 'Overview'] },
  // Peek: the Desk, then "Planning and sequencing" in Open work, opened in the Desk's pane; its first message.
  'desk-move': { base: 'https://peek.estiva.app', from: () => '/app/desk', settle: 60000, area: 'main', link: 'fd4257be-1ace-4710-9284-c620507c3278', texts: ['My latest thinking on planning next steps'] },
  // Peek: the Desk, then the rail's Teams or Initiatives 20 s after it drew, whatever the relay is still answering
  // (PEE-109: both lists are loaded by then). Two rows of each that the Desk does not show.
  'desk-to-teams': { base: 'https://peek.estiva.app', from: () => '/app/desk', settle: 60000, rest: 20000, href: '/app/teams', texts: ['Estiva HQ', 'Product Building'] },
  'desk-to-initiatives': { base: 'https://peek.estiva.app', from: () => '/app/desk', settle: 60000, rest: 20000, href: '/app/initiatives', texts: ['Osnova Application Protocol', 'Widgets'] },
  // Leaf: Weekly Plans, then Miky's call of 7 Dec (the `meeting` leg's page), from the sidebar.
  'leaf-move': { base: 'https://leaf.estiva.app', from: () => WEEKLY.path, settle: 150000, area: 'aside, nav', link: MEETING.id, texts: MEETING.texts },
}
const moveLeg = (leg) => {
  const { base, from, settle: ms, rest, href, area, link, texts } = MOVES[leg]
  // Only in the area the move starts from: the same file linked elsewhere (a sidebar row) would time another move.
  const target = href ? `document.querySelector('a[href="${href}"]')` : `document.querySelector('${area.split(', ').map((a) => `${a} a[href*="${link}"]`).join(', ')}')`
  return ['--refuse-kind', '30078', '--base', base, '--url', from(), ...settle(ms),
    ...(rest ? ['--until', `performance.now() > (__sp.marks.allNoPlaceholder ?? ${ms}) + ${rest}`] : wholeAll),
    '--until', `!!${target} || performance.now() > 150000`,
    '--eval', `(() => { const a = ${target}; if (!a) throw new Error('no link to ${href ?? link} on ${from()}: change MOVES in app-speed.mjs'); __sp.move(${JSON.stringify(texts)}); a.click(); return 'moved' })()`,
    '--until', `'allNoPlaceholder' in __sp.marks || performance.now() - __sp.moveAt > ${ms}`,
    '--wait', '1000', '--until', '__sp.quietAll() > 5000 || performance.now() - __sp.moveAt > 120000',
    ...report(leg)]
}

/*
  Leaf's opens as Miky ("Leaf opens instantly", milestone 1): each screen opened cold and left until both doors are
  quiet, then opened again in the same browser, either in a new tab with the first one closed (`-reopen`) or by the
  browser's reload of that tab (`-reload`). The report is the second open's alone: when it was drawn, when it was
  current, its reads and MB, and what it would put in a copy, against the copy's limit (app-speed-reopen.mjs). Until
  Leaf keeps a copy the second open is a whole open again: the baseline the project is measured against. Run them
  --as miky --session <file> --pause 75; read state is refused at the relay, so nothing they open turns read.
  `leaf-from-peek-*` is Weekly Plans opened from its Peek conversation ("Open ↗"), the new tab by the
  same click again in the same Peek tab, the Leaf tab closed first (`--back`), so no second Peek tab reads meanwhile.
*/
const LEAF = 'https://leaf.estiva.app'
// Miky's Performance initiative, in Estiva HQ: two of its rows, a document and a project, drawn once its lists are read.
const LEAF_TOPIC = { path: '/topic/c3ab408a-e9ca-40be-85e9-cae4a86e985d', texts: ['Intelligence planning', 'Ship opens instantly'] }
// Weekly Plans' conversation in Peek, at /document/<d> (its /topic/<address> draws nothing since the Teams rework), and
// the conversation's "Open in Leaf" (a new tab at Leaf's /o/<naddr>): not the first Leaf link on the page, which can be
// a link to one of its blocks inside a message.
const WEEKLY_IN_PEEK = `https://peek.estiva.app/document/${WEEKLY.address.split(':')[2]}`
const OPEN_IN_LEAF = `document.querySelector('main a[aria-label="Open in Leaf"]')`
const PEEK_TO_LEAF = ['--until', `!!${OPEN_IN_LEAF}`, '--follow', `${OPEN_IN_LEAF}.click()`]
const LEAF_SCREENS = {
  'leaf-home': { first: ['--base', LEAF, '--url', '/'], tab: ['--tab', '/'] },
  'leaf-doc': { first: ['--base', LEAF, '--url', MEETING.path], tab: ['--tab', MEETING.path] },
  'leaf-topic': { first: ['--base', LEAF, '--url', LEAF_TOPIC.path], tab: ['--tab', LEAF_TOPIC.path] },
  'leaf-from-peek': { first: ['--base', 'https://peek.estiva.app', '--url', WEEKLY_IN_PEEK, ...PEEK_TO_LEAF], tab: ['--back', '-', ...PEEK_TO_LEAF] },
}
const leafAgain = (screen, way) => {
  const { first, tab } = LEAF_SCREENS[screen]
  return [...first, ...settle(150000), ...wholeAll, '--wait', '5000', ...PEEK_BESIDE,
    ...(way === 'reopen' ? tab : ['--reload', '-']), ...settle(150000), ...wholeAll, ...report(`${screen}-${way}`), ...PEEK_AFTER]
}

/*
  Peek's own pages reopened from the copy, as Miky ("Leaf opens instantly", 7b1eb4c8): Weekly Plans' conversation and
  the Performance initiative's page, each opened cold and left until both doors are quiet, then again in a new tab with
  the first one closed. The Desk has its own leg. Read state is refused at the relay, so nothing they open turns read.
*/
const PEEK_SCREENS = {
  'peek-chat': { path: `/document/${WEEKLY.address.split(':')[2]}`, texts: ['I would love us to work together'] },
  // Peek draws the topic's conversation, not its projects: awaited on two of its messages.
  'peek-page': { path: LEAF_TOPIC.path, texts: ['I see cached Desk', 'Today each app keeps its own copy'] },
}
const peekReopen = (screen) => {
  const { path } = PEEK_SCREENS[screen]
  // Peek saves the copy behind the reads: 5 s more before the reopen, as desk-reopen waits.
  return ['--refuse-kind', '30078', '--base', 'https://peek.estiva.app', '--url', path, ...settle(60000), ...wholeAll, '--wait', '5000',
    '--tab', path, ...settle(60000), ...wholeAll, ...report(`${screen}-reopen`)]
}

const LEGS = {
  ...Object.fromEntries(Object.keys(PEEK_SCREENS).map((screen) => [`${screen}-reopen`, () => peekReopen(screen)])),
  ...Object.fromEntries(Object.keys(MOVES).map((leg) => [leg, () => moveLeg(leg)])),
  ...Object.fromEntries(Object.keys(LEAF_SCREENS).flatMap((screen) => ['reopen', 'reload'].map((way) => [`${screen}-${way}`, () => leafAgain(screen, way)]))),
  // Leaf's Home in a new tab, the Leaf wait Miky named (7.6 s, 8 Dec): its Recent list.
  'leaf-home': () => ['--base', 'https://leaf.estiva.app', '--url', '/', ...settle(150000), ...whole, ...report('leaf-home')],
  weekly: () => ['--base', 'https://leaf.estiva.app', '--url', WEEKLY.path, ...settle(150000), ...whole, ...report('weekly')],
  meeting: () => ['--base', 'https://leaf.estiva.app', '--url', MEETING.path, ...settle(150000), ...whole, ...report('meeting')],
  'weekly-from-peek': () => ['--base', 'https://peek.estiva.app', '--url', WEEKLY_IN_PEEK, ...PEEK_TO_LEAF,
    ...settle(150000), ...whole, ...report('weekly-from-peek')],
  'ship-project': () => ['--base', 'https://ship.estiva.app', '--url', SHIP_PROJECT, ...settle(60000), ...whole, ...report('ship-project')],
  'ship-issue': () => ['--base', 'https://ship.estiva.app', '--url', SHIP_ISSUE, ...settle(60000), ...whole, ...report('ship-issue')],
  'ship-projects': () => ['--base', 'https://ship.estiva.app', '--url', ship('/projects'), ...settle(60000), ...whole, ...report('ship-projects')],
  'ship-issues': () => ['--base', 'https://ship.estiva.app', '--url', ship('/issues'), ...settle(60000), ...whole, ...report('ship-issues')],
  'ship-topics': () => ['--base', 'https://ship.estiva.app', '--url', ship('/topics'), ...settle(60000), ...whole, ...report('ship-topics')],
  'ship-topic': () => ['--base', 'https://ship.estiva.app', '--url', SHIP_TOPIC, ...settle(60000), ...whole, ...report('ship-topic')],
  peek: () => ['--base', 'https://peek.estiva.app', '--url', WEEKLY.path, ...settle(60000), ...whole, ...report('peek')],
  teams: () => ['--base', 'https://peek.estiva.app', '--url', '/app/teams', ...settle(60000), ...whole, ...report('teams')],
  topics: () => ['--base', 'https://peek.estiva.app', '--url', '/app/topics', ...settle(60000), ...whole, ...report('topics')],
  desk: () => ['--base', 'https://peek.estiva.app', '--url', '/app/desk', ...settle(60000), ...whole, ...report('desk')],
  // Desk, then ⌘K: two words, a rest on the first lit row, three ↓ 150 ms apart and a rest on the last. What `desk` does
  // not read is what the box read: its search, and each card it showed beside the box (KIN-3). QA-1's own fixtures.
  'desk-cmdk': () => ['--base', 'https://peek.estiva.app', '--url', '/app/desk', ...settle(60000), ...whole,
    '--press', 'Control+k', '--wait', '1500', '--type', option('cmdk-words', 'live widget'), '--wait', '4000',
    '--press', 'ArrowDown', '--wait', '150', '--press', 'ArrowDown', '--wait', '150', '--press', 'ArrowDown', '--wait', '1500',
    ...whole, ...report('desk-cmdk')],
  // A reopen of the Desk from the copy on the device: an open that fills the copy and goes quiet on both doors, then
  // the Desk again in a new tab of the same browser with the first one closed (probe --tab), as Miky does when he
  // comes back to Peek. The report is the reopen's alone; the copy is counted before and after it.
  // Peek saves the copy behind the reads (deviceCopy.ts queues them): 5 s more before the count and the reopen.
  // The copy is counted twice before the reopen, 5 s and 15 s after the first open went quiet: a copy still growing
  // between them is a save that lags the reads, and a reopen 5 s after quiet starts from less than the person read.
  'desk-reopen': () => ['--base', 'https://peek.estiva.app', '--url', '/app/desk', ...settle(60000), ...wholeAll,
    '--eval', FIRST_OPEN, '--wait', '5000', '--eval', COPY_COUNT, '--wait', '10000', '--eval', COPY_COUNT, ...SQUEEZE_NEXT, ...AWAY_NEXT, '--tab', '/app/desk', ...settle(60000), ...wholeAll, '--eval', COPY_COUNT,
    '--eval', CATCH_UPS, '--eval', COPY_DRAW, ...report('desk-reopen')],
  ...Object.fromEntries(Object.entries(SHIP_SCREENS).map(([leg, path]) => [`${leg}-reopen`, () => shipReopen(leg, path)])),
  'desk-reopen-beside-ship': deskBesideShip,
  'peek-topic-all': () => ['--base', 'https://peek.estiva.app', '--url', `/topic/${QA_TOPIC.address}`, ...settle(60000), ...whole, ...atLevel('All'), ...report('peek-topic-all')],
  'peek-topic-important': () => ['--base', 'https://peek.estiva.app', '--url', `/topic/${QA_TOPIC.address}`, ...settle(60000), ...whole, ...atLevel('Important'), ...report('peek-topic-important')],
  ...Object.fromEntries(Object.keys(PAGES).map((leg) => [leg, () => ['--base', 'https://peek.estiva.app', '--url', PAGES[leg][0], ...settle(60000), ...whole, ...report(leg)]])),
}

/** `--together`: who opens each leg when they all start at the same moment — three people, as on a working day. */
const TOGETHER = { weekly: 'qa1', 'ship-project': 'qa2', peek: 'qa1', agent: 'agent' }

async function browserLeg(leg, awaitFile, as = 'qa1', session = undefined, env = {}) {
  let stdout
  // Why the probe itself died (its exit and last stderr line), when it printed no report.
  let died = ''
  try {
    // A person's own session: nothing the kit opens may turn read for them, and read state only moves forward.
    const signIn = session ? ['--as', as, '--session', session, ...(LEGS[leg]().includes('--refuse-kind') ? [] : ['--refuse-kind', '30078'])] : ['--as', as]
    ;({ stdout } = await run('node', [PROBE, ...signIn, '--init', awaitFile, '--timeout', '200000', ...LEGS[leg]()], { env: { ...process.env, PROBE_CPU_PROFILE: '', ...env }, maxBuffer: 1 << 26, timeout: 600000 + (AWAY ? Number(AWAY) * 60000 : 0) + LIVED_IN * 12000 + (WITH_PEEK || leg === 'desk-reopen-beside-ship' ? 300000 : 0) }))
  } catch (error) {
    stdout = error.stdout
    died = `probe exited ${error.code ?? error.signal}: ${String(error.stderr ?? error.message).trim().split('\n').slice(-3).join(' | ')}`
  }
  let out = {}
  try { out = JSON.parse(stdout) } catch { died ||= `unreadable probe output: ${String(stdout ?? '').slice(-200)}` }
  const step = (out.steps ?? []).find((s) => 'eval' in s && typeof s.result === 'string' && s.result.startsWith('{"label"'))
  const failure = out.failure ?? (out.steps ?? []).filter((s) => s.error).map((s) => s.error).join('; ')
  // desk-reopen: what the copy on the device held before and after the reopen (COPY_COUNT's answers).
  const copy = (out.steps ?? []).filter((s) => typeof s.result === 'string' && /^\{"(events|error)"/.test(s.result)).map((s) => JSON.parse(s.result))
  const caught = (out.steps ?? []).find((s) => typeof s.result === 'string' && s.result.startsWith('{"catchUps"'))
  const catchUps = caught ? JSON.parse(caught.result).catchUps : undefined
  const first = (out.steps ?? []).find((s) => typeof s.result === 'string' && s.result.startsWith('{"firstOpen"'))
  const firstOpen = first ? JSON.parse(first.result).firstOpen : undefined
  const drew = (out.steps ?? []).find((s) => typeof s.result === 'string' && s.result.startsWith('{"copyDraw"'))
  const copyDraw = drew ? JSON.parse(drew.result).copyDraw : undefined
  // --with-peek: the Peek tab's refusals from the Ship reopen's start on.
  const peek = (out.steps ?? []).find((s) => typeof s.result === 'string' && s.result.startsWith('{"peekRefusals"'))
  const shipStart = step ? JSON.parse(step.result).origin : undefined
  const peekRefusals = peek ? JSON.parse(peek.result).peekRefusals.filter((r) => shipStart === undefined || r.wall >= shipStart) : undefined
  return step
    ? { ...JSON.parse(step.result), ...(step.profile ? { profile: step.profile } : {}), ...(copy.length ? { copy } : {}), ...(catchUps ? { catchUps } : {}), ...(firstOpen ? { firstOpen } : {}), ...(copyDraw ? { copyDraw } : {}), ...(peekRefusals ? { peekRefusals } : {}), failure: failure || undefined }
    : { label: leg, failure: failure || died || 'no report' }
}

/** One MCP tool call on a fresh server: what it read from the relay and what it handed back. */
async function agentCall(name, callArgs) {
  // Its own process group, so the kill below reaches the node process npx starts, not only npx.
  const server = spawn('npx', ['tsx', 'scripts/mcp-server.ts'], { cwd: AGENT, env: { ...agentEnv(), NODE_OPTIONS: `--import ${FETCHLOG}` }, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
  let exited = null
  const gone = new Promise((resolve) => server.on('exit', (code, signal) => resolve((exited = { error: { message: `the MCP server exited (${signal ?? code})` } }))))
  const fetches = []
  let err = ''
  server.stderr.on('data', (d) => {
    err += d
    let i
    while ((i = err.indexOf('\n')) >= 0) {
      const line = err.slice(0, i)
      err = err.slice(i + 1)
      if (line.startsWith('FETCH ')) fetches.push(JSON.parse(line.slice(6)))
    }
  })
  let buf = ''
  const waiting = new Map()
  server.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      try {
        const msg = JSON.parse(line)
        waiting.get(msg.id)?.(msg)
      } catch {}
    }
  })
  let id = 0
  // An answer, the server's exit, or 5 minutes — whichever comes first, so one hung call cannot hold the run.
  const rpc = (method, params) => {
    if (exited) return Promise.resolve(exited)
    const n = ++id
    const answer = new Promise((resolve) => waiting.set(n, resolve))
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n')
    let timer
    const late = new Promise((resolve) => (timer = setTimeout(() => resolve({ error: { message: `no answer to ${method} in 300 s` } }), 300000)))
    return Promise.race([answer, gone, late]).finally(() => clearTimeout(timer))
  }
  try {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'app-speed', version: '0' } })
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    // Start-up's own reads log a moment after they answer: let them land before counting the call's.
    await new Promise((r) => setTimeout(r, 1500))
    fetches.length = 0
    const started = Date.now()
    const answer = await rpc('tools/call', { name, arguments: callArgs })
    const ms = Date.now() - started
    await new Promise((r) => setTimeout(r, 1500))
    const text = (answer.result?.content ?? []).map((c) => c.text ?? '').join('')
    const relay = fetches.filter((f) => /estiva\.estiva\.app/.test(f.host))
    return {
      label: name, ms, reads: relay.length, mb: relay.reduce((n, f) => n + (f.bytes ?? 0), 0) / 1e6,
      refusals: relay.filter((f) => f.status === 429).length, toClaude: text.length,
      failure: answer.error?.message ?? (answer.result?.isError ? text.slice(0, 200) : undefined),
    }
  } finally {
    try { process.kill(-server.pid) } catch {}
  }
}

/** "pool timed out" lines the relay logged between two ISO times, read on the box; null when the box can't be read. */
async function poolTimeouts(since, until) {
  // A log that could not be read (no relay container, docker refusing) exits 3, never "0".
  const cmd = `id=$(cd /opt/buzz && docker compose ps -q relay) && [ -n "$id" ] || exit 3; ` +
    `{ docker logs --since ${since} --until ${until} "$id" 2>&1 || echo LOGS_UNREAD; } | ` +
    `awk '/LOGS_UNREAD/ { u = 1 } /pool timed out/ { n++ } END { if (u) exit 3; print n + 0 }'`
  try {
    const { stdout } = await run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', BOX, cmd], { timeout: 60000 })
    return Number(stdout.trim())
  } catch {
    return null
  }
}

// --- the table ----------------------------------------------------------------------------------------------------

const median = (xs) => {
  const got = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  return got.length ? got[got.length >> 1] : null
}
const range = (xs) => {
  const got = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
  return got.length > 1 ? [got[0], got.at(-1)] : null
}
const sec = (ms) => (ms == null ? 'never' : `${(ms / 1000).toFixed(1)} s`)
const mbs = (mb) => (mb == null ? '–' : `${mb.toFixed(1)} MB`)
const kb = (b) => (b == null ? '–' : b >= 1e6 ? `${(b / 1e6).toFixed(2)} MB` : `${Math.round(b / 1000)} KB`)

/** One row's numbers from a leg's runs: medians, and how many runs never showed the text. */
function summary(runs) {
  const browser = runs.some((r) => 'marks' in r)
  const at = (r, mark) => (r.marks?.[mark] === undefined ? null : r.marks[mark] + r.bounceMs)
  return browser
    ? {
        runs: runs.length, never: runs.filter((r) => at(r, 'allTexts') === null).length,
        text: median(runs.map((r) => at(r, 'allTexts'))), textRange: range(runs.map((r) => at(r, 'allTexts'))),
        ready: median(runs.map((r) => at(r, 'allNoPlaceholder'))), readyRange: range(runs.map((r) => at(r, 'allNoPlaceholder'))),
        reads: median(runs.map((r) => r.reads)), mb: median(runs.map((r) => r.mb)),
        freeze: median(runs.map((r) => longestFreeze(r)?.[1])), freezeRange: range(runs.map((r) => longestFreeze(r)?.[1])),
        // The app's own timing of the same open (EVE-6): medians of its wait and each step, over the runs it sent one.
        app: Object.fromEntries(['waitMs', ...APP_STEPS.map(([field]) => field), 'idAsks', 'relayAsks'].map((f) => [f, median(runs.map((r) => r.app?.[f]))])),
        appRuns: runs.filter((r) => r.app).length, appHow: [...new Set(runs.map((r) => r.app?.how).filter(Boolean))].join('/'),
        refusals: runs.reduce((n, r) => n + (r.refusals?.length ?? 0), 0),
        failed: runs.reduce((n, r) => n + (r.failed?.length ?? 0), 0),
        failures: runs.filter((r) => r.failure).map((r) => r.failure),
      }
    : {
        runs: runs.length, never: runs.filter((r) => r.failure).length,
        text: median(runs.map((r) => r.ms)), textRange: range(runs.map((r) => r.ms)), ready: null,
        reads: median(runs.map((r) => r.reads)), mb: median(runs.map((r) => r.mb)), toClaude: median(runs.map((r) => r.toClaude)),
        refusals: runs.reduce((n, r) => n + (r.refusals ?? 0), 0),
        // A quota refusal is counted under Refused, as on the browser legs.
        failed: runs.filter((r) => r.failure && !/rate.?limit|too many|slow down/i.test(r.failure)).length,
        failures: runs.filter((r) => r.failure).map((r) => r.failure),
      }
}
const cell = (s) => `${sec(s.text)}${s.textRange ? ` (${sec(s.textRange[0])}–${sec(s.textRange[1])})` : ''}${s.never ? `, ${s.never} never` : ''}`
const freezeCell = (s) => (s.freeze == null ? '–' : `${sec(s.freeze)}${s.freezeRange ? ` (${sec(s.freezeRange[0])}–${sec(s.freezeRange[1])})` : ''}`)
const readyCell = (s) => (s.ready === null ? '–' : `${sec(s.ready)}${s.readyRange ? ` (${sec(s.readyRange[0])}–${sec(s.readyRange[1])})` : ''}`)
/** The steps an app's page-open timing splits its wait into (platform PageTimingBody), in its order. */
const APP_STEPS = [['spentSignInMs', 'Sign-in'], ['spentCodeMs', 'Code'], ['spentCopyMs', 'Copy'], ['spentIdMs', 'Estiva ID'], ['spentRelayMs', 'Relay'], ['spentWorkMs', "App's work"]]

/** Where each leg's wait went, as the app itself timed the same open: the body it would have sent to Estiva ID. */
function appTable(result) {
  const lines = [
    `| Leg | Timed / runs | How | Wait | ${APP_STEPS.map(([, name]) => name).join(' | ')} |`,
    `| --- | --- | --- | --- | ${APP_STEPS.map(() => '---').join(' | ')} |`,
  ]
  for (const [label, runs] of Object.entries(result.rows)) {
    const s = summary(runs)
    if (!s.app) continue
    const step = (field) => (field === 'spentIdMs' ? `${sec(s.app[field])} ×${s.app.idAsks ?? '–'}` : field === 'spentRelayMs' ? `${sec(s.app[field])} ×${s.app.relayAsks ?? '–'}` : sec(s.app[field]))
    lines.push(`| ${label} | ${s.appRuns}/${s.runs} | ${s.appHow || '–'} | ${s.appRuns ? sec(s.app.waitMs) : '–'} | ${s.appRuns ? APP_STEPS.map(([field]) => step(field)).join(' | ') : APP_STEPS.map(() => '–').join(' | ')} |`)
  }
  lines.push('', "Medians of the runs the app timed; × is how many requests it sent. Not sent: the kit keeps each body (recorder `__sp.timings`). Ship's relay step ends at a read's headers and Peek's when its whole answer is in (a To-do on the project), so a big read is Ship's work and Peek's relay.")
  return lines.join('\n')
}

function table(result) {
  const lines = [
    '| Leg | Runs | Text on screen / answer (median, range) | Page ready (median, range) | Longest freeze (median, range) | Relay reads | MB read | Handed to Claude | Refused | Relay failed |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const [label, runs] of Object.entries(result.rows)) {
    const s = summary(runs)
    lines.push(`| ${label} | ${s.runs} | ${cell(s)} | ${readyCell(s)} | ${freezeCell(s)} | ${s.reads ?? '–'} | ${mbs(s.mb)} | ${s.toClaude === undefined ? '–' : kb(s.toClaude)} | ${s.refusals} | ${s.failed} |`)
  }
  const builds = [...new Set(Object.values(result.rows).flat().map((r) => r.build && `${new URL(r.href).host}${r.build}${r.version ? ` (runs ${r.version.slice(0, 7)})` : ''}`).filter(Boolean))]
  const who = result.relay ? 'together, Leaf and Peek as QA-1, Ship as QA-2' : !result.as || result.as === 'qa1' ? 'as QA-1' : `as ${result.as}`
  lines.push('', `Measured ${result.at} ${who} (agent: its own key, ${result.agent}). Builds: ${builds.join(', ') || '–'}.`)
  if (result.relay) lines.push(`Relay "pool timed out" per run: ${result.relay.map((r) => r.timeouts ?? '?').join(', ')}.`)
  for (const [label, runs] of Object.entries(result.rows)) for (const f of summary(runs).failures) lines.push(`- ${label} failed: ${String(f).slice(0, 200)}`)
  if (Object.values(result.rows).some((runs) => runs.some((r) => 'marks' in r))) lines.push('', 'Where the wait went, as the app timed the same open:', '', appTable(result))
  return lines.join('\n')
}

function compare(before, after) {
  const lines = [
    '| Leg | Text on screen / answer | Longest freeze | Relay reads | MB read | Handed to Claude | Refused |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ]
  const grew = { grew: [], maybe: [], unknown: [] }
  for (const label of new Set([...Object.keys(before.rows), ...Object.keys(after.rows)])) {
    const b = before.rows[label] ? summary(before.rows[label]) : null
    const a = after.rows[label] ? summary(after.rows[label]) : null
    const pair = (f) => `${b ? f(b) : '–'} → ${a ? f(a) : '–'}`
    lines.push(`| ${label} | ${pair((s) => sec(s.text))} | ${pair(freezeCell)} | ${pair((s) => s.reads ?? '–')} | ${pair((s) => mbs(s.mb))} | ${pair((s) => (s.toClaude === undefined ? '–' : kb(s.toClaude)))} | ${pair((s) => s.refusals)} |`)
  }
  for (const label of Object.keys(after.rows)) {
    const [b, a] = [before, after].map((result) => result.rows[label] ?? [])
    // The agent's leg has no page to freeze.
    if (a.some((r) => 'marks' in r)) grew[freezeGrew(b, a)]?.push(`- ${label}: ${b.length ? freezeCell(summary(b)) : '–'} → ${freezeCell(summary(a))}`)
  }
  lines.push('', `Medians. Before: ${before.at}, ${Object.values(before.rows)[0]?.length ?? 0} runs. After: ${after.at}, ${Object.values(after.rows)[0]?.length ?? 0} runs.`)
  if (grew.grew.length) lines.push('', '**The longest freeze grew.** The page cannot respond for longer, so this is a finding to fix before the change lands:', ...grew.grew)
  if (grew.maybe.length) lines.push('', 'The longest freeze may have grown, but the runs overlap or are under three a side. Take more before trusting it:', ...grew.maybe)
  if (grew.unknown.length) lines.push('', 'The longest freeze was not compared, for want of a number on one side (an older kit\'s file has none):', ...grew.unknown)
  return { text: lines.join('\n'), grew: grew.grew.length > 0 }
}

// --- main ---------------------------------------------------------------------------------------------------------

if (args.includes('--compare')) {
  const [before, after] = args.slice(args.indexOf('--compare') + 1).map((f) => JSON.parse(readFileSync(f, 'utf8')))
  const { text, grew } = compare(before, after)
  console.log(text)
  // So a script, and `/land`, stops on it.
  if (grew) process.exitCode = 1
} else if (args.includes('--table')) {
  console.log(table(JSON.parse(readFileSync(option('table'), 'utf8'))))
} else {
  const together = args.includes('--together')
  const legs = option('legs', together ? Object.keys(TOGETHER).join(',') : 'weekly,weekly-from-peek,ship-project,ship-issue,agent').split(',')
  for (const leg of legs) if (leg !== 'agent' && !LEGS[leg]) throw new Error(`--legs: ${[...Object.keys(LEGS), 'agent'].join(',')}`)
  // Five runs by default (EVE-6): a cold number from one run was the plan's weakest (Ship's Topics, 32.6 s, 8 Dec).
  const runs = Number(option('runs', '5'))
  const scratch = mkdtempSync(join(tmpdir(), 'app-speed-'))
  const out = option('json', join(scratch, 'app-speed.json'))
  const { stdout: agentRev } = await run('git', ['-C', AGENT, 'log', '-1', '--format=%h %cs']).catch(() => ({ stdout: AGENT }))
  // Who opened the browser legs goes with the runs, so --table and --compare say it.
  const result = { at: new Date().toISOString(), agent: agentRev.trim(), as: together ? undefined : AS, rows: {} }
  // `--topics-await <a topic of theirs>` measures Topics as someone else (ACT-9).
  const own = (leg) => leg === 'topics' && args.includes('--topics-await')
  if (AS !== 'qa1') for (const leg of legs) if (QA1_ONLY.includes(leg) && !own(leg)) throw new Error(`--legs ${leg} reads QA-1's own fixtures: run it without --as`)
  if (AS !== 'miky') for (const leg of legs) if (PEEK_SCREENS[leg.replace(/-reopen$/, '')]) throw new Error(`--legs ${leg} opens Miky's files: run it --as miky --session <file>`)
  if (AS !== 'miky') for (const leg of legs) if (MOVES[leg]) throw new Error(`--legs ${leg} moves to one of Miky's files: run it --as miky --session <file>`)
  const awaitList = [...SHIP_AWAIT]
  // Before Weekly Plans' entry, whose path pattern takes any Leaf page.
  if (legs.some((l) => l === 'meeting' || l === 'leaf-move' || l.startsWith('leaf-doc-'))) awaitList.push(['^leaf\\.', `^/document/(.*-)?${escapeRe(MEETING.id)}$`, MEETING.texts])
  // Leaf's Home (EVE-6): the first row of its Recent list. Not the heading alone, which Leaf draws before the list is
  // read (over skeleton rows), nor its connection line ("Signing in to …"), which can sit under the heading first.
  if (legs.some((l) => l === 'leaf-home' || l.startsWith('leaf-home-'))) awaitList.push(['^leaf\\.', '^/$', [{ re: 'RECENT\\n(?!(Connecting|Signing in|Reconnecting|Could not connect|Connected) to )[^\\n]+' }]])
  if (legs.some((l) => l.startsWith('leaf-topic-'))) awaitList.push(['^leaf\\.', `^/topic/(.*-)?${escapeRe(LEAF_TOPIC.path.split('/').pop())}$`, LEAF_TOPIC.texts])
  if (legs.some((l) => l.startsWith('weekly') || l === 'peek' || l === 'leaf-move' || l.startsWith('leaf-from-peek-'))) {
    const texts = await weeklyTexts()
    console.error(`Weekly Plans: waiting for ${JSON.stringify(texts)}`)
    // `/o/` too: Peek's link opens there, and the page keeps that address until the relay has answered, so its text drawn
    // from the copy before then read as drawn 2 s late (LEAFO-6).
    awaitList.push(['^leaf\\.', '^/(document|f|o)/', texts])
    // Peek's leg is the page's conversation, at /document/ since Peek redirects /topic/ there. Its title is also a
    // row in the topic list inside <main>, so wait for the first message instead. Not "Open in Leaf": that is the
    // Open button's label and tooltip, never text on screen, and the leg never reached ready waiting for it (TEA-5).
    awaitList.push(['^peek\\.', '^/(topic|document)/', ['I would love us to work together']])
  }
  // Peek's Teams column (TEA-5), cold: a team QA-1 is in, drawn by the Folders column before it and Teams after.
  if (legs.includes('teams')) awaitList.push(['^peek\\.', '^/app/teams/?$', [TEAMS_AWAIT]])
  // Peek's Topics column (TOPI-7), cold: one of QA-1's topics, a row drawn once the column's reads land.
  if (legs.includes('topics')) awaitList.push(['^peek\\.', '^/app/topics/?$', [option('topics-await', TOPICS_AWAIT)]])
  // Peek's Desk (ACT-9), cold: its Open work heading; the whole load is the measure, the rows' dots read what it holds.
  if (legs.some((l) => l.startsWith('desk')) || WITH_PEEK) awaitList.push(['^peek\\.', '^/app/desk/?$', ['Open work']])
  // Before Weekly Plans' Peek entry, whose path pattern would match this topic too.
  if (legs.some((l) => l.startsWith('peek-topic-'))) awaitList.unshift(['^peek\\.', QA_TOPIC.path, [QA_TOPIC.own]])
  for (const [screen, { path, texts }] of Object.entries(PEEK_SCREENS))
    if (legs.includes(`${screen}-reopen`)) awaitList.unshift(['^peek\\.', `^/(topic|document)/(.*-)?${escapeRe(path.split('/').pop())}/?$`, texts])
  // The title-dot pages (ACT-4), each by its own path, ahead of the patterns above that would match a topic's too.
  // A topic's path matches at /topic/ and /document/ alike.
  for (const leg of legs) if (PAGES[leg]) awaitList.unshift(['^peek\\.', `${escapeRe(PAGES[leg][0].split('?')[0].replace(/^\/(topic|document)\//, '/'))}/?$`, [PAGES[leg][1]]])
  const awaitFile = join(scratch, 'recorder.js')
  // desk-reopen's extra recording (every socket frame's moment, the page's changes) stays off for the other legs.
  const watch = legs.some((l) => l.includes('-reopen') || l.endsWith('-reload')) ? 'window.__spWatch = true;\n' : ''
  // Not leaf-from-peek: its first tab is Peek's own, and `--also` beside it would be a second Peek.
  const besidePeek = (l) => l.endsWith('-reopen') && l !== 'leaf-from-peek-reopen' && (SHIP_SCREENS[l.replace(/-reopen$/, '')] || LEAF_SCREENS[l.replace(/-reopen$/, '')])
  if (WITH_PEEK && !legs.every(besidePeek)) throw new Error('--with-peek measures the ship-*-reopen legs, and leaf-home, leaf-doc and leaf-topic reopened')
  // `--pause <s>`: a rest before each browser leg but the first, so one leg's reads do not spend the next one's quota
  // (about 75 s as Miky).
  const pause = Number(option('pause', '0')) * 1000
  let legsRun = 0
  writeFileSync(awaitFile, `window.__spAwait = ${JSON.stringify(awaitList)};\n${SQUEEZE_LEAF}${watch}${readFileSync(RECORDER, 'utf8')}`)
  const keep = (n, reports) => {
    for (const r of reports) {
      ;(result.rows[r.label] ??= []).push(r)
      console.error(`run ${n} ${r.label}: ${r.marks ? `text ${sec(r.marks.allTexts === undefined ? null : r.marks.allTexts + r.bounceMs)}` : `answer ${sec(r.ms)}`}, ${r.reads} reads, ${mbs(r.mb)}${r.squeeze ? `, squeeze ${r.squeeze.sent} sent ${sec(r.squeeze.msBefore)} before (${r.squeeze.refused} refused), app refused ${r.refusals?.length ?? 0}×` : ''}${r.failed?.length ? `, relay failed ${r.failed.length}×` : ''}${r.failure ? `, FAILED: ${String(r.failure).slice(0, 160)}` : ''}`)
    }
    writeFileSync(out, JSON.stringify(result))
  }
  for (let n = 1; n <= runs; n++) {
    if (together) {
      // Every leg cold at the same moment, as its own person; the agent asks for one issue, as `ship show` does.
      const since = new Date().toISOString()
      const reports = await Promise.all(legs.map((leg) => (leg === 'agent' ? agentCall(...AGENT_CALLS[0]) : browserLeg(leg, awaitFile, TOGETHER[leg]))))
      keep(n, reports)
      const timeouts = await poolTimeouts(since, new Date().toISOString())
      ;(result.relay ??= []).push({ run: n, since, timeouts })
      console.error(`run ${n} relay: ${timeouts ?? '?'} "pool timed out" in the log`)
      writeFileSync(out, JSON.stringify(result))
      continue
    }
    for (const leg of legs) {
      const reports = []
      if (leg === 'agent') for (const [name, a] of AGENT_CALLS) reports.push(await agentCall(name, a))
      else {
        if (pause && legsRun++) await new Promise((r) => setTimeout(r, pause))
        reports.push(await browserLeg(leg, awaitFile, AS, SESSION))
      }
      keep(n, reports)
    }
  }
  console.log(table(result))
  if (result.rows['desk-reopen']) console.log(`\nReopen of the Desk from the copy (${result.as}):\n${reopenTable(result.rows['desk-reopen'])}`)
  if (result.rows['desk-reopen-beside-ship']) console.log(`\nReopen of the Desk just after Ship's (${result.as}):\n${reopenTable(result.rows['desk-reopen-beside-ship'])}`)
  if (Object.keys(result.rows).some((l) => l.startsWith('ship-') && l.endsWith('-reopen'))) console.log(`\nReopen of Ship (${result.as}):\n${shipReopenTable(result)}`)
  if (Object.keys(result.rows).some((l) => PEEK_SCREENS[l.replace(/-reopen$/, '')])) console.log(`\nReopen of Peek's pages (${result.as}):\n${peekReopenTable(result)}`)
  if (Object.keys(result.rows).some((l) => LEAF_SCREENS[l.replace(/-(reopen|reload)$/, '')])) console.log(`\nReopen and reload of Leaf (${result.as}):\n${leafReopenTable(result)}`)
  console.error(`\nRaw runs: ${out}`)
  // A long freeze names the functions behind it by itself (EVE-10), from further opens of that leg with the profiler on.
  // Never one of the runs above: the profiler changes how fast the page runs. After the tables, which do not wait for it.
  const frozen = together || args.includes('--no-profile') ? [] : legs.filter((leg) => leg !== 'agent' && !(leg in MOVES) && (summary(result.rows[leg] ?? []).freeze ?? 0) > LONG_FREEZE_MS)
  // Each try of these repeats the whole wait or walk before the reopen: one is enough.
  const tries = AWAY || LIVED_IN ? 1 : 3
  for (const leg of frozen) {
    // The profiled open is another open, and one build's freezes differ (0.8 to 4.1 s as Miky, EVE-10): up to three
    // tries for one that froze at least half as long as the measured ones, and the longest of them if none did.
    const measured = summary(result.rows[leg]).freeze
    let best = null
    let why = ''
    for (let attempt = 1; attempt <= tries && !(best?.freeze.ms >= measured / 2); attempt++) {
      if (pause) await new Promise((r) => setTimeout(r, pause))
      const report = await browserLeg(leg, awaitFile, AS, SESSION, { PROBE_CPU_PROFILE: join(scratch, `${leg}-try${attempt}`) })
      // The profile of the tab that reported: a tab the page opened itself (weekly-from-peek's Leaf) has none.
      const freeze = report.profile && existsSync(report.profile) ? freezeInProfile(report) : null
      if (!freeze) why = report.failure ?? (report.profile ? 'nothing froze in the 15 s the profile covers' : 'the tab it ends on is not one the kit can profile')
      else if (freeze.ms > (best?.freeze.ms ?? 0)) best = { freeze, file: report.profile }
    }
    const lines = best
      ? freezeLines(leg, { measured, froze: best.freeze.ms, ...(await freezeBehind(best.file, process.env.PROBE_SERVE, 12, best.freeze)) })
      : [`${leg}: its longest freeze is ${sec(measured)}, and no profiled open caught one: ${why}.`]
    console.log(`\n${lines.join('\n')}`)
  }
}
