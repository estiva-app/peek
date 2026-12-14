/**
 * The key a QA identity's probe browser needs (PEEKS-8). Peek, Ship and Leaf sign and decrypt on the person's device:
 * a browser signed in to Estiva ID with no key open stops on Estiva ID's Continue card. The QA identities sign in with
 * the test login and have no passkey of their own, so each is given one key profile, once.
 *
 * `~/.cache/estiva-probe/key-<as>` is a Chromium profile in which a virtual passkey (CDP WebAuthn, with PRF) was enrolled
 * and signed in with, which opened the identity's key in Estiva ID's storage there. A virtual passkey cannot be moved to
 * another browser (its PRF secret does not travel, smoke#26), and Estiva ID cannot delete a passkey, so the profile is
 * kept: one passkey per identity, and one more only if the profile is lost.
 *
 * A run never opens that profile itself. It gets a copy ({@link keyedProfile}), so probes can run side by side (Chromium
 * locks a profile to one process) and each run still starts cold: the copy holds Estiva ID's storage and nothing of an
 * app's. The same as smoke's `lib/passkey.mjs`, for the probe's identities.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const KEYS = join(homedir(), '.cache', 'estiva-probe')

const AUTHENTICATOR = {
  protocol: 'ctap2',
  ctap2Version: 'ctap2_1',
  transport: 'internal',
  hasResidentKey: true,
  hasUserVerification: true,
  isUserVerified: true,
  automaticPresenceSimulation: true,
  hasPrf: true,
}

/** The pubkey of the key open at Estiva ID in this page's browser, or null. Run on an Estiva ID page. */
export const heldKey = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const open = indexedDB.open('estiva-device-key', 1)
        open.onupgradeneeded = () => open.result.createObjectStore('key')
        open.onerror = () => resolve(null)
        open.onsuccess = () => {
          try {
            const get = open.result.transaction('key').objectStore('key').get('current')
            get.onsuccess = () => {
              open.result.close()
              resolve(get.result?.pubkey ?? null)
            }
            get.onerror = () => resolve(null)
          } catch {
            resolve(null)
          }
        }
      }),
  )

/**
 * A fresh copy of `as`'s key profile, made first if there is none. `signIn()` returns a new test-login sign-in
 * (`cookie_name`, `session_token`, `pubkey`): Estiva ID asks for a recent sign-in before it adds a passkey. Returns the
 * copy's directory; the caller removes it when the run ends.
 */
export async function keyedProfile(chromium, executablePath, idOrigin, as, signIn) {
  const kept = join(KEYS, `key-${as}`)
  if (!existsSync(kept)) await makeKeyProfile(chromium, executablePath, idOrigin, as, signIn, kept)
  sweepCopies()
  const copy = mkdtempSync(join(tmpdir(), `estiva-probe-${as}-`))
  // The lock files name the process that made them; a copy carrying them is refused as "in use".
  cpSync(kept, copy, { recursive: true, filter: (from) => !/Singleton(Lock|Socket|Cookie)$/.test(from) })
  return copy
}

/** Drop `as`'s kept profile: it no longer opens the key (the run met the Continue card). The next run makes one. */
export function forgetKeyProfile(as) {
  rmSync(join(KEYS, `key-${as}`), { recursive: true, force: true })
}

/** Remove run copies, and half-made key profiles, that a killed process left over an hour ago: each holds a key. */
function sweepCopies() {
  const hourAgo = Date.now() - 3_600_000
  const left = [
    ...readdirSync(tmpdir()).filter((name) => name.startsWith('estiva-probe-')).map((name) => join(tmpdir(), name)),
    ...readdirSync(KEYS).filter((name) => name.includes('.making-')).map((name) => join(KEYS, name)),
  ]
  for (const path of left) {
    try {
      if (statSync(path).mtimeMs < hourAgo) rmSync(path, { recursive: true, force: true })
    } catch {
      /* another run removed it */
    }
  }
}

async function makeKeyProfile(chromium, executablePath, idOrigin, as, signIn, kept) {
  mkdirSync(KEYS, { recursive: true, mode: 0o700 })
  // Made beside, then moved into place: a probe started meanwhile never copies a half-made profile.
  const making = `${kept}.making-${process.pid}`
  const context = await chromium.launchPersistentContext(making, { executablePath })
  try {
    const recent = await signIn()
    await context.addCookies([
      { name: recent.cookie_name, value: recent.session_token, domain: idOrigin.hostname, path: '/', httpOnly: true, secure: idOrigin.protocol === 'https:', sameSite: 'Lax' },
    ])
    const page = context.pages()[0] ?? (await context.newPage())
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable', { enableUI: false })
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: AUTHENTICATOR })
    await page.goto(`${idOrigin.origin}/`)
    const status = await page.evaluate(async () => {
      const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
      const enc = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      const options = await (await fetch('/auth/credentials/options', { method: 'POST', credentials: 'include' })).json()
      if (!options.challenge) return `credential options: ${JSON.stringify(options).slice(0, 200)}`
      const credential = await navigator.credentials.create({
        publicKey: {
          ...options,
          challenge: b64(options.challenge),
          user: { ...options.user, id: b64(options.user.id) },
          excludeCredentials: (options.excludeCredentials ?? []).map((c) => ({ ...c, id: b64(c.id) })),
          extensions: { prf: {} },
        },
      })
      const response = await fetch('/auth/register/verify', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: credential.id,
          rawId: enc(credential.rawId),
          type: credential.type,
          response: {
            clientDataJSON: enc(credential.response.clientDataJSON),
            attestationObject: enc(credential.response.attestationObject),
            transports: credential.response.getTransports?.() ?? [],
          },
          clientExtensionResults: {},
        }),
      })
      return response.status
    })
    if (status !== 200) throw new Error(`passkey enrolment for ${as}: ${status}`)
    // Signing in with the passkey is what opens the key on this browser.
    await context.clearCookies()
    await page.goto(`${idOrigin.origin}/`)
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
    const end = Date.now() + 30_000
    while ((await heldKey(page).catch(() => null)) !== recent.pubkey) {
      if (Date.now() > end) throw new Error(`${as}: the key did not open at Estiva ID within 30 s of the passkey sign-in`)
      await page.waitForTimeout(500)
    }
    // The run sets its own sign-in; the profile keeps the key only.
    await context.clearCookies()
  } catch (error) {
    await context.close().catch(() => {})
    rmSync(making, { recursive: true, force: true })
    throw error
  }
  await context.close()
  try {
    renameSync(making, kept)
  } catch {
    // Another probe made it first: theirs is kept, this one goes (one passkey more on the account).
    rmSync(making, { recursive: true, force: true })
  }
}
