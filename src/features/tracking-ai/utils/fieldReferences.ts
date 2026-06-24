/**
 * FIFA-standard field reference atlas for dense-correspondence calibration
 * (LiveTagPro / Hudl style).
 *
 * Each entry is a *named* landmark on a 105 m × 68 m pitch — visible
 * features the user can identify in any broadcast frame without needing
 * all four sideline corners in view. The 4-point dialog's biggest failure
 * mode is "far end of the pitch isn't in this shot"; this atlas works
 * around it by giving the user 30+ alternatives like center-circle tangents,
 * penalty spots, and 16-yard-box corners.
 *
 * Coordinate system: x ∈ [0, 105] along the length of the pitch (left
 * goal-line → right goal-line); y ∈ [0, 68] across the width (top
 * touchline → bottom touchline). Matches `FIFA_FIELD_CORNERS` in the
 * Rust calibration model.
 *
 * The schematic UI panel paints these as clickable dots; selecting one
 * primes the next click on the video to register a (pixelXy ↔ fieldXy)
 * correspondence for the homography solver.
 */

export interface FieldReference {
  /** Stable id — kept short for the UI tooltip and any future telemetry. */
  id: string
  /** i18n key under `calibration.reference.*` for the display label. */
  labelKey: string
  /** Position in field meters (FIFA 105 × 68). */
  field: [number, number]
  /** Group used to lay out the schematic + filter alternates. */
  group:
    | 'corner'
    | 'sideline-mid'
    | 'goal-line-mid'
    | 'halfway'
    | 'center'
    | 'penalty-box'
    | 'goal-box'
    | 'penalty-spot'
    | 'penalty-arc'
    | 'center-circle'
}

// FIFA standard dimensions in meters.
const L = 105
const W = 68
const PA_DEPTH = 16.5 // penalty-area depth from goal line
const PA_HALF = 20.16 // half-width of penalty area
const GA_DEPTH = 5.5 // goal-area depth from goal line
const GA_HALF = 9.16 // half-width of goal area
const PEN_SPOT = 11 // penalty-spot distance from goal line
const CENTER_CIRCLE = 9.15 // center-circle radius
const PA_ARC = 9.15 // penalty arc radius (centered on penalty spot)

/** Distance from goal line to where the penalty arc crosses the penalty
 *  area's front edge. Used for the two arc-intersection landmarks. */
const ARC_INTERSECT_X = PA_DEPTH
const ARC_INTERSECT_DY = Math.sqrt(
  Math.max(0, PA_ARC * PA_ARC - (PA_DEPTH - PEN_SPOT) ** 2)
)

export const FIELD_REFERENCES: readonly FieldReference[] = [
  // ─── Corners (the legacy 4-point pickers) ──────────────────────────
  {
    id: 'corner-tl',
    labelKey: 'calibration.ref.cornerTL',
    field: [0, 0],
    group: 'corner',
  },
  {
    id: 'corner-tr',
    labelKey: 'calibration.ref.cornerTR',
    field: [L, 0],
    group: 'corner',
  },
  {
    id: 'corner-br',
    labelKey: 'calibration.ref.cornerBR',
    field: [L, W],
    group: 'corner',
  },
  {
    id: 'corner-bl',
    labelKey: 'calibration.ref.cornerBL',
    field: [0, W],
    group: 'corner',
  },

  // ─── Sideline midpoints (the halfway line's touchline ends) ────────
  {
    id: 'halfway-top',
    labelKey: 'calibration.ref.halfwayTop',
    field: [L / 2, 0],
    group: 'halfway',
  },
  {
    id: 'halfway-bot',
    labelKey: 'calibration.ref.halfwayBottom',
    field: [L / 2, W],
    group: 'halfway',
  },

  // ─── Halfway line × center-circle tangent columns on the touchlines ─
  // LiveTag places three dots on each touchline straddling the halfway line:
  // the halfway point plus the two columns tangent to the center circle.
  {
    id: 'halfway-top-l',
    labelKey: 'calibration.ref.halfwayTopL',
    field: [L / 2 - CENTER_CIRCLE, 0],
    group: 'halfway',
  },
  {
    id: 'halfway-top-r',
    labelKey: 'calibration.ref.halfwayTopR',
    field: [L / 2 + CENTER_CIRCLE, 0],
    group: 'halfway',
  },
  {
    id: 'halfway-bot-l',
    labelKey: 'calibration.ref.halfwayBotL',
    field: [L / 2 - CENTER_CIRCLE, W],
    group: 'halfway',
  },
  {
    id: 'halfway-bot-r',
    labelKey: 'calibration.ref.halfwayBotR',
    field: [L / 2 + CENTER_CIRCLE, W],
    group: 'halfway',
  },

  // ─── Center spot + circle cardinal points ──────────────────────────
  {
    id: 'center-spot',
    labelKey: 'calibration.ref.centerSpot',
    field: [L / 2, W / 2],
    group: 'center',
  },
  {
    id: 'center-circle-top',
    labelKey: 'calibration.ref.centerCircleTop',
    field: [L / 2, W / 2 - CENTER_CIRCLE],
    group: 'center-circle',
  },
  {
    id: 'center-circle-bot',
    labelKey: 'calibration.ref.centerCircleBottom',
    field: [L / 2, W / 2 + CENTER_CIRCLE],
    group: 'center-circle',
  },
  {
    id: 'center-circle-l',
    labelKey: 'calibration.ref.centerCircleLeft',
    field: [L / 2 - CENTER_CIRCLE, W / 2],
    group: 'center-circle',
  },
  {
    id: 'center-circle-r',
    labelKey: 'calibration.ref.centerCircleRight',
    field: [L / 2 + CENTER_CIRCLE, W / 2],
    group: 'center-circle',
  },
  // Center-circle bounding-box corners (the 3×3 grid LiveTag shows around the
  // circle — tangent column × circle-top/bottom row).
  {
    id: 'center-grid-tl',
    labelKey: 'calibration.ref.centerGridTL',
    field: [L / 2 - CENTER_CIRCLE, W / 2 - CENTER_CIRCLE],
    group: 'center-circle',
  },
  {
    id: 'center-grid-tr',
    labelKey: 'calibration.ref.centerGridTR',
    field: [L / 2 + CENTER_CIRCLE, W / 2 - CENTER_CIRCLE],
    group: 'center-circle',
  },
  {
    id: 'center-grid-bl',
    labelKey: 'calibration.ref.centerGridBL',
    field: [L / 2 - CENTER_CIRCLE, W / 2 + CENTER_CIRCLE],
    group: 'center-circle',
  },
  {
    id: 'center-grid-br',
    labelKey: 'calibration.ref.centerGridBR',
    field: [L / 2 + CENTER_CIRCLE, W / 2 + CENTER_CIRCLE],
    group: 'center-circle',
  },

  // ─── Left penalty area corners ─────────────────────────────────────
  {
    id: 'pa-l-top-out',
    labelKey: 'calibration.ref.penaltyLTopOuter',
    field: [0, W / 2 - PA_HALF],
    group: 'penalty-box',
  },
  {
    id: 'pa-l-top-in',
    labelKey: 'calibration.ref.penaltyLTopInner',
    field: [PA_DEPTH, W / 2 - PA_HALF],
    group: 'penalty-box',
  },
  {
    id: 'pa-l-bot-in',
    labelKey: 'calibration.ref.penaltyLBotInner',
    field: [PA_DEPTH, W / 2 + PA_HALF],
    group: 'penalty-box',
  },
  {
    id: 'pa-l-bot-out',
    labelKey: 'calibration.ref.penaltyLBotOuter',
    field: [0, W / 2 + PA_HALF],
    group: 'penalty-box',
  },

  // ─── Right penalty area corners ────────────────────────────────────
  {
    id: 'pa-r-top-out',
    labelKey: 'calibration.ref.penaltyRTopOuter',
    field: [L, W / 2 - PA_HALF],
    group: 'penalty-box',
  },
  {
    id: 'pa-r-top-in',
    labelKey: 'calibration.ref.penaltyRTopInner',
    field: [L - PA_DEPTH, W / 2 - PA_HALF],
    group: 'penalty-box',
  },
  {
    id: 'pa-r-bot-in',
    labelKey: 'calibration.ref.penaltyRBotInner',
    field: [L - PA_DEPTH, W / 2 + PA_HALF],
    group: 'penalty-box',
  },
  {
    id: 'pa-r-bot-out',
    labelKey: 'calibration.ref.penaltyRBotOuter',
    field: [L, W / 2 + PA_HALF],
    group: 'penalty-box',
  },

  // ─── Goal area (5.5-meter box) ─────────────────────────────────────
  {
    id: 'ga-l-top-out',
    labelKey: 'calibration.ref.goalboxLTopOuter',
    field: [0, W / 2 - GA_HALF],
    group: 'goal-box',
  },
  {
    id: 'ga-l-top-in',
    labelKey: 'calibration.ref.goalboxLTopInner',
    field: [GA_DEPTH, W / 2 - GA_HALF],
    group: 'goal-box',
  },
  {
    id: 'ga-l-bot-in',
    labelKey: 'calibration.ref.goalboxLBotInner',
    field: [GA_DEPTH, W / 2 + GA_HALF],
    group: 'goal-box',
  },
  {
    id: 'ga-l-bot-out',
    labelKey: 'calibration.ref.goalboxLBotOuter',
    field: [0, W / 2 + GA_HALF],
    group: 'goal-box',
  },
  {
    id: 'ga-r-top-out',
    labelKey: 'calibration.ref.goalboxRTopOuter',
    field: [L, W / 2 - GA_HALF],
    group: 'goal-box',
  },
  {
    id: 'ga-r-top-in',
    labelKey: 'calibration.ref.goalboxRTopInner',
    field: [L - GA_DEPTH, W / 2 - GA_HALF],
    group: 'goal-box',
  },
  {
    id: 'ga-r-bot-in',
    labelKey: 'calibration.ref.goalboxRBotInner',
    field: [L - GA_DEPTH, W / 2 + GA_HALF],
    group: 'goal-box',
  },
  {
    id: 'ga-r-bot-out',
    labelKey: 'calibration.ref.goalboxRBotOuter',
    field: [L, W / 2 + GA_HALF],
    group: 'goal-box',
  },

  // ─── Penalty spots ─────────────────────────────────────────────────
  {
    id: 'pen-spot-l',
    labelKey: 'calibration.ref.penaltySpotL',
    field: [PEN_SPOT, W / 2],
    group: 'penalty-spot',
  },
  {
    id: 'pen-spot-r',
    labelKey: 'calibration.ref.penaltySpotR',
    field: [L - PEN_SPOT, W / 2],
    group: 'penalty-spot',
  },

  // ─── Penalty arc intersections with penalty area front edge ────────
  {
    id: 'pa-arc-l-top',
    labelKey: 'calibration.ref.penaltyArcLTop',
    field: [ARC_INTERSECT_X, W / 2 - ARC_INTERSECT_DY],
    group: 'penalty-arc',
  },
  {
    id: 'pa-arc-l-bot',
    labelKey: 'calibration.ref.penaltyArcLBot',
    field: [ARC_INTERSECT_X, W / 2 + ARC_INTERSECT_DY],
    group: 'penalty-arc',
  },
  {
    id: 'pa-arc-r-top',
    labelKey: 'calibration.ref.penaltyArcRTop',
    field: [L - ARC_INTERSECT_X, W / 2 - ARC_INTERSECT_DY],
    group: 'penalty-arc',
  },
  {
    id: 'pa-arc-r-bot',
    labelKey: 'calibration.ref.penaltyArcRBot',
    field: [L - ARC_INTERSECT_X, W / 2 + ARC_INTERSECT_DY],
    group: 'penalty-arc',
  },
]

export function lookupReference(id: string): FieldReference | undefined {
  return FIELD_REFERENCES.find(r => r.id === id)
}

/** Compact on-canvas label for a working-point id: initials of the reference's
 *  id parts (e.g. `corner-tl` → "CTL", `center-spot` → "CS"), or a short form
 *  of a synthetic `auto-N` id. Keeps video handles legible when many points sit
 *  close together. */
export function shortReferenceLabel(id: string): string {
  if (id.startsWith('auto-')) return `#${id.slice(5)}`
  return id
    .split('-')
    .map(part => part[0]?.toUpperCase() ?? '')
    .join('')
    .slice(0, 3)
}

/** Reverse lookup: the reference whose field-meter position matches `field`
 *  within `eps` meters, or undefined. Used by the inline editor to key loaded
 *  correspondences (which persist only field coords) back to a schematic dot so
 *  the picker can show them as "placed". */
export function lookupReferenceByField(
  field: readonly [number, number],
  eps = 0.5
): FieldReference | undefined {
  return FIELD_REFERENCES.find(
    r =>
      Math.abs(r.field[0] - field[0]) < eps &&
      Math.abs(r.field[1] - field[1]) < eps
  )
}

/** Standard FIFA pitch dimensions in meters. Exported so the dialog can
 *  compute aspect-ratio-correct schematic positions. */
export const FIELD_LENGTH_M = L
export const FIELD_WIDTH_M = W
