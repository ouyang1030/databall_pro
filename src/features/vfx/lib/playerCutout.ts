import type { BBoxNorm, Detection, MovePlayerEffect, Vec2Norm } from '../types'
import { detectionFeet } from './fieldPosition'
import { hitTestVisiblePlayerAt } from './trackAnchor'

const CUTOUT_CACHE_LIMIT = 64
type CutoutSource = HTMLImageElement | HTMLCanvasElement
const cutoutCache = new Map<string, CutoutSource>()
const pendingLoads = new Map<string, Promise<void>>()

export interface PlayerCutoutCapture {
  dataUrl: string
  size: Vec2Norm
  anchor: Vec2Norm
}

export interface PlayerMatteBounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface PlayerCaptureRect {
  x: number
  y: number
  width: number
  height: number
}

export type MovePlayerDraftResult =
  | { status: 'no-player' }
  | { status: 'capture-failed' }
  | { status: 'ok'; effect: MovePlayerEffect }

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}

/** Snap the padded detection crop to the decoded video's native pixel grid. */
export function playerCaptureRect(
  bbox: BBoxNorm,
  videoWidth: number,
  videoHeight: number
): PlayerCaptureRect | null {
  const [bx, by, bw, bh] = bbox
  if (videoWidth <= 0 || videoHeight <= 0 || bw <= 0 || bh <= 0) return null
  const x = Math.max(0, Math.floor(clamp01(bx - bw * 0.3) * videoWidth))
  const y = Math.max(0, Math.floor(clamp01(by - bh * 0.16) * videoHeight))
  const right = Math.min(
    videoWidth,
    Math.ceil(clamp01(bx + bw * 1.3) * videoWidth)
  )
  const bottom = Math.min(
    videoHeight,
    Math.ceil(clamp01(by + bh * 1.08) * videoHeight)
  )
  if (right <= x || bottom <= y) return null
  return { x, y, width: right - x, height: bottom - y }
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
  height: number,
  subjectBounds?: PlayerMatteBounds
): void {
  if (width <= 0 || height <= 0 || pixels.length < width * height * 4) return
  const count = width * height
  const candidates = new Uint8Array(count)
  const background = new Uint8Array(count)
  const protectedForeground = new Uint8Array(count)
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
    const red = pixels[offset] ?? 0
    const green = pixels[offset + 1] ?? 0
    const blue = pixels[offset + 2] ?? 0
    const alpha = pixels[offset + 3] ?? 0
    let candidate = isPitchBackgroundCandidate(red, green, blue, alpha)

    if (candidate && subjectBounds) {
      const x = pixel % width
      const y = Math.floor(pixel / width)
      const insideSubject =
        x >= subjectBounds.left &&
        x <= subjectBounds.right &&
        y >= subjectBounds.top &&
        y <= subjectBounds.bottom
      if (insideSubject) {
        const max = Math.max(red, green, blue)
        const min = Math.min(red, green, blue)
        const neutralKit = max >= 80 && max - min <= 48
        const subjectWidth = Math.max(
          1,
          subjectBounds.right - subjectBounds.left
        )
        const subjectHeight = Math.max(
          1,
          subjectBounds.bottom - subjectBounds.top
        )
        const relX = (x - subjectBounds.left) / subjectWidth
        const relY = (y - subjectBounds.top) / subjectHeight
        const torsoCore =
          relX >= 0.18 && relX <= 0.82 && relY >= 0.06 && relY <= 0.62
        // A white/red striped shirt was previously treated as a painted pitch
        // line and flood-filled away, leaving only dark shorts at the target.
        // Detection bounds provide the missing semantic prior: neutral kit is
        // foreground anywhere inside the player box; green kit is protected
        // through the central torso where it would otherwise connect directly
        // to the surrounding grass.
        if (neutralKit || torsoCore) {
          candidate = false
          protectedForeground[pixel] = 1
        }
      }
    }
    candidates[pixel] = candidate ? 1 : 0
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
      if (protectedForeground[pixel]) continue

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
      // Soften only a thin silhouette rim, and keep even the outermost edge
      // fairly opaque (floor 0.82, gentle slope) so a thin player reads solid
      // instead of washing out to a faint, see-through cut-out.
      const feather = Math.max(0.9, 1 - backgroundNeighbours * 0.025)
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

/**
 * Apply a restrained unsharp mask to opaque foreground only. Far-away players
 * contain very few source pixels, so the matte can be clean while the stored
 * shirt/face detail still looks soft. Alpha is deliberately untouched and
 * transparent pitch pixels never contribute to the neighbourhood average.
 */
export function sharpenPlayerForeground(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  amount = 0.8
): void {
  if (width < 3 || height < 3 || pixels.length < width * height * 4) return
  const source = new Uint8ClampedArray(pixels)
  const neighbours = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const offset = (y * width + x) * 4
      if ((source[offset + 3] ?? 0) < 96) continue
      for (let channel = 0; channel < 3; channel++) {
        let sum = 0
        let count = 0
        for (const [dx, dy] of neighbours) {
          const neighbour = ((y + dy) * width + x + dx) * 4
          if ((source[neighbour + 3] ?? 0) < 96) continue
          sum += source[neighbour + channel] ?? 0
          count++
        }
        if (count < 2) continue
        const center = source[offset + channel] ?? 0
        const sharpened = center + (center - sum / count) * amount
        pixels[offset + channel] = Math.max(0, Math.min(255, sharpened))
      }
    }
  }
}

const CUTOUT_CONTRAST = 1.12
const CUTOUT_SATURATION = 1.06

/**
 * Lift a pasted player off the grass: a little more contrast, then a little
 * more saturation. Works on the pixels because `ctx.filter`, which would do
 * the same while drawing, is not supported by the macOS webview — it is
 * ignored there without an error, so the two platforms looked different.
 */
export function liftCutoutColours(pixels: Uint8ClampedArray): void {
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]].map(value =>
      Math.min(
        255,
        Math.max(0, ((value ?? 0) - 127.5) * CUTOUT_CONTRAST + 127.5)
      )
    ) as [number, number, number]
    const luma = 0.213 * r + 0.715 * g + 0.072 * b
    pixels[i] = luma + (r - luma) * CUTOUT_SATURATION
    pixels[i + 1] = luma + (g - luma) * CUTOUT_SATURATION
    pixels[i + 2] = luma + (b - luma) * CUTOUT_SATURATION
  }
}

/** The lifted copy of each decoded cutout, dropped with it. */
const liftedCutouts = new WeakMap<object, CanvasImageSource>()

function liftedCutout(source: CutoutSource): CanvasImageSource {
  const known = liftedCutouts.get(source)
  if (known) return known
  const lifted = document.createElement('canvas')
  lifted.width = 'naturalWidth' in source ? source.naturalWidth : source.width
  lifted.height =
    'naturalHeight' in source ? source.naturalHeight : source.height
  const ctx = lifted.getContext('2d', { willReadFrequently: true })
  if (!ctx || lifted.width === 0 || lifted.height === 0) return source
  ctx.drawImage(source, 0, 0)
  const image = ctx.getImageData(0, 0, lifted.width, lifted.height)
  liftCutoutColours(image.data)
  ctx.putImageData(image, 0, 0)
  liftedCutouts.set(source, lifted)
  return lifted
}

function rememberCutout(dataUrl: string, source: CutoutSource): void {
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
 * matte is computed before the PNG is embedded in the effect payload. The crop
 * stays on the decoded video's native pixel grid. Artificially
 * upscaling before keying adds no detail and causes a second interpolation
 * when the cutout is composited, which made distant players visibly soft.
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
  const crop = playerCaptureRect(bbox, videoWidth, videoHeight)
  if (!crop) return null
  const sourceX = crop.x
  const sourceY = crop.y
  const sourceWidth = crop.width
  const sourceHeight = crop.height

  const canvas = document.createElement('canvas')
  canvas.width = sourceWidth
  canvas.height = sourceHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  try {
    ctx.imageSmoothingEnabled = false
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
    keyPitchPixels(imageData.data, canvas.width, canvas.height, {
      left: ((bx * videoWidth - sourceX) / sourceWidth) * canvas.width,
      top: ((by * videoHeight - sourceY) / sourceHeight) * canvas.height,
      right: (((bx + bw) * videoWidth - sourceX) / sourceWidth) * canvas.width,
      bottom:
        (((by + bh) * videoHeight - sourceY) / sourceHeight) * canvas.height,
    })
    sharpenPlayerForeground(imageData.data, canvas.width, canvas.height)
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

function imageReady(source: CutoutSource): boolean {
  return !(
    typeof HTMLImageElement !== 'undefined' &&
    source instanceof HTMLImageElement &&
    (!source.complete || source.naturalWidth <= 0)
  )
}

/** Synchronous lookup used by the canvas drawer: the cutout with its colours
 *  lifted, ready to paint. Starts decoding on a miss. */
export function getPlayerCutoutImage(
  dataUrl: string
): CanvasImageSource | null {
  const cached = cutoutCache.get(dataUrl)
  if (cached) return imageReady(cached) ? liftedCutout(cached) : null
  if (typeof Image === 'undefined') return null
  const image = new Image()
  image.decoding = 'async'
  image.src = dataUrl
  rememberCutout(dataUrl, image)
  return imageReady(image) ? liftedCutout(image) : null
}

/** An image whose decode has already failed: `load` / `error` will not fire
 *  again for it. */
function imageFailed(source: CutoutSource): boolean {
  return (
    typeof HTMLImageElement !== 'undefined' &&
    source instanceof HTMLImageElement &&
    source.complete &&
    source.naturalWidth <= 0
  )
}

/** Upper bound on one cutout decode — a guard, not an expectation: an
 *  embedded PNG decodes in milliseconds. */
const CUTOUT_DECODE_TIMEOUT_MS = 10_000

async function primeOne(dataUrl: string): Promise<void> {
  let cached = cutoutCache.get(dataUrl)
  if (cached && imageReady(cached)) return
  const inFlight = pendingLoads.get(dataUrl)
  if (inFlight) return inFlight
  if (typeof Image === 'undefined') return

  // A cached image whose decode already failed never fires `load` or `error`
  // again. Waiting on it hung the burn-in export at its preparation step,
  // past the reach of Cancel. Decode it afresh instead.
  if (cached && imageFailed(cached)) {
    cutoutCache.delete(dataUrl)
    cached = undefined
  }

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
    if (imageFailed(image)) {
      reject(new Error('cutout decode failed'))
      return
    }
    const timer = setTimeout(
      () => reject(new Error('cutout decode timed out')),
      CUTOUT_DECODE_TIMEOUT_MS
    )
    image.addEventListener(
      'load',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true }
    )
    image.addEventListener(
      'error',
      () => {
        clearTimeout(timer)
        reject(new Error('cutout decode failed'))
      },
      { once: true }
    )
  }).finally(() => pendingLoads.delete(dataUrl))
  pendingLoads.set(dataUrl, promise)
  return promise
}

/**
 * Decode every persisted cutout before a paused redraw or burn-in export.
 * Rejects if one cannot be decoded, and as soon as `signal` aborts.
 */
export async function primePlayerCutouts(
  effects: readonly Pick<MovePlayerEffect, 'cutoutDataUrl'>[],
  signal?: AbortSignal
): Promise<void> {
  const all = Promise.all(effects.map(effect => primeOne(effect.cutoutDataUrl)))
  if (!signal) {
    await all
    return
  }
  signal.throwIfAborted()
  await Promise.race([
    all,
    new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      })
    ),
  ])
}
