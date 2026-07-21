/**
 * Lightweight, dependency-free performance collector for benchmarking the
 * live overlay pipeline (PitchCanvas RAF loop + heavy component re-renders).
 *
 * Design goals:
 * - **Zero overhead when disabled.** Every record* function early-returns on a
 *   single boolean check, so probes can stay in hot paths (the ~60 fps RAF loop)
 *   in production with no measurable cost.
 * - **No React coupling.** State lives in module-level maps, never in a store,
 *   so reading a snapshot for the HUD does not re-render — and cannot perturb —
 *   the components being measured. (Putting this in Zustand would make the act
 *   of measuring change the thing measured.)
 *
 * Enable at runtime from the DevTools console:
 *   `window.dbpPerf.enable()`  → returns to `window.dbpPerf.snapshot()` / `.disable()`
 * or press Ctrl+Alt+P with the app focused (handled by <PerfHud/>).
 */

let enabled = false
try {
  enabled =
    typeof localStorage !== 'undefined' &&
    localStorage.getItem('dbp:perf') === '1'
} catch {
  // localStorage may be unavailable (SSR/tests) — stay disabled.
}

const FPS_WINDOW_MS = 1000

/** label → recent tick timestamps (rolling 1 s window) for FPS. */
const ticks = new Map<string, number[]>()
/** label → { sum, n } accumulated compute time since last snapshot. */
const spans = new Map<string, { sum: number; n: number }>()
/** component → commit count accumulated since last snapshot. */
const commits = new Map<string, number>()

export function perfEnabled(): boolean {
  return enabled
}

export function setPerfEnabled(value: boolean): void {
  enabled = value
  try {
    localStorage.setItem('dbp:perf', value ? '1' : '0')
  } catch {
    // ignore
  }
  if (!value) resetPerf()
}

export function resetPerf(): void {
  ticks.clear()
  spans.clear()
  commits.clear()
}

/** Record one tick of a repeating event (e.g. an RAF frame). */
export function recordTick(label: string): void {
  if (!enabled) return
  const now = performance.now()
  let arr = ticks.get(label)
  if (!arr) {
    arr = []
    ticks.set(label, arr)
  }
  arr.push(now)
  const cutoff = now - FPS_WINDOW_MS
  while (arr.length > 0 && (arr[0] as number) < cutoff) arr.shift()
}

/** Record the duration (ms) of a compute span (e.g. the marking classifier). */
export function recordSpan(label: string, ms: number): void {
  if (!enabled) return
  let s = spans.get(label)
  if (!s) {
    s = { sum: 0, n: 0 }
    spans.set(label, s)
  }
  s.sum += ms
  s.n += 1
}

/** Time a synchronous function and record it as a span. Returns its result. */
export function measure<T>(label: string, fn: () => T): T {
  if (!enabled) return fn()
  const t0 = performance.now()
  try {
    return fn()
  } finally {
    recordSpan(label, performance.now() - t0)
  }
}

/** Record one commit (render that reached the DOM) of a component. */
export function recordCommit(component: string): void {
  if (!enabled) return
  commits.set(component, (commits.get(component) ?? 0) + 1)
}

export interface PerfSnapshot {
  /** label → ticks observed in the last second (≈ effective fps). */
  fps: Record<string, number>
  /** label → mean compute time (ms) since the previous snapshot. */
  spanMs: Record<string, number>
  /** component → commits since the previous snapshot. */
  commits: Record<string, number>
  /** JS heap used (MB), or null if the runtime doesn't expose it. */
  heapMb: number | null
}

/**
 * Read current stats. Rolling-window counters (fps) are left intact; interval
 * accumulators (spanMs, commits) are reset so each read reports the delta since
 * the previous read. Intended to be called by exactly one consumer (the HUD).
 */
export function snapshot(): PerfSnapshot {
  const fps: Record<string, number> = {}
  for (const [label, arr] of ticks) fps[label] = arr.length

  const spanMs: Record<string, number> = {}
  for (const [label, s] of spans) spanMs[label] = s.n > 0 ? s.sum / s.n : 0
  spans.clear()

  const commitsOut: Record<string, number> = {}
  for (const [c, n] of commits) commitsOut[c] = n
  commits.clear()

  let heapMb: number | null = null
  const mem = (
    performance as Performance & { memory?: { usedJSHeapSize: number } }
  ).memory
  if (mem && typeof mem.usedJSHeapSize === 'number') {
    heapMb = mem.usedJSHeapSize / (1024 * 1024)
  }

  return { fps, spanMs, commits: commitsOut, heapMb }
}

// Console-friendly handle so a user can benchmark without touching the UI.
if (typeof window !== 'undefined') {
  ;(window as unknown as { dbpPerf: Record<string, unknown> }).dbpPerf = {
    enable: () => setPerfEnabled(true),
    disable: () => setPerfEnabled(false),
    snapshot,
    reset: resetPerf,
  }
}
