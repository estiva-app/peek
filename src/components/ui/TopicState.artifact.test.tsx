import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { fileGlyph } from '@/lib/fileGlyph'
import { TopicState } from './TopicState'

/** The glyph a row draws, by the icon's own name (Tabler names each one it draws). */
const drawn = (el: HTMLElement) => [...(el.querySelector('svg')?.classList ?? [])].find((c) => c.startsWith('tabler-icon-'))

describe('a team’s file rows in Peek', () => {
  it('draw an Artifact with the Artifact glyph, read from its type, and a signal as another app’s file', () => {
    const artifact = render(<TopicState type={fileGlyph(30852, 'osnova.artifact')} />)
    expect(drawn(artifact.container)).toBe('tabler-icon-file-spark')
    const signal = render(<TopicState type={fileGlyph(30852, 'osnova.highlight')} />)
    expect(drawn(signal.container)).not.toBe('tabler-icon-file-spark')
  })
})
