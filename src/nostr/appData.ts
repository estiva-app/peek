/**
 * App-private, user-owned storage on `kind:30078` — SPEC §12 (CRO-11).
 *
 * Layer 2: state only Peek reads, that the person still owns, exports and takes
 * with them. Not layer 1 (nothing else needs to see it) and not layer 3 (it
 * needs no query, index or server-side compute).
 *
 * ## Why this is not in `@estiva-app/protocol`
 *
 * It very nearly is: the `d`-tag grammar and the `t` tag are conventions the
 * whole suite follows, which is the package's usual test. But the *shape of a
 * blob* is interpretation, and the encryption seam runs through Estiva ID, which
 * is `@estiva-app/identity`'s territory rather than protocol's. So this file is
 * Peek's, and the convention it obeys lives in the spec instead of in a package.
 * If a second app grows a layer-2 store, the `blobAddress`/`blobTag` helpers are
 * what should move — not the payloads.
 *
 * ## The size limit is not the one the spec calls operative
 *
 * SPEC §12.5 lists four numbers and says the binding one is the relay's 256 KiB
 * ingest cap. For an app that holds no keys — which is every Estiva app — there
 * is a fifth and tighter one: **`POST /nip44/encrypt` refuses a plaintext over
 * 65535 bytes of UTF-8.** Ciphertext is larger than plaintext, so the relay's cap
 * is never the one you hit first. That is the limit enforced here.
 *
 * ## Last write wins, and this file accepts the loss knowingly
 *
 * §12.3 requires an app to say which it chose. Peek chooses **accept**, not a
 * convergent structure with per-installation slots. Two tabs toggling a star in
 * the same second can lose one, and the cost of that is one star, recoverable by
 * clicking again. NIP-RS pays for slots because a lost read marker is invisible;
 * a lost star is not.
 */
import { waitingOn } from '@estiva-app/platform'
import { ESTIVA_ID_ORIGIN } from '@/auth/estivaId'
import { heardFailure } from '@/lib/heardFailures'
import { keepPlaintext, plaintextFromCopy } from './deviceCopy'

/**
 * Peek's Estiva ID `client_id`, which SPEC §12.2 makes the `d`-tag prefix so two
 * apps cannot collide by construction. Not `peek` — the registered id is
 * `estiva-peek`, and the prefix has to be the registered one for that guarantee
 * to hold.
 */
export const APP_ID = 'estiva-peek'

/** `POST /nip44/encrypt` refuses a plaintext over this many bytes of UTF-8. */
export const MAX_PLAINTEXT_BYTES = 65535

/** `d` for a layer-2 store: `<client_id>:<name>:v<n>` (SPEC §12.2). */
export function blobAddress(name: string, version = 1): string {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new Error(`app-data name must be lowercase kebab, got "${name}"`)
  }
  return `${APP_ID}:${name}:v${version}`
}

/**
 * The single `t` tag, so a reader filters by `#t` instead of fetching every
 * `kind:30078` the person owns — the same reason NIP-RS carries
 * `["t","read-state"]`.
 */
export const BLOB_TAG = `${APP_ID}-appdata`

/**
 * Guard against the `d` prefix that would hand the blob to the relay's NIP-RS
 * path, which hard-deletes superseded events at the coordinate (SPEC §11.6).
 * Unreachable through {@link blobAddress}; here because the cost of being wrong
 * is silent data loss rather than an error.
 */
export function assertNotReadState(d: string): void {
  if (d.startsWith('read-state:')) {
    throw new Error(
      `"${d}" would be treated as a NIP-RS read-state slot, whose superseded blobs the relay hard-deletes. Never use that prefix for app data.`,
    )
  }
}

async function nip44(op: 'encrypt' | 'decrypt', body: object, token: string): Promise<unknown> {
  try {
    return await asked(op, body, token)
  } catch (error) {
    // Why, for the report of the failure a screen draws next (34396209): Estiva ID's own limit, or a sign-in that
    // ended. Its 400 is a blob that will never decrypt, which is no failure, and is not said.
    if (!(error instanceof Nip44Error) || error.status !== 400) heardFailure(error, 'id')
    throw error
  }
}

async function asked(op: 'encrypt' | 'decrypt', body: object, token: string): Promise<unknown> {
  // A wait on Estiva ID in the page-open timing, from before the request until its answer is read, refused or lost.
  // why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-page-open-timing-also-carries-where-its-wait-went-and-a-move-inside-the-app-sends-it-too.md
  const waited = waitingOn('id')
  try {
    const response = await fetch(`${ESTIVA_ID_ORIGIN}/nip44/${op}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    if (!response.ok) {
      // 429 is a real case: the endpoint allows 120 operations per minute per app
      // per person, and a person toggling stars quickly can reach it.
      throw new Nip44Error(`POST /nip44/${op} failed: ${response.status} ${await response.text()}`, response.status)
    }
    return await response.json()
  } finally {
    waited()
  }
}

/** `/nip44/*` answered, and not with 200. */
class Nip44Error extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/**
 * Whether a failed `/nip44/*` call may succeed if asked again: a 429, an
 * expired or renewing token, the service down, or no answer at all. Anything
 * else is a ciphertext that will never decrypt — a rotated key.
 */
function refusedForNow(error: unknown): boolean {
  if (!(error instanceof Nip44Error)) return true
  // 422 is a policy refusal for the whole app, not for this ciphertext.
  return [401, 403, 408, 422, 429].includes(error.status) || error.status >= 500
}

/**
 * Self-encrypt, and refuse rather than truncate.
 *
 * §12.4: the relay serves any `kind:30078` by author, so an unencrypted blob is
 * readable by every app the person signs into. Encryption is what makes
 * "app-private" true rather than aspirational.
 */
export async function encryptBlob(plaintext: string, token: string): Promise<string> {
  const bytes = new TextEncoder().encode(plaintext).length
  if (bytes > MAX_PLAINTEXT_BYTES) {
    throw new Error(
      `app-data blob is ${bytes} bytes, over the ${MAX_PLAINTEXT_BYTES}-byte plaintext limit /nip44/encrypt enforces. A blob is not a table (SPEC §12.3).`,
    )
  }
  const { ciphertext } = (await nip44('encrypt', { plaintext }, token)) as { ciphertext: string }
  // What this tab publishes it never needs to ask to decrypt (PEE-2).
  keepPlaintext(ciphertext, plaintext)
  return ciphertext
}

/**
 * The decrypt round trip, unless the copy on the device holds this
 * ciphertext's plaintext already — the same ciphertext always decrypts to the
 * same text, so an unchanged blob costs nothing on a reload (PEE-2).
 */
async function decryptViaCopy(ciphertext: string, token: string): Promise<string> {
  const kept = plaintextFromCopy(ciphertext)
  if (kept !== undefined) return kept
  const { plaintext } = (await nip44('decrypt', { ciphertext }, token)) as { plaintext: string }
  keepPlaintext(ciphertext, plaintext)
  return plaintext
}

/**
 * Decrypt, returning `undefined` for anything unreadable rather than throwing.
 *
 * A blob that will not decrypt costs the state it held, never the read that
 * asked for it — the same rule `parseProfile` follows for a malformed `kind:0`.
 * The realistic cause is a blob written under a rotated key, not corruption.
 */
export async function decryptBlob(ciphertext: string, token: string): Promise<string | undefined> {
  try {
    return await decryptViaCopy(ciphertext, token)
  } catch {
    return undefined
  }
}

/**
 * {@link decryptBlob}, but a refusal that may pass — a 429 above all — throws
 * instead of answering `undefined`. Read state needs the difference: a slot
 * that will never decrypt is dropped, one refused for now keeps its last
 * markers (`Nip44.decrypt` in `@estiva-app/conversation`, Peek 23130326).
 */
export async function decryptBlobUnlessRefused(ciphertext: string, token: string): Promise<string | undefined> {
  try {
    return await decryptViaCopy(ciphertext, token)
  } catch (error) {
    if (refusedForNow(error)) throw error
    return undefined
  }
}
