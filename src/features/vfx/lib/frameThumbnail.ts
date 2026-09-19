/**
 * Off-screen still-frame capture for timeline previews.
 *
 * Hovering a blue drawing dot shows what the frame actually looks like, which
 * means decoding a frame without disturbing the player. A single hidden
 * `<video>` (reused across calls, kept on whatever source was last asked for)
 * seeks and paints into a canvas; requests are serialised because one element
 * can only serve one seek at a time. Results are memoised per source+ms since
 * the same dots get hovered over and over. Cache identity includes every
 * render parameter so a later larger request cannot receive a stale small
 * bitmap.
 *
 * Scrubbing asks a different question. A drag sweeps continuously across the
 * clip, so decoding the exact frame under the pointer would always arrive
 * late — the preview would trail the thumb by a seek. Instead a coarse *strip*
 * is decoded once in the background ({@link prefetchThumbnails}) and the drag
 * renders whichever strip frame is nearest ({@link nearestCachedThumbnail}).
 * That is instant at every position and close enough to read, because what a
 * scrub preview has to answer is "roughly where am I", not "which frame".
 */

// Room for a scrub strip plus the drawing-dot stills hovered alongside it.
const MAX_CACHED = 120
const SEEK_TIMEOUT_MS = 4000
const DEFAULT_WIDTH = 384

/** Scrub previews are small: they are read at a glance, mid-drag. */
export const SCRUB_THUMBNAIL_WIDTH = 240

/** How many stills a scrub strip decodes across a clip. */
export const SCRUB_STRIP_COUNT = 24

const cache = new Map<string, string>()
const pending = new Map<string, Promise<string | null>>()
/** `src@w` → decoded timestamps, so a nearest-frame lookup does not parse keys. */
const decodedTimes = new Map<string, Set<number>>()
/** Cache key → where it lives in {@link decodedTimes}, so eviction stays O(1). */
const keyOrigin = new Map<string, { group: string; ms: number }>()
let worker: HTMLVideoElement | null = null
let workerSrc: string | null = null
let queue: Promise<unknown> = Promise.resolve()

export const thumbnailCacheKey = (src: string, ms: number, width: number) =>
  `${src}@frame-ms=${Number.isFinite(ms) ? ms.toFixed(3) : String(ms)}@w=${Math.round(width)}@jpeg-q=72`

const stripKey = (src: string, width: number) => `${src}@w=${Math.round(width)}`

/** Already-decoded thumbnail for this frame, if one is cached. */
export function cachedThumbnail(
  src: string,
  ms: number,
  width = DEFAULT_WIDTH
): string | null {
  return cache.get(thumbnailCacheKey(src, ms, width)) ?? null
}

/**
 * Evenly spaced sample times for a scrub strip, in ms.
 *
 * The first and last samples sit half a step inside the clip rather than on
 * its edges: the very first and last frames are often black or a fade, which
 * makes a useless preview for a whole half-step of the drag.
 */
export function thumbnailStripTimesMs(
  durationMs: number,
  count = SCRUB_STRIP_COUNT
): number[] {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return []
  const n = Math.max(1, Math.floor(count))
  const step = durationMs / n
  return Array.from({ length: n }, (_, i) =>
    Math.min(durationMs, Math.round((i + 0.5) * step))
  )
}

/**
 * Closest already-decoded still within `toleranceMs`, for instant scrub
 * feedback. Returns null rather than something misleadingly far away.
 */
export function nearestCachedThumbnail(
  src: string,
  ms: number,
  width = SCRUB_THUMBNAIL_WIDTH,
  toleranceMs = Number.POSITIVE_INFINITY
): string | null {
  const times = decodedTimes.get(stripKey(src, width))
  if (!times || times.size === 0 || !Number.isFinite(ms)) return null
  let best: number | null = null
  let bestDelta = Number.POSITIVE_INFINITY
  for (const t of times) {
    const delta = Math.abs(t - ms)
    if (delta < bestDelta) {
      bestDelta = delta
      best = t
    }
  }
  if (best === null || bestDelta > toleranceMs) return null
  return cache.get(thumbnailCacheKey(src, best, width)) ?? null
}

/**
 * Data-URL thumbnail of `src` at `ms`, or null when the frame can't be read
 * (unsupported source, cross-origin taint, seek timeout). Never throws — the
 * caller falls back to a text-only tooltip.
 */
export async function captureThumbnail(
  src: string,
  ms: number,
  width = DEFAULT_WIDTH
): Promise<string | null> {
  const key = thumbnailCacheKey(src, ms, width)
  const hit = cache.get(key)
  if (hit) return hit
  const inFlight = pending.get(key)
  if (inFlight) return inFlight

  const run = queue.then(() => capture(src, ms, width).catch(() => null))
  queue = run
  pending.set(key, run)
  try {
    const url = await run
    if (url) {
      // Bounded LRU-ish: drop the oldest insertion once over budget.
      if (cache.size >= MAX_CACHED) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) forget(oldest)
      }
      cache.set(key, url)
      remember(src, ms, width)
    }
    return url
  } finally {
    pending.delete(key)
  }
}

function remember(src: string, ms: number, width: number): void {
  const group = stripKey(src, width)
  const times = decodedTimes.get(group)
  if (times) times.add(ms)
  else decodedTimes.set(group, new Set([ms]))
  keyOrigin.set(thumbnailCacheKey(src, ms, width), { group, ms })
}

/** Drop one evicted entry from the cache and the nearest-frame index together. */
function forget(key: string): void {
  cache.delete(key)
  const origin = keyOrigin.get(key)
  if (!origin) return
  keyOrigin.delete(key)
  const times = decodedTimes.get(origin.group)
  if (!times) return
  times.delete(origin.ms)
  if (times.size === 0) decodedTimes.delete(origin.group)
}

// ── Background strip prefetch ─────────────────────────────────────────────

/**
 * Queued strip captures. Kept separate from the interactive path so a hover
 * (which the analyst is waiting on) is never stuck behind twenty background
 * seeks: the pump runs one capture at a time and yields a macrotask between
 * them, leaving room for an interactive request to take the shared worker.
 */
let prefetchJobs: { src: string; ms: number; width: number }[] = []
let prefetchRunning = false

/**
 * Decode a set of stills in the background. Idempotent: already-cached and
 * already-queued frames are skipped, so calling it again as a clip settles
 * costs nothing.
 */
export function prefetchThumbnails(
  src: string,
  timesMs: readonly number[],
  width = SCRUB_THUMBNAIL_WIDTH
): void {
  for (const ms of timesMs) {
    if (!Number.isFinite(ms)) continue
    if (cachedThumbnail(src, ms, width)) continue
    if (
      prefetchJobs.some(
        job => job.src === src && job.ms === ms && job.width === width
      )
    ) {
      continue
    }
    prefetchJobs.push({ src, ms, width })
  }
  pumpPrefetch()
}

/** Abandon queued strip work — a clip switch makes all of it irrelevant. */
export function cancelThumbnailPrefetch(): void {
  prefetchJobs = []
}

function pumpPrefetch(): void {
  if (prefetchRunning) return
  const next = prefetchJobs.shift()
  if (!next) return
  prefetchRunning = true
  void captureThumbnail(next.src, next.ms, next.width).finally(() => {
    prefetchRunning = false
    // A macrotask hop, not a microtask: it lets a hover enqueued during this
    // capture reach the shared worker before the next strip frame does.
    setTimeout(pumpPrefetch, 0)
  })
}

/** Test seam: queued (not yet decoded) strip frames. */
export function pendingPrefetchCount(): number {
  return prefetchJobs.length
}

async function capture(
  src: string,
  ms: number,
  width: number
): Promise<string | null> {
  const video = ensureWorker()
  if (workerSrc !== src) {
    // Recorded only once the metadata has loaded: set before, one failed or
    // timed-out load marked the source loaded, and every later capture of it
    // skipped straight to a zero-size video and returned nothing.
    workerSrc = null
    video.src = src
    await waitFor(video, 'loadedmetadata')
    workerSrc = src
  }
  if (!video.videoWidth || !video.videoHeight) return null

  // Same +2 ms nudge the dot's seek uses, so the preview is the frame the
  // drawing was authored on rather than the one before it.
  const seeked = waitFor(video, 'seeked')
  video.currentTime = (ms + 2) / 1000
  await seeked

  const height = Math.max(
    1,
    Math.round((width * video.videoHeight) / video.videoWidth)
  )
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(video, 0, 0, width, height)
  return canvas.toDataURL('image/jpeg', 0.72)
}

function ensureWorker(): HTMLVideoElement {
  if (worker) return worker
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  video.crossOrigin = 'anonymous'
  worker = video
  return video
}

/** Resolve on the next `type` event; reject on error or after a timeout. */
function waitFor(video: HTMLVideoElement, type: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (fail?: unknown) => {
      window.clearTimeout(timer)
      video.removeEventListener(type, onEvent)
      video.removeEventListener('error', onError)
      if (fail) reject(fail)
      else resolve()
    }
    const onEvent = () => done()
    const onError = () => done(new Error(`video ${type} failed`))
    const timer = window.setTimeout(
      () => done(new Error(`video ${type} timed out`)),
      SEEK_TIMEOUT_MS
    )
    video.addEventListener(type, onEvent, { once: true })
    video.addEventListener('error', onError, { once: true })
  })
}
