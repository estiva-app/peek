/**
 * BUZ-3: QA-2 renames a team QA-1 is in, and QA-1's open tab shows the new name without a reload. The relay sends
 * the team's new `kind:39000` (team in `d`) to a request naming the team; the listing is read again on it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

type Listener = (event: { kind: number; tags: string[][] }) => void
const requests: { filters: Record<string, unknown>[]; listener: Listener; closed: boolean }[] = []
vi.mock('./relayUrl', () => ({ RELAY_URL: 'wss://relay.example', hasRelay: true }))
vi.mock('@/nostr/liveTopics', () => ({
  getLiveClient: () => ({
    relay: {
      subscribe: (filters: Record<string, unknown>[], listener: Listener) => {
        const request = { filters, listener, closed: false }
        requests.push(request)
        return { close: () => void (request.closed = true) }
      },
    },
  }),
}))

const { watchTeamNames } = await import('./liveTeamNames')
const teams = [
  { id: 'aaaa', name: 'Design' },
  { id: 'bbbb', name: 'Payments' },
] as never[]
const metadata = (d: string, name: string) => ({ kind: 39000, tags: [['d', d], ['name', name]] })

afterEach(() => {
  requests.length = 0
})

describe("another person's team rename", () => {
  it("asks the relay for the listed teams' metadata by their ids, from now on", () => {
    const stop = watchTeamNames(teams, vi.fn(async () => {}))
    expect(requests).toHaveLength(1)
    expect(requests[0].filters[0]).toMatchObject({ kinds: [39000], '#d': ['aaaa', 'bbbb'] })
    expect(requests[0].filters[0].since).toBeTypeOf('number')
    stop()
    expect(requests[0].closed).toBe(true)
  })

  it('reads the team list again when a team arrives with a new name', () => {
    const reload = vi.fn(async () => {})
    const stop = watchTeamNames(teams, reload)
    requests[0].listener(metadata('bbbb', 'Payments EU'))
    expect(reload).toHaveBeenCalledTimes(1)
    stop()
  })

  it('reads nothing when the name is the one already shown, or the team is not listed', () => {
    const reload = vi.fn(async () => {})
    const stop = watchTeamNames(teams, reload)
    requests[0].listener(metadata('aaaa', 'Design'))
    requests[0].listener(metadata('cccc', 'Elsewhere'))
    expect(reload).not.toHaveBeenCalled()
    stop()
  })

  it('keeps one request for the tab however many lists draw', () => {
    const stopA = watchTeamNames(teams, vi.fn(async () => {}))
    const stopB = watchTeamNames(teams, vi.fn(async () => {}))
    expect(requests).toHaveLength(1)
    stopA()
    expect(requests[0].closed).toBe(false)
    stopB()
    expect(requests[0].closed).toBe(true)
  })
})
