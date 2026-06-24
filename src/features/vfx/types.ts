/**
 * Detection data contract for the VFX pipeline.
 *
 * The sidecar (Python + RF-DETR + ByteTrack) emits one DetectionFrame per
 * processed video frame; the Overlay layer consumes them via `useDetectionFrames`
 * and draws bbox + ID overlays. Pixel coordinates are normalized so the same
 * payload renders correctly regardless of the on-screen video size — multiply
 * by `dims.width / dims.height` at draw time.
 *
 * Sidecar JSONL uses snake_case; serde + tauri-specta convert to camelCase here.
 */

/** Object classes produced by RF-DETR (aligned with roboflow/sports labels). */
export type DetectionClass = 'player' | 'goalkeeper' | 'referee' | 'ball'

/**
 * Bounding box in NORMALIZED [0,1] coordinates relative to the source video
 * frame. Format: [x, y, w, h] with (x, y) = top-left corner.
 */
export type BBoxNorm = readonly [x: number, y: number, w: number, h: number]

/** Team index after auto-clustering (SigLIP + KMeans). 0 = team A, 1 = team B. */
export type TeamIndex = 0 | 1

export interface Detection {
  /**
   * ByteTrack persistent ID. Undefined for objects without stable tracking
   * (e.g. the ball, low-confidence flickers).
   */
  trackId?: number
  cls: DetectionClass
  bbox: BBoxNorm
  /** Detection confidence in [0, 1]. */
  conf: number
  /**
   * Team assignment from auto-clustering. Undefined for non-team classes
   * (referee, ball) and for players the classifier could not confidently
   * assign. VFX overlays fall back to a neutral colour when absent.
   */
  team?: TeamIndex
}

export interface DetectionFrame {
  /** Source-video frame index, 0-based. */
  frameIdx: number
  /** Frame timestamp in milliseconds (= video.currentTime * 1000). */
  tsMs: number
  detections: readonly Detection[]
}

// ─── User-drawn VFX effects (E2-β) ─────────────────────────────────────────

/** Currently selected drawing tool, or 'none' for no interactive mode.
 *  'select' lets the analyst click an existing effect to highlight + edit it. */
export type VfxToolKind =
  | 'none'
  | 'select'
  | 'arrow'
  | 'text'
  | 'zone'
  | 'line'
  | 'distanceLine'
  | 'magnifier'
  | 'arrow3d'

/** Normalized [0,1] (x, y) position relative to the video frame. */
export type Vec2Norm = readonly [x: number, y: number]

interface VfxEffectBase {
  id: string
  /**
   * First millisecond at which the effect is visible. Omitted = visible
   * from the start of the clip. Stored in milliseconds to align with
   * DetectionFrame.tsMs and avoid floating-point seconds.
   */
  startMs?: number
  /**
   * Last millisecond at which the effect is visible. Omitted = visible
   * to the end of the clip.
   */
  endMs?: number
}

/**
 * Predicate: is an effect visible at `currentMs`? Effects with no time bounds
 * are always visible; partially bounded effects respect only the bound they
 * have.
 */
export function isEffectVisibleAt(
  effect: VfxEffectBase,
  currentMs: number
): boolean {
  if (effect.startMs != null && currentMs < effect.startMs) return false
  if (effect.endMs != null && currentMs > effect.endMs) return false
  return true
}

/**
 * One sample of an animated arrow's position. When an ArrowEffect has any
 * keyframes, its rendered start/end are linearly interpolated between
 * surrounding keyframes; before the first / after the last keyframe the
 * arrow clamps to that keyframe's positions.
 */
export interface ArrowKeyframe {
  tMs: number
  start: Vec2Norm
  end: Vec2Norm
}

/** Stroke style for ArrowEffect — mirrors LiveTagPro's arrow variants. */
export type ArrowStyle = 'straight' | 'dashed' | 'double' | 'curved'

export interface ArrowEffect extends VfxEffectBase {
  kind: 'arrow'
  start: Vec2Norm
  end: Vec2Norm
  /** CSS colour string. */
  color: string
  /** Stroke width in CSS pixels. */
  width: number
  /**
   * Visual variant. Defaults to 'straight' when missing for older effects
   * persisted before the style field existed.
   */
  style?: ArrowStyle
  /**
   * Optional time-indexed position samples. Must be sorted by tMs ascending.
   * When present and non-empty, supersedes the static `start` / `end` for
   * rendering. Static fields are kept as a fallback so removing all
   * keyframes returns the arrow to a sensible static pose.
   */
  keyframes?: readonly ArrowKeyframe[]
}

export interface TextEffect extends VfxEffectBase {
  kind: 'text'
  pos: Vec2Norm
  text: string
  color: string
  /** Font size in CSS pixels. */
  fontSize: number
}

export interface ZoneEffect extends VfxEffectBase {
  kind: 'zone'
  /** Polygon vertices in draw order. ≥ 3 points for a closed shape. */
  points: readonly Vec2Norm[]
  fill: string
  stroke: string
  strokeWidth: number
}

/** Straight 2-point line. Like an Arrow without the head. */
export interface LineEffect extends VfxEffectBase {
  kind: 'line'
  start: Vec2Norm
  end: Vec2Norm
  color: string
  width: number
  /** 'solid' = continuous, 'dashed' = broken — same vocabulary as Arrow. */
  style?: 'solid' | 'dashed'
}

/**
 * Metrica-style "Distance Indicator" — dashed connector between two
 * points with endpoint dots.  Pixel-distance only; metric distance is a
 * future enhancement that will require a per-clip homography.
 */
export interface DistanceLineEffect extends VfxEffectBase {
  kind: 'distanceLine'
  a: Vec2Norm
  b: Vec2Norm
  /** Stroke colour; defaults match the original auto-layer green. */
  color?: string
}

/**
 * Loupe / magnifier — a circular region that re-samples the live video
 * frame at `zoom×`.  Centre + radius are in normalized [0,1] space so
 * the effect scales with the overlay; zoom is a pure multiplier.
 */
export interface MagnifierEffect extends VfxEffectBase {
  kind: 'magnifier'
  center: Vec2Norm
  /** Circle radius as a fraction of overlay min(width, height). */
  radius: number
  /** Source-pixel multiplier; 2 = double size. */
  zoom: number
  /** Ring colour for the border around the loupe. */
  border: string
}

/**
 * "Carpet" arrow — laid flat on the pitch surface via the per-clip
 * field calibration.  Endpoints are picked in normalized canvas space
 * (same as a regular arrow); the drawer projects them through the
 * pixel→field homography, builds the arrow polygon in metres, and
 * projects back to pixels for the actual stroke.
 *
 * Falls back to a 2D arrow render when calibration is missing — the
 * effect stays visible so a user who flipped the tool on without
 * calibrating first still sees something.
 */
export interface Arrow3dEffect extends VfxEffectBase {
  kind: 'arrow3d'
  start: Vec2Norm
  end: Vec2Norm
  color: string
  /** Shaft half-width in pitch metres.  ~0.6 m reads as one player-width
   *  on a 105×68 m FIFA pitch — small enough not to swallow neighbours. */
  shaftWidthM: number
}

export type VfxEffect =
  | ArrowEffect
  | TextEffect
  | ZoneEffect
  | LineEffect
  | DistanceLineEffect
  | MagnifierEffect
  | Arrow3dEffect
