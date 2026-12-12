/**
 * BUZ-3: the other person writing in a DM you hid brings it back. The relay
 * clears the hide; this tab learns of it by reading what is hidden again when
 * that DM's new message arrives, with the tab in front.
 */
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useHiddenDmsComeBack } from './useHiddenDmsComeBack'

function setup(hidden: string[], unread: string[]) {
  const refreshHidden = vi.fn(async () => {})
  const state = { hidden: new Set(hidden), unread: new Set(unread) }
  const { rerender } = renderHook(() =>
    useHiddenDmsComeBack(
      ['katerina', 'qa2'],
      (p) => state.hidden.has(p),
      (p) => state.unread.has(p),
      refreshHidden,
    ),
  )
  return { refreshHidden, state, rerender }
}

describe('a hidden DM somebody writes in', () => {
  it('reads what is hidden again when its new message arrives', () => {
    const { refreshHidden, state, rerender } = setup(['qa2'], [])
    expect(refreshHidden).not.toHaveBeenCalled()
    state.unread.add('qa2')
    rerender()
    expect(refreshHidden).toHaveBeenCalledTimes(1)
  })

  it('reads once while the relay still keeps it hidden, not on every render', () => {
    const { refreshHidden, rerender } = setup(['qa2'], ['qa2'])
    rerender()
    rerender()
    expect(refreshHidden).toHaveBeenCalledTimes(1)
  })

  it('reads nothing for news in a DM that is not hidden', () => {
    const { refreshHidden } = setup(['qa2'], ['katerina'])
    expect(refreshHidden).not.toHaveBeenCalled()
  })
})
