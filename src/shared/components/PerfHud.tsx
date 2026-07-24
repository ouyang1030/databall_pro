import { useEffect, useRef, useState } from 'react'
import {
  perfEnabled,
  setPerfEnabled,
  snapshot,
  type PerfSnapshot,
} from '@/lib/perf'

/**
 * Dev performance HUD for benchmarking the live overlay pipeline.
 *
 * Toggle with Ctrl+Alt+P (or `window.dbpPerf.enable()`). When disabled it
 * renders nothing and installs only a keydown listener, so it is inert in
 * normal use. It samples the module-level perf collector on its own interval —
 * its state updates never touch the measured component tree.
 *
 * Reported figures:
 * - `pitchRaf` — RAF ticks/s of the PitchCanvas loop (display-refresh ceiling).
 * - `pitchWork` — ticks/s that actually recomputed overlays (effective overlay
 *   fps during playback; equals `pitchRaf` under load, ~0 when paused/idle).
 * - `marking` — mean ms of the defensive-marking classifier per data frame.
 * - commits/s — DOM commits of the heavy components (re-render pressure).
 * - heap — JS heap in use (MB); watch for monotonic growth over a long clip.
 */
const SAMPLE_MS = 500

export function PerfHud() {
  const [on, setOn] = useState(perfEnabled())
  const [snap, setSnap] = useState<PerfSnapshot | null>(null)
  const [heapPeak, setHeapPeak] = useState(0)
  const intervalRef = useRef<number | null>(null)

  // Global toggle (Ctrl+Alt+P). Kept here so the HUD is fully self-contained.
  // setState here is fine — it runs in an event handler, not during render.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault()
        const next = !perfEnabled()
        setPerfEnabled(next)
        setOn(next)
        if (next) setHeapPeak(0) // fresh peak per measurement session
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Sample loop, only while enabled. All setState happens inside the interval
  // callback (async), never synchronously in the effect body.
  useEffect(() => {
    if (!on) return
    intervalRef.current = window.setInterval(() => {
      const s = snapshot()
      if (s.heapMb !== null) setHeapPeak(prev => Math.max(prev, s.heapMb ?? 0))
      setSnap(s)
    }, SAMPLE_MS)
    return () => {
      if (intervalRef.current !== null)
        window.clearInterval(intervalRef.current)
      intervalRef.current = null
    }
  }, [on])

  if (!on || !snap) return null

  const perSec = (n: number) => Math.round((n * 1000) / SAMPLE_MS)
  const row = (label: string, value: string) => (
    <div className="flex justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-foreground tabular-nums">{value}</span>
    </div>
  )

  return (
    <div
      className="fixed bottom-2 right-2 z-[9999] w-52 rounded-md border border-divider-strong bg-panel/95 p-2 font-mono text-[10px] leading-tight shadow-lg select-none pointer-events-none"
      aria-hidden
    >
      <div className="mb-1 flex items-center justify-between">
        <span className="font-semibold text-emerald-400">PERF</span>
        <span className="text-foreground-subtle">Ctrl+Alt+P</span>
      </div>
      {row('pitch RAF', `${snap.fps.pitchRaf ?? 0}/s`)}
      {row('pitch work', `${snap.fps.pitchWork ?? 0}/s`)}
      {row('marking', `${(snap.spanMs.marking ?? 0).toFixed(2)} ms`)}
      <div className="my-1 border-t border-border" />
      {Object.entries(snap.commits).map(([c, n]) =>
        row(`${c} commits`, `${perSec(n)}/s`)
      )}
      <div className="my-1 border-t border-border" />
      {row(
        'heap',
        snap.heapMb !== null
          ? `${snap.heapMb.toFixed(0)} / ${heapPeak.toFixed(0)} MB`
          : 'n/a'
      )}
    </div>
  )
}
