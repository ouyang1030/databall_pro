import type { VideoOverlayDimensions } from '../components/VideoOverlay'

/** One draggable calibration handle in source-video pixel space. */
export interface CalibrationHandle {
  id: string
  /** Source-video pixel position. */
  sourceXy: [number, number]
  /** Short landmark code drawn beside the dot (e.g. "CS" = center spot) so the
   *  user knows which pitch point to drag where. */
  label?: string
  /** True if the user has hand-placed / dragged this point (vs auto-seeded).
   *  Manual points read brighter so the user can see what they've corrected. */
  manual?: boolean
}

/**
 * Draws the inline calibration editor's draggable reference points as
 * "target" handles on top of the field overlay: a dark disc with a bright
 * ring + center pip so they read on any grass/line background.
 *
 * State colours:
 *   • armed   (next click places this one) → amber ring, enlarged
 *   • hovered (cursor is over it)          → cyan ring, enlarged, labelled
 *   • manual  (user-corrected)             → solid white ring
 *   • auto    (seeded, untouched)          → dimmer ring
 *
 * To avoid the "wall of overlapping labels" when ~20 points are seeded, labels
 * are only drawn for the armed and hovered handles. Coordinates come in as
 * source-video pixels and are mapped to the canvas backing store exactly like
 * `drawCalibrationOverlay`, so handles sit on the projected pitch points.
 */
export function drawCalibrationHandles(
  ctx: CanvasRenderingContext2D,
  handles: readonly CalibrationHandle[],
  armedRefId: string | null,
  sourceSize: { width: number; height: number },
  dims: VideoOverlayDimensions,
  hoveredId: string | null = null
): void {
  if (!sourceSize.width || !sourceSize.height) return
  const sx = dims.width / sourceSize.width
  const sy = dims.height / sourceSize.height
  // CSS pixels: the context is already scaled by devicePixelRatio
  // (VideoOverlay's setTransform), so multiplying by it again drew handles,
  // lines and labels twice as large on a Retina display.
  const r = 4.5

  const fontPx = 11
  ctx.save()
  ctx.font = `${fontPx}px ui-sans-serif, system-ui, sans-serif`
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'

  // Draw active (armed/hovered) handles last so they sit on top of the cluster.
  const ordered = [...handles].sort((a, b) => {
    const rank = (h: CalibrationHandle) =>
      h.id === armedRefId ? 2 : h.id === hoveredId ? 1 : 0
    return rank(a) - rank(b)
  })

  for (const h of ordered) {
    const cx = h.sourceXy[0] * sx
    const cy = h.sourceXy[1] * sy
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue
    const armed = h.id === armedRefId
    const hovered = h.id === hoveredId
    const active = armed || hovered
    const radius = active ? r * 1.4 : r
    const ringColor = armed ? '#facc15' : hovered ? '#38bdf8' : '#ffffff'

    // Soft drop shadow so handles lift off the busy background.
    ctx.save()
    ctx.shadowColor = 'rgba(0, 0, 0, 0.5)'
    ctx.shadowBlur = active ? 4 : 2

    // Dark fill + bright ring (lighter + thinner than before for a cleaner,
    // smaller target that doesn't dominate the pitch).
    ctx.beginPath()
    ctx.arc(cx, cy, radius, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(15, 15, 15, 0.7)'
    ctx.fill()
    ctx.shadowBlur = 0
    ctx.lineWidth = active ? 1.6 : 1.1
    ctx.strokeStyle = ringColor
    // Untouched auto points read dimmer so corrected ones stand out.
    ctx.globalAlpha = !active && !h.manual ? 0.55 : 1
    ctx.stroke()
    ctx.restore()

    // Center pip for precise targeting.
    ctx.beginPath()
    ctx.arc(cx, cy, 0.8, 0, Math.PI * 2)
    ctx.fillStyle = ringColor
    ctx.fill()

    // Label only for the armed / hovered handle (declutter): a dark pill so it
    // reads over grass and lines.
    if (h.label && active) {
      const tx = cx + radius + 4
      const ty = cy - radius
      const padX = 3
      const w = ctx.measureText(h.label).width
      ctx.fillStyle = 'rgba(10, 10, 10, 0.82)'
      ctx.beginPath()
      const pillX = tx - padX
      const pillY = ty - fontPx / 2 - padX
      const pillW = w + padX * 2
      const pillH = fontPx + padX * 2
      const rr = Math.min(pillH / 2, 4)
      ctx.roundRect(pillX, pillY, pillW, pillH, rr)
      ctx.fill()
      ctx.fillStyle = ringColor
      ctx.fillText(h.label, tx, ty)
    }
  }
  ctx.restore()
}
