/**
 * An open thread by someone's Claude (WHA-4): the message it opens on and a reply by the agent both draw the person
 * with the agent mark, so the face says whose agent wrote them.
 * why: https://github.com/estiva-app/estiva-docs/blob/main/decisions/a-persons-agent-is-with-them-wherever-they-are-and-is-never-a-member-beside-them.md
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { PeekDataProvider, type ConversationData } from '@/api'
import { DebugProvider } from '@/lib/debug'
import { ThreadPanel } from './ThreadPanel'

Element.prototype.scrollIntoView = vi.fn()

const MIKYS_CLAUDE = { name: 'Claude (steered by Miky)' }

describe("a thread by someone's Claude", () => {
  it('draws the opening message and the reply as the person, named as by their agent', async () => {
    const conversation: ConversationData = { id: 'c1', authorName: 'Miky', authorAgent: MIKYS_CLAUDE, timestamp: '9:14 AM', body: 'Here is the summary.' }
    render(
      <MemoryRouter>
        <DebugProvider>
          <PeekDataProvider>
            <ThreadPanel
              conversation={conversation}
              replies={[{ id: 'r1', authorName: 'Miky', authorAgent: MIKYS_CLAUDE, timestamp: '9:20 AM', body: 'And the follow-up.' }]}
              onClose={() => {}}
              onSendReply={async () => ({ accepted: true })}
            />
          </PeekDataProvider>
        </DebugProvider>
      </MemoryRouter>,
    )
    await screen.findByText('And the follow-up.')
    // Each of the two names the agent after Miky's name (the sparkles' spoken words), and nothing draws the robot.
    expect(document.body.textContent?.match(/Claude \(steered by Miky\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(document.querySelectorAll('svg path[d^="M13.5 2C13.5 2.44425"]')).toHaveLength(0)
  })
})
