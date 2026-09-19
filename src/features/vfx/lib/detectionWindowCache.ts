export const AI_DETECTION_WINDOW_MS = 30_000
export const AI_DETECTION_WINDOW_OVERLAP_MS = 4_000
export const MAX_RESIDENT_AI_DETECTION_WINDOWS = 3

export interface TimestampedDetectionFrame {
  frameIdx: number
  tsMs: number
}

export interface DetectionWindowRange {
  index: number
  startMs: number
  endMs: number
}

export function detectionWindowIndex(timeMs: number): number {
  return Math.max(0, Math.floor(Math.max(0, timeMs) / AI_DETECTION_WINDOW_MS))
}

export function detectionWindowRange(index: number): DetectionWindowRange {
  const safeIndex = Math.max(0, Math.floor(index))
  return {
    index: safeIndex,
    startMs: Math.max(
      0,
      safeIndex * AI_DETECTION_WINDOW_MS - AI_DETECTION_WINDOW_OVERLAP_MS
    ),
    endMs:
      (safeIndex + 1) * AI_DETECTION_WINDOW_MS + AI_DETECTION_WINDOW_OVERLAP_MS,
  }
}

/**
 * Bounded resident-window cache. Overlapped query results are deduplicated by
 * frame id when flattened for binary search.
 */
export class DetectionWindowCache<T extends TimestampedDetectionFrame> {
  private readonly windows = new Map<number, readonly T[]>()
  private activeIndex = 0
  /** Bumped on every change to the resident frames; `frames()` is rebuilt
   *  only when it moves. The overlay asks for frames several times per
   *  displayed frame (the frame, each bound player's anchor, each trail), and
   *  rebuilding and sorting a few thousand frames every time was most of
   *  the cost of a redraw. */
  private revision = 0
  private flattened: { revision: number; frames: readonly T[] } | null = null

  activate(timeMs: number): readonly DetectionWindowRange[] {
    this.activeIndex = detectionWindowIndex(timeMs)
    this.evictDistantWindows()
    return [
      detectionWindowRange(this.activeIndex),
      detectionWindowRange(this.activeIndex + 1),
    ]
  }

  has(index: number): boolean {
    return this.windows.has(index)
  }

  put(index: number, frames: readonly T[]): void {
    this.windows.set(
      index,
      [...frames].sort((a, b) => a.tsMs - b.tsMs || a.frameIdx - b.frameIdx)
    )
    this.revision += 1
    this.evictDistantWindows()
  }

  mergeLive(frame: T): boolean {
    const index = detectionWindowIndex(frame.tsMs)
    if (Math.abs(index - this.activeIndex) > 1) return false
    const current = this.windows.get(index) ?? []
    const next = current.filter(
      candidate => candidate.frameIdx !== frame.frameIdx
    )
    next.push(frame)
    this.put(index, next)
    return true
  }

  clear(): void {
    this.windows.clear()
    this.activeIndex = 0
    this.revision += 1
  }

  /** Every resident frame, deduplicated by frame id and sorted by time. The
   *  same array is returned until the resident frames change. */
  frames(): readonly T[] {
    if (this.flattened?.revision === this.revision) return this.flattened.frames
    const byFrame = new Map<number, T>()
    for (const frames of this.windows.values()) {
      for (const frame of frames) byFrame.set(frame.frameIdx, frame)
    }
    const flattened = [...byFrame.values()].sort(
      (a, b) => a.tsMs - b.tsMs || a.frameIdx - b.frameIdx
    )
    this.flattened = { revision: this.revision, frames: flattened }
    return flattened
  }

  residentWindowCount(): number {
    return this.windows.size
  }

  private evictDistantWindows(): void {
    for (const index of this.windows.keys()) {
      if (Math.abs(index - this.activeIndex) > 1) {
        this.windows.delete(index)
        this.revision += 1
      }
    }
    while (this.windows.size > MAX_RESIDENT_AI_DETECTION_WINDOWS) {
      const furthest = [...this.windows.keys()].sort(
        (a, b) =>
          Math.abs(b - this.activeIndex) - Math.abs(a - this.activeIndex)
      )[0]
      if (furthest === undefined) break
      this.windows.delete(furthest)
      this.revision += 1
    }
  }
}
