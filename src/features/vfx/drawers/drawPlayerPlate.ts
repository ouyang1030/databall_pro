import { getContrastColor } from '@/lib/color-contrast'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { PlayerMatch } from '../lib/playerMatch'
import {
  headOf,
  lastName,
  placePlates,
  playerInView,
  type PlacedPlate,
} from '../lib/playerPlate'
import {
  easeOutCubic,
  phaseProgress,
  trackedPlayerRingEntranceProgress,
} from '../lib/trackedPlayerRing'
import type { PlayerPlateEffect } from '../types'
import { drawTrackedPlayerRing } from './drawTrackedPlayerRing'
import { paintAboveOccluders } from './effectLayers'
import { groundRing } from './groundRing'
import type { DrawContext, EffectDrawer } from './types'

const FONT = 'ui-sans-serif, system-ui, sans-serif'
const NUMBER_FONT = `800 16px ${FONT}`
const NAME_FONT = `600 12.5px ${FONT}`
const SPEED_FONT = `700 15px ${FONT}`
const UNIT_FONT = `600 9.5px ${FONT}`
const UNIT = 'km/h'

const NUMBER_WIDTH = 26
/** Of the coloured end of a plate without a number. */
const BLANK_WIDTH = 6
const PAD = 8
const CORNER = 3
const HEAD_GAP = 3
const RING_RADIUS_M = 0.9

/** The analysis counts a sprint from here. */
const SPRINT_KMH = 25
const SPRINT_COLOR = '#ffd60a'

/** Where the parts of a plate begin, from its left edge. */
interface PlateLayout {
  /** End of the coloured block. */
  block: number
  name: number
  /** Right edge of the speed's digits. */
  digits: number
  unit: number
  width: number
}

function layoutPlate(
  ctx: CanvasRenderingContext2D,
  effect: PlayerPlateEffect
): PlateLayout {
  const measure = (font: string, text: string) => {
    ctx.font = font
    return ctx.measureText(text).width
  }
  const block =
    effect.number === null
      ? BLANK_WIDTH
      : Math.max(NUMBER_WIDTH, measure(NUMBER_FONT, effect.number) + 10)
  const name = block + PAD
  let end =
    effect.name === null
      ? block
      : name + measure(NAME_FONT, lastName(effect.name))
  // Room for two digits, so that nothing moves between 9 and 10.
  const digits = end + PAD + measure(SPEED_FONT, '00')
  const unit = digits + 3
  if (effect.showSpeed) end = unit + measure(UNIT_FONT, UNIT)
  return { block, name, digits, unit, width: end > block ? end + PAD : block }
}

/** Places the plates of one frame together, since they keep clear of each
 *  other. */
export function placePlayerPlates(
  ctx: CanvasRenderingContext2D,
  plates: readonly PlayerPlateEffect[],
  match: PlayerMatch,
  timeMs: number,
  dims: VideoOverlayDimensions
): Map<string, PlacedPlate> {
  ctx.save()
  const placed = placePlates(
    plates.map(plate => ({
      id: plate.id,
      width: layoutPlate(ctx, plate).width,
      playerAt: offsetMs => playerInView(match, plate, timeMs + offsetMs),
    })),
    dims
  )
  ctx.restore()
  return placed
}

/**
 * A plate above a player with number, last name and speed, tied to the player's
 * head by a thin line, and a ring at the feet. The ring lies on the grass;
 * players in front hide it, but never the plate.
 */
export const drawPlayerPlate: EffectDrawer<PlayerPlateEffect> = (
  ctx,
  effect,
  dctx
) => {
  const plate = dctx.plates?.get(effect.id)
  if (!plate) return
  const { player } = plate
  const progress = trackedPlayerRingEntranceProgress({
    currentMs: dctx.currentMs,
    startMs: effect.startMs,
    // Not "tracked": a plate made on a paused frame comes in there and then,
    // not once the video plays.
    tracked: false,
    revealElapsedMs: dctx.revealElapsedMs,
    paused: dctx.video?.paused === true,
    revealElapsedFromPresentation: dctx.revealElapsedFromPresentation,
  })

  ctx.save()
  ctx.globalAlpha *= player.opacity
  drawTrackedPlayerRing(
    ctx,
    {
      center: player.feet,
      ring: groundRing(player.feet, RING_RADIUS_M, dctx),
      color: effect.color,
      style: 'rise-shadow',
      entranceProgress: progress,
    },
    dctx
  )
  paintAboveOccluders(ctx, dctx, () =>
    paintPlate(ctx, effect, plate, progress, dctx)
  )
  ctx.restore()
}

/** The number rises from the head, then the plate opens to both sides. */
function paintPlate(
  ctx: CanvasRenderingContext2D,
  effect: PlayerPlateEffect,
  plate: PlacedPlate,
  progress: number,
  { dims, plates }: DrawContext
): void {
  const { box, player } = plate
  const { speedKmh } = player
  const head = headOf(player, dims)
  const rise = easeOutCubic(phaseProgress(progress, 0, 0.5))
  const open = easeOutCubic(phaseProgress(progress, 0.33, 0.9))
  if (rise <= 0) return
  const layout = layoutPlate(ctx, effect)
  const width = layout.block + (box.w - layout.block) * open
  const x = box.x + (box.w - width) / 2
  const start = head[1] - HEAD_GAP - box.h
  const y = start + (box.y - start) * rise
  const middle = y + box.h / 2

  const foot = head[1] - HEAD_GAP
  if (foot > y + box.h) {
    ctx.save()
    // The line passes behind the other plates.
    for (const other of plates?.values() ?? []) {
      if (other === plate) continue
      ctx.beginPath()
      ctx.rect(0, 0, dims.width, dims.height)
      ctx.rect(other.box.x, other.box.y, other.box.w, other.box.h)
      ctx.clip('evenodd')
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(
      Math.max(x + CORNER, Math.min(head[0], x + width - CORNER)),
      y + box.h
    )
    ctx.lineTo(head[0], foot)
    ctx.stroke()
    ctx.restore()
  }

  ctx.save()
  ctx.beginPath()
  ctx.roundRect(x, y, width, box.h, CORNER)
  ctx.clip()
  ctx.fillStyle = 'rgba(16, 20, 16, 0.92)'
  ctx.fillRect(x, y, width, box.h)
  ctx.fillStyle = effect.color
  ctx.fillRect(x, y, layout.block, box.h)

  const write = (
    text: string,
    at: number,
    font: string,
    color: string,
    align: CanvasTextAlign = 'left'
  ) => {
    ctx.font = font
    ctx.fillStyle = color
    ctx.textAlign = align
    // Centres the digits and capitals whatever font the system has.
    const { actualBoundingBoxAscent } = ctx.measureText('0')
    ctx.fillText(text, x + at, middle + actualBoundingBoxAscent / 2)
  }
  ctx.textBaseline = 'alphabetic'
  // An Arabic window would put the full stop of "Jr." in front of the name.
  ctx.direction = 'ltr'
  if (effect.number !== null) {
    const color = getContrastColor(effect.color)
    write(effect.number, layout.block / 2, NUMBER_FONT, color, 'center')
  }
  if (effect.name !== null) {
    write(lastName(effect.name), layout.name, NAME_FONT, '#ffffff')
  }
  if (effect.showSpeed) {
    const speed = speedKmh === null ? '–' : String(Math.round(speedKmh))
    const fast = speedKmh !== null && speedKmh >= SPRINT_KMH
    const color = fast ? SPRINT_COLOR : '#ffffff'
    write(speed, layout.digits, SPEED_FONT, color, 'right')
    write(UNIT, layout.unit, UNIT_FONT, '#c9d0c0')
  }
  ctx.restore()
}
