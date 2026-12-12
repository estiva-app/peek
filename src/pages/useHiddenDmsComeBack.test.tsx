/**
 * BUZ-3: the other person writing in a DM you hid brings it back. The relay
 * clears the hide; this tab learns of it by reading what is hidden again when
 * that DM's new message arrives, with the tab in front.
 */
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useHiddenDmsComeBack } from './useHiddenDmsComeBack'

function setup(hidden: string[], unread: Record<string, string[]>) {
  const refreshHidden = vi.fn(async () => {})
  const state = { hidden: new Set(hidden), unread }
  const { rerender } = renderHook(() =>
    useHiddenDmsComeBack(
      ['katerina', 'qa2'],
      (p) => state.hidden.has(p),
      (p) => (state.unread[p] ?? []).length > 0,
      (p) => (state.unread[p] ?? []).map((id, i) => ({ id, at: 100 + i })),
      refreshHidden,
    ),
  )
  return { refreshHidden, state, rerender }
}

describe('a hidden DM somebody writes in', () => {
  it('reads what is hidden again when its new message arrives', () => {
    const { refreshHidden, state, rerender } = setup(['qa2'], {})
    expect(refreshHidden).not.toHaveBeenCalled()
    state.unread = { qa2: ['m1'] }
    rerender()
    expect(refreshHidden).toHaveBeenCalledTimes(1)
  })

  it('reads again for a further message in a DM hidden while already unread', () => {
    const { refreshHidden, state, rerender } = setup(['qa2'], { qa2: ['m1'] })
    expect(refreshHidden).toHaveBeenCalledTimes(1)
    state.unread = { qa2: ['m1', 'm2'] }
    rerender()
    expect(refreshHidden).toHaveBeenCalledTimes(2)
  })

  it('reads once per message while the relay still keeps it hidden, not on every render', () => {
    const { refreshHidden, rerender } = setup(['qa2'], { qa2: ['m1'] })
    rerender()
    rerender()
    expect(refreshHidden).toHaveBeenCalledTimes(1)
  })

  it('reads nothing for news in a DM that is not hidden', () => {
    const { refreshHidden } = setup(['qa2'], { katerina: ['m1'] })
    expect(refreshHidden).not.toHaveBeenCalled()
  })
})
