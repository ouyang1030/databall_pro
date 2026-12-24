import { useVfxStore } from '@/shared/stores/vfxStore'
import type { GeometryContext } from '@/features/vfx/drawers/types'
import { chainFollowNodes } from '@/features/vfx/lib/chainFollow'
import { onThePitch } from '@/features/vfx/lib/groundLock'
import { zoneFollowVertices } from '@/features/vfx/lib/zoneFollow'
import { isChainEffect } from '@/features/vfx/lib/effectClassify'
import { hitTestPlayerAt, primaryAnchor } from '@/features/vfx/lib/trackAnchor'
import type { Detection, VfxEffect } from '@/features/vfx/types'

/** What a follow is switched on or off by. */
export interface FollowFrame {
  /** Where drawings and players are on the frame on screen. */
  geometry: GeometryContext
  /** Source time of that frame. */
  atMs: number | undefined
}

/**
 * Flip a chain (linked rings / formation area) or a Zone between following and
 * static and report whether it ended up bound to anyone. These have no single
 * anchor, so this is their equivalent of `bindEffectToTrack`: every point with a
 * player under it pins to them, from this frame on.
 */
export function applyPointFollow(
  effect: VfxEffect,
  follow: boolean,
  { geometry, atMs }: FollowFrame
): boolean {
  const { detections, trackAnchorAt } = geometry
  const here = onThePitch(effect, geometry)
  const store = useVfxStore.getState()
  if (here?.kind === 'zone') {
    const { points, pointTrackIds } = zoneFollowVertices(
      here,
      detections,
      follow,
      trackAnchorAt
    )
    store.setZonePointTracks(effect.id, points, pointTrackIds, atMs)
    return pointTrackIds.some(trackId => trackId !== null)
  }
  if (here && isChainEffect(here)) {
    const nodes = chainFollowNodes(here, detections, follow, trackAnchorAt)
    store.setChainNodeTracks(effect.id, nodes, atMs)
    return nodes.some(node => node.trackId !== undefined)
  }
  return false
}

/** How long to wait for tracking frames to reach the panel before giving up on
 *  a multi-anchor bind. Binding runs the instant an AI job reports ready, which can
 *  beat the frames themselves into the detection buffer. */
const BIND_TIMEOUT_MS = 3000

/**
 * Pin the points of a chain or a Zone as soon as tracking data for the frame on
 * screen exists, then report whether anything bound. Without the wait, binding
 * right after an AI job finishes reads an empty buffer, leaves every point
 * static, and looks exactly like "the follow button did nothing".
 *
 * The returned function gives up without a report: the caller is switching clips
 * or unmounting, so there is nothing to bind and nobody to tell.
 */
export function bindPointsWhenReady(
  effectId: string,
  frameNow: () => FollowFrame,
  onDone: (bound: boolean) => void
): () => void {
  const deadline = Date.now() + BIND_TIMEOUT_MS
  let timer: number | undefined
  const attempt = () => {
    const effect = useVfxStore.getState().effects.find(e => e.id === effectId)
    const frame = frameNow()
    if (effect && frame.geometry.detections.length > 0) {
      onDone(applyPointFollow(effect, true, frame))
    } else if (!effect || Date.now() >= deadline) {
      onDone(false)
    } else {
      timer = window.setTimeout(attempt, 150)
    }
  }
  attempt()
  return () => window.clearTimeout(timer)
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
  detections: readonly Detection[]
): number | null {
  const anchor = primaryAnchor(effect)
  if (!anchor) return null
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
