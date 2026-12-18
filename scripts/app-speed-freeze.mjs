/**
 * Freezes in the speed kit (EVE-10): how long a page could not respond during an open, whether that grew between two
 * runs, and which functions were behind it.
 *
 * A page that runs its own code without a pause cannot read an answer that has arrived, so the wait shows up as a slow
 * relay. Peek's Desk lost 2–4 s that way while every number the kit had said "relay". The recorder keeps each stretch
 * of 50 ms or more (`freezes`, Chromium's long animation frames); this reads them.
 *
 *   node scripts/app-speed-freeze.mjs <file.cpuprofile> [dist dir]
 *
 * prints the longest busy stretch of a profile, by the source functions in it. The names come from the source maps: the
 * live app's own, or a local build's with `dist dir` (a run with PROBE_SERVE).
 */
import { existsSync, readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** A median freeze this much longer, and by this share, is a page that got slower: under it, two runs of one build differ. */
const GREW_MS = 200
const GREW_BY = 1.3
/** A freeze a person notices: a leg whose longest is over this is opened again with the profiler on. */
export const LONG_FREEZE_MS = 500

/** The longest stretch of one open, `[started, ms]`; null when the browser reports none of them, or none was long. */
export function longestFreeze(report) {
  if (!Array.isArray(report.freezes)) return null
  return report.freezes.reduce((worst, freeze) => (freeze[1] > (worst?.[1] ?? 0) ? freeze : worst), null) ?? [0, 0]
}

/**
 * Whether the longest freeze grew between two sets of runs: 'grew' only when every open after froze longer than every
 * open before, over at least three each, because one build's opens differ by seconds (0.8 to 4.1 s as Miky) and two
 * sets of them by chance pass a test of the medians one time in four. A longer median short of that is 'maybe', and
 * 'unknown' is a side with no number: an older kit's file, or no run that worked.
 */
export function freezeGrew(before, after) {
  const [b, a] = [before, after].map((runs) => runs.filter((r) => 'marks' in r).map((r) => longestFreeze(r)?.[1]).filter((ms) => typeof ms === 'number').sort((x, y) => x - y))
  if (!b.length || !a.length) return 'unknown'
  const [was, is] = [b, a].map((ms) => ms[ms.length >> 1])
  if (!(is - was > GREW_MS && is > was * GREW_BY)) return 'no'
  return b.length >= 3 && a.length >= 3 && a[0] > b.at(-1) ? 'grew' : 'maybe'
}

/** The longest freeze of a report that its own CPU profile holds, `{ ms, from, to }` in the profile's time; null when none. */
export function freezeInProfile(report) {
  const { startTime, endTime, stoppedAt } = JSON.parse(readFileSync(report.profile, 'utf8'))
  const lasted = (endTime - startTime) / 1000
  const held = (report.freezes ?? []).map(([at, ms]) => ({ ms, from: report.began + at - (stoppedAt - lasted), to: report.began + at + ms - (stoppedAt - lasted) }))
  return held.filter((f) => f.from > -50 && f.to < lasted + 50).reduce((worst, f) => (f.ms > (worst?.ms ?? 0) ? f : worst), null)
}

async function mapOf(url, dist) {
  try {
    if (dist) {
      const path = join(dist, 'assets', `${basename(new URL(url).pathname)}.map`)
      return existsSync(path) ? new SourceMap(JSON.parse(readFileSync(path, 'utf8'))) : null
    }
    const answer = await fetch(`${url}.map`)
    return answer.ok ? new SourceMap(await answer.json()) : null
  } catch {
    return null
  }
}

/** The longest stretch of a .cpuprofile with no idle in it (inside `freeze`, when given), and the functions by time in it. */
export async function freezeBehind(file, dist = undefined, top = 12, freeze = undefined) {
  const profile = JSON.parse(readFileSync(file, 'utf8'))
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]))
  for (const n of profile.nodes) for (const child of n.children ?? []) nodes.get(child).parent = n.id
  const urls = [...new Set(profile.nodes.map((n) => n.callFrame.url).filter((url) => /^https?:.*\.js$/.test(url)))]
  const maps = new Map(await Promise.all(urls.map(async (url) => [url, await mapOf(url, dist)])))
  const nameOf = (n) => {
    const { functionName, url, lineNumber, columnNumber } = n.callFrame
    const at = maps.get(url)?.findEntry(lineNumber, columnNumber)
    if (!at?.originalSource) return functionName || '(no name)'
    return `${at.name ?? (functionName || '(no name)')} — ${at.originalSource.replace(/^.*node_modules\//, '').replace(/^(\.\.\/)+/, '')}:${at.originalLine + 1}`
  }
  const names = new Map(profile.nodes.map((n) => [n.id, nameOf(n)]))
  const idle = (id) => ['(idle)', '(program)'].includes(nodes.get(id).callFrame.functionName)

  let clock = profile.startTime
  const samples = profile.samples.map((id, i) => ({ id, at: ((clock += profile.timeDeltas[i]) - profile.startTime) / 1000, ms: 0 }))
  for (let i = 0; i + 1 < samples.length; i++) samples[i].ms = samples[i + 1].at - samples[i].at
  // A gap under 3 ms is the profiler's own, not the page pausing.
  let [from, to, start, last] = [0, 0, null, 0]
  // 50 ms either side: the two clocks are read a moment apart.
  for (const s of samples.filter((s) => !freeze || (s.at + s.ms > freeze.from - 50 && s.at < freeze.to + 50))) {
    if (!idle(s.id)) {
      start ??= s.at
      last = s.at + s.ms
      if (last - start > to - from) [from, to] = [start, last]
    } else if (start !== null && s.at + s.ms - last > 3) start = null
  }
  const within = new Map()
  for (const s of samples) {
    if (s.at < from || s.at >= to) continue
    const stack = new Set()
    for (let id = s.id; id !== undefined; id = nodes.get(id).parent) if (nodes.get(id).callFrame.url) stack.add(names.get(id))
    for (const name of stack) within.set(name, (within.get(name) ?? 0) + s.ms)
  }
  // React's own steps are on every stack of a draw and say nothing about which code is slow.
  const functions = [...within].filter(([name]) => !/ — (react-dom|react|scheduler)\//.test(name)).sort((a, b) => b[1] - a[1]).slice(0, top).map(([name, ms]) => ({ name, ms: Math.round(ms) }))
  // The page's own main script with no map: its functions below carry the build's short names, not the source's.
  const unnamed = urls.filter((url) => !maps.get(url)).map((url) => basename(new URL(url).pathname))
  return { from: Math.round(from), ms: Math.round(to - from), functions, unnamed }
}

/** {@link freezeBehind} as lines for a person. Each function's time includes what it called. */
export const freezeLines = (label, behind) => [
  ...(behind.froze === undefined
    ? [`${label}: the longest busy stretch is ${behind.ms} ms. In it, each with what it called:`]
    : [
        `${label}: opened again with the profiler on, it froze for ${behind.froze} ms (${Math.round(behind.measured)} ms in the runs above). In its longest busy stretch, ${behind.ms} ms, each with what it called:`,
        ...(behind.froze < behind.measured / 2 ? ['**None of the profiled opens froze as long as the runs above, so this may not be what held them up.**'] : []),
        // The profiler names only script: layout, style and drawing are "(program)" in it, as a page at rest can be.
        ...(behind.ms < behind.froze / 2 ? [`**Most of the freeze was not script but the browser's own layout and drawing (${behind.ms} of ${behind.froze} ms are in a function), which a profile does not name.**`] : []),
      ]),
  ...behind.functions.map(({ name, ms }) => `- ${ms} ms  ${name}`),
  ...(behind.unnamed.length ? [`No source map for ${behind.unnamed.join(', ')}: names from those are the build's short ones. A build no longer served needs its own dist dir.`] : []),
]

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, dist] = process.argv.slice(2)
  console.log(freezeLines(file, await freezeBehind(file, dist, 30)).join('\n'))
}
