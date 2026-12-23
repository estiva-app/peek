/**
 * The Teams column when the teams answered and their topics did not (PEE-89): the teams and their chats stay to open,
 * and the column says that topics are missing, rather than looking complete or taking the teams away with them.
 */
import { expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Team } from '@/api'

const read = vi.hoisted(() => ({ teamsRead: true, topics: { failed: false, missing: [] as string[] } }))
const PK = 'b38fd2687b17bbde2e8079577cba601936acfe1b731d2d2ba7cdef29a063db46'
const ENGINEERING = {
  id: 'eng', name: 'Engineering', archived: false, company: false, private: false, admins: [], members: [],
  isMember: true, isFollowing: false, listed: [], chatAddress: `39000:${PK}:eng`, chat: 'none' as unknown as Team['chat'],
} satisfies Team

vi.mock('@/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/api')),
  useTeams: () => ({ teams: read.teamsRead ? [ENGINEERING] : null, failed: false }),
  useTeamTopics: () => ({ topics: new Map(), loading: false, signedOut: false, ...read.topics }),
  useTeamChatNews: () => ({ unread: {}, news: {}, tones: {} }),
  useConversationBadges: () => ({ unread: {}, news: {}, tones: {} }),
  usePeekActions: () => ({ markSpace: vi.fn() }),
  useLeavesTopic: () => () => undefined,
}))
vi.mock('@/lib/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('@/components/views/useNotFollowing', () => ({ useNotFollowing: () => () => false }))

import { TeamsColumn } from './TeamsColumn'

const SAYS = 'Couldn’t load all topics. Reload to try again.'
const mount = () => render(<MemoryRouter><TeamsColumn show="all" /></MemoryRouter>)

it.each([
  ['none of the topics could be read', { failed: true, missing: [] }],
  ['one topic’s title could not be read', { failed: false, missing: [`30840:${PK}:launch`] }],
])('%s: the team is drawn, and the column says topics are missing', (_case, topics) => {
  read.topics = topics
  mount()
  expect(screen.getByRole('link', { name: 'Engineering' })).toBeInTheDocument()
  expect(screen.getByText(SAYS)).toBeInTheDocument()
})

it('no team has come yet when the topics give up: it says so, rather than loading on', () => {
  read.teamsRead = false
  read.topics = { failed: true, missing: [] }
  mount()
  expect(screen.getByText('Couldn’t load your teams. Reload to try again.')).toBeInTheDocument()
  read.teamsRead = true
})

it('every topic read: nothing is said', () => {
  read.topics = { failed: false, missing: [] }
  mount()
  expect(screen.getByRole('link', { name: 'Engineering' })).toBeInTheDocument()
  expect(screen.queryByText(SAYS)).toBeNull()
})
