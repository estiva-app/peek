// Init script for probe.mjs --init (app-speed.mjs, "Apps read only what they show"): records, from a Leaf, Ship or
// Peek page's first byte, every relay read (HTTP /query, /events, /count: path, status, ms, bytes, kinds answered),
// the socket frames sent, anything the relay refused (a CLOSED, a NOTICE, an OK false, an HTTP 429, a rate-limit
// answer), when each awaited text was first on screen and when the page first had no placeholder outside the sidebar.
// Times are performance.now() of this document. app-speed.mjs puts `window.__spAwait` ([hostRe, pathRe, texts][]) in
// front of this file; a text is a string, or `{ re }` for a regular expression. Every page-open timing the app posts
// to Estiva ID's /timing is kept in `__sp.timings` and answered here with a 204, never sent: a kit that needs the
// timing to reach Sentry must not load this file.
;(() => {
  if (!/^(leaf|ship|peek)\.estiva\.app$/.test(location.hostname)) return
  const now = () => Math.round(performance.now())
  const sp = (window.__sp = { href: location.href, origin: performance.timeOrigin, ws: [], http: [], refusals: [], marks: {}, placeholders: [] })
  // Every stretch of 50 ms or more in which the page could not respond, as [started, ms] (EVE-10): an answer that
  // arrives in one waits for its end, and looks like a slow relay. Null where the browser does not report them.
  sp.freezes = null
  if (PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')) {
    sp.freezes = []
    new PerformanceObserver((list) => {
      for (const frame of list.getEntries()) sp.freezes.push([Math.round(frame.startTime), Math.round(frame.duration)])
    }).observe({ type: 'long-animation-frame', buffered: true })
  }
  // The first document of this tab's sign-in: Estiva ID bounces the app to its origin twice, and the wait a person
  // sees starts at the first one.
  // A reload keeps the tab's sessionStorage but starts a new wait: its own document is the first (leaf-*-reload).
  try {
    const reloaded = performance.getEntriesByType('navigation')[0]?.type === 'reload'
    if (reloaded || !sessionStorage.getItem('sp.first')) sessionStorage.setItem('sp.first', String(performance.timeOrigin))
    sp.first = Number(sessionStorage.getItem('sp.first'))
  } catch {
    sp.first = performance.timeOrigin
  }
  // After a sign-in bounce the document starts at /?code= and the app routes on the client: the texts follow the
  // path the page is on now.
  // A move inside the app (`sp.move`) waits on the texts it names: a file opened in Peek's Desk keeps the Desk's path.
  const awaited = () => sp.moveTexts ?? (window.__spAwait ?? []).find(([h, p]) => new RegExp(h).test(location.hostname) && new RegExp(p).test(location.pathname))?.[2] ?? []
  const key = (t) => (typeof t === 'string' ? t : `/${t.re}/`)
  const shows = (text, t) => (typeof t === 'string' ? text.includes(t) : new RegExp(t.re).test(text))
  const refused = (text) => /rate.?limit|too many|slow down/i.test(text)
  // The relay failing to answer at all, not refusing a quota: a busy database shows as "no community is configured"
  // (a 404), a 500 or 503, a socket that never opens, or a subscription closed with an error (APP-9).
  sp.failed = []
  const failedAnswer = (text) => /no community|busy|internal|failed|error:/i.test(text) && !refused(text)
  const relay = (h) => /estiva\.estiva\.app$/.test(h.host)
  // A query body as each filter's kinds and its other keys, a list key by its count: "1851 #a×412".
  const shapeOf = (body) => {
    try {
      const filters = JSON.parse(body)
      return (Array.isArray(filters) ? filters : [filters])
        .map((f) => [(f.kinds ?? []).join(','), ...Object.entries(f).filter(([k]) => k !== 'kinds').map(([k, v]) => (Array.isArray(v) ? `${k}×${v.length}` : `${k}=${v}`))].join(' '))
        .join(' | ')
    } catch {
      return undefined
    }
  }

  // Every question over the relay's socket, with what it was answered (desk-reopen, 46c5d0aa): the socket carries most
  // of a Peek open, and the HTTP counts above miss it. One row per REQ: its filter, the bytes and events that came for
  // it, and when its EOSE came (`done`); `sp.socket` sums every frame both ways.
  sp.subs = []
  sp.socket = { in: 0, out: 0, lastIn: null, times: [] }

  // What a copy on the device would hold after this open (a `-reopen` leg's `__spWatch` only): every event answered,
  // a replaceable one by its coordinate as the copy keeps it (platform event-snapshot.ts replaceableKey), and every
  // distinct `#d` filter asked, the most answered lists the copy would remember. Hashed, so a report stays small and
  // app-speed.mjs can join six screens' sets.
  const hash = (text) => {
    let a = 0xdeadbeef, b = 0x41c6ce57
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      a = Math.imul(a ^ c, 2654435761)
      b = Math.imul(b ^ c, 1597334677)
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
  }
  sp.kept = new Set()
  sp.lists = new Set()
  const keep = (event) => {
    if (!window.__spWatch || !event || typeof event !== 'object') return
    const { kind } = event
    const d = (event.tags ?? []).find((t) => t[0] === 'd')?.[1] ?? ''
    const coordinate = kind === 0 || kind === 3 || (kind >= 10000 && kind < 20000) ? `${kind}:${event.pubkey}` : kind >= 30000 && kind < 40000 ? `${kind}:${event.pubkey}:${d}` : null
    sp.kept.add(hash(coordinate ?? event.id))
  }
  const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).sort().join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${k}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v))
  const asked = (filters) => {
    if (!window.__spWatch) return
    // Only a `#d` list is one the copy remembers as answered (event-snapshot.ts listShape).
    for (const f of filters) if (f && typeof f === 'object' && Array.isArray(f['#d'])) sp.lists.add(hash(canonical(f)))
  }
  let sockets = 0
  const NativeWS = window.WebSocket
  /*
    The squeeze (app-speed --squeeze, THE-15): the relay's quota is the person's, so another app of theirs (Ship, a
    second device, the agent acting as them) spends it unseen. `__spSqueezeNow(n)` asks `n` throwaway questions on
    this document's signed-in relay socket, as such an app would just before the reopen. Their answers never reach
    the app. What it sent is kept in localStorage, and the next document reports it as `squeeze`, with how long
    before that document it went out.
  */
  try {
    const before = JSON.parse(localStorage.getItem('sp.squeezed') ?? 'null')
    if (before) sp.squeeze = { ...before, msBefore: Math.round(sp.origin - before.wallAt) }
  } catch {}
  const SQUEEZE_SUB = 'sp-squeeze-'
  const relaySockets = []
  // `forMs`: again every 2 s for that long, so the allowance stays spent past the relay's 5 s window (LEAFO-7).
  window.__spSqueezeNow = (n, forMs = 0, own = undefined) => {
    const socket = own ?? relaySockets.filter((s) => s.__spAuthed && s.readyState === NativeWS.OPEN).pop()
    if (!socket) return 'no signed-in relay socket'
    const squeeze = { n, sent: 0, answered: 0, refused: 0, wallAt: performance.timeOrigin + performance.now() }
    socket.__spSqueeze = squeeze
    const spend = () => {
      for (let i = 0; i < n && socket.readyState === NativeWS.OPEN; i++) {
        NativeWS.prototype.send.call(socket, JSON.stringify(['REQ', `${SQUEEZE_SUB}${squeeze.sent}`, { kinds: [0], authors: ['0'.repeat(64)], limit: 1 }]))
        squeeze.sent++
      }
    }
    spend()
    const until = performance.now() + forMs
    const again = forMs && setInterval(() => (performance.now() < until ? spend() : clearInterval(again)), 2000)
    const save = () => localStorage.setItem('sp.squeezed', JSON.stringify(squeeze))
    save()
    socket.__spSqueezeSave = save
    return `sent ${squeeze.sent}`
  }
  const squeezed = (text) => typeof text === 'string' && text.startsWith('[') && text.includes(`"${SQUEEZE_SUB}`)
  const hidden = new WeakMap()
  const hide = (listener) => {
    if (!hidden.has(listener)) {
      hidden.set(listener, function (e) {
        if (squeezed(e.data)) return
        return typeof listener === 'function' ? listener.call(this, e) : listener.handleEvent(e)
      })
    }
    return hidden.get(listener)
  }
  window.WebSocket = class extends NativeWS {
    constructor(...args) {
      super(...args)
      sp.ws.push({ at: now(), dir: 'open', url: String(args[0]).slice(0, 80) })
      const toRelay = relay(new URL(String(args[0])))
      this.__spSubs = new Map()
      this.__spRelay = toRelay
      this.__spN = ++sockets
      if (toRelay) relaySockets.push(this)
      let opened = false
      this.addEventListener('open', () => (opened = true))
      this.addEventListener('close', (e) => {
        if (!opened && toRelay) sp.failed.push({ at: now(), via: 'ws-upgrade', code: e.code })
      })
      // The recorder's own listener sees the squeeze's answers too: past the hiding below.
      NativeWS.prototype.addEventListener.call(this, 'message', (e) => {
        const text = String(e.data)
        if (toRelay && squeezed(text)) {
          const [verb, sub] = JSON.parse(text)
          const squeeze = this.__spSqueeze
          if (squeeze && verb === 'EOSE') squeeze.answered++, NativeWS.prototype.send.call(this, JSON.stringify(['CLOSE', sub]))
          if (squeeze && verb === 'CLOSED' && refused(text)) squeeze.refused++
          this.__spSqueezeSave?.()
          return
        }
        if (toRelay && this.__spAuth && text.startsWith(`["OK","${this.__spAuth}",true`)) {
          this.__spAuthed = true
          // `--squeeze-leaf <n>@<ms>` (LEAFO-7): on every Leaf page load after the first, the allowance is spent on Leaf's
          // own socket before Leaf's first question, and kept spent for <ms>: its catch-up is refused, whatever the
          // relay's 5 s window was doing. Spent from another tab, it depends on where in the window the reopen falls.
          const own = window.__spSqueezeLeaf
          if (own && /^leaf\./.test(location.hostname)) {
            if (localStorage.getItem('sp.leafSeen')) window.__spSqueezeNow(own.n, own.forMs, this)
            localStorage.setItem('sp.leafSeen', '1')
          }
        }
        if (toRelay) {
          sp.socket.in += text.length
          sp.socket.lastIn = now()
          if (window.__spWatch) sp.socket.times.push(sp.socket.lastIn)
          // ["EVENT","<sub>",…] / ["EOSE","<sub>"] / ["CLOSED","<sub>",…]: the verb and the sub id, without parsing the event.
          const verb = text.slice(2, text.indexOf('"', 2))
          const from = text.indexOf('"', text.indexOf(',') + 1)
          const sub = this.__spSubs.get(text.slice(from + 1, text.indexOf('"', from + 1)))
          if (sub && verb === 'EVENT') {
            sub.bytes += text.length
            sub.events++
            if (window.__spWatch) {
              try {
                keep(JSON.parse(text)[2])
              } catch {}
            }
          }
          // A catch-up's rounds (NIP-77, THE-6): its bytes are the question's; an error ends it.
          if (sub && (verb === 'NEG-MSG' || verb === 'NEG-ERR')) sub.bytes += text.length
          if (sub && verb === 'NEG-ERR' && sub.done === null) sub.done = now(), (sub.closed = text.slice(0, 160))
          if (sub && verb === 'EOSE' && sub.done === null) sub.done = now()
          // A refused or closed question is over, not answered: the summary counts it as unanswered.
          if (sub && verb === 'CLOSED' && sub.done === null) sub.done = now(), (sub.closed = text.slice(0, 160))
        }
        const type = /^\["([\w-]+)"/.exec(text)?.[1]
        // A refused comparison answers NEG-ERR, not CLOSED (SPD-7): counted as a refusal too.
        if (type === 'CLOSED' || type === 'NOTICE' || type === 'NEG-ERR' || (type === 'OK' && /^\["OK",[^,]+,false/.test(text))) {
          sp.ws.push({ at: now(), dir: 'in', type, body: text.slice(0, 200) })
          if (refused(text)) sp.refusals.push({ at: now(), via: 'ws', body: text.slice(0, 200) })
          if (type !== 'OK' && failedAnswer(text)) sp.failed.push({ at: now(), via: 'ws', body: text.slice(0, 200) })
        }
      })
    }
    // The app never sees the squeeze's answers, however it listens.
    addEventListener(type, listener, options) {
      return super.addEventListener(type, type === 'message' && this.__spRelay && listener ? hide(listener) : listener, options)
    }
    removeEventListener(type, listener, options) {
      return super.removeEventListener(type, type === 'message' && listener && hidden.has(listener) ? hidden.get(listener) : listener, options)
    }
    get onmessage() {
      return this.__spOnMessage ?? null
    }
    set onmessage(listener) {
      this.__spOnMessage = listener
      super.onmessage = listener && this.__spRelay ? hide(listener) : listener
    }
    send(data) {
      const text = String(data)
      // NIP-77's verbs have a hyphen: NEG-OPEN, NEG-MSG, NEG-CLOSE.
      const type = /^\["([\w-]+)"/.exec(text)?.[1] ?? '?'
      if (type === 'AUTH' && this.__spRelay) {
        try {
          this.__spAuth = JSON.parse(text)[1].id
        } catch {}
      }
      sp.ws.push({ at: now(), dir: 'out', type, bytes: text.length })
      if (this.__spRelay) {
        sp.socket.out += text.length
        if (type === 'REQ' || type === 'NEG-OPEN') {
          try {
            const frame = JSON.parse(text)
            // A NEG-OPEN is one question, the relay meters it as one REQ: its filter, then the client's first message.
            asked(type === 'REQ' ? frame.slice(2) : [frame[2]])
            const filters = JSON.stringify(type === 'REQ' ? frame.slice(2) : [frame[2]])
            const shape = shapeOf(filters)?.slice(0, 400)
            const sub = { via: 'ws', socket: this.__spN, sub: frame[1], at: now(), filter: filters.slice(0, 2000), shape: type === 'REQ' ? shape : `NEG ${shape}`, out: text.length, bytes: 0, events: 0, done: null }
            this.__spSubs.set(frame[1], sub)
            sp.subs.push(sub)
          } catch {}
        }
        // The client closes a catch-up once it knows the difference: that is its answer.
        if (type === 'NEG-CLOSE') {
          try {
            const sub = this.__spSubs.get(JSON.parse(text)[1])
            if (sub && sub.done === null) sub.done = now()
          } catch {}
        }
        if (type === 'NEG-MSG') {
          try {
            const sub = this.__spSubs.get(JSON.parse(text)[1])
            if (sub) sub.out += text.length
          } catch {}
        }
      }
      return super.send(data)
    }
  }

  // The app's own page-open timing (EVE-6): every body its timer posts to Estiva ID's /timing, kept here with when it
  // was posted, and never sent. Estiva ID takes at most 300 timings an hour from one person and 1,000 from one app: a
  // kit run of five runs a leg, as Miky, would spend the allowance his and everyone's real opens are counted from.
  sp.timings = []
  const nativeFetch = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input), location.href)
    const method = init?.method || (typeof input === 'object' && input.method) || 'GET'
    if (method === 'POST' && /^id\.estiva\.app$/.test(url.host) && url.pathname === '/timing') {
      try {
        sp.timings.push({ at: now(), ...JSON.parse(init.body) })
      } catch {
        sp.timings.push({ at: now(), unreadable: true })
      }
      return new Response(null, { status: 204 })
    }
    const entry = { at: now(), method, host: url.host, path: url.pathname }
    // What was asked, so the biggest reads name their filter (TEA-5's 44 MB read).
    if (typeof init?.body === 'string') entry.filter = init.body.slice(0, 2000)
    // Each filter's kinds and how many values each tag names, whole: a long filter's tail is past the 2000 kept above (ISS-6).
    if (typeof init?.body === 'string') entry.shape = shapeOf(init.body)
    sp.http.push(entry)
    try {
      const response = await nativeFetch(input, init)
      entry.status = response.status
      entry.ms = now() - entry.at
      if (response.status === 429) sp.refusals.push({ at: now(), via: 'http', path: url.pathname })
      // A 404 is "no community" only on the relay's read doors; elsewhere (a deleted blob) it is a real answer.
      const readDoor = /\/(query|events|count)$/.test(url.pathname)
      if (relay(entry) && (response.status >= 500 || (response.status === 404 && readDoor))) sp.failed.push({ at: now(), via: 'http', path: url.pathname, status: response.status })
      // Bytes of a relay answer, read from a clone so the app's own read is untouched.
      if (readDoor) {
        entry.pending = true
        response.clone().text().then((t) => {
          entry.bytes = t.length
          entry.done = now()
          if (response.status >= 400 && refused(t)) sp.refusals.push({ at: now(), via: 'http-body', path: url.pathname, body: t.slice(0, 160) })
          try {
            const answer = JSON.parse(t)
            const kinds = {}
            for (const e of Array.isArray(answer) ? answer : answer.events ?? []) if (e && typeof e === 'object') kinds[e.kind] = (kinds[e.kind] ?? 0) + JSON.stringify(e).length
            entry.kinds = kinds
            if (/\/(query|events)$/.test(url.pathname)) {
              for (const e of Array.isArray(answer) ? answer : answer.events ?? []) keep(e)
              try {
                const body = JSON.parse(init?.body ?? 'null')
                asked(Array.isArray(body) ? body : body?.filters ?? [body])
              } catch {}
            }
          } catch {}
        }).catch(() => {}).finally(() => { entry.pending = false })
      }
      return response
    } catch (error) {
      entry.error = String(error).slice(0, 80)
      throw error
    }
  }

  const PLACEHOLDER = '[class*=animate-pulse], [aria-busy=true], [class*=skeleton], [data-skeleton]'
  let wasPlaceholder = false
  sp.placeholderWhere = []
  // The last heading before it in the page, and its own opening tag: enough to find it in the app's code.
  const placeOf = (el) => {
    const headings = [...document.querySelectorAll('main h1, main h2, main h3, main h4, main [role=heading]')]
    const before = headings.filter((h) => h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)
    const attrs = [...el.attributes].map((a) => `${a.name}="${a.value}"`).join(' ')
    const tag = `<${el.tagName.toLowerCase()}${attrs ? ` ${attrs}` : ''}>`.slice(0, 90)
    return `${before?.innerText.trim().split('\n')[0].slice(0, 40) ?? '(top)'} ${tag}`
  }
  let lastWaiting = []
  setInterval(() => {
    const body = document.body
    if (!body) return
    // The page's own text, not the sidebar's: a tree row can carry the same words before the page has drawn.
    const text = (document.querySelector('main') ?? body).innerText ?? ''
    const texts = awaited()
    for (const t of texts) if (!(key(t) in sp.marks) && shows(text, t)) sp.marks[key(t)] = now()
    // The page's own placeholders: Leaf's sidebar tree keeps some that never resolve, counted in `left`.
    const waiting = [...body.querySelectorAll(PLACEHOLDER)].filter((el) => !el.closest('aside, nav'))
    const ph = waiting.length
    if (ph && !wasPlaceholder) sp.placeholders.push([now(), 'on', ph])
    if (!ph && wasPlaceholder) sp.placeholders.push([now(), 'off'])
    wasPlaceholder = !!ph
    // Which part of the page each one holds (8f26f67d): the heading before it, logged when the set changes. Named only
    // then, so a tick that changes nothing costs the run no more than it did before.
    const outer = waiting.filter((el) => !waiting.some((other) => other !== el && other.contains(el)))
    if (outer.length !== lastWaiting.length || outer.some((el, i) => el !== lastWaiting[i])) {
      lastWaiting = outer
      const where = outer.map(placeOf).sort().join(' · ')
      if (where !== (sp.placeholderWhere.at(-1)?.[1] ?? '')) sp.placeholderWhere.push([now(), where])
    }
    const all = texts.length > 0 && texts.every((t) => key(t) in sp.marks)
    if (all && !('allTexts' in sp.marks)) sp.marks.allTexts = now()
    if (all && !ph && !('allNoPlaceholder' in sp.marks)) sp.marks.allNoPlaceholder = now()
    // The whole screen: the page's texts and no placeholder a person can see anywhere, the sidebar's included (Miky,
    // 2 Dec: a Ship screen has reopened when the page and the sidebar are both there). Only visible ones: Leaf's sidebar
    // keeps skeleton rows for good inside its closed sections (hidden="until-found", 0 px tall), which nobody sees.
    if (all && !('wholeScreen' in sp.marks)) {
      const shown = [...body.querySelectorAll(PLACEHOLDER)].filter((el) => el.checkVisibility())
      if (!shown.length) sp.marks.wholeScreen = now()
      // What it still waits for, by the words just above each: the sidebar's rows are not in `placeholderWhere`.
      const above = (el) => {
        const words = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
        words.currentNode = el
        while (words.previousNode()) if (words.currentNode.data.trim()) return words.currentNode.data.trim().slice(0, 40)
        return '(top)'
      }
      const where = [...new Set(shown.map(above))].join(' · ')
      if (where !== (sp.stillWaiting ??= []).at(-1)?.[1]) sp.stillWaiting.push([now(), where])
    }
  }, 25)

  /*
    A move inside the app (EVE-6): called just before the click that moves, it starts the clock again. The marks and
    the placeholders start over, so "text" and "ready" are the target screen's, from the move; the report counts the
    reads, the socket's bytes and the app's timing from here on. `texts` (optional) replaces the awaited texts the
    path would give.
  */
  sp.move = (texts) => {
    sp.moveAt = now()
    sp.before = { marks: sp.marks, placeholders: sp.placeholders }
    sp.marks = {}
    sp.placeholders = []
    sp.placeholderWhere = []
    wasPlaceholder = false
    lastWaiting = []
    sp.socketInAtMove = sp.socket.in
    if (texts) sp.moveTexts = texts
  }

  // When the page's own area last changed on screen, outside the sidebar (desk-reopen): a row, its text or its dot. The
  // Desk's rows are current once they stop changing, whichever read brought the last change.
  sp.changes = []
  // What each change was, for telling which read brought a late one: the row it is in, and what changed in it.
  sp.changeWhat = []
  const describe = (r) => {
    const el = r.target.nodeType === 1 ? r.target : r.target.parentElement
    // Capped before the regex: the observer runs inside the page being timed.
    const text = (node) => (node?.textContent ?? '').slice(0, 200).replace(/\s+/g, ' ').trim()
    // The nearest ancestor with a few words of its own: the row, not the whole list.
    let row = el
    while (row?.parentElement && text(row).length < 12) row = row.parentElement
    const what = r.type === 'attributes' ? `${r.attributeName}=${String(el?.getAttribute(r.attributeName)).slice(0, 60)}` : r.type
    const added = [...(r.addedNodes ?? [])].map(text).filter(Boolean).join('/').slice(0, 40)
    const removed = [...(r.removedNodes ?? [])].map(text).filter(Boolean).join('/').slice(0, 40)
    return `${what}${added ? ` +[${added}]` : ''}${removed ? ` -[${removed}]` : ''} in <${el?.tagName?.toLowerCase()}> "${text(row).slice(0, 70)}"`
  }
  // The body, not <main>: the app replaces its <main> as it routes, and an observer on the old one hears nothing.
  const inPage = (node) => {
    const el = node.nodeType === 1 ? node : node.parentElement
    return !!el?.closest('main') && !el.closest('aside, nav')
  }
  const watch = () => {
    if (!document.body) return setTimeout(watch, 50)
    new MutationObserver((records) => {
      const mine = records.filter((r) => inPage(r.target))
      if (mine.length) {
        const t = now()
        if (sp.changes.at(-1) !== t) sp.changes.push(t)
        if (sp.changeWhat.length < 200) sp.changeWhat.push({ t, what: [...new Set(mine.slice(0, 20).map(describe))].slice(0, 4) })
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'data-state', 'aria-label'] })
  }
  // Only when app-speed asks (desk-reopen's `window.__spWatch`): the other legs' pages are timed without this work.
  if (!window.__spWatch) {
    // nothing to watch
  } else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch)
  else watch()

  // ms since the last relay read started or finished: the whole load is over once this stays high.
  sp.quiet = () => (sp.http.some((h) => relay(h) && h.pending) ? 0 : now() - Math.max(0, ...sp.http.filter(relay).map((h) => h.done ?? h.at + (h.ms ?? 0))))
  // The same, counting the socket's frames too: Peek reads mostly over its socket (desk-reopen).
  sp.quietAll = () => Math.min(sp.quiet(), sp.socket.lastIn === null ? Infinity : now() - sp.socket.lastIn)
  // Every question of the open over both doors, and when the relay went quiet: the last answer before 5 s with none.
  sp.asks = () => {
    const http = sp.http.filter((h) => relay(h) && /\/(query|count)$/.test(h.path))
      .map((h) => ({ via: 'http', at: h.at, filter: h.filter, shape: h.shape?.slice(0, 400), bytes: h.bytes ?? 0, events: undefined, done: h.done ?? null, status: h.status }))
    const asks = [...sp.subs.map(({ socket, sub, out, ...rest }) => rest), ...http].sort((a, b) => a.at - b.at)
    const moments = [...sp.socket.times, ...http.filter((h) => h.done !== null).map((h) => h.done)].sort((a, b) => a - b)
    let quietAt = moments[0] ?? null
    for (const m of moments) {
      if (m - quietAt > 5000) break
      quietAt = m
    }
    const perSecond = {}
    for (const t of sp.socket.times) perSecond[Math.floor(t / 1000)] = (perSecond[Math.floor(t / 1000)] ?? 0) + 1
    return { asks, quietAt, changes: sp.changes, changeWhat: sp.changeWhat, socket: { mbIn: sp.socket.in / 1e6, mbOut: sp.socket.out / 1e6, frames: sp.socket.times.length }, framesPerSecond: perSecond }
  }
  sp.report = (label, everyRead = false) => {
    // After a move (sp.move), only what came from it: its reads, its socket, its marks on its own clock.
    const from = sp.moveAt ?? -Infinity
    const sinceMove = (t) => (sp.moveAt === undefined ? t : t - sp.moveAt)
    const reads = sp.http.filter((h) => relay(h) && h.at >= from)
    // The app's own timing of this open: a page load's first, or the first the move started.
    const app = sp.timings.find((t) => t.at >= from) ?? null
    const until = (at) => reads.filter((h) => at !== undefined && h.at <= at)
    const mb = (list) => list.reduce((n, h) => n + (h.bytes ?? 0), 0) / 1e6
    const left = { aside: 0, main: 0, other: 0 }
    for (const el of document.querySelectorAll(PLACEHOLDER)) left[el.closest('aside, nav') ? 'aside' : el.closest('main') ? 'main' : 'other']++
    const kinds = {}
    for (const h of reads) for (const [k, b] of Object.entries(h.kinds ?? {})) kinds[k] = (kinds[k] ?? 0) + b
    return JSON.stringify({
      label,
      // After a move, only what froze from the click on: the frame the click is in began just before it.
      freezes: sp.freezes?.filter(([at, ms]) => at + ms > from).map(([at, ms]) => [sinceMove(Math.max(at, from)), at + ms - Math.max(at, from)]) ?? null,
      href: location.href,
      // When this document began, on the wall clock: places a freeze in a CPU profile (app-speed-freeze.mjs).
      began: sp.origin,
      // The app's own bundle: tells a run on the old build from one on the new.
      // What this tab runs: an app that keeps its page on the device may run the version before the server's.
      version: document.querySelector('meta[name=app-version]')?.content ?? null,
      build: [...document.querySelectorAll('script[type=module][src]')].map((s) => new URL(s.src).pathname).find((p) => /assets\//.test(p)) ?? null,
      at: now(),
      texts: awaited().map(key),
      marks: Object.fromEntries(Object.entries(sp.marks).map(([k, t]) => [k, sinceMove(t)])),
      // A move has no sign-in bounce: its clock starts at the click.
      bounceMs: sp.moveAt === undefined ? Math.round(sp.origin - sp.first) : 0,
      ...(sp.moveAt === undefined ? {} : { moveAt: sp.moveAt, before: sp.before }),
      left,
      stillWaiting: sp.stillWaiting?.slice(-6).map(([t, where]) => [sinceMove(t), where]),
      placeholders: sp.placeholders.map(([t, ...rest]) => [sinceMove(t), ...rest]),
      placeholderWhere: sp.placeholderWhere.map(([t, ...rest]) => [sinceMove(t), ...rest]),
      reads: reads.length,
      mb: mb(reads),
      readsAtText: until(sp.marks.allTexts).length,
      mbAtText: mb(until(sp.marks.allTexts)),
      socketReqs: sp.ws.filter((w) => w.dir === 'out' && w.type === 'REQ' && w.at >= from).length,
      // What came over the socket, which `mb` (HTTP only) leaves out.
      mbSocket: (sp.socket.in - (sp.socketInAtMove ?? 0)) / 1e6,
      // What the app itself says this open waited on (EVE-6), and every timing it posted in this document.
      app,
      timings: sp.timings,
      // desk-reopen: every question both ways, for app-speed.mjs to find the Desk's own and when they were answered.
      ...(label.startsWith('desk-reopen') || label.endsWith('-reopen') || label.endsWith('-reload') ? { wire: sp.asks() } : {}),
      // A Ship or Leaf reopen or reload leg: what this open would put in a copy (above), and this document's start, so
      // the Peek tab's refusals can be told apart by time (app-speed.mjs --with-peek).
      ...(/^(ship|leaf)-.+-(reopen|reload)$/.test(label) ? { kept: [...sp.kept], lists: [...sp.lists], origin: sp.first } : {}),
      statuses: reads.reduce((s, h) => ({ ...s, [h.status ?? h.error ?? 'pending']: (s[h.status ?? h.error ?? 'pending'] ?? 0) + 1 }), {}),
      refusals: sp.refusals.filter((r) => r.at >= from),
      ...(sp.squeeze ? { squeeze: sp.squeeze } : {}),
      failed: sp.failed.filter((f) => f.at >= from),
      socketIn: sp.ws.filter((w) => w.dir === 'in' && w.at >= from),
      mbByKind: Object.fromEntries(Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, b]) => [k, +(b / 1e6).toFixed(2)])),
      biggest: [...reads].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)).slice(0, 3).map((h) => ({ path: h.path, bytes: h.bytes, ms: h.ms, at: h.at, filter: h.filter })),
      // Each read's filter as asked (up to the 2000 characters kept above): its heads say which part of the app asked (APP-11).
      ...(everyRead ? { everyRead: reads.map((h) => ({ path: h.path, at: h.at, ms: h.ms, bytes: h.bytes, filter: h.filter, shape: h.shape })) } : {}),
      // What the app waits on before its first relay read (8f26f67d): every other fetch (Estiva ID's renewal, decrypts),
      // the socket's own frames out (AUTH), and the page's resources and marks, each with its time.
      ...(everyRead
        ? {
            otherHttp: sp.http.filter((h) => !relay(h)).map((h) => ({ host: h.host, path: h.path, method: h.method, at: h.at, ms: h.ms, status: h.status ?? h.error ?? 'pending' })),
            socketOut: sp.ws.filter((w) => w.dir !== 'in').map((w) => ({ at: w.at, dir: w.dir, type: w.type ?? w.url?.replace(/\?.*$/, '') })),
            // The first 300: the load is what it is about, not a long run's polling.
            resources: performance.getEntriesByType('resource').slice(0, 300).map((r) => ({ name: r.name.replace(/\?.*$/, '').slice(0, 120), type: r.initiatorType, at: r.startTime, end: r.responseEnd })),
            perfMarks: performance.getEntriesByType('mark').map((m) => ({ name: m.name, at: m.startTime })),
          }
        : {}),
    })
  }
})()
