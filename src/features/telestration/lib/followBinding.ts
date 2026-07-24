import { useVfxStore } from '@/features/vfx/store/vfxStore'
import { chainFollowNodes } from '@/features/vfx/lib/chainFollow'
import { zoneFollowVertices } from '@/features/vfx/lib/zoneFollow'
import { isChainEffect } from '@/features/vfx/lib/effectClassify'
import { hitTestPlayerAt, primaryAnchor } from '@/features/vfx/lib/trackAnchor'
import type {
  Detection,
  FormationAreaEffect,
  LinkedRingsEffect,
  Vec2Norm,
  VfxEffect,
  ZoneEffect,
} from '@/features/vfx/types'

/**
 * Flip a node chain (linked rings / formation area) between following and
 * static and report whether it ended up bound to anyone. The chain has no
 * single anchor, so this is its equivalent of `bindEffectToTrack`: every node
 * standing on a player pins to them, from `atMs` on.
 */
export function applyChainFollow(
  effect: LinkedRingsEffect | FormationAreaEffect,
  detections: readonly Detection[] | undefined,
  follow: boolean,
  atMs: number | undefined
): boolean {
  const nodes = chainFollowNodes(effect, detections, follow)
  useVfxStore.getState().setChainNodeTracks(effect.id, nodes, atMs)
  return nodes.some(n => n.trackId !== undefined)
}

/** Zone equivalent of chain follow: bind/release every polygon vertex instead
 * of translating the whole area from its first point. */
export function applyZoneFollow(
  effect: ZoneEffect,
  detections: readonly Detection[] | undefined,
  follow: boolean,
  atMs: number | undefined,
  trackAnchorAt?: (
    trackId: number
  ) => { feet: Vec2Norm; opacity: number } | null,
  displayedPoints?: readonly Vec2Norm[]
): boolean {
  const next = zoneFollowVertices(
    effect,
    detections,
    follow,
    trackAnchorAt,
    displayedPoints
  )
  useVfxStore
    .getState()
    .setZonePointTracks(effect.id, next.points, next.pointTrackIds, atMs)
  return next.pointTrackIds.some(trackId => trackId !== null)
}

/** How long to wait for tracking frames to reach the panel before giving up on
 *  a multi-anchor bind. Binding runs the instant an AI job reports ready, which can
 *  beat the frames themselves into the detection buffer. */
const CHAIN_BIND_TIMEOUT_MS = 3000

/**
 * Pin a chain's nodes as soon as tracking data for the current frame exists,
 * then report whether anything bound. Without the wait, binding right after an
 * AI job finishes reads an empty buffer, leaves every node static, and looks
 * exactly like "the follow button did nothing".
 */
export function bindChainWhenReady(
  effectId: string,
  detectionsNow: () => readonly Detection[] | undefined,
  atMs: number | undefined,
  onDone: (bound: boolean) => void
): () => void {
  const deadline = Date.now() + CHAIN_BIND_TIMEOUT_MS
  let timer: number | null = null
  let cancelled = false
  const attempt = () => {
    if (cancelled) return
    const effect = useVfxStore.getState().effects.find(e => e.id === effectId)
    if (!effect || !isChainEffect(effect)) {
      onDone(false)
      return
    }
    const detections = detectionsNow()
    if (detections && detections.length > 0) {
      onDone(applyChainFollow(effect, detections, true, atMs))
      return
    }
    if (Date.now() >= deadline) {
      onDone(false)
      return
    }
    timer = window.setTimeout(attempt, 150)
  }
  attempt()
  // Cancel abandons the retry silently (no onDone) — the caller is switching
  // clips or unmounting, so there's nothing to bind and nothing to report.
  return () => {
    cancelled = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
}

/** Wait for detections, then bind every Zone vertex to the player standing
 * under it. This mirrors `bindChainWhenReady` for Formation Area. */
export function bindZoneWhenReady(
  effectId: string,
  detectionsNow: () => readonly Detection[] | undefined,
  atMs: number | undefined,
  onDone: (bound: boolean) => void
): () => void {
  const deadline = Date.now() + CHAIN_BIND_TIMEOUT_MS
  let timer: number | null = null
  let cancelled = false
  const attempt = () => {
    if (cancelled) return
    const effect = useVfxStore.getState().effects.find(e => e.id === effectId)
    if (!effect || effect.kind !== 'zone') {
      onDone(false)
      return
    }
    const detections = detectionsNow()
    if (detections && detections.length > 0) {
      onDone(applyZoneFollow(effect, detections, true, atMs))
      return
    }
    if (Date.now() >= deadline) {
      onDone(false)
      return
    }
    timer = window.setTimeout(attempt, 150)
  }
  attempt()
  // Cancel abandons the retry silently (no onDone) — see bindChainWhenReady.
  return () => {
    cancelled = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
}

/** Max distance (normalized) from an effect's anchor to a player's bbox centre
 *  that still counts as "placed on that player" for auto-bind. Generous enough
 *  that a mark dropped near — not dead-centre on — a player still binds. */
const FOLLOW_BIND_RADIUS = 0.09

/** trackId of the player the analyst placed the mark on, if any: a player whose
 *  bbox contains the anchor, else the nearest tracked player within
 *  `FOLLOW_BIND_RADIUS`. Lets the follow action auto-bind without a second
 *  click even when the mark sits just outside a tight detection box. */
export function followTargetUnder(
  effect: VfxEffect,
  detections: readonly Detection[] | undefined
): number | null {
  const anchor = primaryAnchor(effect)
  if (!anchor || !detections) return null
  const contained = hitTestPlayerAt(detections, anchor)
  if (contained?.trackId != null) return contained.trackId
  let best: number | null = null
  let bestDist = FOLLOW_BIND_RADIUS
  for (const d of detections) {
    if (d.trackId == null) continue
    if (d.cls !== 'player' && d.cls !== 'goalkeeper') continue
    const [x, y, w, h] = d.bbox
    const dist = Math.hypot(anchor[0] - (x + w / 2), anchor[1] - (y + h / 2))
    if (dist < bestDist) {
      bestDist = dist
      best = d.trackId
    }
  }
  return best
}
