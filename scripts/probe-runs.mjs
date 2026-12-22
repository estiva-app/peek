/**
 * Runs signed in as a real person, written down (SAPOCW-10).
 *
 * The relay's log names only the key a read was made with, so a probe signed in as Miky with a delegated session
 * (`--session`) reads exactly like Miky at work: on 22 Dec 2026 most of "slow for Miky" was the speed kit. Each such
 * run leaves its start and its end in one local file, and the sweep's speed watch counts the reads between them as ours.
 * Only a machine that has the speed watch's folder writes anything.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const STATE = join(homedir(), 'estiva/speed-watch-kit/state')

/** Writes the run's start, and returns what writes its end. Never fails a run: a line that cannot be written is said. */
export function noteRunAsPerson(pubkey, { state = STATE, now = () => new Date().toISOString() } = {}) {
  if (!existsSync(state)) return () => {}
  const run = randomUUID()
  const write = (line) => {
    try {
      appendFileSync(join(state, 'runs-as-a-person.jsonl'), `${JSON.stringify({ run, ...line })}\n`)
    } catch (error) {
      console.error(`probe: this run is not set apart in the speed watch: ${error.message}`)
    }
  }
  write({ pubkey, from: now() })
  return () => write({ to: now() })
}
