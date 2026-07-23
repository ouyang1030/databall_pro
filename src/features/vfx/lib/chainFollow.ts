import { resolveRingCenters } from '../drawers/drawLinkedRings'
import { detectionFeet } from './fieldPosition'
import { hitTestPlayerAt } from './trackAnchor'
import type {
  Detection,
  FormationAreaEffect,
  LinkedRingNode,
  LinkedRingsEffect,
} from '../types'

/**
 * The node list a chain effect (linked rings / formation area) should get when
 * its follow toggle flips.
 *
 * Turning follow ON pins every node that currently sits on a detected player —
 * a chain has no single anchor, so the whole chain binds at once.
 * Turning it OFF releases all nodes at the position they're drawn at (the live
 * feet of a bound node, not its stale stored anchor), so the chain freezes
 * where the analyst sees it instead of snapping back to where it was created.
 */
export function chainFollowNodes(
  effect: LinkedRingsEffect | FormationAreaEffect,
  detections: readonly Detection[] | undefined,
  follow: boolean
): LinkedRingNode[] {
  const centers = resolveRingCenters(effect.nodes, detections ?? [])
  return effect.nodes.map((node, i) => {
    const center = centers[i] ?? node.center
    if (!follow || !detections) return { center }
    const player = hitTestPlayerAt(detections, center)
    return player?.trackId !== undefined
      ? { center: detectionFeet(player), trackId: player.trackId }
      : { center }
  })
}
