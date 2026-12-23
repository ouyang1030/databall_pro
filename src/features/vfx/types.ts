/**
 * Detection data contract for the VFX pipeline.
 *
 * The in-process Rust tracker (RF-DETR detection + ByteTrack, run through
 * `ort`) produces one DetectionFrame per processed video frame, persisted and
 * streamed as `tracking-frame-batch` events; the Overlay layer consumes them
 * via `useDetectionFrames` and draws bbox + ID overlays. Pixel coordinates are
 * normalized so the same payload renders correctly regardless of the
 * on-screen video size — multiply by `dims.width / dims.height` at draw time.
 *
 * The wire format is camelCase (serde `rename_all`).
 */

/** Object classes produced by RF-DETR (aligned with roboflow/sports labels). */
export type DetectionClass = 'player' | 'goalkeeper' | 'referee' | 'ball'

/**
 * Bounding box in NORMALIZED [0,1] coordinates relative to the source video
 * frame. Format: [x, y, w, h] with (x, y) = top-left corner.
 */
export type BBoxNorm = readonly [x: number, y: number, w: number, h: number]

/** Team index assigned by the AI tracker. 0 = team A, 1 = team B. */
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

// ─── Freeze-frame hold segments ────────────────────────────────────────────

/**
 * A freeze-frame insert: during playback (and burn-in export) the video holds
 * the frame at `sourceMs` for `holdDurationMs` while hold-scoped effects show.
 * Created implicitly by drawing while paused; stored per clip alongside the
 * effects. All effect data stays keyed in SOURCE time — only playback and
 * export splice holds into the presentation timeline.
 */
export interface HoldSegment {
  id: string
  /** Frozen frame's source timestamp in ms (snapped to a frame PTS). */
  sourceMs: number
  /** How long the frame holds, in presentation ms. */
  holdDurationMs: number
}

// ─── User-drawn VFX effects ────────────────────────────────────────────────

/** Currently selected drawing tool, or 'none' for no interactive mode.
 *  'select' lets the analyst click an existing effect to highlight + edit it. */
export type VfxToolKind =
  | 'none'
  | 'select'
  | 'arrow'
  | 'freeForm'
  | 'timer'
  | 'movePlayer'
  | 'text'
  | 'zone'
  | 'magnifier'
  | 'arrow3d'
  | 'arc3d'
  | 'manMark'
  | 'spotlight'
  | 'linkedRings'
  | 'formationArea'
  | 'terrainLine'
  | 'visionCone'
  | 'playerPlate'

/** Normalized [0,1] (x, y) position relative to the video frame. */
export type Vec2Norm = readonly [x: number, y: number]

interface VfxEffectBase {
  id: string
  /**
   * When set, the effect is anchored to this player's ByteTrack `trackId`: each
   * frame its geometry is translated so its primary point sits at that player's
   * feet, and it hides on frames where the track is absent. Omitted = a static /
   * screen-space effect positioned by its own normalized points.
   */
  trackId?: number
  /**
   * When set, the effect belongs to a freeze-frame hold segment (see
   * `HoldSegment`): it is visible while that hold is playing (and while the
   * video is paused on the hold's frame for editing). Combined with
   * `startMs`/`endMs` it additionally stays visible in that source-time
   * window after playback resumes ("hold + afterwards"). Omitted = a normal
   * source-time effect.
   */
  holdId?: string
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
  /**
   * Entrance animation. Omitted = the behaviour this effect had before
   * entrance animations existed: its built-in generation reveal in
   * interactive preview, fully-formed geometry in burn-in export. Set = an
   * explicit, persisted schedule honoured identically in preview and export.
   * See `lib/enterAnimation.ts`.
   */
  enter?: EnterSpec
}

/**
 * How an effect enters.
 *
 * - `auto` replays the effect kind's own generation animation (stroke path
 *   clipping, centre-out polygon expansion, apex fan-out, ring rise) with
 *   {@link EnterSpec.durationMs} replacing its built-in duration. Kinds with
 *   no geometry reveal (text, magnifier) render it as `fade`.
 * - `fade` ramps opacity with the geometry fully formed — the universal one.
 * - `none` is instant pop-in.
 */
export type EnterAnimationKind = 'none' | 'auto' | 'fade'

/**
 * Persisted entrance schedule. `delayMs` is what makes a *sequence* possible:
 * without it every drawing on one frozen frame starts together, so a
 * step-by-step explanation cannot be authored.
 */
export interface EnterSpec {
  kind: EnterAnimationKind
  /** Animation length in presentation ms. */
  durationMs: number
  /** Wait before the animation starts, from the effect's appearance time. */
  delayMs: number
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

/**
 * LEGACY stroke variant, still parsed so arrows persisted before the
 * PPT-style settings (head / dashed / mid) render unchanged. New arrows
 * write the split fields instead; `resolveArrowLook` (drawArrow.ts) maps
 * a legacy style onto them at render time.
 */
export type ArrowStyle = 'straight' | 'dashed' | 'double' | 'curved'

/** Arrowhead placement: end only, both ends, or none (plain stroke). */
export type ArrowHead = 'single' | 'double' | 'none'

/**
 * Animated "shine" that travels along an arrow during playback, paused holds
 * and burn-in export — a glowing circle trail that loops from tail to head,
 * giving a sense of flow. Absent = no shine.
 */
export interface ShineSpec {
  /** Marker shape. */
  shape: 'circle'
  /** CSS colour of the shine marker (independent of the arrow colour). */
  color: string
  /** Marker-size multiplier. Absent = 1; specialized composites can use a
   * smaller marker without changing the shared Basic Arrow renderer. */
  scale?: number
}

export interface ArrowEffect extends VfxEffectBase {
  kind: 'arrow'
  start: Vec2Norm
  end: Vec2Norm
  /** CSS colour string. */
  color: string
  /** Stroke width in design units (`lib/designSpace.ts`). */
  width: number
  /** Legacy visual variant — see {@link ArrowStyle}. */
  style?: ArrowStyle
  /** Arrowhead placement. Defaults to 'single' (respecting legacy `style`). */
  head?: ArrowHead
  /** Dashed shaft. Defaults to false (respecting legacy `style`). */
  dashed?: boolean
  /**
   * Wavy ("dribble") shaft — a sine-wave line rather than a smooth one. In
   * football telestration this reads as a player carrying the ball. Defaults
   * to false. When set, the curve control point (`mid`) is ignored.
   */
  wavy?: boolean
  /**
   * Curve control point (normalized): when set, the shaft is a quadratic
   * bézier through it — draggable via the mid handle in the select tool.
   * Absent = straight shaft. Ignored when `wavy` is set.
   */
  mid?: Vec2Norm
  /**
   * Optional time-indexed position samples. Must be sorted by tMs ascending.
   * When present and non-empty, supersedes the static `start` / `end` for
   * rendering. Static fields are kept as a fallback so removing all
   * keyframes returns the arrow to a sensible static pose.
   */
  keyframes?: readonly ArrowKeyframe[]
  /** Animated flow trail — see {@link ShineSpec}. */
  shine?: ShineSpec
  /** Show the calibrated endpoint distance in a shining pill above the path. */
  showDistance?: boolean
}

export interface TextEffect extends VfxEffectBase {
  kind: 'text'
  pos: Vec2Norm
  text: string
  color: string
  /** Font size in design units (`lib/designSpace.ts`). */
  fontSize: number
}

export type ZoneFillStyle = 'solid' | 'striped'

export interface ZoneEffect extends VfxEffectBase {
  kind: 'zone'
  /** Polygon vertices in draw order. ≥ 3 points for a closed shape. */
  points: readonly Vec2Norm[]
  /**
   * Optional player binding for each polygon vertex. A numeric entry makes
   * that vertex follow the detected player's feet; `null` leaves the matching
   * point static. The array is aligned 1:1 with `points`.
   */
  pointTrackIds?: readonly (number | null)[]
  /**
   * Optional pitch-metre coordinates of the vertices, captured at draw time
   * when the clip was calibrated. When present (and the clip is calibrated), the
   * zone is projected field→image each frame so it stays glued to the same grass
   * and gains perspective as the camera moves; otherwise it falls back to the
   * screen-space `points`.
   */
  pointsField?: readonly (readonly [number, number])[]
  /** Base fill colour. Rendering always applies the shared tactical-area alpha. */
  color: string
  /** Missing on older effects means the original uniform fill. */
  fillStyle?: ZoneFillStyle
  stroke: string
  strokeWidth: number
  /** Colour of the forced clockwise perimeter shine. */
  shineColor?: string
  /** Show calibrated distance labels for all closed perimeter edges. */
  showDistance?: boolean
  /** Show the calibrated resolved polygon area in square metres. */
  showArea?: boolean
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

/**
 * "Lob" arrow that arcs above the pitch surface — a 3D parabola for passes /
 * crosses / shots. Endpoints are the ground start / landing (normalized canvas,
 * like the carpet arrow); the drawer projects them to pitch metres, lifts a
 * parabola of peak `arcHeightM` metres above the ground line, and scales the
 * lift by the local pitch-to-pixel ratio so the arc reads near-big / far-small.
 * Falls back to a flat curved 2D arrow when calibration is missing.
 */
export interface Arc3dEffect extends VfxEffectBase {
  kind: 'arc3d'
  /** Ground start (launch) in normalized canvas space. */
  start: Vec2Norm
  /** Ground end (landing) in normalized canvas space. */
  end: Vec2Norm
  color: string
  /** Peak height of the parabola above the pitch, in metres. */
  arcHeightM: number
  /** Stroke ribbon half-width in pitch metres (matches the carpet arrow). */
  shaftWidthM: number
  /** Dashed ribbon + dashed ground shadow (shares the arrow `dashed`
   *  setting). Defaults to false (solid ribbon + solid shadow). */
  dashed?: boolean
  /** Animated flow marker shown while static — see {@link ShineSpec}. */
  shine?: ShineSpec
  /** Show the calibrated ground distance between launch and landing. */
  showDistance?: boolean
}

/**
 * Man-marking pair — visualises a defender assigned to an attacker. Binds two
 * ByteTrack ids: the defender (clicked first, blue halo) and the attacker
 * (clicked second, red halo), with a connecting line. Every frame the drawer
 * looks up both players' feet from the tracking detections, so the halos + line
 * follow the pair automatically. Hidden on frames where either track is absent.
 */
export interface ManMarkEffect extends VfxEffectBase {
  kind: 'manMark'
  /** Defender (marker) — clicked first, blue halo. */
  defenderTrackId: number
  /** Attacker (marked) — clicked second, red halo. */
  attackerTrackId: number
  /**
   * Whether both endpoints resolve from their live tracks. Missing means true
   * so Man Marking records saved before static snapshots existed keep their
   * original dynamic behaviour.
   */
  tracking?: boolean
  /** Static foot snapshots used while `tracking === false`. */
  defenderCenter?: Vec2Norm
  attackerCenter?: Vec2Norm
  /** Visual treatment for both role-coloured player rings. */
  ringStyle: TrackedPlayerRingStyle
  /** Show the calibrated defender-to-attacker ground distance. */
  showDistance?: boolean
}

/**
 * Player spotlight — highlights one tracked player: a bright ring on the grass
 * at their feet ("ring"), or the ring plus a soft upward glow ("beam"). Its
 * primary creation flow is picking the tool and clicking a player, which sets
 * `trackId` (base) so it rides the AI track through playback and export via the
 * shared `anchorEffectToFeet` follow path — `center` is the follow anchor
 * (translated to the player's feet each frame), exactly like the magnifier.
 * Falls back to a static ring at `center` when the clip has no tracking bound.
 */
export interface SpotlightEffect extends VfxEffectBase {
  kind: 'spotlight'
  /** Ring centre in normalized canvas space — the follow anchor (the bound
   *  player's feet each frame; the picked point when unbound). */
  center: Vec2Norm
  /** 'ring' = ellipse at feet; 'beam' = ring + soft upward glow. */
  variant: 'ring' | 'beam'
  /** CSS colour of the ring / glow. */
  color: string
  /** Ring radius in pitch metres — perspective-projected through the per-clip
   *  calibration; falls back to a fixed screen fraction when uncalibrated. */
  radiusM: number
  /** Required visual treatment for the player-follow ground ring. */
  ringStyle: TrackedPlayerRingStyle
  /**
   * Optional past trajectory for a followed player. Absence means off. The
   * path itself is derived from detection frames at draw time and is never
   * persisted, keeping seeks and burn-in export deterministic.
   */
  trail?: {
    /** Source-time history window in milliseconds. */
    durationMs: number
  }
}

/** One node of a {@link LinkedRingsEffect}: a ground ring that either follows a
 *  player (`trackId` set → its feet each frame) or sits statically at `center`. */
export interface LinkedRingNode {
  center: Vec2Norm
  trackId?: number
}

/** Persisted dispatcher key for player-follow ring visuals. New treatments
 * extend this union without changing follow, projection or colour plumbing. */
export type TrackedPlayerRingStyle = 'rise-shadow' | 'radar-orbit'

/**
 * "连线光圈 / Linked rings" — a chain of ground rings (one per node) joined by a
 * connecting polyline, for showing a defensive line, passing chain, or a marked
 * group of players. Each node can be pinned to a player (dynamic follow) or left
 * static, so the whole effect can be fully static, fully tracking, or a mix.
 * Needs ≥ 2 nodes. Resolved per frame in its drawer from `detections`, so it
 * carries no single follow anchor (like man-marking).
 */
export interface LinkedRingsEffect extends VfxEffectBase {
  kind: 'linkedRings'
  nodes: readonly LinkedRingNode[]
  /** Ring, shadow-tint and connecting-line colour. */
  color: string
  /** Ring radius in pitch metres — perspective-projected when calibrated. */
  radiusM: number
  /** Visual treatment for every ring in the chain. */
  ringStyle: TrackedPlayerRingStyle
  /** Show calibrated distances for the N−1 visible consecutive connectors. */
  showDistance?: boolean
}

/**
 * "Formation area / 阵型区域" — a linked-ring chain (a ring at each node) whose
 * enclosed polygon is also filled, highlighting the shape of a group of players.
 * Same node model as {@link LinkedRingsEffect} (each node static or player-bound,
 * so the area can be static, tracking, or mixed); needs ≥ 3 nodes to enclose an
 * area. Resolved per frame from `detections`, so it has no single follow anchor.
 */
export interface FormationAreaEffect extends VfxEffectBase {
  kind: 'formationArea'
  nodes: readonly LinkedRingNode[]
  /** Ring, connector, shadow-tint and derived-fill colour. */
  color: string
  /** Per-node ring radius in pitch metres. */
  radiusM: number
  /** Visual treatment for every ring around the formation. */
  ringStyle: TrackedPlayerRingStyle
  /** Show calibrated distances for the N−1 visible consecutive connectors. */
  showDistance?: boolean
}

/**
 * "Terrain line / 地形线" — a straight reference line laid on the pitch (an
 * offside cue, a defensive line, a channel edge). Static: it never follows
 * players. When the clip is calibrated its endpoints are captured in pitch
 * metres (`aField`/`bField`) so the line stays glued to the same grass and gains
 * perspective as the camera pans; otherwise it falls back to the screen points.
 */
export interface TerrainLineEffect extends VfxEffectBase {
  kind: 'terrainLine'
  a: Vec2Norm
  b: Vec2Norm
  /** Pitch-metre endpoints captured at commit when the clip was calibrated. */
  aField?: readonly [number, number]
  bField?: readonly [number, number]
  color: string
  /** Stroke width in design units (`lib/designSpace.ts`). */
  width: number
}

/**
 * Freehand screen-space stroke sampled from one continuous pointer gesture.
 * It is deliberately a static telestration mark: points never bind to player
 * tracks or field calibration, matching the static arrow workflow.
 */
export interface FreeFormEffect extends VfxEffectBase {
  kind: 'freeForm'
  /** Free-form strokes are never player-bound. */
  trackId?: never
  /** Ordered normalized samples captured while the pointer is held down. */
  points: readonly Vec2Norm[]
  color: string
  /** Stroke width in design units (`lib/designSpace.ts`). */
  width: number
}

/** One source-time interval during which a {@link TimerEffect} counts. */
export interface TimerSegment {
  startMs: number
  /** Omitted only for the currently running interval. */
  endMs?: number
}

/**
 * Stopwatch annotation driven by source-video time. Because freeze-frame holds
 * add presentation time without advancing source time, their duration is
 * automatically excluded from the displayed elapsed value.
 */
export interface TimerEffect extends VfxEffectBase {
  kind: 'timer'
  /** Timers record time rather than following a player. */
  trackId?: never
  /** Left-middle text anchor in normalized canvas space. */
  pos: Vec2Norm
  color: string
  fontSize: number
  /** Sorted, non-overlapping source-time counting intervals. */
  segments: readonly TimerSegment[]
}

/**
 * A plate above a player with number, first name and current speed.
 *
 * The player is one of the match's tracking data, not an AI track: a track
 * changes players when two of them cross. Position and speed are looked up on
 * every frame (`lib/playerMatch.ts`) and never stored.
 */
export interface PlayerPlateEffect extends VfxEffectBase {
  kind: 'playerPlate'
  trackId?: never
  teamId: string
  playerId: string
  /** As the roster had them when the plate was made. */
  number: string | null
  name: string | null
  /** Of the number and the ring at the feet. */
  color: string
  showSpeed: boolean
}

/**
 * Static tactical relocation: a transparent snapshot of one detected player is
 * placed at `target`, with an arrow from the player's original feet (`source`).
 * The PNG capture is embedded so later frames never resample the live video.
 */
export interface MovePlayerEffect extends VfxEffectBase {
  kind: 'movePlayer'
  trackId?: never
  /** Original player feet on the creation frame. */
  source: Vec2Norm
  /** Proposed player feet after the drag. */
  target: Vec2Norm
  /** PNG-only data URL containing the pitch-keyed player crop. */
  cutoutDataUrl: string
  /** Crop size relative to the source video dimensions. */
  cutoutSize: Vec2Norm
  /** Feet anchor within the crop, normalized to the crop dimensions. */
  cutoutAnchor: Vec2Norm
  arrowColor: string
  arrowWidth: number
}

/**
 * "球员视野 / Player vision cone" — a static wedge showing a player's field of
 * view: an apex (the player / their eyes) and two far edge points, filled with a
 * soft gradient that fades into distance with red edge lines. Purely static (a
 * captured snapshot of where a player is looking); never follows the track.
 */
export interface VisionConeEffect extends VfxEffectBase {
  kind: 'visionCone'
  /** Cone tip — the player's position. */
  apex: Vec2Norm
  /** Far edge endpoints (the left/right extents of the field of view). */
  left: Vec2Norm
  right: Vec2Norm
  /** Edge-line + fill colour. */
  color: string
}

export type VfxEffect =
  | ArrowEffect
  | FreeFormEffect
  | TimerEffect
  | MovePlayerEffect
  | TextEffect
  | ZoneEffect
  | MagnifierEffect
  | Arrow3dEffect
  | Arc3dEffect
  | ManMarkEffect
  | SpotlightEffect
  | LinkedRingsEffect
  | FormationAreaEffect
  | TerrainLineEffect
  | VisionConeEffect
  | PlayerPlateEffect
