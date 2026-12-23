/**
 * Keeping the person's open work on the relay, where they own it, and reading it
 * back from there (SHR-9).
 *
 * `useStarsSync`'s shape, one table over, and for the same reason: the *list* is
 * theirs, so it lives on the relay as a SPEC §12 blob; the *rendering* of a row
 * — a topic's title and resolved state, a partner's name and avatar — is derived
 * from workspace data and keeps coming from Convex. §12.1's layer 3 is
 * legitimate for an index, and resolving ids to titles is an index.
 *
 * ## `state` is the whole design
 *
 * Once the blob is the list, the only question that matters on load is whether
 * the relay has answered. {@link OpenWorkSync.state} is that answer and nothing
 * else reads it out of the other fields:
 *
 * - `unknown` — not asked (no relay origin, no token in this tab yet) or asked
 *   and not answered. **Nothing may be published**, because there is no way to
 *   tell a list that is genuinely empty from one that has not arrived, and
 *   last-write-wins makes the wrong guess permanent.
 * - `absent` — answered, and holds no list this version can use. The caller
 *   starts from an empty list and publishes once the person changes it.
 * - `present` — answered with a list. That list is the truth, in that order.
 *
 * Convex is in none of the three since REM-4: it neither seeds `absent` nor
 * stands in for `unknown`.
 *
 * ## Publishing is best-effort, and says so out loud
 *
 * A failed publish never fails the person's action; the row still appears for
 * this session on the optimistic overlay. It does not survive a reload, which
 * reads the relay, and there is no Convex copy to recover it from — so the log
 * line is the only warning before a row quietly reverts.
 * That is `src/api/actions.ts`'s rule, established after silence made a session
 * that published nothing indistinguishable from one that published everything.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRefreshTriggers } from '@/lib/useRefreshTriggers'
import { heldToken, useSessionResumed } from '@/auth/heldSession'
import { waitingOutUnreachable } from './relayAway'
import {
  type OpenWorkBlob,
  type OpenWorkRef,
  type RelaySeam,
  fetchOpenWork,
  openWorkToPublish,
  publishOpenWork,
} from './openWork'

/** Whether the relay has answered what it holds, and what it said. */
export type OpenWorkState = 'unknown' | 'absent' | 'present'

export interface OpenWorkSync {
  /** The list the relay holds. Defined exactly when `state` is `present`. */
  relayBlob: OpenWorkBlob | undefined
  /**
   * The list the copy on the device holds (PEE-2): drawn while `state` is
   * `unknown`, and never a reason to publish — it may be older than the relay's.
   */
  cachedBlob: OpenWorkBlob | undefined
  /** See the `state` section above — this is what decides the read and the publish. */
  state: OpenWorkState
  /** The last read failed and nothing has answered since. `state` keeps what an earlier read said, `unknown` when none has. Asked again every 30 s and when the tab comes back. */
  failed: boolean
  /** The person's "Try again": no longer failed, and asked afresh. */
  retry: () => void
  /** Publish a list if it differs from what the relay holds. Never throws. */
  publish: (entries: OpenWorkRef[]) => Promise<void>
}

function seamFrom(relayUrl: string | null | undefined): RelaySeam | null {
  if (!relayUrl) return null
  // Asked at call time, never cached: a snapshot taken at mount disables
  // publishing for a whole page load once it goes stale (PEEK-108). The held
  // token, so a page opened offline on an expired one still reads the device
  // copy; its relay read fails at `/sign` and counts as unreachable (AUT-3).
  const token = heldToken()
  if (!token) return null
  return { relayUrl, accessToken: token.accessToken, pubkey: token.pubkey }
}

export function useOpenWorkSync(relayUrl: string | null | undefined): OpenWorkSync {
  // Read again once a renewal ends a stretch on an expired token (AUT-3).
  const resumed = useSessionResumed()
  const [relayBlob, setRelayBlob] = useState<OpenWorkBlob | undefined>(undefined)
  const [cachedBlob, setCachedBlob] = useState<OpenWorkBlob | undefined>(undefined)
  const [state, setState] = useState<OpenWorkState>('unknown')
  const [failed, setFailed] = useState(false)
  /** One more each time the read is asked again after it failed. */
  const [round, setRound] = useState(0)
  /** Guards against two publishes racing on one coordinate from one tab. */
  const publishing = useRef(false)
  /**
   * The first read waits out a relay that gives no answer (PEE-89): a restart at a deploy is 18–19 s, and Desk and DMs
   * said "Could not load." for it. One asked again after it failed does not; the person's Try again does.
   */
  const waits = useRef(true)

  useEffect(() => {
    const seam = seamFrom(relayUrl)
    if (!seam) {
      // No relay or no session. Not an error and not "no open work" — `state`
      // stays `unknown` so a caller does not render an empty list as
      // authoritative, and nothing is published over a blob nobody has read.
      return
    }
    let cancelled = false
    // The copy first, beside the relay rather than before it: drawn until the
    // relay answers, and ignored by the caller once it has.
    void fetchOpenWork(seam, 'copy').then((read) => {
      if (!cancelled && read.state === 'present') setCachedBlob(read.blob)
    })
    void (async () => {
      try {
        const read = await (waits.current ? waitingOutUnreachable(() => fetchOpenWork(seam)) : fetchOpenWork(seam))
        if (cancelled) return
        waits.current = false
        if (read.state === 'present') {
          setRelayBlob(read.blob)
          setState('present')
          setFailed(false)
        } else if (read.state === 'absent') {
          setState('absent')
          setFailed(false)
        } else {
          setFailed(true)
          // Every unreachable case stays `unknown` on purpose: a relay that did
          // not answer and one that has not been asked license exactly the same
          // thing, which is nothing.
          console.warn('[open-work] the relay did not say what open work it holds')
        }
      } catch (error) {
        if (!cancelled) {
          waits.current = false
          setFailed(true)
          console.warn('[open-work] could not read open work from the relay:', error)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [relayUrl, resumed, round])

  const readAgain = useCallback(() => setRound((n) => n + 1), [])
  const retry = useCallback(() => {
    setFailed(false)
    waits.current = true
    readAgain()
  }, [readAgain])
  // Read once per load, a refusal held the Desk under its loading shape for good (PEEKS-26).
  useRefreshTriggers(readAgain, { enabled: failed })

  const publish = useCallback(
    async (entries: OpenWorkRef[]) => {
      const seam = seamFrom(relayUrl)
      if (!seam) {
        console.warn('[open-work] not published: no relay origin or no live Estiva ID token in this tab')
        return
      }
      // The load-bearing guard. `openWorkToPublish` compares against
      // `relayBlob`, and an undefined one means "publish whatever you were
      // given" — right for a first publish and catastrophic for a list
      // assembled while the relay's answer is still unknown. Checked here as
      // well as at the caller, because this is the only place that knows the
      // answer has not arrived.
      if (state === 'unknown') {
        console.warn('[open-work] not published: the relay has not said what list it holds')
        return
      }
      if (publishing.current) return
      const next = openWorkToPublish(entries, relayBlob, Date.now())
      // Unchanged list, nothing to say. This is what stops a re-render
      // republishing.
      if (!next) return
      publishing.current = true
      try {
        const result = await publishOpenWork(next, seam)
        if (result.ok) {
          setRelayBlob(next)
          // A successful publish is also an answer about what the relay holds:
          // this. Without it a first publish would leave the coordinate
          // `absent` for the rest of the load.
          setState('present')
        } else {
          console.warn('[open-work] publish failed:', result.reason)
        }
      } catch (error) {
        console.warn('[open-work] publish threw:', error)
      } finally {
        publishing.current = false
      }
    },
    [relayUrl, relayBlob, state],
  )

  return { relayBlob, cachedBlob, state, failed, retry, publish }
}
