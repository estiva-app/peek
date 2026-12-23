/**
 * A team's topic and an initiative are the same kind of file; only the team's own list says which is which. So once a
 * tab holds the teams' lists, a link in the text and a row in Ctrl+K draw the # for a topic a team marks, and ◎ for an
 * initiative, wherever they were drawn before the lists came (PEE-127; Katerina, 19 Dec).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ReferenceCandidate } from '@estiva-app/conversation'
import type { FolderSummary, ForeignObject } from '@estiva-app/interop'
import { CommandLauncher } from '@/components/CommandLauncher'
import { MessageRow } from '@/components/ui/MessageLinks'
import { Reference } from '@/components/ui/Reference'
import { DebugProvider } from '@/lib/debug'
import { referenceOfValue } from '@/lib/embedValue'
import { LastSelectionProvider } from '@/lib/lastSelection'
import { ToastProvider } from '@/lib/toast'
import { PeekFrame } from '@/layouts/PeekFrame'
import type { TeamsRead } from '@/nostr/teams'
import { enter } from '@/test-enter'
import { signed } from '@/test/wireRelay'
import { PeekDataProvider } from '@/api'
import { resetTeamsForTests, useTeams } from './useTeams'

const RELAY = 'b'.repeat(64)
const AUTHOR = 'c'.repeat(64)
const TEAM = '33333333-3333-4333-8333-333333333333'
const FOLDER: FolderSummary = { id: TEAM, name: 'Steer', hasState: true, channel: `39000:${RELAY}:${TEAM}`, admins: [] }
const BUGS = `30840:${AUTHOR}:11111111-1111-4111-8111-111111111111`
const IDEAS = `30840:${AUTHOR}:22222222-2222-4222-8222-222222222222`
const LAUNCH = `30840:${AUTHOR}:44444444-4444-4444-8444-444444444444`

const reads = vi.hoisted(() => [] as ((read: TeamsRead) => void)[])
const fileSearch = vi.hoisted(() => vi.fn())
vi.mock('@/nostr/teams', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/nostr/teams')>()),
  readTeamsAsViewer: () => new Promise<TeamsRead>((resolve) => reads.push(resolve)),
  readTeamsFromCopy: () => Promise.resolve(null),
}))
vi.mock('@/auth/heldSession', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/heldSession')>()),
  heldToken: () => ({ accessToken: 't', pubkey: '1'.repeat(64) }),
}))
vi.mock('./relayUrl', () => ({ RELAY_URL: 'https://relay.test', hasRelay: false }))
vi.mock('./useFolderContents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./useFolderContents')>()),
  useFolders: () => ({ folders: [FOLDER], failed: false, retrying: false }),
}))
vi.mock('@/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/api')>()), useFileSearch: fileSearch }))

Element.prototype.scrollIntoView = vi.fn()

/** The team lists #Bugs by address and #Ideas by its id, both as its topics, and the initiative as a plain file. */
const marked: TeamsRead = {
  rosters: { [TEAM]: [] },
  listings: { [TEAM]: [signed({ kind: 30890, created_at: 1_700_000_500, tags: [['d', TEAM], ['a', BUGS, '', 'space'], ['o', IDEAS.split(':')[2], '', 'space'], ['a', LAUNCH]] }, RELAY)] },
  teamsList: { state: 'absent' },
}
const file = (address: string, title: string) =>
  ({ ref: address, address, eventId: 'e'.repeat(64), kind: 30840, noun: 'initiative', widget: 'row', appName: 'Peek', slots: { title: { value: title } }, meta: [], comments: [], actions: [], viaRecommendation: true }) as unknown as ForeignObject
const uriOf = (address: string) => referenceOfValue(address)!

function Teams() {
  useTeams()
  return null
}
const app = (children: React.ReactNode, page = <><Teams />{children}</>) =>
  render(
    <MemoryRouter initialEntries={['/desk']}>
      <DebugProvider>
        <PeekDataProvider>
          <LastSelectionProvider>
            <ToastProvider>
              {page}
            </ToastProvider>
          </LastSelectionProvider>
        </PeekDataProvider>
      </DebugProvider>
    </MemoryRouter>,
  )
/** The mark drawn in here, as a person tells them apart. */
const markIn = (element: Element) => (element.querySelector('.tabler-icon-hash') ? '#' : element.querySelector('.tabler-icon-target') ? '◎' : 'neither')
const listsLand = () => act(async () => reads[0](marked))

beforeEach(() => {
  reads.length = 0
  resetTeamsForTests()
})

describe('a topic a team marks as its own', () => {
  it('wears # in a link in the text, read or still loading, once the teams’ lists land; an initiative keeps ◎', async () => {
    app(
      <>
        <p data-testid="bugs"><Reference uri={uriOf(BUGS)} object={file(BUGS, 'Bugs')} /></p>
        <p data-testid="ideas"><Reference uri={uriOf(IDEAS)} object={file(IDEAS, 'Ideas')} /></p>
        <p data-testid="loading"><Reference uri={uriOf(BUGS)} /></p>
        <p data-testid="launch"><Reference uri={uriOf(LAUNCH)} object={file(LAUNCH, 'Launch')} /></p>
      </>,
    )
    await listsLand()
    expect(Object.fromEntries(['bugs', 'ideas', 'loading', 'launch'].map((id) => [id, markIn(screen.getByTestId(id))]))).toEqual({ bugs: '#', ideas: '#', loading: '#', launch: '◎' })
  })

  it('wears # on a page that reads no teams of its own, as a DM is, which reads them only for a link to a topic', async () => {
    const page = (link: React.ReactNode) => <PeekFrame leftPanel={null} rightPanel={<p data-testid="message">{link}</p>} />
    const issue = `30851:${AUTHOR}:55555555-5555-4555-8555-555555555555`
    const { unmount } = app(null, page(<Reference uri={uriOf(issue)} />))
    await act(async () => {})
    expect(reads).toHaveLength(0)
    unmount()
    app(null, page(<Reference uri={uriOf(BUGS)} object={file(BUGS, 'Bugs')} />))
    await act(async () => {})
    expect(reads).toHaveLength(1)
    await listsLand()
    expect(markIn(screen.getByTestId('message'))).toBe('#')
  })

  it('wears # in its row under a message, there or gone; an initiative that is gone keeps ◎', async () => {
    app(
      <>
        <div data-testid="there"><MessageRow uri={uriOf(BUGS)} object={file(BUGS, 'Bugs')} /></div>
        <div data-testid="gone"><MessageRow uri={uriOf(BUGS)} object={null} /></div>
        <div data-testid="initiative"><MessageRow uri={uriOf(LAUNCH)} object={null} /></div>
      </>,
    )
    await listsLand()
    expect(['there', 'gone', 'initiative'].map((id) => markIn(screen.getByTestId(id)))).toEqual(['#', '#', '◎'])
  })

  it('wears # among Ctrl+K’s results, where an initiative wears ◎', async () => {
    const hit = (address: string, title: string): ReferenceCandidate => ({ id: address, uri: uriOf(address), type: 'topic', kind: 30840, title, caption: '', tier: 2 }) as ReferenceCandidate
    fileSearch.mockReturnValue({ state: { kind: 'done', count: 2 }, hits: [hit(BUGS, 'Bugs in the plan'), hit(LAUNCH, 'Launch plan')] })
    app(<CommandLauncher context={{}} onClose={() => {}} />)
    await enter(document.querySelector<HTMLInputElement>('[data-command-palette-field]')!, 'plan')
    await screen.findByText('Files')
    await listsLand()
    const row = (title: string) => screen.getAllByRole('option').find((option) => option.textContent?.includes(title))!
    expect([markIn(row('Bugs in the plan')), markIn(row('Launch plan'))]).toEqual(['#', '◎'])
  })
})
