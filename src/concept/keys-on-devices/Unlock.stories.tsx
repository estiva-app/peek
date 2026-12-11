import type { Decorator, Meta, StoryObj } from '@storybook/react-vite'
import { EntryShell } from '@estiva-app/ui'
import { CONTINUE_LABEL, SHELL_COPY } from '@estiva-app/identity'
import { PeekLogoBadge } from '@/components/ui/PeekLogo'
import { AuthShell } from '@/auth/shell/AuthShell'

/**
 * Prototype (PEEKS-2): Peek when it holds no copy of the person's key.
 *
 * On iPhone and Mac, Safari keeps Peek's copy apart from Estiva ID's, so the
 * first open asks for one passkey tap (Miky, 11 Dec), before anything else
 * (Miky, 11 Dec: the full screen, no read-only state). It is today's sign-in
 * screen, word for word: only what the button does changes (Face ID here,
 * instead of a trip to Estiva ID). The same screen covers a browser whose
 * storage was cleared while Peek was open, and a sign-out in another tab.
 *
 * Read me: Estiva ID's Storybook, "Prototype/Keys on devices/Read me".
 */
/** An iPhone-sized window, so the screen reads at the width it is used at. */
const phone: Decorator = (Story) => (
  <div className="mx-auto my-6 h-[760px] w-[390px] overflow-hidden rounded-lg border border-border-default">
    <Story />
  </div>
)

const meta = {
  title: 'Prototype/Keys on devices/Peek',
  component: AuthShell,
  parameters: { layout: 'fullscreen' },
  decorators: [phone],
  args: { onContinue: () => {} },
} satisfies Meta<typeof AuthShell>

export default meta
type Story = StoryObj<typeof meta>

/** iPhone, Peek's first open after the change: one tap, then the Desk. */
export const FirstOpenOnSafari: Story = {
  name: 'iPhone: first open',
  args: { state: { phase: 'authenticating', reason: 'no_session' } },
}

/** Face ID is up; the button is held until it answers. Cancelling it brings the button back. */
export const Waiting: Story = {
  name: 'iPhone: waiting for Face ID',
  args: { state: { phase: 'authenticating', reason: 'no_session' } },
  render: () => (
    <EntryShell
      logo={<PeekLogoBadge size={40} />}
      message={SHELL_COPY.no_session}
      action={{ label: CONTINUE_LABEL, onClick: () => {}, disabled: true }}
    />
  ),
}

/** The passkey answered but Peek's copy did not open. Today's words for a sign-in that did not complete. */
export const Failed: Story = {
  name: 'iPhone: did not open',
  args: { state: { phase: 'failed', reason: 'exchange_failed' } },
}
