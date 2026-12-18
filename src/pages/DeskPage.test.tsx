/**
 * SID-3: a file on the Desk opens beside the lists, and the Desk stays the
 * page. Since FOL-26 a click had navigated to the file's page, which lit
 * another app on the rail and remounted the shell. A Convex topic row opened
 * the same way until FOL-23 took the topic rows away: a topic in somebody's
 * stars or open work draws nothing now (`internal/starred.tsx`).
 *
 * The pane is `useFileView`, the relay conversation `FilePage` draws, and is
 * stood in for here: its own behaviour is `FilePage.test.tsx`'s. What this pins
 * is which file the Desk hands it, that the URL says so, and that nothing
 * leaves `/app/desk`.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { LastSelectionProvider } from '@/lib/lastSelection'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DebugProvider } from '@/lib/debug'
import { ToastProvider } from '@/lib/toast'
import { DeskPage } from './DeskPage'

/** "Widgets", a bare-file topic. */
const WIDGETS_FILE = '30840:b38fd2687b17bbde2e8079577cba601936acfe1b731d2d2ba7cdef29a063db46:7a384136-31a6-4d91-80ac-1d599464d2f2'
/** A file in Open work, a Ship issue say. */
const ISSUE = '30851:aa:issue-1'

const pane = vi.hoisted(() => ({ asked: [] as (string | null)[], resolving: null as string | null }))
// The opens the page-open timer is told of (what it sends for them: src/lib/pageTimings.test.tsx).
const timed = vi.hoisted(() => ({ dmOpens: 0 }))
vi.mock('@/lib/pageTimings', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openedDmOnDesk: () => {
    timed.dmOpens += 1
  },
}))
vi.mock('@/components/views/useFileView', () => ({
  useFileView: ({ address }: { address: string | null }) => {
    pane.asked.push(address)
    return {
      file: address && address !== pane.resolving ? { address, slots: { title: { value: address === ISSUE ? 'Issue one' : 'Widgets' } } } : null,
      // The middle column's parts, for the page's Panel (estiva-ui 0.37.0).
      panel: {
        children: address ? (
          <div data-testid="file-pane" data-address={address}>
            <textarea aria-label="Composer" />
          </div>
        ) : null,
      },
      threadPanel: undefined,
    }
  },
}))
/*
  The page's own pane and header (OPT-12), stood in for: its header is
  `FilePage.test.tsx`'s. What this pins is that the Desk draws the same one,
  and where its writes leave the person.
*/
const filePane = vi.hoisted(() => ({
  callbacks: undefined as { onDeleted: (deleted: unknown) => void; openLineHere?: (line: unknown) => void } | undefined,
}))
/** What the Desk hands a DM's view and a team's chat: their title dots' "open here" (17 November). */
const handed = vi.hoisted(() => ({
  dm: undefined as ((line: unknown) => void) | undefined,
  chat: undefined as ((line: unknown) => void) | undefined,
  /** The open DM's thread, as the Desk opens it for a reply's line. */
  dmThread: [] as (string | null)[],
}))
vi.mock('@/components/views/useFilePane', () => ({
  useFilePane: (
    view: { panel: { children: React.ReactNode } },
    callbacks: NonNullable<typeof filePane.callbacks>,
  ) => {
    filePane.callbacks = callbacks
    return {
      pane: (
        <div>
          <div data-testid="file-header" />
          {view.panel.children}
        </div>
      ),
      dialogs: null,
      openControl: vi.fn(),
      member: undefined,
    }
  },
}))
vi.mock('@/components/views/useDmConversationView', () => ({
  useDmConversationView: ({ dmId, openLineHere }: { dmId: string | null; openLineHere?: (line: unknown) => void }) => {
    handed.dm = openLineHere
    return {
      rightPanel: dmId ? <div data-testid="dm-pane">{dmId}</div> : <div data-testid="nothing-open" />,
      threadPanel: undefined,
      replyOnlyThread: undefined,
      openThread: (id: string | null) => void handed.dmThread.push(id),
    }
  },
}))
const openWork = vi.hoisted(() => ({ remove: vi.fn(), removeDm: vi.fn(), addScreener: vi.fn() }))
/** A second Open work file, for the order test. */
const SECOND = `30851:${'a'.repeat(64)}:5b8e2c4a-1f3d-4e6b-9a7c-2d4f6e8a0b1c`
const desk = vi.hoisted(() => ({
  openWork: [] as unknown[],
  urgent: [] as unknown[],
  screener: [] as unknown[],
  unread: {} as Record<string, boolean>,
  /** What lit each file row, by ref, and each DM, by person: the rows' cards (ACT-9). */
  news: {} as Record<string, unknown[]>,
  dmUnread: {} as Record<string, boolean>,
  dmNews: {} as Record<string, unknown[]>,
  /** The tab's teams read, for a team's chat in Open work (Q-37): none unless a test says. */
  teams: [] as unknown[],
  chatUnread: {} as Record<string, boolean>,
  /** What lit each team's chat, by team: its row's card. */
  chatNews: {} as Record<string, unknown[]>,
  /** A list the Desk needs could not be read (PEEKS-26): which, and what its "Try again" asks. */
  openWorkRetry: undefined as (() => void) | undefined,
  starredRetry: undefined as (() => void) | undefined,
}))
vi.mock('@/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/api')),
  // Desk's loader reads the providers this file stands in for (PEE-5). Its pacing and HTTP wait are tested in
  // platform and bridge.test.ts; the hook itself is proven by scripts/probe-first-load.mjs on production.
  useLoadAhead: () => {},
  useUnread: () => ({ dmHasUnread: (dmId: string) => desk.dmUnread[dmId] === true, dmNews: (dmId: string) => desk.dmNews[dmId] ?? [], dmTone: () => 'blue' }),
  useDeskListedNews: () => new Map(),
  useMentionNames: () => [{ pubkey: 'qa2', name: 'QA-2' }],
  useRowNewsDetails: () => ({
    wordsOf: (item: { words?: string }) => item.words,
    titleOf: () => undefined,
  }),
  useStarred: () => ({
    entries: [{ id: 'star-dm', kind: 'dm', dmId: 'dm-1', name: 'Ana' }],
    isDmStarred: () => true,
    toggleDm: vi.fn(),
    isLoading: !!desk.starredRetry,
    failed: !!desk.starredRetry,
    retry: desk.starredRetry,
  }),
  useDeskLoading: () => !!desk.openWorkRetry,
  useDeskRetry: () => desk.openWorkRetry,
  useDeskItems: () => ({ openWork: desk.openWork, urgent: desk.urgent }),
  useTeams: () => ({ teams: desk.teams, failed: false, reload: async () => {} }),
  useTeamChatNews: () => ({ unread: desk.chatUnread, news: desk.chatNews, tones: {} }),
  useScreenerItems: () => desk.screener,
  useOpenWorkActivity: () => () => undefined,
  useLiveConversationBadges: () => ({ counts: {}, unread: desk.unread, news: desk.news, fills: {}, tones: {} }),
  useOpenWorkFiles: () => ({ remove: openWork.remove, add: vi.fn(), has: () => true }),
  usePeekActions: () => ({ removeDmFromOpenWork: openWork.removeDm, addScreenerToOpenWork: openWork.addScreener }),
}))
// A team's chat beside the Desk is its own page's (TeamChat's tests draw it): here, which team it is.
vi.mock('@/components/views/TeamChat', () => ({
  TeamChat: ({ team, openLineHere }: { team: { name: string }; openLineHere?: (line: unknown) => void }) => {
    handed.chat = openLineHere
    return <div data-testid="team-chat">{team.name}</div>
  },
}))
/** Whether the frame's rail is folded: the frame provides it around the list column, as `PeekFrame` does. */
const frame = vi.hoisted(() => ({ railClosed: false }))
vi.mock('@/layouts/PeekFrame', async () => {
  const { RailClosed } = await import('@/layouts/railClosed')
  return {
    PeekFrame: ({ leftPanel, rightPanel, threadPanel }: Record<string, React.ReactNode>) => (
      <div>
        <section data-testid="left">
          <RailClosed value={frame.railClosed}>{leftPanel}</RailClosed>
        </section>
        <section data-testid="middle">{rightPanel}</section>
        <section data-testid="thread">{threadPanel}</section>
      </div>
    ),
  }
})

function Probe() {
  const location = useLocation()
  return <output data-testid="url">{location.pathname + location.search}</output>
}

/** A way off Desk and back, plain: what the rail does. */
function Go({ to, label }: { to: string; label: string }) {
  const navigate = useNavigate()
  return <button onClick={() => navigate(to)}>{label}</button>
}

function mount(url = '/app/desk') {
  return render(
    <ToastProvider>
    <DebugProvider>
      <LastSelectionProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/app/desk" element={<><DeskPage /><Go to="/app/dms" label="Leave Desk" /><Probe /></>} />
            <Route path="/app/dms" element={<><Go to="/app/desk" label="Back to Desk" /><Probe /></>} />
            <Route path="*" element={<Probe />} />
          </Routes>
        </MemoryRouter>
      </LastSelectionProvider>
    </DebugProvider>
    </ToastProvider>,
  )
}

const url = () => screen.getByTestId('url').textContent
const deskWith = (address: string) => `/app/desk?${new URLSearchParams({ open: address })}`

const openWorkFile = (address: string, title: string) => ({
  id: `ow_file_${address}`,
  kind: 'file',
  address,
  title,
  object: { ref: address, kind: 30851 },
})

beforeEach(() => {
  pane.asked = []
  pane.resolving = null
  openWork.remove.mockClear()
  openWork.removeDm.mockClear()
  desk.openWork = [openWorkFile(ISSUE, 'Issue one')]
  desk.urgent = []
  desk.screener = []
  openWork.addScreener.mockClear()
  desk.unread = {}
  desk.news = {}
  desk.dmUnread = {}
  desk.dmNews = {}
  desk.chatNews = {}
  desk.openWorkRetry = undefined
  desk.starredRetry = undefined
  handed.dmThread = []
})

describe('a Desk whose lists could not be read (PEEKS-26)', () => {
  it.each([
    ['Open work', true, false],
    ['Starred', false, true],
    ['both', true, true],
  ])('says so when it is %s, and “Try again” asks for what failed', (_name, openWorkFails, starredFails) => {
    const askOpenWork = vi.fn()
    const askStarred = vi.fn()
    desk.openWorkRetry = openWorkFails ? askOpenWork : undefined
    desk.starredRetry = starredFails ? askStarred : undefined
    mount()
    expect(screen.getByText('Could not load.', { exact: false })).toBeInTheDocument()
    expect(screen.queryByText('Issue one')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(askOpenWork).toHaveBeenCalledTimes(openWorkFails ? 1 : 0)
    expect(askStarred).toHaveBeenCalledTimes(starredFails ? 1 : 0)
  })
})

/** Katerina, 31 October: the fold hides the rail and the page's list column together, on Desk as in Folders. */
describe('the sidebar fold on Desk', () => {
  afterEach(() => {
    frame.railClosed = false
  })

  it('closes the Desk column when the frame folds the rail', () => {
    frame.railClosed = true
    mount()
    expect(within(screen.getByTestId('left')).getAllByText('Desk')[0].closest('[data-collapsed]')).not.toBeNull()
  })
})

describe('Open work keeps the person’s order', () => {
  it('does not move an unread file ahead of a read one, so reading it moves nothing', () => {
    // It used to sort unread first: a file opened from the Screener drew first
    // and dropped to last the moment it was read.
    desk.openWork = [openWorkFile(ISSUE, 'Issue one'), openWorkFile(SECOND, 'Issue two')]
    desk.unread = { [SECOND]: true }
    mount()
    const left = screen.getByTestId('left').textContent ?? ''
    expect(left.indexOf('Issue one')).toBeGreaterThanOrEqual(0)
    expect(left.indexOf('Issue one')).toBeLessThan(left.indexOf('Issue two'))
  })
})

describe('Open work while a file is still on its way (aec00dfc; Miky, 27 Nov)', () => {
  it('draws a placeholder row where the file will be, never the empty text', () => {
    desk.openWork = [openWorkFile(ISSUE, 'Issue one'), { id: `ow_loading_${SECOND}`, kind: 'loading', address: SECOND }]
    mount()
    const left = screen.getByTestId('left')
    expect(left.textContent).not.toContain('Organize what you want to read')
    // Only the file is a row to open: the placeholder links nowhere until it is the file.
    const rowLinks = within(left)
      .getAllByRole('link')
      .map((link) => link.getAttribute('href') ?? '')
      .filter((href) => href.startsWith('/app/desk?') || /^\/app\/dms\/./.test(href))
    // The file, and Starred's DM below: nothing for the placeholder.
    expect(rowLinks).toEqual([`/app/desk?${new URLSearchParams({ open: ISSUE })}`, '/app/dms/dm-1'])
  })

  it('says Open work is empty only when it holds nothing to draw', () => {
    desk.openWork = []
    mount()
    expect(screen.getByTestId('left').textContent).toContain('Organize what you want to read')
  })
})

/** Hovers `target` and returns the tooltip's text once it opens, or null when none does. */
async function hoverTooltip(target: HTMLElement): Promise<string | null> {
  // `shouldAdvanceTime`: user-event's act wrapper waits on a setTimeout(0), which a clock that never moves never fires.
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).hover(target)
    // Past the tooltip's 300ms wait (D23).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    return screen.queryByRole('tooltip')?.textContent ?? null
  } finally {
    vi.useRealTimers()
  }
}

describe('a Desk row draws its file’s title alone, its summary (SPEC §6.12) on hover (SUM-9)', () => {
  it('in Open work: one line, the summary when the name is hovered, and no tooltip for a file with none', async () => {
    desk.openWork = [
      { ...openWorkFile(ISSUE, 'Issue one'), object: { ref: ISSUE, kind: 30851, slots: { subtitle: { value: 'Why the file route moves.' } } } },
      openWorkFile(SECOND, 'Issue two'),
    ]
    mount()
    const left = within(screen.getByTestId('left'))
    expect(left.queryByText('Why the file route moves.')).toBeNull()
    // The one with none first, so a tooltip still closing from the other cannot answer for it.
    expect(await hoverTooltip(left.getByText('Issue two'))).toBeNull()
    expect(await hoverTooltip(left.getByText('Issue one'))).toBe('Why the file route moves.')
  })

  it('in Urgent: one line, the summary when the name is hovered', async () => {
    desk.openWork = []
    desk.urgent = [{ id: 'u-1', kind: 'file', address: SECOND, fileKind: 30851, title: 'Urgent issue', summary: 'Totals are off by a cent.' }]
    mount()
    const left = within(screen.getByTestId('left'))
    expect(left.queryByText('Totals are off by a cent.')).toBeNull()
    expect(await hoverTooltip(left.getByText('Urgent issue'))).toBe('Totals are off by a cent.')
  })
})

describe('Desk opens a file beside its lists (SID-3)', () => {
  it('opens an Open work file in place, with a composer, rather than on its own page', () => {
    mount()
    fireEvent.click(screen.getByText('Issue one'))
    expect(url()).toBe(deskWith(ISSUE))
    expect(screen.getByTestId('file-pane').dataset.address).toBe(ISSUE)
    expect(screen.getByLabelText('Composer')).toBeTruthy()
  })

  it('keeps the file open across a reload of the Desk URL', () => {
    mount(deskWith(WIDGETS_FILE))
    expect(screen.getByTestId('file-pane').dataset.address).toBe(WIDGETS_FILE)
    expect(url()).toBe(deskWith(WIDGETS_FILE))
  })

  it('draws the page’s header, with no link to a full page: there is only one page (OPT-12)', () => {
    mount(deskWith(WIDGETS_FILE))
    expect(within(screen.getByTestId('middle')).getByTestId('file-header')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Open full page' })).toBeNull()
  })

  it('deleting the open file closes its pane and stays on the Desk (OPT-12)', () => {
    mount(deskWith(WIDGETS_FILE))
    act(() => filePane.callbacks!.onDeleted({ address: WIDGETS_FILE }))
    expect(url()).toBe('/app/desk')
    expect(screen.queryByTestId('file-pane')).toBeNull()
  })

  it('a DM closes the open file, and the file param goes with it', () => {
    mount(deskWith(WIDGETS_FILE))
    fireEvent.click(screen.getByText('Ana'))
    expect(url()).toBe('/app/desk')
    expect(screen.queryByTestId('file-pane')).toBeNull()
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-1')
    expect(pane.asked.at(-1)).toBeNull()
  })

  it('a DM picked on the Desk is timed as an open, once per DM, and not when the Desk comes back with it (EVE-4)', () => {
    mount(deskWith(WIDGETS_FILE))
    timed.dmOpens = 0
    fireEvent.click(screen.getByText('Ana'))
    expect(timed.dmOpens).toBe(1)
    fireEvent.click(screen.getByText('Ana')) // the DM already open
    expect(timed.dmOpens).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Leave Desk' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back to Desk' }))
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-1')
    expect(timed.dmOpens).toBe(1)
  })

  it('the DM Desk had open is open again when the person comes back (5 October)', () => {
    mount(deskWith(WIDGETS_FILE))
    fireEvent.click(screen.getByText('Ana'))
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-1')
    // Leave Desk, and come back to it.
    fireEvent.click(screen.getByRole('button', { name: 'Leave Desk' }))
    expect(url()).toBe('/app/dms')
    fireEvent.click(screen.getByRole('button', { name: 'Back to Desk' }))
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-1')
  })

  it('removing the open file from Open work closes it', () => {
    mount(deskWith(ISSUE))
    // The ✕ is NavItem's: always there, shown under the pointer by CSS, and named for its row.
    fireEvent.click(within(screen.getByTestId('left')).getByRole('button', { name: 'Remove from list: Issue one' }))
    expect(openWork.remove).toHaveBeenCalledWith(ISSUE)
    expect(url()).toBe('/app/desk')
  })
})

describe('the tab names what the Desk has open (SFX-2; Miky, 30 October)', () => {
  it('"Desk" with nothing open, the file once one opens, the person once a DM does', () => {
    mount()
    expect(document.title).toBe('Desk – Peek')
    fireEvent.click(screen.getByText('Issue one'))
    expect(document.title).toBe('Issue one – Peek')
    fireEvent.click(screen.getByText('Ana'))
    expect(document.title).toBe('Ana – Peek')
  })

  it('a file opened from a Desk link names itself', () => {
    mount(deskWith(WIDGETS_FILE))
    expect(document.title).toBe('Widgets – Peek')
  })

  it('a file still resolving, or one that can’t be read, is just "Peek", not "Desk"', () => {
    pane.resolving = WIDGETS_FILE
    mount(deskWith(WIDGETS_FILE))
    expect(document.title).toBe('Peek')
  })
})

/*
  The Desk's rows are the package's NavItem (Katerina, 14 October): each is a
  link, a plain click still opens it beside the lists, Open work keeps its ✕,
  and an archived file stays on the list and says so under the pointer.
*/
describe('Desk rows on NavItem', () => {
  const left = () => within(screen.getByTestId('left'))
  const linkFor = (name: string) => left().getByText(name).closest('a')!

  it('each row is a link: a file to its Desk address, a DM to the person', () => {
    mount()
    expect(linkFor('Issue one').getAttribute('href')).toBe(deskWith(ISSUE))
    expect(linkFor('Ana').getAttribute('href')).toBe('/app/dms/dm-1')
  })

  it('a plain click on a starred DM opens it here, and the Desk stays the page', () => {
    mount()
    fireEvent.click(linkFor('Ana'))
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-1')
    expect(url()).toBe('/app/desk')
  })

  it('a click with Ctrl or Cmd is the link’s: nothing opens here', () => {
    mount()
    fireEvent.click(linkFor('Issue one'), { ctrlKey: true })
    fireEvent.click(linkFor('Ana'), { metaKey: true })
    expect(screen.queryByTestId('file-pane')).toBeNull()
    expect(screen.queryByTestId('dm-pane')).toBeNull()
    expect(url()).toBe('/app/desk')
  })

  it('an archived file stays in Open work and carries the Archived chip; one that is not, none', () => {
    desk.openWork = [
      { ...openWorkFile(ISSUE, 'Issue one'), object: { ref: ISSUE, kind: 30851, archived: { by: 'aa', at: 1 } } },
      openWorkFile(SECOND, 'Issue two'),
    ]
    mount()
    expect(within(linkFor('Issue one')).getByText('Archived')).toBeTruthy()
    expect(within(linkFor('Issue two')).queryByText('Archived')).toBeNull()
  })

  it('a file archived while unread is in the Screener with the Archived chip, and its Open work adds it to Open work (PEE-68)', () => {
    desk.openWork = []
    const row = (address: string, title: string, archived?: boolean) => ({
      id: `sc_file_${address}`,
      kind: 'file',
      address,
      fileKind: 30851,
      title,
      preview: `A comment on ${title}`,
      ...(archived ? { archived } : {}),
    })
    desk.screener = [row(ISSUE, 'Archived issue', true), row(SECOND, 'Live issue')]
    mount()
    // A row is the nearest box around its title that holds its own Open work.
    const rowOf = (title: string) => {
      let el: HTMLElement | null = screen.getByText(title)
      while (el && !within(el).queryByRole('button', { name: 'Open work' })) el = el.parentElement
      return el as HTMLElement
    }
    const archivedRow = rowOf('Archived issue')
    const liveRow = rowOf('Live issue')
    expect(within(archivedRow).getByText('Archived')).toBeTruthy()
    expect(within(liveRow).queryByText('Archived')).toBeNull()

    fireEvent.click(within(archivedRow).getByRole('button', { name: 'Open work' }))
    expect(openWork.addScreener).toHaveBeenCalledWith(`sc_file_${ISSUE}`, { kind: 'file', address: ISSUE })
  })

  it('a DM in Open work has the ✕ too, and it takes the DM off by its person', () => {
    desk.openWork = [{ id: 'ow_dm_dm-2', kind: 'dm', dmId: 'dm-2', name: 'Bo' }]
    mount()
    fireEvent.click(left().getByRole('button', { name: 'Remove from list: Bo' }))
    expect(openWork.removeDm).toHaveBeenCalledWith('dm-2')
  })

  /*
    A team's chat in Open work (Katerina, 16 November, Q-37): a row wearing `#` and its team's chat name, which opens
    the chat beside the Desk as any Open work row opens (Q-52), and whose ✕ takes it off by its address.
  */
  describe('a team’s chat in Open work (Q-37, B-14)', () => {
    const CHAT = '39000::eng'
    const ENG = { id: 'eng', name: 'Engineering', chatAddress: CHAT, chat: { in: true }, company: false, archived: false, members: [], listed: [] }
    beforeEach(() => {
      desk.openWork = [{ id: `ow_chat_${CHAT}`, kind: 'chat', address: CHAT }]
      desk.teams = [ENG]
      desk.chatUnread = {}
    })

    it('is a # row named as the team’s chat; a click opens it beside the Desk', () => {
      mount()
      const row = left().getByRole('link', { name: 'engineering' })
      expect(row.closest('li, div')!.parentElement!.querySelector('.tabler-icon-hash')).not.toBeNull()
      fireEvent.click(row)
      expect(within(screen.getByTestId('middle')).getByTestId('team-chat').textContent).toBe('Engineering')
      expect(screen.getByTestId('url').textContent).toContain(`open=${encodeURIComponent(CHAT)}`)
    })

    it('carries the chat’s dot while it is lit', () => {
      desk.chatUnread = { eng: true }
      mount()
      expect(left().getByRole('link', { name: 'engineering' }).closest('li, div')!.parentElement!.querySelector('[data-unread], [data-unread-dot]')).not.toBeNull()
    })

    it('its ✕ takes it off by its address', () => {
      mount()
      fireEvent.click(left().getByRole('button', { name: 'Remove from list: engineering' }))
      expect(openWork.remove).toHaveBeenCalledWith(CHAT)
    })

    it('a line in its title dot opens here, at its thread: the Desk stays the Desk (Katerina, 17 November)', () => {
      mount()
      fireEvent.click(left().getByRole('link', { name: 'engineering' }))
      expect(handed.chat).toBeTypeOf('function')
      act(() => handed.chat!({ id: 'm-7', by: 'qa2', at: 1, reason: 'mention', root: 'm-5', seen: false, href: '/app/teams/eng/chat?thread=m-5' }))
      expect(url()).toBe(`/app/desk?${new URLSearchParams({ open: CHAT, thread: 'm-5' })}`)
      expect(within(screen.getByTestId('middle')).getByTestId('team-chat').textContent).toBe('Engineering')
    })

    it('draws no row while its team is not held, or once the viewer is not in its chat', () => {
      desk.teams = []
      const first = mount()
      expect(left().queryByRole('link', { name: 'engineering' })).toBeNull()
      first.unmount()
      desk.teams = [{ ...ENG, chat: { in: false } }]
      mount()
      expect(left().queryByRole('link', { name: 'engineering' })).toBeNull()
    })
  })

  // One icon per kind on the Desk too (Katerina, 17 November): # a team's topic, ◎ an initiative, never the dashed circle.
  it('a topic in Open work wears ◎ as an initiative, and # once its team marks it as one of its topics', () => {
    const TOPIC = `30840:${'c'.repeat(64)}:launch`
    desk.openWork = [{ ...openWorkFile(TOPIC, 'Launch'), object: { ref: TOPIC, kind: 30840 } }]
    desk.teams = []
    const first = mount()
    const rowOf = () => left().getByRole('link', { name: 'Launch' }).closest('li, div')!.parentElement!
    expect(rowOf().querySelector('.tabler-icon-target')).not.toBeNull()
    first.unmount()
    desk.teams = [{ id: 'eng', name: 'Engineering', chatAddress: '39000::eng', chat: { in: true }, listed: [{ address: TOPIC, space: true }] }]
    mount()
    expect(rowOf().querySelector('.tabler-icon-hash')).not.toBeNull()
    desk.teams = []
  })

  it('only Open work has the ✕: a starred row has none', () => {
    mount()
    expect(left().queryByRole('button', { name: 'Remove from list: Ana' })).toBeNull()
    expect(left().getByRole('button', { name: 'Remove from list: Issue one' })).toBeTruthy()
  })

  it('the open file is the current row', () => {
    mount(deskWith(ISSUE))
    expect(linkFor('Issue one').getAttribute('aria-current')).toBe('page')
    expect(linkFor('Ana').getAttribute('aria-current')).toBeNull()
  })
})

/** The Desk's lists. */
const leftColumn = () => within(screen.getByTestId('left'))

/** A Screener row for a file, as the fold makes it. */
const screenerFile = (address: string, title: string) => ({
  id: `sc_file_${address}`,
  kind: 'file',
  address,
  fileKind: 30851,
  title,
  preview: `A comment on ${title}`,
})
/** A Screener row for a DM. */
const screenerDm = (dmId: string, authorName: string) => ({
  id: `sc_dm_${dmId}`,
  kind: 'dm',
  dmId,
  authorName,
  preview: `A message from ${authorName}`,
})
/** The Screener row whose title or sender is `name`: the nearest box around it holding its own Open work. */
function screenerRow(name: string): HTMLElement {
  let el: HTMLElement | null = leftColumn().getAllByText(name)[0]
  while (el && !within(el).queryByRole('button', { name: 'Open work' })) el = el.parentElement
  return el as HTMLElement
}

describe('the Screener’s Open work (Katerina, 30 October)', () => {
  it('with nothing open, opens the file it adds beside the lists, lit in Open work', () => {
    desk.screener = [screenerFile(SECOND, 'Issue two')]
    mount()
    fireEvent.click(within(screenerRow('Issue two')).getByRole('button', { name: 'Open work' }))
    expect(openWork.addScreener).toHaveBeenCalledWith(`sc_file_${SECOND}`, { kind: 'file', address: SECOND })
    expect(url()).toBe(deskWith(SECOND))
    expect(screen.getByTestId('file-pane').getAttribute('data-address')).toBe(SECOND)
  })

  it('with nothing open, opens the DM it adds', () => {
    desk.screener = [screenerDm('dm-7', 'Cleo')]
    mount()
    fireEvent.click(within(screenerRow('Cleo')).getByRole('button', { name: 'Open work' }))
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-7')
  })

  it('with a file already open, adds the item and leaves the open file where it is', () => {
    desk.screener = [screenerFile(SECOND, 'Issue two')]
    mount(deskWith(ISSUE))
    fireEvent.click(within(screenerRow('Issue two')).getByRole('button', { name: 'Open work' }))
    expect(openWork.addScreener).toHaveBeenCalledWith(`sc_file_${SECOND}`, { kind: 'file', address: SECOND })
    expect(url()).toBe(deskWith(ISSUE))
  })

  it('says so in a toast, whose Undo takes the file off Open work, closes it, and brings its row back', () => {
    desk.screener = [screenerFile(SECOND, 'Issue two')]
    mount()
    fireEvent.click(within(screenerRow('Issue two')).getByRole('button', { name: 'Open work' }))
    expect(leftColumn().queryByText('A comment on Issue two')).toBeNull()
    const toast = screen.getByText('Added to Open work').closest('[role="dialog"]') as HTMLElement
    fireEvent.click(within(toast).getByRole('button', { name: 'Undo' }))
    expect(openWork.remove).toHaveBeenCalledWith(SECOND)
    expect(url()).toBe('/app/desk')
    expect(leftColumn().getByText('A comment on Issue two')).toBeTruthy()
  })
})

describe('a click on a Screener row reads the item on its own page (Katerina, 30 October)', () => {
  it('a file goes to its page under Topics, and nothing is added to Open work', () => {
    desk.screener = [screenerFile(SECOND, 'Issue two')]
    mount()
    fireEvent.click(leftColumn().getByText('A comment on Issue two'))
    expect(url()).toBe('/issue/issue-two-5b8e2c4a-1f3d-4e6b-9a7c-2d4f6e8a0b1c')
    expect(openWork.addScreener).not.toHaveBeenCalled()
  })

  // At the comment that brought it in: its thread opens, and the conversation lands on it (Katerina, 17 November, U-07).
  it('a file goes to its page at the thread of the comment that brought it in', () => {
    desk.screener = [{ ...screenerFile(SECOND, 'Issue two'), thread: 'comment-7' }]
    mount()
    fireEvent.click(leftColumn().getByText('A comment on Issue two'))
    expect(url()).toBe('/issue/issue-two-5b8e2c4a-1f3d-4e6b-9a7c-2d4f6e8a0b1c?thread=comment-7')
  })

  it('a DM goes to the person’s page', () => {
    desk.screener = [screenerDm('dm-7', 'Cleo')]
    mount()
    fireEvent.click(leftColumn().getByText('A message from Cleo'))
    expect(url()).toBe('/app/dms/dm-7')
  })
})

describe('what Urgent shows is not screened as well (Katerina, 30 October)', () => {
  it('an urgent DM and an urgent file are left out of the Screener; the rest stay', () => {
    desk.urgent = [
      { id: 'urg_dm_dm-8', kind: 'dm', dmId: 'dm-8', name: 'Dara' },
      { id: `urg_file_${ISSUE}`, kind: 'file', address: ISSUE, fileKind: 30851, title: 'Issue one' },
    ]
    desk.screener = [screenerDm('dm-8', 'Dara'), screenerFile(ISSUE, 'Issue one'), screenerDm('dm-7', 'Cleo')]
    mount()
    expect(leftColumn().queryByText('A message from Dara')).toBeNull()
    expect(leftColumn().queryByText('A comment on Issue one')).toBeNull()
    expect(leftColumn().getByText('A message from Cleo')).toBeTruthy()
  })
})

/** Hovers `target` and waits past the card's 350ms. */
async function hoverCard(target: HTMLElement) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).hover(target)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
  } finally {
    vi.useRealTimers()
  }
}

const PAGE = '30842:bb:page-1'
const line = (id: string, words: string, extra: Record<string, unknown> = {}) => ({ id, by: 'qa2', at: 1_700_000_000, reason: 'message', root: id, words, ...extra })

describe('resting on a lit Desk row shows what is new there, as in the sidebar (ACT-9)', () => {
  it('a lit topic lists what lit it, a listed page’s comment too, and a click opens that page here at its thread', async () => {
    desk.openWork = [{ ...openWorkFile(WIDGETS_FILE, 'Launch plan'), object: { ref: WIDGETS_FILE, kind: 30840 } }]
    desk.unread = { [WIDGETS_FILE]: true }
    desk.news = { [WIDGETS_FILE]: [line('c-1', 'Totals moved to Friday', { file: PAGE })] }
    mount()
    await hoverCard(leftColumn().getByText('Launch plan'))
    expect(screen.getByText('QA-2')).toBeTruthy()
    fireEvent.click(screen.getByText('Totals moved to Friday'))
    // The Desk stays the page: the listed page opens in its panel, at the comment's thread.
    expect(url()).toBe(`/app/desk?${new URLSearchParams({ open: PAGE, thread: 'c-1' })}`)
    expect(screen.getByTestId('file-pane').dataset.address).toBe(PAGE)
  })

  it('a line in the open file’s title dot opens here too, at its thread, never on its own page (Katerina, 17 November)', () => {
    mount()
    fireEvent.click(leftColumn().getByText('Issue one'))
    expect(filePane.callbacks?.openLineHere).toBeTypeOf('function')
    // A comment on the file itself: the same file, at its thread.
    act(() => filePane.callbacks!.openLineHere!({ ...line('c-9', 'On the issue'), seen: false, href: `/issue/x?thread=c-9` }))
    expect(url()).toBe(`/app/desk?${new URLSearchParams({ open: ISSUE, thread: 'c-9' })}`)
    // One said on a file it lists: that file, here, at its thread.
    act(() => filePane.callbacks!.openLineHere!({ ...line('c-10', 'On a listed page', { file: PAGE }), seen: false, href: `/page/x?thread=c-10` }))
    expect(url()).toBe(`/app/desk?${new URLSearchParams({ open: PAGE, thread: 'c-10' })}`)
    expect(screen.getByTestId('file-pane').dataset.address).toBe(PAGE)
  })

  it('a line in the open DM’s title dot opens it here (Katerina, 17 November)', () => {
    mount()
    fireEvent.click(leftColumn().getByText('Ana'))
    expect(handed.dm).toBeTypeOf('function')
    act(() => handed.dm!({ ...line('m-4', 'See you at three'), seen: false, href: '/app/dms/dm-1' }))
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-1')
    expect(url()).toBe('/app/desk')
  })

  it('a row with no dot opens no card, whatever its news says', async () => {
    desk.news = { [ISSUE]: [line('c-2', 'Read already')] }
    mount()
    await hoverCard(leftColumn().getByText('Issue one'))
    expect(screen.queryByText('Read already')).toBeNull()
  })

  it('a lit starred DM lists its new messages, and a click opens the DM here', async () => {
    desk.dmUnread = { 'dm-1': true }
    desk.dmNews = { 'dm-1': [line('m-1', 'Are you free at three?')] }
    mount()
    await hoverCard(leftColumn().getByText('Ana'))
    fireEvent.click(screen.getByText('Are you free at three?'))
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-1')
    expect(url()).toBe('/app/desk')
  })

  it('an Urgent DM lists only the urgent messages that put it there', async () => {
    desk.urgent = [{ id: 'urg_dm_dm-8', kind: 'dm', dmId: 'dm-8', name: 'Dara' }]
    desk.dmNews = { 'dm-8': [line('m-2', 'Server is down', { urgent: true }), line('m-3', 'Also, lunch?')] }
    mount()
    await hoverCard(leftColumn().getByText('Dara'))
    expect(screen.getByText('Server is down')).toBeTruthy()
    expect(screen.queryByText('Also, lunch?')).toBeNull()
  })

  it('an Urgent file lists its urgent comments', async () => {
    desk.openWork = []
    desk.urgent = [
      { id: `urg_file_${SECOND}`, kind: 'file', address: SECOND, fileKind: 30851, title: 'Urgent issue', news: [line('c-3', 'Totals are off', { reason: 'mention', urgent: true })] },
    ]
    mount()
    await hoverCard(leftColumn().getByText('Urgent issue'))
    expect(screen.getByText('mentioned you')).toBeTruthy()
    fireEvent.click(screen.getByText('Totals are off'))
    expect(url()).toBe(`/app/desk?${new URLSearchParams({ open: SECOND, thread: 'c-3' })}`)
  })
})

/*
  Every activity line on the Desk opens beside the Desk's lists, never on its own page (Katerina, 17 November: "we need
  to make sure eveything works like that on desk"): each section's row card, for a file, a team's chat and a DM, its
  "N more", and the open item's title dot (above). Only the Screener opens where an item lives, as she decided (Q-54).
*/
describe('every activity line on the Desk opens here (17 November)', () => {
  it('Open work: a file’s card line opens it here, at its thread', async () => {
    desk.unread = { [ISSUE]: true }
    desk.news = { [ISSUE]: [line('c-11', 'Ready for review')] }
    mount()
    await hoverCard(leftColumn().getByText('Issue one'))
    fireEvent.click(screen.getByText('Ready for review'))
    expect(url()).toBe(`/app/desk?${new URLSearchParams({ open: ISSUE, thread: 'c-11' })}`)
    expect(screen.getByTestId('file-pane').dataset.address).toBe(ISSUE)
  })

  it('Open work: a card’s “N more” opens the item here', async () => {
    desk.unread = { [ISSUE]: true }
    desk.news = { [ISSUE]: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => line(`c-${id}`, `Comment ${id}`)) }
    mount()
    await hoverCard(leftColumn().getByText('Issue one'))
    fireEvent.click(screen.getByRole('button', { name: '1 more' }))
    expect(url()).toBe(deskWith(ISSUE))
  })

  it('Open work: a DM’s card line opens the DM here, and a reply its thread there', async () => {
    desk.openWork = [{ id: 'ow_dm_dm-2', kind: 'dm', dmId: 'dm-2', name: 'Bo' }]
    desk.dmUnread = { 'dm-2': true }
    desk.dmNews = { 'dm-2': [line('m-8', 'Agreed', { root: 'm-6' })] }
    mount()
    await hoverCard(leftColumn().getByText('Bo'))
    fireEvent.click(screen.getByText('Agreed'))
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-2')
    expect(url()).toBe('/app/desk')
    expect(handed.dmThread).toContain('m-6')
  })

  it('Open work: a team chat’s card line opens the chat here, at its thread', async () => {
    const CHAT = '39000::eng'
    desk.openWork = [{ id: `ow_chat_${CHAT}`, kind: 'chat', address: CHAT }]
    desk.teams = [{ id: 'eng', name: 'Engineering', chatAddress: CHAT, chat: { in: true }, company: false, archived: false, members: [], listed: [] }]
    desk.chatUnread = { eng: true }
    desk.chatNews = { eng: [line('m-9', 'In the chat', { root: 'm-5' })] }
    try {
      mount()
      await hoverCard(leftColumn().getByText('engineering'))
      fireEvent.click(screen.getByText('In the chat'))
      expect(url()).toBe(`/app/desk?${new URLSearchParams({ open: CHAT, thread: 'm-5' })}`)
      expect(within(screen.getByTestId('middle')).getByTestId('team-chat').textContent).toBe('Engineering')
    } finally {
      desk.teams = []
      desk.chatUnread = {}
    }
  })

  it('Urgent: a DM’s card line opens the DM here', async () => {
    desk.urgent = [{ id: 'urg_dm_dm-8', kind: 'dm', dmId: 'dm-8', name: 'Dara' }]
    desk.dmNews = { 'dm-8': [line('m-2', 'Server is down', { urgent: true })] }
    mount()
    await hoverCard(leftColumn().getByText('Dara'))
    fireEvent.click(screen.getByText('Server is down'))
    expect(screen.getByTestId('dm-pane').textContent).toBe('dm-8')
    expect(url()).toBe('/app/desk')
  })
})
