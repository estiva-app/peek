/**
 * Run Peek as an identity, headless, and print what it did as JSON (PER-23).
 *
 * Authenticated checks used to be a checklist handed to Miky. With a session
 * to act as (PER-22), the agent can run them itself from WSL, where Claude in
 * Chrome does not work.
 *
 *   node scripts/probe.mjs --as qa1 --url /app/teams --until "!!document.querySelector('main a')" \
 *     --eval "document.querySelector('main')?.innerText"
 *   node scripts/probe.mjs --as qa2 --url /app/teams/<team> --click "Join"
 *

 * Steps run in argument order, so `--click`, `--fill`, `--press`, `--type`, `--hover`,
 * `--drag`, `--wait`, `--until`, `--eval`, `--screenshot` and `--tab` can be
 * repeated and interleaved. `PROBE_TRACE=1` prints each step on stderr as it starts.
 * `--init <file>` runs a script in every page before the app's own, and `--tab
 * <path>` reopens Peek in a new tab of the same browser (probe-first-load.mjs).
 *
 * An app that keeps its own page on the device (Leaf) runs the version it kept, not the one the server has: the report
 * names the `version` each tab runs, and a reopen (`--tab`, `--back`) waits until the version of the tab before it is
 * kept, and fails when it is not. `PROBE_VERSION=leaf=<commit>` starts once the server has that version, a minute at
 * most, and fails when a tab of that app runs another.
 *
 * `PROBE_SERVE=<dist dir>` runs an unmerged build at the real origin: the
 * probe's browser answers `--base`'s files from the local build, so sign-in,
 * the relay's CORS and NIP-98 behave as on production. Build it as the deploy
 * does first: `VITE_RELAY_URL=https://estiva.estiva.app npm run build`.
 * `PROBE_SERVE_AT=<origin>` serves it there instead of at `--base`: a Leaf build in a run that starts in Peek (LEAFO-7).
 *
 * `--hover <css>` puts the pointer over the first match, for a control drawn
 * only under it. `--drag "<from css> => <to css>"` drags the first match of one
 * selector onto the other with the real mouse — pointer down, moves, pointer up
 * — so an editor sees the browser's own dragstart and drop, not a selection
 * rewritten in script (MAN-12 passed that shortcut and broke on production).
 * It works against Storybook; against ship.estiva.app it hangs, and fails at
 * `--timeout` (RIC-18) — dispatch the drag events with `--eval` there.
 * Nothing is printed until the run ends, and then only one JSON object on
 * stdout. A step that fails stops the run; a failed `--click` or `--fill`
 * lists the controls that were on the page instead. A screenshot is written only when asked for, because a picture costs
 * many more tokens to read than the same state as text.
 *
 * ## Identities
 *
 * - `qa1`, `qa2`, `qa3` sign in with `POST <id>/auth/test-login`, reading
 *   `QA{n}_EMAIL` / `QA{n}_SECRET` from the environment, or from
 *   `~/.estiva-qa.env` when they are not set. **The default for anything that
 *   reads or moves read state.** They sign and decrypt on the device like a
 *   person: each run's browser is a copy of the identity's key profile
 *   (`~/.cache/estiva-probe/key-<as>`, made on its first run with a virtual
 *   passkey; probe-key.mjs), so no app stops on Estiva ID's Continue card.
 *   `--key none` runs one in a browser with no key, for the Continue card
 *   itself. A run that meets the card anyway removes the kept profile, so the
 *   next run makes a new one.
 * - any other name needs `--session <file>`: the JSON a delegated login saved
 *   (`cookie_name`, `session_token`, `pubkey`; see estiva-id#69). Acting as a
 *   real person moves their real read markers — opening a Folder advances
 *   them — so it is for inspecting and fixing that person's own state.
 *
 * The session is set as a cookie on the Estiva ID origin and Peek is loaded
 * signed out. Its silent boot (`/authorize?prompt=none`, a top-level
 * navigation, so the `SameSite=Lax` cookie goes with it) turns that into a
 * Peek token exactly as it does for a person, so the probe exercises the real
 * sign-in rather than planting a token beside it.
 *
 * `--base https://ship.estiva.app` runs Ship as the same identity — how a
 * Peek write is checked where the other app renders it (RIC-13).
 * `--base http://localhost:5173` runs against a dev server; `--id` names the
 * Estiva ID origin when that is not production.
 *
 * ## Read-state slot
 *
 * Every run is a fresh browser, and a fresh browser used to mint a new
 * read-state slot: QA-1 reached 141, and every tab then decrypted all of them
 * (Peek 23130326). Each identity now reuses one slot per app, derived from its
 * pubkey and planted in `localStorage` before the app loads, with Peek's slot
 * version beside it (ACT-7: without it the bundle moves the slot to a new id,
 * and every run minted one again). `--slot fresh`
 * leaves it out, for a check that needs a brand-new installation — and leaves
 * one more slot on the relay. Two runs as the same identity at the same time
 * share the slot and can overwrite each other's markers: give one of them
 * `--slot fresh`.
 *
 * The browser is the Chromium 1228 that `playwright-core 1.61.1` matches, the
 * same one `render-story.mjs` uses.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { chromium } from 'playwright-core'
import { forgetKeyProfile, keyedProfile } from './probe-key.mjs'
import { noteRunAsPerson } from './probe-runs.mjs'

const usage = `usage: probe.mjs --as <qa1|qa2|qa3|name> [--session file] [--base url] [--id url] [--slot pinned|fresh]
  [--tapped-ago s] [--last-used-ago s] [--relogin -] [--start signed-out] [--key none]
  [--url path] [--click label] [--fill label=text] [--press key] [--type text] [--hover css] [--tap css (needs PROBE_PHONE=1 or PROBE_TOUCH=1)] [--drag "from => to"]
  [--wait ms] [--until expr] [--timeout ms] [--eval expr] [--screenshot file] [--cpu start|file] [--net file]
  [--init file] [--tab path] [--also path] [--window path] [--switch -] [--follow expr] [--reload -]
  [--refuse text[|text…]] [--refuse-e id[|id…]] [--refuse-kind kind[|kind…]] [--refuse-hold ms]`

const STEPS = new Set(['--click', '--fill', '--press', '--type', '--hover', '--tap', '--drag', '--wait', '--until', '--eval', '--screenshot', '--cpu', '--tab', '--also', '--window', '--switch', '--relogin', '--follow', '--reload', '--back'])
const options = { base: 'https://peek.estiva.app', id: 'https://id.estiva.app', url: '/', timeout: '30000' }
/** The page's DevTools session, opened by the first `--cpu` step. */
let cdp = null
/** PROBE_SERVE_TAB's switch, set when it is given: called as `--tab` opens. */
let servedAfterTab = () => undefined
/** Set once the browser exists: `--relogin`. */
let relogin = null
const steps = []
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i += 2) {
  const [name, value] = [argv[i], argv[i + 1]]
  if (!name?.startsWith('--') || value === undefined) fail(`${name ?? ''} needs a value\n${usage}`)
  if (STEPS.has(name)) steps.push([name.slice(2), value])
  else options[name.slice(2)] = value
}
if (!options.as) fail(usage)
for (const age of ['tapped-ago', 'last-used-ago'])
  if (options[age] !== undefined && !/^\d+$/.test(options[age])) fail(`--${age} takes whole seconds, not ${options[age]}`)
const timeout = Number(options.timeout)

const executablePath = join(homedir(), '.cache/ms-playwright/chromium-1228/chrome-linux64/chrome')
if (!existsSync(executablePath)) fail(`no chromium at ${executablePath} — see render-story.mjs`)

const session = await sessionFor(options.as)
// `tokenCalls`: every POST to Estiva ID's `/token`, from any tab, so "one renewal across two tabs" can be counted.
const report = { as: options.as, pubkey: session.pubkey, base: options.base, steps: [], errors: [], tokenCalls: [] }
// --net <file>: every request and socket frame, stamped with wall-clock ms, for
// a driver to split by its own windows (probe-switch.mjs).
const net = options.net ? [] : null

// A QA identity signs on the device like a person (PEEKS-8): its browser is a copy of a profile whose key Estiva ID
// opened once (probe-key.mjs), so the apps sign with it and never stop on the Continue card. A `--session` file is a
// delegated sign-in (the developer's "sign in as me"), which Estiva ID still signs for: it keeps a plain browser.
// `--key none`: a QA run in a browser that holds no key, for the new-browser Continue card itself.
const keyed = !options.session && options.key !== 'none'
if (keyed && process.env.PROBE_CHROME_TRACE) fail('PROBE_CHROME_TRACE needs --session or --key none: a QA run is a kept-key profile, which Playwright cannot trace')
const idOrigin = new URL(options.id)
let profile = null
if (keyed) {
  try {
    profile = await keyedProfile(chromium, executablePath, idOrigin, options.as, async () => session)
  } catch (error) {
    fail(`the key profile for ${options.as}: ${String(error.message ?? error).split('\n')[0]}`)
  }
  // Every way out removes the copy, `fail()`'s process.exit and a kill included: it holds the identity's key.
  process.on('exit', () => rmSync(profile, { recursive: true, force: true }))
}
// A delegated session is a real person's: the run's start and end are written down, so the speed watch counts its reads
// as ours and not as theirs (SAPOCW-10).
if (options.session) process.on('exit', noteRunAsPerson(session.pubkey))
// A kill leaves by `exit` too.
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(130))
const browser = keyed ? null : await chromium.launch({ executablePath })
// PROBE_CHROME_TRACE=<file>: a Chrome performance trace of every tab for the whole run, for a page's first bytes,
// which a `--cpu` step started from the page cannot see — open it in DevTools' Performance panel.
if (process.env.PROBE_CHROME_TRACE)
  await browser.startTracing(undefined, { path: process.env.PROBE_CHROME_TRACE, categories: ['devtools.timeline', 'v8.execute', 'disabled-by-default-devtools.timeline', 'disabled-by-default-v8.cpu_profiler', 'blink.user_timing', 'loading', 'v8', 'disabled-by-default-v8.compile'] })
// PROBE_CPU_PROFILE=<prefix>: the CPU profile of each tab's first 15 s, from before its first byte (<prefix>-1.cpuprofile,
// -2 for a --tab …), for a freeze a `--cpu` step started from the page cannot see. Read it with app-speed-freeze.mjs.
const profiles = []
/** Each tab's own profile file: a tab the page opened itself (--follow, --window) has none. */
const profileOf = new Map()
async function profiled(tab) {
  const prefix = process.env.PROBE_CPU_PROFILE
  if (!prefix) return
  const file = `${prefix}-${profiles.length + 1}.cpuprofile`
  profileOf.set(tab, file)
  const session = await context.newCDPSession(tab)
  await session.send('Profiler.enable')
  await session.send('Profiler.setSamplingInterval', { interval: 500 })
  await session.send('Profiler.start')
  let ended
  // With the wall clock at its end, which places the page's own times in it; a page's address without its query, which
  // can hold the sign-in's code.
  const save = () => {
    const stoppedAt = Date.now()
    return (ended ??= session.send('Profiler.stop').then(({ profile }) => {
      for (const { callFrame } of profile.nodes) callFrame.url = callFrame.url.split(/[?#]/)[0]
      writeFileSync(file, JSON.stringify({ ...profile, stoppedAt }))
    }).catch(() => {}))
  }
  setTimeout(save, 15000).unref()
  profiles.push(save)
}
let context = null
try {
  // A service worker would answer from production's cache, around the routes below.
  // PROBE_PHONE=1: a phone's width, touch and no hover, as a phone reads Peek. PROBE_HIDPI=1: screenshots at 2x, for a look someone judges.
  const contextOptions = {
    // PROBE_TOUCH: a touch screen at desktop width (a tablet), for `--tap` on a screen the phone width does not lay out.
    ...(process.env.PROBE_PHONE ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: Number(process.env.PROBE_WIDTH) || 1280, height: 800 }, ...(process.env.PROBE_TOUCH ? { hasTouch: true } : {}) }),
    ...(process.env.PROBE_HIDPI ? { deviceScaleFactor: 2 } : {}),
    ...(process.env.PROBE_SERVE ? { serviceWorkers: 'block' } : {}),
  }
  context = keyed ? await chromium.launchPersistentContext(profile, { executablePath, ...contextOptions }) : await browser.newContext(contextOptions)
  const signInCookie = (signedIn) => ({
    name: signedIn.cookie_name,
    value: signedIn.session_token,
    domain: idOrigin.hostname,
    path: '/',
    httpOnly: true,
    secure: idOrigin.protocol === 'https:',
    sameSite: 'Lax',
  })
  await context.addCookies([signInCookie(session)])
  // `--relogin -`: a new Estiva ID sign-in for the same identity, as now — what a passkey tap leaves behind, for a
  // sign-in the run started older and let end (AUT-4). The next `--click "Continue with passkey"` then comes back
  // signed in, as the tap would.
  relogin = async () => {
    if (options.session) throw new Error('--relogin needs a QA sign-in; a --session file holds the old one')
    delete options['tapped-ago']
    delete options['last-used-ago']
    await context.addCookies([signInCookie(await sessionFor(options.as))])
    return true
  }
  if (options.slot !== 'fresh') await context.addInitScript(pinReadStateSlot, pinnedSlots(session.pubkey, options.base))
  // Without PROBE_SERVE both opens would come from production, and the run would pass for the A/B it is not.
  if (process.env.PROBE_SERVE_TAB && !process.env.PROBE_SERVE) throw new Error('PROBE_SERVE_TAB needs PROBE_SERVE: the build the first open is served')
  if (process.env.PROBE_SERVE) {
    let dist = process.env.PROBE_SERVE
    // PROBE_SERVE_TAB=<dist dir>: from the first `--tab` on, the files come from this build instead — the first open
    // on the build before a deploy and the reopen on the deploy, in one browser (SPD-6: a copy moved on first load).
    if (process.env.PROBE_SERVE_TAB) servedAfterTab = () => (dist = process.env.PROBE_SERVE_TAB)
    const origin = new URL(process.env.PROBE_SERVE_AT ?? options.base).origin
    // A predicate, not a `${base}/**` glob: the glob misses `/?code=…`, and the
    // page then silently comes from production.
    await context.route(
      (url) => url.origin === origin,
      (route) => {
        const path = join(dist, new URL(route.request().url()).pathname)
        return route.fulfill({ path: existsSync(path) && statSync(path).isFile() ? path : join(dist, 'index.html') })
      },
    )
    // A redirect's later hops are never routed, and a fulfilled 302 is followed
    // inside the same chain, so Estiva ID's redirect back to the app becomes a
    // fresh navigation that the route above answers.
    await context.route(
      (url) => url.origin === idOrigin.origin,
      async (route) => {
        // Only the sign-in navigation needs this; `/sign` and the rest go straight
        // through, so a reset there is the page's to handle, not the probe's crash.
        if (!route.request().isNavigationRequest()) return route.continue()
        let response
        try {
          response = await route.fetch({ maxRedirects: 0 })
        } catch {
          return route.abort('connectionreset')
        }
        const location = response.headers()['location']
        if (response.status() >= 300 && response.status() < 400 && location && new URL(location, idOrigin).origin === origin) {
          const to = JSON.stringify(new URL(location, idOrigin).href)
          return route.fulfill({ status: 200, contentType: 'text/html', body: `<script>location.replace(${to})</script>` })
        }
        return route.fulfill({ response })
      },
    )
  }
  // --init <file>: a script run in every page before the app's own, on each load — a recorder that must see a
  // reload from its first frame (first-load measurements).
  if (options.init) await context.addInitScript({ path: options.init })
  /*
    Every page any tab or window loads, redirects included: a silent sign-in is Peek → Estiva ID `/authorize` →
    a 302 back, and the `/authorize` hop never commits, so only its request shows it. Origin and path only — the
    query carries the PKCE state. `report.pages` lists them per tab, a window the page opened among them.
  */
  const loaded = new Map()
  report.pages = []
  const loadedBy = (p) => {
    if (!loaded.has(p)) {
      loaded.set(p, [])
      report.pages.push(loaded.get(p))
    }
    return loaded.get(p)
  }
  // On the context, not the page: a window the page opens starts loading before its `page` event.
  const tokenUrl = new URL('/token', options.id).href
  context.on('request', (r) => {
    // The endpoint and the tab only: the body is a refresh token.
    if (r.method() === 'POST' && r.url().split(/[?#]/)[0] === tokenUrl)
      report.tokenCalls.push({ at: Date.now(), tab: (() => { try { return context.pages().indexOf(r.frame().page()) } catch { return null } })() })
    if (!r.isNavigationRequest()) return
    try {
      const frame = r.frame()
      if (frame === frame.page().mainFrame()) loadedBy(frame.page()).push(r.url().split(/[?#]/)[0])
    } catch (error) {
      // A frame already gone by the time its request is seen: nothing to attribute it to.
      report.errors.push(`navigation not attributed: ${String(error.message ?? error).slice(0, 120)}`)
    }
  })
  // A kept-key profile opens with one blank tab: use it, so tab numbers count as in a plain browser.
  let page = context.pages()[0] ?? (await context.newPage())
  /** The tab `--also` left open, which `--switch` returns to. */
  let other = null
  // The tab a --follow click was made in, for --back.
  let opener = null
  // Every WebSocket the tab opens, and whether it closed before the run ended:
  // "one relay connection per tab" is otherwise invisible from the page.
  report.sockets = []
  page.on('websocket', (ws) => {
    const socket = { url: ws.url(), closed: false }
    report.sockets.push(socket)
    ws.on('close', () => {
      socket.closed = true
    })
    if (net) {
      // Long enough for a catch-up REQ's filters to name the conversation they read (OPT-5).
      ws.on('framesent', (f) => net.push({ at: Date.now(), kind: 'ws-out', body: String(f.payload).slice(0, 3000) }))
      ws.on('framereceived', (f) => {
        const text = String(f.payload)
        // Only what bears on cost and refusal: a CLOSED or NOTICE, or an OK that says no.
        if (/^\["(CLOSED|NOTICE)"/.test(text) || /^\["OK",[^,]+,false/.test(text)) net.push({ at: Date.now(), kind: 'ws-in', body: text.slice(0, 300) })
        // PROBE_WS_MATCH=<text>[|<text>…]: also an incoming frame that contains any of them — when a live event
        // reached the tab (OPT-5). PROBE_WS_MAX=<chars> keeps more of each (the relay sends `tags` last).
        else if (process.env.PROBE_WS_MATCH?.split('|').some((match) => text.includes(match))) net.push({ at: Date.now(), kind: 'ws-event', body: text.slice(0, Number(process.env.PROBE_WS_MAX ?? 3000)) })
      })
    }
  })
  if (net) {
    page.on('request', (r) => {
      if (['image', 'font', 'stylesheet', 'script', 'document'].includes(r.resourceType())) return
      // Bodies only where they say what was read or written. Anything else may carry a secret: a /token
      // renewal's refresh token, a nip44 plaintext. The endpoint alone is enough for those.
      const body = /\/(query|events|sign)$/.test(new URL(r.url()).pathname) ? (r.postData() ?? '').slice(0, 300) : ''
      net.push({ at: Date.now(), kind: 'http', method: r.method(), url: r.url().slice(0, 160), body })
    })
    page.on('response', (r) => {
      if (r.status() === 429) net.push({ at: Date.now(), kind: 'http-429', url: r.url().slice(0, 160) })
    })
  }
  // A tab's errors: this one's, and each one `--tab` opens.
  const watchErrors = (page) => {
    page.on('pageerror', (e) => {
      const frame = e.stack?.split('\n').find((line) => line.trim().startsWith('at '))?.trim()
      report.errors.push(`${String(e).slice(0, 300)} (on ${page.url().slice(0, 200)}${frame ? `, ${frame.slice(0, 200)}` : ''})`)
    })
    page.on('console', (m) => {
      if (m.type() === 'error') report.errors.push(`${m.text().slice(0, 300)} (${m.location().url.slice(0, 200) || 'no url'})`)
    })
    page.on('response', (r) => {
      if (r.status() >= 400) report.errors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url().slice(0, 200)}`)
      // The SPA fallback answers a missing script with index.html and a 200.
      else if (r.request().resourceType() === 'script' && /text\/html/.test(r.headers()['content-type'] ?? ''))
        report.errors.push(`script served as HTML: ${r.url().slice(0, 200)}`)
    })
  }
  watchErrors(page)

  /*
    --refuse <text>[|<text>…]: the relay refuses a write whose content holds any of them (OPT-7). The signed
    event is published with a character added to its content, so its id no longer matches and the real relay
    answers with its own refusal — a considered no, which Peek does not retry. Nothing is faked, and nothing
    carrying the text is stored. `--refuse-hold <ms>` holds each such write that long first, for a run that
    acts while the send is still in flight. What the relay answered is in `report.refused`.
  */
  /*
    A reaction or a delete has no content of the person's to mark (OPT-8), so two more matchers pick it out:
    `--refuse-e <id>[|<id>…]`, any write with an `e` tag naming one of them — a reaction to, an edit of or a
    delete of that message — and `--refuse-kind <kind>[|<kind>…]`. A write matching any one matcher is refused.
  */
  if (options.refuse || options['refuse-e'] || options['refuse-kind']) {
    const needles = options.refuse ? options.refuse.split('|') : []
    const targets = new Set(options['refuse-e'] ? options['refuse-e'].split('|') : [])
    const kinds = new Set(options['refuse-kind'] ? options['refuse-kind'].split('|').map(Number) : [])
    const matches = (event) =>
      (typeof event.content === 'string' && needles.some((needle) => event.content.includes(needle))) ||
      kinds.has(event.kind) ||
      (Array.isArray(event.tags) && event.tags.some((tag) => tag[0] === 'e' && targets.has(tag[1])))
    const hold = Number(options['refuse-hold'] ?? 0)
    report.refused = []
    // The writes this run spoils, and whether the relay answered 401 to any other.
    const forced = new WeakSet()
    let refusedForReal = false
    context.on('response', (r) => {
      if (r.status() === 401 && new URL(r.url()).pathname.endsWith('/events') && !forced.has(r.request())) refusedForReal = true
    })
    await context.route(
      (url) => url.pathname.endsWith('/events'),
      async (route) => {
        const request = route.request()
        let event = null
        try {
          event = request.method() === 'POST' ? JSON.parse(request.postData() ?? '') : null
        } catch {}
        if (!event || !matches(event)) return route.continue()
        forced.add(request)
        const at = Date.now()
        if (hold) await new Promise((done) => setTimeout(done, hold))
        const response = await route.fetch({ postData: JSON.stringify({ ...event, content: `${event.content}.` }) })
        const body = await response.text()
        report.refused.push({ at, kind: event.kind, id: event.id, status: response.status(), body: body.slice(0, 300) })
        return route.fulfill({ response, body })
      },
    )
    // The app reports a refused write to Estiva ID's /report, which passes it to Sentry. The run made this refusal, so
    // its report is kept in `report.heldReports` and never sent: 150 of them read as "a save as the agent is refused
    // (http-401)" and were filed as bugs in all three apps (PEE-116, SHI-94). A spoiled body gets a 401, so any other
    // code is still sent, and so is every 401 once the relay has given one to a write the run did not spoil.
    report.heldReports = []
    await context.route(
      (url) => url.origin === idOrigin.origin && url.pathname === '/report',
      (route) => {
        let sent = null
        try {
          sent = JSON.parse(route.request().postData() ?? '')
        } catch {}
        const ours = sent?.how === 'refused' && sent.named === 'http-401' && report.refused.some(({ status }) => status === 401) && !refusedForReal
        if (!ours) return route.fallback()
        report.heldReports.push({ at: Date.now(), named: sent.named, screen: sent.screen })
        return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } })
      },
    )
  }

  // PROBE_HOOK=<url>: `window.__probeHook(query)` GETs `<url><query>` from node and returns the text, for a run
  // that needs another process mid-way (probe-switch's QA-2 post). A page fetch of 127.0.0.1 is blocked by Chromium.
  if (process.env.PROBE_HOOK) await page.exposeFunction('__probeHook', (query) => fetch(`${process.env.PROBE_HOOK}${query}`).then((r) => r.text()))
  // `await __probeIdDown(true)` in an `--eval`: every page's fetches to Estiva ID fail as with no network, until
  // `__probeIdDown(false)` (AUT-3's offline open). `/sign` goes with it, so the relay cannot be read either.
  // Navigations still pass, so a page that leaves for Estiva ID shows in `pages`.
  let idDown = false
  await context.exposeBinding('__probeIdDown', (_source, on) => {
    idDown = Boolean(on)
    return idDown
  })
  await context.route(
    (url) => url.origin === idOrigin.origin,
    (route) => (idDown && !route.request().isNavigationRequest() ? route.abort('internetdisconnected') : route.fallback()),
  )
  await profiled(page)
  await wantedServed()
  await page.goto(new URL(options.url, options.base).href)
  report.signedIn = await signedIn(page)
  report.url = page.url()
  // `--start signed-out`: a sign-in the run started already ended (`--last-used-ago`) lands on the sign-in screen,
  // and that screen is what the steps check.
  if (!report.signedIn && options.start !== 'signed-out') {
    // On the Continue card, the kept profile no longer holds the key (Estiva ID moved or wiped it): the next run makes
    // a new one.
    if (keyed && new URL(report.url).origin === idOrigin.origin && new URL(report.url).pathname.startsWith('/unlock')) {
      forgetKeyProfile(options.as)
      throw new Error(`not signed in: the key profile for ${options.as} holds no key any more and was removed; run again to make a new one`)
    }
    throw new Error(`not signed in; ended on ${report.url}`)
  }

  await noteVersion(page, report)

  for (const [step, value] of steps) {
    const entry = { [step]: value, ...(profileOf.has(page) ? { profile: profileOf.get(page) } : {}) }
    report.steps.push(entry)
    // PROBE_TRACE=1: each step on stderr as it starts, so a run that hangs says where.
    if (process.env.PROBE_TRACE) console.error(`${new Date().toISOString()} ${step} ${String(value).slice(0, 80)}`)
    try {
      // --tab <path>: close this tab and open Peek at <path> in a new one, in the same browser — what is kept on
      // the device survives, and a per-tab session does not. Later steps act in the new tab. Only its errors are
      // watched: `report.sockets`, `--net` and a `--cpu` session stay with the first tab.
      // --also <path>: the same, but the first tab stays open; --switch <any> acts in the other one again. Both
      // record `documents`, every page the new tab loaded on its way in — an Estiva ID `/authorize` among them is a
      // sign-in the tab had to do (PEE-3), by origin and path only, since the query carries the PKCE state.
      // --window <path>: like --also, but the page opens it — `window.open` with `noopener`, so it starts with no
      // copy of this tab's sessionStorage, as a window the person opens does. Its first page is not in `documents`:
      // that request is issued before its frame exists.
      if (step === 'tab' || step === 'also' || step === 'window') {
        const from = new URL(page.url()).origin
        // With the files served from a local build the browser keeps no page: every tab is that build's.
        if (step === 'tab' && !process.env.PROBE_SERVE) entry.kept = await keptVersion(page)
        if (step === 'tab') servedAfterTab()
        const opened = step === 'window' ? context.waitForEvent('page') : null
        if (opened) await page.evaluate((path) => void window.open(path, '_blank', 'noopener,popup,width=1280,height=800'), value)
        const next = opened ? await opened : await context.newPage()
        watchErrors(next)
        const documents = loadedBy(next)
        if (step === 'tab') await page.close()
        else other = page
        page = next
        if (!opened) await profiled(page)
        if (!opened) await page.goto(new URL(value, options.base).href)
        entry.result = await signedIn(page, value)
        // Copied when the tab is signed in: what it loaded on the way in, not what a later step makes it load.
        entry.documents = [...documents]
        if (!entry.result) throw new Error(`not signed in; ended on ${page.url()}`)
        await noteVersion(page, entry)
        // Another app's page, or one that is not the app, names no version to compare.
        if (entry.kept && entry.version && new URL(page.url()).origin === from && entry.version !== entry.kept) throw new Error(`the new tab runs ${entry.version}, not the kept ${entry.kept}: a release landed, run again`)
      } else if (step === 'follow') {
        // --follow <expr>: run <expr> in the page — a click on a link that opens a new tab, like Peek's "Open ↗" —
        // and act in the tab it opens from then on, whatever its origin. Not checked for a sign-in: the other app's
        // own sign-in is part of what app-speed.mjs measures.
        entry.clickedAt = Date.now()
        opener = page
        ;[page] = await Promise.all([context.waitForEvent('page', { timeout: 10000 }), page.evaluate(value)])
        watchErrors(page)
        await page.waitForLoadState('domcontentloaded')
        entry.result = page.url()
        await noteVersion(page, entry)
      } else if (step === 'reload') {
        // --reload <any>: the browser's reload of this tab, as a person presses it — same tab, same sessionStorage,
        // and every page's --init script again. Signed in again before the next step, like --tab.
        servedAfterTab()
        await page.reload()
        entry.result = await signedIn(page, page.url())
        if (!entry.result) throw new Error(`not signed in after the reload; ended on ${page.url()}`)
        await noteVersion(page, entry)
      } else if (step === 'back') {
        // --back <any>: close this tab and act again in the tab that opened it with --follow, which stayed open all
        // along — a person closing the Leaf tab and clicking "Open ↗" in Peek again, with no second Peek tab reading.
        if (!opener || opener.isClosed()) throw new Error('--back needs a tab opened with --follow, its opener still open')
        if (!process.env.PROBE_SERVE) entry.kept = await keptVersion(page)
        servedAfterTab()
        await page.close()
        page = opener
        opener = null
        await page.bringToFront()
        entry.result = page.url()
      } else if (step === 'switch') {
        if (!other) throw new Error('--switch needs a tab opened with --also')
        ;[page, other] = [other, page]
        await page.bringToFront()
        entry.result = page.url()
      } else entry.result = await run(page, step, value)
    } catch (error) {
      entry.error = String(error.message ?? error).split('\n')[0]
      // What could have been clicked or filled instead — cheaper than a screenshot.
      if (step === 'click' || step === 'fill') entry.available = await controls(page).catch(() => [])
      break
    }
  }
  report.url = page.url()
  // A tab opened by --follow may have been on its way through Estiva ID when it was first looked at.
  await noteVersion(page, report)
} catch (error) {
  report.failure = String(error.message ?? error).split('\n')[0]
} finally {
  await Promise.all(profiles.map((save) => save()))
  if (process.env.PROBE_CHROME_TRACE) await browser.stopTracing()
  if (browser) await browser.close()
  else await context?.close().catch(() => {})
  if (profile) rmSync(profile, { recursive: true, force: true })
}
if (net) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(options.net, JSON.stringify(net))
}
// A page that logs the same error on every render would otherwise drown the result.
report.errorCount = report.errors.length
report.errors = [...new Set(report.errors)].slice(0, 10)
// Exit once the report is written: to a pipe, process.exit straight after console.log cuts a large one short (desk-reopen).
process.stdout.write(JSON.stringify(report, null, 2) + '\n', () => process.exit(report.failure || report.steps.some((s) => s.error) ? 1 : 0))

async function run(page, step, value) {
  switch (step) {
    case 'eval':
      return page.evaluate(async (source) => {
        // Indirect eval: the expression sees the page's globals, not this function's scope.
        const result = await (0, eval)(source)
        return result === undefined ? null : JSON.parse(JSON.stringify(result))
      }, value)
    case 'until':
      await page.waitForFunction(
        (source) => {
          try {
            return Boolean((0, eval)(source))
          } catch {
            return false
          }
        },
        value,
        { timeout, polling: 500 },
      )
      return true
    case 'wait':
      await page.waitForTimeout(Number(value))
      return true
    case 'click': {
      const name = { name: value }
      await page
        .getByRole('button', name)
        .or(page.getByRole('link', name))
        .or(page.getByRole('tab', name))
        .or(page.getByRole('menuitem', name))
        .or(page.getByRole('option', name))
        .first()
        .click({ timeout })
      return page.url()
    }
    case 'fill': {
      const at = value.indexOf('=')
      if (at === -1) throw new Error('--fill takes label=text')
      const [label, text] = [value.slice(0, at), value.slice(at + 1)]
      await page
        .getByLabel(label)
        .or(page.getByPlaceholder(label))
        .or(page.getByRole('textbox', { name: label }))
        .first()
        .fill(text, { timeout })
      return true
    }
    case 'press':
      await page.keyboard.press(value)
      return true
    // Key by key into whatever has focus, so an editor sees "@" and opens its suggestions.
    case 'type':
      await page.keyboard.type(value, { delay: 30 })
      return true
    // The real pointer over the first match: what draws a control that exists only under the pointer.
    case 'hover':
      await page.locator(value).first().hover({ timeout })
      return true
    case 'tap':
      // A finger, not a mouse: touch events only, so a behaviour that passes on hover or click can still fail here (WHA-4).
      await page.locator(value).first().tap({ timeout })
      return true
    case 'drag': {
      const at = value.indexOf('=>')
      if (at === -1) throw new Error('--drag takes "<from css> => <to css>"')
      const [from, to] = [value.slice(0, at).trim(), value.slice(at + 2).trim()]
      // A person's drag: down on the source, ten moves to the target's lower edge, up — as the Storybook check that passed.
      // Against ship.estiva.app both this and dragTo hang at the first move after down (RIC-18, 5 October); there, dispatch
      // dragstart/dragover/drop with --eval instead (~/ric18-scratch/prod-drop.sh).
      const a = await page.locator(from).first().boundingBox({ timeout })
      const b = await page.locator(to).first().boundingBox({ timeout })
      if (!a || !b) throw new Error(`--drag: ${a ? to : from} is not on screen`)
      const [x, y] = [a.x + a.width / 2, a.y + a.height / 2]
      const drag = (async () => {
        await page.mouse.move(x, y)
        await page.mouse.down()
        for (let i = 1; i <= 10; i++) await page.mouse.move(x + 40 + i * 10, y + ((b.y + b.height - 3 - y) * i) / 10)
        await page.mouse.up()
      })()
      // The mouse takes no timeout, and a hung drag would otherwise hold the run — and its one JSON — for ever.
      let timer
      await Promise.race([drag, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`--drag did not finish in ${timeout}ms`)), timeout)))])
      clearTimeout(timer)
      return true
    }
    case 'relogin':
      return relogin()
    // `--screenshot <file>@<css>` crops to the first match, for a picture of one part on a PR.
    case 'screenshot': {
      const at = value.indexOf('@')
      if (at === -1) await page.screenshot({ path: value })
      else await page.locator(value.slice(at + 1)).first().screenshot({ path: value.slice(0, at), timeout })
      return at === -1 ? value : value.slice(0, at)
    }
    // `--cpu start` starts the page's CPU profiler; `--cpu <file>` stops it and writes a .cpuprofile there (OPT-6).
    case 'cpu': {
      cdp ??= await page.context().newCDPSession(page)
      if (value === 'start') {
        await cdp.send('Profiler.enable')
        await cdp.send('Profiler.setSamplingInterval', { interval: 100 })
        await cdp.send('Profiler.start')
        return 'started'
      }
      const { profile } = await cdp.send('Profiler.stop')
      const { writeFileSync } = await import('node:fs')
      writeFileSync(value, JSON.stringify(profile))
      return value
    }
  }
}

/** The accessible names of the visible controls, as `--click` and `--fill` match them. */
function controls(page) {
  return page.evaluate(() => {
    const seen = new Set()
    for (const el of document.querySelectorAll('button, a[href], [role=tab], [role=menuitem], [role=option], textarea, input, [contenteditable=true]')) {
      if (!el.checkVisibility?.()) continue
      const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.textContent || '').trim().replace(/\s+/g, ' ')
      if (name) seen.add(`${el.matches('textarea, input, [contenteditable=true]') ? 'field' : 'control'}: ${name.slice(0, 60)}`)
    }
    return [...seen].slice(0, 60)
  })
}

/**
 * Wait for the silent boot to land back on the app holding a token. The keys
 * are the identity package's, under each app's own prefix: Peek's
 * `peek.estivaId` in `sessionStorage`, Ship's `ship.estiva-id` in
 * `localStorage` (Ship's `src/auth/estivaId.ts`). Knowing only Peek's made
 * `--base https://ship.estiva.app` report signed out and stop before its first
 * step, though Ship had signed in (RIC-13). Leaf repeated it with
 * `leaf.estiva-id`, so any `<app>.estiva-id` key in `localStorage` counts: it
 * is what `create-estiva-app` scaffolds, so the next app is covered too.
 */
/** The version a tab says it runs; `null` for an app that does not say. */
function versionOf(page) {
  return page.evaluate(() => document.querySelector('meta[name=app-version]')?.content ?? null).catch(() => null)
}

/** `PROBE_VERSION`'s app and commit, or nothing. */
function wantedVersion() {
  if (!process.env.PROBE_VERSION) return null
  const [app, commit] = process.env.PROBE_VERSION.split('=')
  if (!app || !/^[0-9a-f]{7,40}$/.test(commit ?? '')) throw new Error('PROBE_VERSION is <app>=<commit>, such as leaf=7ed1416')
  return { origin: `https://${app}.estiva.app`, commit }
}

/** Waits until the server has the wanted version: a run's browser keeps nothing yet, so its first tab opens on that one. */
async function wantedServed() {
  const wanted = wantedVersion()
  if (!wanted) return
  let served
  for (const until = Date.now() + 60_000; Date.now() < until; await new Promise((done) => setTimeout(done, 3000))) {
    served = await fetch(`${wanted.origin}/version.json`, { cache: 'no-store' }).then((r) => r.json()).then((j) => j.commit, () => null)
    if (served?.startsWith(wanted.commit)) return
  }
  throw new Error(`${wanted.origin} serves ${served ?? 'no version'}, not ${wanted.commit}`)
}

/** Writes the version a tab runs into `entry`, and fails when it is not the one the run was asked to check. */
async function noteVersion(page, entry) {
  const version = await versionOf(page)
  if (version) entry.version = version
  const wanted = wantedVersion()
  if (version && wanted && new URL(page.url()).origin === wanted.origin && !version.startsWith(wanted.commit)) throw new Error(`the tab runs ${version}, not ${wanted.commit}`)
}

/**
 * The version the device keeps, once it is the one this tab runs: only then does the next tab open from it, as a person's
 * does. `null` for an app that keeps no page; fails when it was not kept within 20 s, since a reopen would then be timed
 * from the server.
 */
async function keptVersion(page) {
  const version = await versionOf(page)
  if (!version) return null
  const kept = await page.evaluate(async (name) => {
    for (const until = Date.now() + 20_000; Date.now() < until; await new Promise((done) => setTimeout(done, 100))) {
      const worker = await navigator.serviceWorker.getRegistration()
      if (worker?.active?.state !== 'activated' || worker.installing || worker.waiting) continue
      const set = (await caches.keys()).find((key) => key.startsWith(name))
      if (set && (await (await caches.open(set)).match('/index.html'))) return true
    }
    return false
  }, `kept-page:${version.slice(0, 12)}-`)
  if (!kept) throw new Error(`the device did not keep ${version} within 20 s: the next tab would open from the server`)
  return version
}

/** `path` may be another app's address (app-speed --with-peek opens Peek beside Ship): signed in at its own origin. */
async function signedIn(page, path) {
  const base = new URL(path ?? options.base, options.base).origin
  try {
    await page.waitForFunction(
      (origin) =>
        location.origin === origin &&
        location.pathname !== '/auth/callback' &&
        // Peek's session moved from sessionStorage to localStorage with PEE-3; either counts, so the probe reads
        // a build from before it as well.
        [sessionStorage, localStorage].some((store) =>
          Object.keys(store).some((key) => /^[a-z0-9-]+\.estiva-?id\b/i.test(key) && /token/i.test(key)),
        ),
      base,
      { timeout, polling: 250 },
    )
    return true
  } catch {
    return false
  }
}

async function sessionFor(as) {
  if (options.session) return JSON.parse(readFileSync(options.session, 'utf8'))
  const qa = /^qa([123])$/.exec(as)
  if (!qa) fail(`--as ${as} needs --session <file>; only qa1, qa2 and qa3 sign in by themselves`)
  const envFile = join(homedir(), '.estiva-qa.env')
  if (!process.env[`QA${qa[1]}_EMAIL`] && existsSync(envFile)) process.loadEnvFile(envFile)
  const response = await fetch(new URL('/auth/test-login', options.id), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // `--tapped-ago` / `--last-used-ago` <seconds> start the sign-in that much older (estiva-id#84), for the 7- and
    // 14-day ends: a sign-in whose end is a minute away, then a wait, is an ended one the app still holds.
    body: JSON.stringify({
      email: process.env[`QA${qa[1]}_EMAIL`],
      secret: process.env[`QA${qa[1]}_SECRET`],
      ...(options['tapped-ago'] ? { tapped_ago_seconds: Number(options['tapped-ago']) } : {}),
      ...(options['last-used-ago'] ? { last_used_ago_seconds: Number(options['last-used-ago']) } : {}),
    }),
  })
  const body = await response.json().catch(() => ({}))
  if (response.status !== 200) fail(`test-login ${response.status}: ${JSON.stringify(body)}`)
  return body
}

/**
 * Peek's slot version key and value, read from `src/nostr/readState.ts`: a slot planted without the version the bundle
 * writes is moved to a new random id on load (`loadSlotIdentity`, ACT-7), so every run would mint a slot again. Read
 * from the source, not copied, so a new version moves the probe with it; a rename fails the run here, not silently.
 */
function peekSlotVersion() {
  const source = readFileSync(new URL('../src/nostr/readState.ts', import.meta.url), 'utf8')
  const key = /export const SLOT_VERSION_STORAGE_KEY = '([^']+)'/.exec(source)?.[1]
  const value = /export const SLOT_VERSION = '([^']+)'/.exec(source)?.[1]
  if (!key || !value) fail('probe: SLOT_VERSION_STORAGE_KEY / SLOT_VERSION not found in src/nostr/readState.ts; pin the read-state slot version by hand')
  return { [key]: value }
}

/** One read-state slot per identity and app, the same every run (see "Read-state slot"). */
function pinnedSlots(pubkey, base) {
  const hex = (label) => createHash('sha256').update(`probe-read-state:${label}:${pubkey}`).digest('hex')
  return {
    // Every app a tab may open, not only --base: a Peek tab beside Ship (app-speed --with-peek) would otherwise mint a
    // fresh slot under the person's key each run.
    origins: [new URL(base).origin, 'https://peek.estiva.app', 'https://ship.estiva.app'],
    slots: {
      'estiva-peek:read-state-slot': { slotId: hex('peek').slice(0, 32), clientId: `peek-${hex('peek-client').slice(0, 8)}` },
      'ship.readstate.slot': { slotId: hex('ship').slice(0, 32), clientId: `ship-${hex('ship-client').slice(0, 8)}` },
    },
    // Planted with Peek's slot, so the bundle keeps it rather than moving it to a fresh id.
    beside: { 'estiva-peek:read-state-slot': peekSlotVersion() },
  }
}

/** Runs in the page, before the app: plant the slots unless the app already holds one, each with what it needs beside it. */
function pinReadStateSlot({ origins, slots, beside }) {
  if (!origins.includes(location.origin)) return
  for (const [key, identity] of Object.entries(slots)) {
    if (localStorage.getItem(key)) continue
    localStorage.setItem(key, JSON.stringify(identity))
    for (const [extra, value] of Object.entries(beside[key] ?? {})) localStorage.setItem(extra, value)
  }
}

function fail(message) {
  console.error(message)
  process.exit(2)
}
