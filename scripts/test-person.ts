/**
 * The person a script reads and writes as: QA-1, signed in through Estiva ID as
 * the browser does it.
 *
 * An app's own key only publishes the app's description. Whatever else a script
 * does, a read of the workspace or a file it makes to check itself, a person does.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/an-apps-own-key-may-only-publish-its-description.md
 *
 * `QA1_EMAIL` and `QA1_SECRET` come from the environment or `~/.estiva-qa.env`.
 * Against a local relay there is no Estiva ID to ask: `PERSON_KEY`, 64 hex, is a
 * key that relay has let in as a member.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { secretKeySigner, type Signer } from '@estiva-app/protocol'
import { estivaIdSigner } from '@estiva-app/identity'

const ID_ORIGIN = process.env.ESTIVA_ID_ORIGIN ?? 'https://id.estiva.app'
const CLIENT_ID = 'estiva-peek'
/** Registered for the client; only matched, never followed. */
const REDIRECT_URI = 'https://peek.estiva.app/auth/callback'

async function answered(what: string, response: Response): Promise<Record<string, unknown>> {
  const text = await response.text()
  if (!response.ok) throw new Error(`QA-1 ${what}: ${response.status} ${text.slice(0, 200)}`)
  return JSON.parse(text) as Record<string, unknown>
}

export async function testPerson(relayUrl: string): Promise<Signer> {
  if (/^https?:\/\/(localhost|127\.0\.0\.1)/.test(relayUrl)) {
    const key = process.env.PERSON_KEY ?? ''
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('a local relay needs PERSON_KEY, the 64-hex key of a member it let in')
    return secretKeySigner(key)
  }

  const envFile = join(homedir(), '.estiva-qa.env')
  if (!process.env.QA1_EMAIL && existsSync(envFile)) process.loadEnvFile(envFile)
  const { QA1_EMAIL: email, QA1_SECRET: secret } = process.env
  if (!email || !secret) throw new Error(`QA1_EMAIL and QA1_SECRET are not set, and ${envFile} does not hold them`)

  const session = await answered(
    'test-login',
    await fetch(`${ID_ORIGIN}/auth/test-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, secret }),
    }),
  )
  const verifier = randomBytes(32).toString('base64url')
  const authorize = new URL('/authorize', ID_ORIGIN)
  authorize.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString()
  const authorized = await fetch(authorize, {
    headers: { cookie: `${session.cookie_name}=${session.session_token}` },
    redirect: 'manual',
  })
  const code = new URL(authorized.headers.get('location') ?? '', ID_ORIGIN).searchParams.get('code')
  if (!code) throw new Error(`QA-1 /authorize: ${authorized.status}, no code`)
  const token = await answered(
    '/token',
    await fetch(`${ID_ORIGIN}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      }),
    }),
  )
  return estivaIdSigner({ base: ID_ORIGIN, pubkey: String(session.pubkey), token: String(token.access_token) })
}
