import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

interface Request {
  id: string
  method: string
  params: string[]
}
interface Reply {
  id: string
  result?: string
  error?: string
}

/** The signer on the device, as Estiva ID's `/signer` page answers it. */
const signer = vi.hoisted(() => ({
  sent: [] as Request[],
  deliver: (_reply: Reply) => {},
  /** A laptop that just woke: the signer's page is there and answers nothing. */
  silent: false,
}))

vi.mock('@estiva-app/identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@estiva-app/identity')>()),
  frameTransport: () => ({
    send: (request: Request) => {
      signer.sent.push(request)
      // Who is signed in is answered whether or not the key is open.
      if (request.method === 'get_public_key' && !signer.silent)
        queueMicrotask(() => signer.deliver({ id: request.id, result: 'a1'.repeat(32) }))
    },
    listen: (onReply: (reply: Reply) => void) => {
      signer.deliver = onReply
      return () => {}
    },
    reload: async () => {},
    close: () => {},
  }),
}))
/** Called when Peek ends its own sign-in. */
const cleared = vi.hoisted(() => vi.fn())
vi.mock('@/auth/estivaId', () => ({
  ESTIVA_ID_ORIGIN: 'https://id.estiva.app',
  storedToken: () => ({ accessToken: 'token', pubkey: 'a1'.repeat(32) }),
  clearSession: () => cleared(),
  stashShellReason: () => {},
}))

/** What Peek reported to Estiva ID's `/report`, by message. */
const reported = vi.hoisted(() => [] as string[])
vi.mock('@/lib/errorReports', () => ({
  errorReporter: { report: (error: Error) => reported.push(error.message) },
}))

import { KeyGate } from '@/auth/AuthGate'
import { decryptOnDevice, forgetKeyAnswered, signOnDevice, useSignerSilent } from './deviceKeys'

const ME = 'a1'.repeat(32)
const unsigned = { kind: 1, pubkey: ME, created_at: 1765400000, tags: [], content: 'hi' }

const assign = vi.fn()

beforeAll(() => {
  // The signer answers registered apps only: this page is Peek on its own address.
  vi.stubGlobal('location', Object.assign(new URL('https://peek.estiva.app/#desk'), { assign }))
})

afterEach(() => {
  signer.sent.length = 0
  sessionStorage.clear()
  localStorage.clear()
  reported.length = 0
  vi.restoreAllMocks()
  assign.mockClear()
})

describe('Peek on a browser whose key is not open yet', () => {
  it('sends the tab to one Continue card that returns here, and goes on when the key opens', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) Chrome/161.0 Safari/537.36',
    )
    render(
      <KeyGate>
        <p>Desk</p>
      </KeyGate>,
    )
    expect(screen.getByText('Desk')).toBeTruthy()

    const decrypting = decryptOnDevice('ciphertext', 'token')
    // The decrypt itself meets the lock.
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('nip44_decrypt'))
    const asked = signer.sent.at(-1) as Request
    await act(async () => {
      signer.deliver({ id: asked.id, result: 'auth_url', error: 'https://id.estiva.app/unlock?app=Peek' })
    })

    expect(screen.getByText('Continue with your passkey to enter.')).toBeTruthy()
    const toCard = `https://id.estiva.app/unlock?app=Peek&return=${encodeURIComponent('https://peek.estiva.app/#desk')}`
    await vi.waitFor(() => expect(location.assign).toHaveBeenCalledWith(toCard))

    // The Continue card opened the key in another tab: the same request is answered with its own id.
    await act(async () => {
      signer.deliver({ id: asked.id, result: 'the plaintext' })
    })
    expect(await decrypting).toBe('the plaintext')
    await vi.waitFor(() => expect(screen.queryByText('Continue with your passkey to enter.')).toBeNull())
  })
})

describe('Peek while a request waits on the key', () => {
  it('keeps the Continue card when another request is refused meanwhile', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) Chrome/161.0 Safari/537.36',
    )
    render(
      <KeyGate>
        <p>Desk</p>
      </KeyGate>,
    )
    const decrypting = decryptOnDevice('ciphertext', 'token')
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('nip44_decrypt'))
    const held = signer.sent.at(-1) as Request
    await act(async () => {
      signer.deliver({ id: held.id, result: 'auth_url', error: 'https://id.estiva.app/unlock?app=Peek' })
    })
    expect(screen.getByText('Continue with your passkey to enter.')).toBeTruthy()

    // A sign the signer refuses outright says nothing about the key: the card stays.
    const signing = signOnDevice(unsigned, 'token', ME)
    signing.catch(() => {})
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('sign_event'))
    await act(async () => {
      signer.deliver({ id: (signer.sent.at(-1) as Request).id, error: 'kind_not_allowed' })
    })
    await expect(signing).rejects.toBeTruthy()
    expect(screen.getByText('Continue with your passkey to enter.')).toBeTruthy()

    await act(async () => {
      signer.deliver({ id: held.id, result: 'the plaintext' })
    })
    expect(await decrypting).toBe('the plaintext')
    await vi.waitFor(() => expect(screen.queryByText('Continue with your passkey to enter.')).toBeNull())
  })

  it('takes the Continue card away when another request is answered by the key, before the held one is retried', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
    )
    render(
      <KeyGate>
        <p>Desk</p>
      </KeyGate>,
    )
    const held = await meetLock('https://id.estiva.app/unlock?app=Peek')
    expect(screen.getByText('Continue with your passkey to enter.')).toBeTruthy()
    // The person tapped; the hidden frame missed the word, so the held request waits for its next check,
    // but the app's next read is answered by the key.
    const before = signer.sent.length
    const next = decryptOnDevice('other', 'token')
    await vi.waitFor(() => expect(signer.sent.slice(before).at(-1)?.method).toBe('nip44_decrypt'))
    await act(async () => {
      signer.deliver({ id: (signer.sent.at(-1) as Request).id, result: 'other plain' })
    })
    expect(await next).toBe('other plain')
    await vi.waitFor(() => expect(screen.queryByText('Continue with your passkey to enter.')).toBeNull())
    signer.deliver({ id: held.id, result: 'plain' })
  })
})

/** Answer one decrypt on the device, then lock the next one with this card; returns the held request. */
async function meetLock(card: string): Promise<Request> {
  const first = decryptOnDevice('ciphertext', 'token')
  await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('nip44_decrypt'))
  signer.deliver({ id: (signer.sent.at(-1) as Request).id, result: 'plain' })
  expect(await first).toBe('plain')
  const before = signer.sent.length
  decryptOnDevice('ciphertext', 'token').catch(() => {})
  await vi.waitFor(() => expect(signer.sent.slice(before).some((r) => r.method === 'nip44_decrypt')).toBe(true))
  const locked = signer.sent.findLast((r) => r.method === 'nip44_decrypt') as Request
  await act(async () => {
    signer.deliver({ id: locked.id, result: 'auth_url', error: card })
    signer.deliver({ id: locked.id, result: 'auth_url', error: card })
  })
  return locked
}

const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/161.0 Safari/537.36'

describe('Peek when a key that answered here is lost', () => {
  it('reports once the reason the signer gives on the card, on any browser', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(CHROME)
    const held = await meetLock('https://id.estiva.app/unlock?app=Peek&lost=gone-mark-kept')
    await vi.waitFor(() => expect(reported).toEqual(['device key lost (gone-mark-kept), within 10 minutes']))
    signer.deliver({ id: held.id, result: 'plain' })
  })

  it('reports once on Safari when the frame lost everything and the signer gives no reason', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(SAFARI)
    const held = await meetLock('https://id.estiva.app/unlock?app=Peek')
    await vi.waitFor(() => expect(reported).toEqual(['device key lost (gone), within 10 minutes']))
    signer.deliver({ id: held.id, result: 'plain' })
  })

  it('reports nothing on Chrome when the signer gives no reason (the key lives in Estiva ID’s own storage)', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(CHROME)
    const held = await meetLock('https://id.estiva.app/unlock?app=Peek')
    await act(async () => {
      await import('@/lib/errorReports')
    })
    expect(reported).toEqual([])
    signer.deliver({ id: held.id, result: 'plain' })
  })

  it('reports nothing on Safari after the person signed out of Peek', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(SAFARI)
    const first = decryptOnDevice('ciphertext', 'token')
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('nip44_decrypt'))
    signer.deliver({ id: (signer.sent.at(-1) as Request).id, result: 'plain' })
    await first
    forgetKeyAnswered()
    const before = signer.sent.length
    decryptOnDevice('ciphertext', 'token').catch(() => {})
    await vi.waitFor(() => expect(signer.sent.slice(before).some((r) => r.method === 'nip44_decrypt')).toBe(true))
    const held = signer.sent.findLast((r) => r.method === 'nip44_decrypt') as Request
    await act(async () => {
      signer.deliver({ id: held.id, result: 'auth_url', error: 'https://id.estiva.app/unlock?app=Peek' })
      await import('@/lib/errorReports')
    })
    expect(reported).toEqual([])
    signer.deliver({ id: held.id, result: 'plain' })
  })
})

describe('Peek when the key opens but the held request is refused', () => {
  it('brings the app back, not the sign-in screen for good, and says the sign-in ended', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) Chrome/161.0 Safari/537.36',
    )
    render(
      <KeyGate>
        <p>Desk</p>
      </KeyGate>,
    )
    const decrypting = decryptOnDevice('ciphertext', 'token')
    decrypting.catch(() => {})
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('nip44_decrypt'))
    const asked = signer.sent.at(-1) as Request
    await act(async () => {
      signer.deliver({ id: asked.id, result: 'auth_url', error: 'https://id.estiva.app/unlock?app=Peek' })
    })
    expect(screen.getByText('Continue with your passkey to enter.')).toBeTruthy()

    // Signed out in another tab meanwhile: the held request ends with an error, not a plaintext.
    await act(async () => {
      signer.deliver({ id: asked.id, error: 'not_signed_in' })
    })
    await expect(decrypting).rejects.toMatchObject({ status: 401 })
    await vi.waitFor(() => expect(screen.queryByText('Continue with your passkey to enter.')).toBeNull())
  })

  it('ignores a locked address that is not Estiva ID’s own page', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (X11; Linux x86_64) Chrome/161.0 Safari/537.36',
    )
    render(
      <KeyGate>
        <p>Desk</p>
      </KeyGate>,
    )
    void decryptOnDevice('ciphertext', 'token').catch(() => {})
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('nip44_decrypt'))
    await act(async () => {
      signer.deliver({
        id: (signer.sent.at(-1) as Request).id,
        result: 'auth_url',
        error: 'https://evil.example/unlock',
      })
    })
    expect(screen.queryByText('Continue with your passkey to enter.')).toBeNull()
    expect(assign).not.toHaveBeenCalled()
  })
})

describe('Peek on Safari, whose frame keeps its own copy of the key', () => {
  it('shows the same sign-in screen with the passkey button from Estiva ID in a frame, not a trip to another tab', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    )
    render(
      <KeyGate>
        <p>Desk</p>
      </KeyGate>,
    )
    void decryptOnDevice('ciphertext', 'token').catch(() => {})
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('nip44_decrypt'))
    await act(async () => {
      signer.deliver({
        id: (signer.sent.at(-1) as Request).id,
        result: 'auth_url',
        error: 'https://id.estiva.app/unlock?app=Peek',
      })
    })

    expect(screen.getByText('Continue with your passkey to enter.')).toBeTruthy()
    const frame = screen.getByLabelText('Continue with passkey') as HTMLIFrameElement
    expect(frame.getAttribute('src')).toBe('https://id.estiva.app/signer?tap=1')
    expect(frame.getAttribute('allow')).toBe('publickey-credentials-get')
    expect(location.assign).not.toHaveBeenCalled()
  })
})

describe('Peek signing on the device', () => {
  it('sends the event to the signer in NIP-46 words and publishes what comes back, asking Estiva ID for nothing', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    const signing = signOnDevice(unsigned, 'token', ME)
    await vi.waitFor(() => expect(signer.sent.at(-1)?.method).toBe('sign_event'))
    const request = signer.sent.at(-1) as Request
    expect(JSON.parse(request.params[0] ?? '{}')).toEqual({ kind: 1, created_at: 1765400000, tags: [], content: 'hi' })
    await act(async () =>
      signer.deliver({
        id: request.id,
        result: JSON.stringify({ ...unsigned, id: 'e'.repeat(64), sig: 'f'.repeat(128) }),
      }),
    )
    expect((await signing).pubkey).toBe(ME)
    expect(fetched).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

describe('Peek when the signer on the device says nothing', () => {
  it('fails the read for Try again, asks Estiva ID for nothing, keeps you signed in, and reports it once', async () => {
    vi.useFakeTimers()
    signer.silent = true
    try {
      const fetched = vi.fn()
      vi.stubGlobal('fetch', fetched)
      cleared.mockClear()
      for (let read = 0; read < 2; read++) {
        const failed = decryptOnDevice('ciphertext', 'token').catch((error: unknown) => error)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(await failed).toMatchObject({ name: 'SignerNoAnswer' })
      }
      expect(cleared).not.toHaveBeenCalled()
      expect(fetched).not.toHaveBeenCalled()
      expect(reported).toEqual(['device signer did not answer'])
    } finally {
      vi.unstubAllGlobals()
      signer.silent = false
      vi.useRealTimers()
    }
  })

  it('knows the wait while the signer is asked again, and that it ended once it gave up', async () => {
    vi.useFakeTimers()
    signer.silent = true
    function Waits() {
      return <p>{useSignerSilent() ? 'waiting' : 'not waiting'}</p>
    }
    try {
      render(<Waits />)
      const failed = decryptOnDevice('ciphertext', 'token').catch((error: unknown) => error)
      expect(screen.getByText('not waiting')).toBeTruthy()
      // 30 s at most before it counts as silent: less on a page it never answered on.
      let waited = 0
      while (!screen.queryByText('waiting') && waited++ < 30) await act(() => vi.advanceTimersByTimeAsync(1_000))
      expect(screen.getByText('waiting')).toBeTruthy()
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      expect(await failed).toMatchObject({ name: 'SignerNoAnswer' })
      expect(screen.getByText('not waiting')).toBeTruthy()
    } finally {
      signer.silent = false
      vi.useRealTimers()
    }
  })
})
