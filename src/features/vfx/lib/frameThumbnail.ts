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
 */

const MAX_CACHED = 60
const SEEK_TIMEOUT_MS = 4000
const DEFAULT_WIDTH = 384

const cache = new Map<string, string>()
const pending = new Map<string, Promise<string | null>>()
let worker: HTMLVideoElement | null = null
let workerSrc: string | null = null
let queue: Promise<unknown> = Promise.resolve()

export const thumbnailCacheKey = (src: string, ms: number, width: number) =>
  `${src}@frame-ms=${Number.isFinite(ms) ? ms.toFixed(3) : String(ms)}@w=${Math.round(width)}@jpeg-q=72`

/** Already-decoded thumbnail for this frame, if one is cached. */
export function cachedThumbnail(
  src: string,
  ms: number,
  width = DEFAULT_WIDTH
): string | null {
  return cache.get(thumbnailCacheKey(src, ms, width)) ?? null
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
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(key, url)
    }
    return url
  } finally {
    pending.delete(key)
  }
}

async function capture(
  src: string,
  ms: number,
  width: number
): Promise<string | null> {
  const video = ensureWorker()
  if (workerSrc !== src) {
    workerSrc = src
    video.src = src
    await waitFor(video, 'loadedmetadata')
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
