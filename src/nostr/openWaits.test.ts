/**
 * Peek's own requests in the page-open timing (EVE-4): each is one wait on Estiva ID or on the relay, held from before
 * it is sent until its whole answer is in, refused or lost, so an open says which of the two it waited on and how
 * often. Heard through the same global hook `@estiva-app/platform`'s timer installs; the timer's own sums are tested
 * there and in `src/lib/pageTimings.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@estiva-app/identity', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // The relay read's auth is signed without a wait of its own here: the shared signer's wait is tested in its package.
  signViaEstivaId: vi.fn(async (event: object) => ({ ...event, id: 'id', sig: 'sig' })),
}))
vi.mock('./deviceCopy', () => ({ keepRelayAnswer: vi.fn(), keepPlaintext: vi.fn(), plaintextFromCopy: () => undefined }))
vi.mock('@/api/relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: true }))

import { decryptBlob } from './appData'
import { queryRelay, resetReadsOnTheWayForTests, setSocketReader } from './bridge'
import { forgetRelayInfo, relayInfo } from './relayInfo'

const ME = 'a'.repeat(64)
const HOOK = Symbol.for('estiva.open-tally')
const heard: string[] = []

beforeEach(() => {
  ;(globalThis as Record<symbol, unknown>)[HOOK] = {
    waiting: (kind: string) => {
      heard.push(`${kind} waits`)
      return () => heard.push(`${kind} answered`)
    },
  }
})

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[HOOK]
  heard.length = 0
  vi.unstubAllGlobals()
})

/** An answer that says when its body was read. */
function answer(body: string, status = 200): Response {
  const res = new Response(body, { status })
  const read = res.text.bind(res)
  res.text = async () => {
    heard.push('answer read')
    return read()
  }
  return res
}

describe("Peek's requests in the page-open timing", () => {
  it('a read over HTTP waits on the relay until its whole answer is read, not only its headers', async () => {
    setSocketReader(null)
    resetReadsOnTheWayForTests()
    vi.stubGlobal('fetch', vi.fn(async () => (heard.push('request'), answer('[]'))))
    await queryRelay('https://relay', [{ kinds: [9], '#h': ['team'] }], 'token', ME)
    expect(heard).toEqual(['relay waits', 'request', 'answer read', 'relay answered'])
  })

  it('a decrypt waits on Estiva ID until its answer, and a refused one ends its wait too', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => (heard.push('request'), Response.json({ plaintext: '{"v":1}' }))))
    await decryptBlob('ciphertext-1', 'token')
    vi.stubGlobal('fetch', vi.fn(async () => (heard.push('request'), new Response('busy', { status: 429 }))))
    await decryptBlob('ciphertext-2', 'token').catch(() => undefined)
    expect(heard).toEqual(['id waits', 'request', 'id answered', 'id waits', 'request', 'id answered'])
  })

  it("the relay's information document is a wait on the relay, ended when it fails as well", async () => {
    forgetRelayInfo()
    vi.stubGlobal('fetch', vi.fn(async () => (heard.push('request'), Promise.reject(new TypeError('Failed to fetch')))))
    await relayInfo().catch(() => undefined)
    expect(heard).toEqual(['relay waits', 'request', 'relay answered'])
  })
})
