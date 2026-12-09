// @vitest-environment jsdom
/**
 * Peek's page-open timings, read at the wire: the body that would leave the
 * browser for Estiva ID. The wait ends when the live page is there; the saved
 * picture is a second number. The timer's own rules (quiet spell, hidden tabs,
 * allowance, the sign-in pass) are `@estiva-app/platform`'s, tested there;
 * here, which navigations in Peek start one, and what Peek adds to a load.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import indexHtml from '../../index.html?raw'

// The sign-in's own token handling is @estiva-app/identity's, tested there; here a signed-in QA-1.
const leaving = new Set<() => void>()
vi.mock('@/auth/estivaId', () => ({
  ESTIVA_ID_ORIGIN: 'https://id.estiva.app',
  currentEstivaToken: () => 'qa-1-token',
  onLeavingForSignIn: (listener: () => void) => {
    leaving.add(listener)
    return () => leaving.delete(listener)
  },
}))

const PLANTED_TITLE = 'plantedtitle board offsite'
const TOPIC = '/app/teams/plantedslug-9c69f247'

let requests: Array<{ url: string; body: string }>
let stopTimings: (() => void) | undefined

/** MutationObserver callbacks and the token read are microtasks. */
async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

/** The live page draws a loading placeholder in its main area, then the page itself. */
async function load(ms: number) {
  const main = document.createElement('main')
  main.innerHTML = '<div class="animate-pulse h-4"></div>'
  document.body.replaceChildren(main)
  await flush()
  vi.advanceTimersByTime(ms)
  main.innerHTML = `<h1>${PLANTED_TITLE}</h1>`
  await flush()
  vi.advanceTimersByTime(1000)
  await flush()
}

const bodies = () => requests.map((r) => JSON.parse(r.body))

/** Where the wait of an open that asked nothing went: all of it the app's own work. */
const onlyWork = (ms: number) => ({
  spentSignInMs: 0,
  spentCodeMs: 0,
  spentCopyMs: 0,
  spentIdMs: 0,
  spentRelayMs: 0,
  spentWorkMs: ms,
  idAsks: 0,
  relayAsks: 0,
})

async function start() {
  const { startPageTimings } = await import('./pageTimings')
  stopTimings = startPageTimings()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  leaving.clear()
  sessionStorage.clear()
  localStorage.clear()
  delete window.__peekPicture
  requests = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body: string }) => {
      requests.push({ url, body: init.body })
      return new Response(null, { status: 202 })
    }),
  )
  window.history.replaceState({}, '', '/app/desk')
  document.head.replaceChildren()
  document.body.replaceChildren()
})

afterEach(() => {
  stopTimings?.()
  stopTimings = undefined
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Starts the timer on a load that drew nothing, so the test starts clean. */
async function startClean() {
  await start()
  vi.advanceTimersByTime(5000)
  await flush()
  requests = []
}

describe('Peek page-open timings', () => {
  it('a new tab that drew the saved picture sends the wait until the live page, and when the picture showed apart', async () => {
    window.__peekPicture = { shownAt: 0 } // drawn by index.html before the app
    await start()
    await load(1800) // the live page under the picture, ready at 1800
    expect(bodies()).toEqual([
      {
        release: expect.any(String),
        screen: '/app/desk',
        how: 'new-tab',
        waitMs: 1800,
        ready: 'placeholder-gone',
        pictureMs: 0,
        ...onlyWork(1800),
      },
    ])
    expect(requests[0]?.url).toBe('https://id.estiva.app/timing')
  })

  it('a saved picture still up after the live page drew holds the wait until it goes, as the person sees it', async () => {
    // The picture exactly as index.html draws it, before the app starts.
    localStorage.setItem('peek.estivaId.token', JSON.stringify({ pubkey: 'qa1' }))
    localStorage.setItem('peek-device-copy-owner', 'wss://relay|qa1')
    localStorage.setItem(
      'peek-desk-picture',
      JSON.stringify({ owner: 'wss://relay|qa1', css: '/assets/app.css', html: '<main><h1>Saved desk</h1></main>' }),
    )
    document.head.innerHTML = '<link rel="stylesheet" href="/assets/app.css">'
    document.body.innerHTML = '<div id="root"></div>'
    const script = [...indexHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].find((m) => m[1]?.includes('peek-picture'))
    new Function(script?.[1] ?? 'throw new Error("index.html draws no picture")')()
    expect(document.getElementById('peek-picture')).not.toBeNull()
    await start()
    const root = document.getElementById('root') as HTMLElement
    root.innerHTML = '<main><div class="animate-pulse h-4"></div></main>'
    await flush()
    vi.advanceTimersByTime(1800)
    root.innerHTML = `<main><h1>${PLANTED_TITLE}</h1></main>` // drawn under the picture
    await flush()
    vi.advanceTimersByTime(150)
    const { revealLivePage } = await import('./pagePicture')
    revealLivePage() // the picture goes 150 ms later, once the live page has settled
    await flush()
    vi.advanceTimersByTime(1000)
    await flush()
    expect(bodies().map((b) => [b.waitMs, b.pictureMs])).toEqual([[1950, 0]])
  })

  it('a new tab with no saved picture sends no picture number', async () => {
    await start()
    await load(900)
    expect(bodies().map((b) => [b.waitMs, 'pictureMs' in b])).toEqual([[900, false]])
  })

  it('times a conversation opened by a link, named by its route, with none of the planted text', async () => {
    window.__peekPicture = { shownAt: 0 }
    await startClean()
    window.history.pushState(null, '', TOPIC) // as React Router writes it, before the page draws
    await load(700)
    expect(bodies()).toEqual([
      { release: expect.any(String), screen: '/app/teams/:id', how: 'in-app', waitMs: 700, ready: 'placeholder-gone', ...onlyWork(700) },
    ])
    expect(requests[0]?.body).not.toMatch(/planted|offsite|9c69f247/)
  })

  it('starts no timing for a redirect in place or a change of query alone', async () => {
    await startClean()
    window.history.replaceState(null, '', TOPIC)
    await load(300)
    window.history.pushState(null, '', `${TOPIC}?message=abc`)
    await load(300)
    expect(requests).toEqual([])
  })

  it('times a conversation opened in Desk beside its lists, named as a file, never by which one', async () => {
    const address = '30840:plantedauthor:9c69f247'
    await startClean() // on Desk
    window.history.pushState(null, '', `/app/desk?${new URLSearchParams({ open: address })}`) // as Desk writes it
    await load(600)
    window.history.pushState(null, '', `/app/desk?${new URLSearchParams({ open: `${address}x` })}`) // the next one
    await load(250)
    expect(bodies()).toEqual([
      { release: expect.any(String), screen: '/:word/:ref', how: 'in-app', waitMs: 600, ready: 'placeholder-gone', ...onlyWork(600) },
      { release: expect.any(String), screen: '/:word/:ref', how: 'in-app', waitMs: 250, ready: 'placeholder-gone', ...onlyWork(250) },
    ])
    expect(requests.map((r) => r.body).join()).not.toMatch(/planted|9c69f247|30840/)
  })

  it('starts no timing when Desk closes its pane or opens a reply in the same conversation', async () => {
    const open = `open=${encodeURIComponent('30840:qa1:topic')}`
    window.history.replaceState(null, '', `/app/desk?${open}`)
    await startClean()
    window.history.pushState(null, '', `/app/desk?${open}&thread=abc`)
    await load(300)
    window.history.pushState(null, '', '/app/desk')
    await load(300)
    expect(requests).toEqual([])
  })

  it('a page load says where its wait went: Estiva ID and the relay with their counts, a moment both hold counted as Estiva ID, adding up to the wait', async () => {
    await start()
    const { waitingOn } = await import('@estiva-app/platform') // as Peek's decrypts, reads and the shared signer call it
    const main = document.createElement('main')
    main.innerHTML = '<div class="animate-pulse h-4"></div>'
    document.body.replaceChildren(main)
    await flush()
    const decrypt = waitingOn('id')
    vi.advanceTimersByTime(200)
    const read = waitingOn('relay')
    vi.advanceTimersByTime(100) // both wait: Estiva ID's
    decrypt()
    vi.advanceTimersByTime(400)
    read()
    vi.advanceTimersByTime(300) // the app draws
    main.innerHTML = `<h1>${PLANTED_TITLE}</h1>`
    await flush()
    vi.advanceTimersByTime(1000)
    await flush()
    expect(bodies()).toEqual([
      expect.objectContaining({
        screen: '/app/desk',
        how: 'new-tab',
        waitMs: 1000,
        spentIdMs: 300,
        spentRelayMs: 400,
        spentWorkMs: 300,
        idAsks: 1,
        relayAsks: 1,
      }),
    ])
  })

  it('times a DM picked on the Desk, named as a DM and never by which one, and the next move by its own route', async () => {
    await startClean() // on Desk
    const { openedDmOnDesk } = await import('./pageTimings')
    openedDmOnDesk() // as the Desk calls it when a row picks a DM, with no change of address
    await load(450)
    window.history.pushState(null, '', TOPIC)
    await load(200)
    expect(bodies().map((b) => [b.screen, b.how, b.waitMs, b.spentWorkMs])).toEqual([
      ['/app/dms/:id', 'in-app', 450, 450],
      ['/app/teams/:id', 'in-app', 200, 200],
    ])
  })

  it("times the browser's own back button", async () => {
    await startClean()
    window.history.pushState(null, '', TOPIC)
    await load(100)
    window.history.pushState(null, '', '/app/teams')
    await load(100)
    requests = []
    window.history.replaceState({}, '', TOPIC) // the browser moves the address, then fires popstate
    window.dispatchEvent(new PopStateEvent('popstate'))
    await load(400)
    expect(bodies().map((b) => [b.screen, b.how, b.waitMs])).toEqual([['/app/teams/:id', 'in-app', 400]])
  })

  it('leaving for sign-in while a page loads sends nothing and keeps the open for the page the tab comes back to', async () => {
    await start()
    document.body.innerHTML = '<main><div class="animate-pulse"></div></main>'
    await flush()
    for (const leave of leaving) leave()
    vi.advanceTimersByTime(60_000)
    await flush()
    expect(requests).toEqual([])
    expect(JSON.parse(sessionStorage.getItem('estiva.pageTimer.carried') ?? 'null')).toMatchObject({ how: 'new-tab' })
  })
})
