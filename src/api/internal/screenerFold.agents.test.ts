/**
 * The replies that screen a file for the viewer (REA-10), when the viewer has an agent (NOA-4): a reply to the
 * agent's comment, or one naming the agent, is to the viewer; what the agent wrote screens nothing for them.
 */
import { describe, expect, it } from 'vitest'
import { namingRepliesByFile } from './screenerFold'

const MIKY = 'c'.repeat(64)
const CLAUDE = 'a'.repeat(64)
const KAT = 'd'.repeat(64)
const FILE = `30851:${KAT}:issue`
const ROOT = 'f'.repeat(64)

let n = 0
const reply = (by: string, p: string) => ({
  id: `r${++n}`.padEnd(64, '0'),
  pubkey: by,
  kind: 1111,
  content: 'thanks',
  created_at: 1_800_000_000 + n,
  tags: [['A', FILE], ['E', ROOT], ['e', ROOT], ['p', p]],
})

describe('the replies that screen a file, for a viewer with an agent (NOA-4)', () => {
  it('a reply to the viewer\'s agent screens the file for the viewer', () => {
    const toClaude = reply(KAT, CLAUDE)
    const got = namingRepliesByFile([toClaude], MIKY, () => ROOT, new Set([CLAUDE]))
    expect(got.get(FILE)?.map((c) => c.id)).toEqual([toClaude.id])
  })

  it('a reply the viewer\'s agent wrote screens nothing for the viewer', () => {
    const byClaude = reply(CLAUDE, KAT)
    expect(namingRepliesByFile([byClaude], MIKY, () => ROOT, new Set([CLAUDE])).size).toBe(0)
  })
})
