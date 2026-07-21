import type { BBoxNorm, Detection, MovePlayerEffect, Vec2Norm } from '../types'
import { detectionFeet } from './fieldPosition'
import { hitTestVisiblePlayerAt } from './trackAnchor'

const CUTOUT_CACHE_LIMIT = 64
const CUTOUT_CAPTURE_SCALE = 2
const cutoutCache = new Map<string, CanvasImageSource>()
const pendingLoads = new Map<string, Promise<void>>()

export interface PlayerCutoutCapture {
  dataUrl: string
  size: Vec2Norm
  anchor: Vec2Norm
}

export type MovePlayerDraftResult =
  | { status: 'no-player' }
  | { status: 'capture-failed' }
  | { status: 'ok'; effect: MovePlayerEffect }

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

/**
 * Alpha remaining after removing green-dominant pitch pixels. Brightness is a
 * separate gate so black kits are retained even when a dark pixel has a small
 * green bias. White, red and blue kit pixels are naturally non-green-keyed.
 */
export function pitchKeyAlpha(
  red: number,
  green: number,
  blue: number,
  alpha: number
): number {
  if (alpha <= 0 || green <= 0) return Math.max(0, alpha)
  const dominance = (green - Math.max(red, blue)) / Math.max(green, 1)
  const greenKey = smoothstep(0.05, 0.18, dominance) * smoothstep(24, 58, green)
  return Math.round(alpha * (1 - greenKey))
}

/**
 * Broad pitch/background test used by the edge-connected matte. Neutral bright
 * pixels are included so painted touch lines disappear with the grass, but
 * they are only removed when connected to the crop boundary — a white or green
 * shirt enclosed by the player silhouette is therefore retained.
 */
function isPitchBackgroundCandidate(
  red: number,
  green: number,
  blue: number,
  alpha: number
): boolean {
  if (alpha <= 0) return true
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const chroma = max - min
  const greenDominance = (green - Math.max(red, blue)) / Math.max(green, 1)
  const grass =
    green >= 28 &&
    green >= red * 1.03 &&
    green >= blue * 1.05 &&
    greenDominance >= 0.025
  const paintedPitchLine = max >= 115 && chroma <= 42
  return grass || paintedPitchLine
}

/**
 * Mutate RGBA pixels in place using an edge-connected pitch matte. Starting
 * from the padded crop boundary removes grass, painted lines and their
 * anti-aliased fringe without blindly deleting similarly coloured kit pixels
 * inside the player. Remaining foreground edges are softly feathered and
 * de-spilled to avoid a green halo after compositing.
 */
export function keyPitchPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number
): void {
  if (width <= 0 || height <= 0 || pixels.length < width * height * 4) return
  const count = width * height
  const candidates = new Uint8Array(count)
  const background = new Uint8Array(count)
  const queue = new Int32Array(count)
  let queueStart = 0
  let queueEnd = 0

  const enqueue = (pixel: number) => {
    if (background[pixel] || !candidates[pixel]) return
    background[pixel] = 1
    queue[queueEnd++] = pixel
  }

  for (let pixel = 0; pixel < count; pixel++) {
    const offset = pixel * 4
    candidates[pixel] = isPitchBackgroundCandidate(
      pixels[offset] ?? 0,
      pixels[offset + 1] ?? 0,
      pixels[offset + 2] ?? 0,
      pixels[offset + 3] ?? 0
    )
      ? 1
      : 0
  }

  for (let x = 0; x < width; x++) {
    enqueue(x)
    enqueue((height - 1) * width + x)
  }
  for (let y = 1; y < height - 1; y++) {
    enqueue(y * width)
    enqueue(y * width + width - 1)
  }

  while (queueStart < queueEnd) {
    const pixel = queue[queueStart++] ?? 0
    const x = pixel % width
    const y = Math.floor(pixel / width)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue
        const nx = x + dx
        const ny = y + dy
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue
        enqueue(ny * width + nx)
      }
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x
      const offset = pixel * 4
      if (background[pixel]) {
        pixels[offset + 3] = 0
        continue
      }

      let backgroundNeighbours = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          const nx = x + dx
          const ny = y + dy
          if (
            nx < 0 ||
            nx >= width ||
            ny < 0 ||
            ny >= height ||
            background[ny * width + nx]
          ) {
            backgroundNeighbours++
          }
        }
      }
      if (backgroundNeighbours === 0) continue

      const alpha = pixels[offset + 3] ?? 0
      const feather = Math.max(0.58, 1 - backgroundNeighbours * 0.065)
      pixels[offset + 3] = Math.round(alpha * feather)

      // Suppress reflected pitch colour only on the newly exposed silhouette
      // edge. Interior green kit pixels never enter this branch.
      const red = pixels[offset] ?? 0
      const green = pixels[offset + 1] ?? 0
      const blue = pixels[offset + 2] ?? 0
      const neutralGreen = Math.max(red, blue) * 1.12 + 10
      if (green > neutralGreen) pixels[offset + 1] = Math.round(neutralGreen)
    }
  }
}

function rememberCutout(dataUrl: string, source: CanvasImageSource): void {
  cutoutCache.delete(dataUrl)
  cutoutCache.set(dataUrl, source)
  while (cutoutCache.size > CUTOUT_CACHE_LIMIT) {
    const oldest = cutoutCache.keys().next().value as string | undefined
    if (!oldest) break
    cutoutCache.delete(oldest)
  }
}

/**
 * Capture one detected player from the currently displayed video frame. The
 * tight bbox gets generous padding for limbs, then an edge-connected pitch
 * matte is computed before the PNG is embedded in the effect payload. Capture
 * at 2× resolution gives the feathered silhouette enough samples to remain
 * smooth when the analyst moves it to a more prominent part of the frame.
 */
export function capturePlayerCutout(
  video: HTMLVideoElement,
  bbox: BBoxNorm
): PlayerCutoutCapture | null {
  const videoWidth = video.videoWidth
  const videoHeight = video.videoHeight
  if (videoWidth <= 0 || videoHeight <= 0 || typeof document === 'undefined')
    return null

  const [bx, by, bw, bh] = bbox
  if (bw <= 0 || bh <= 0) return null
  const left = clamp01(bx - bw * 0.3)
  const top = clamp01(by - bh * 0.16)
  const right = clamp01(bx + bw * 1.3)
  const bottom = clamp01(by + bh * 1.08)
  const sourceX = left * videoWidth
  const sourceY = top * videoHeight
  const sourceWidth = (right - left) * videoWidth
  const sourceHeight = (bottom - top) * videoHeight
  if (sourceWidth < 1 || sourceHeight < 1) return null

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(sourceWidth * CUTOUT_CAPTURE_SCALE))
  canvas.height = Math.max(1, Math.round(sourceHeight * CUTOUT_CAPTURE_SCALE))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  try {
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(
      video,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      0,
      0,
      canvas.width,
      canvas.height
    )
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)
    keyPitchPixels(imageData.data, canvas.width, canvas.height)
    ctx.putImageData(imageData, 0, 0)
    const dataUrl = canvas.toDataURL('image/png')
    const feetX = (bx + bw / 2) * videoWidth
    const feetY = (by + bh) * videoHeight
    const anchor: Vec2Norm = [
      clamp01((feetX - sourceX) / sourceWidth),
      clamp01((feetY - sourceY) / sourceHeight),
    ]
    rememberCutout(dataUrl, canvas)
    return {
      dataUrl,
      size: [sourceWidth / videoWidth, sourceHeight / videoHeight],
      anchor,
    }
  } catch {
    // A canvas can be unreadable if the host serves the video without CORS.
    // Creation fails cleanly rather than persisting a misleading grass patch.
    return null
  }
}

/**
 * Resolve the player under a pointer and build the initial static relocation
 * draft. Keeping this gesture-start decision outside the React handler makes
 * the normal canvas path independently testable and still permits an
 * untracked visible player, since the finished effect never follows a track.
 */
export function createMovePlayerDraft(
  video: HTMLVideoElement,
  detections: readonly Detection[],
  point: Vec2Norm,
  capture: (
    source: HTMLVideoElement,
    bbox: BBoxNorm
  ) => PlayerCutoutCapture | null = capturePlayerCutout,
  idFactory: () => string = () => crypto.randomUUID()
): MovePlayerDraftResult {
  const player = hitTestVisiblePlayerAt(detections, point)
  if (!player) return { status: 'no-player' }
  const cutout = capture(video, player.bbox)
  if (!cutout) return { status: 'capture-failed' }
  const source = detectionFeet(player)
  return {
    status: 'ok',
    effect: {
      id: idFactory(),
      kind: 'movePlayer',
      source,
      target: source,
      cutoutDataUrl: cutout.dataUrl,
      cutoutSize: cutout.size,
      cutoutAnchor: cutout.anchor,
      arrowColor: '#ef4444',
      arrowWidth: 5,
    },
  }
}

function imageReady(source: CanvasImageSource): boolean {
  return !(
    typeof HTMLImageElement !== 'undefined' &&
    source instanceof HTMLImageElement &&
    (!source.complete || source.naturalWidth <= 0)
  )
}

/** Synchronous lookup used by the canvas drawer. Starts decoding on a miss. */
export function getPlayerCutoutImage(
  dataUrl: string
): CanvasImageSource | null {
  const cached = cutoutCache.get(dataUrl)
  if (cached) return imageReady(cached) ? cached : null
  if (typeof Image === 'undefined') return null
  const image = new Image()
  image.decoding = 'async'
  image.src = dataUrl
  rememberCutout(dataUrl, image)
  return imageReady(image) ? image : null
}

async function primeOne(dataUrl: string): Promise<void> {
  const cached = cutoutCache.get(dataUrl)
  if (cached && imageReady(cached)) return
  const inFlight = pendingLoads.get(dataUrl)
  if (inFlight) return inFlight
  if (typeof Image === 'undefined') return

  const image =
    typeof HTMLImageElement !== 'undefined' &&
    cached instanceof HTMLImageElement
      ? cached
      : new Image()
  if (!cached) {
    image.decoding = 'async'
    image.src = dataUrl
    rememberCutout(dataUrl, image)
  }
  const promise = new Promise<void>((resolve, reject) => {
    if (imageReady(image)) {
      resolve()
      return
    }
    image.addEventListener('load', () => resolve(), { once: true })
    image.addEventListener(
      'error',
      () => reject(new Error('cutout decode failed')),
      {
        once: true,
      }
    )
  }).finally(() => pendingLoads.delete(dataUrl))
  pendingLoads.set(dataUrl, promise)
  return promise
}

/** Decode every persisted cutout before a paused redraw or burn-in export. */
export async function primePlayerCutouts(
  effects: readonly Pick<MovePlayerEffect, 'cutoutDataUrl'>[]
): Promise<void> {
  await Promise.all(effects.map(effect => primeOne(effect.cutoutDataUrl)))
}
