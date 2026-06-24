import type { Point } from './convexHull'

export interface VoronoiCell {
  playerId: string
  teamId: string
  isHome: boolean
  polygon: Point[]
}

export interface VoronoiInputPlayer {
  playerId: string
  teamId: string
  isHome: boolean
  x: number
  y: number
}

// Half-plane helpers, kept at module scope so `clipPolygon` does not allocate a
// fresh closure pair on every call (it runs ~n·(n-1) times per frame).

/** True when `q` lies on `pi`'s side of the bisector defined by midpoint/normal. */
function onPiSide(
  qx: number,
  qy: number,
  mx: number,
  my: number,
  dx: number,
  dy: number
): boolean {
  return (qx - mx) * dx + (qy - my) * dy <= 0
}

/** Intersection of segment p1→p2 with the bisector line (midpoint m, normal d). */
function bisectorIntersection(
  p1: Point,
  p2: Point,
  mx: number,
  my: number,
  dx: number,
  dy: number
): Point {
  const numer = (mx - p1.x) * dx + (my - p1.y) * dy
  const den = (p2.x - p1.x) * dx + (p2.y - p1.y) * dy
  if (Math.abs(den) < 1e-9) {
    return p1
  }
  const t = numer / den
  return {
    x: p1.x + t * (p2.x - p1.x),
    y: p1.y + t * (p2.y - p1.y),
  }
}

/**
 * Clips a polygon using a line defined by two points p1 and p2.
 * We want to keep the portion of the polygon that is on the side of p1.
 */
function clipPolygon(poly: Point[], pi: Point, pj: Point): Point[] {
  const mx = (pi.x + pj.x) / 2
  const my = (pi.y + pj.y) / 2
  const dx = pj.x - pi.x
  const dy = pj.y - pi.y

  const result: Point[] = []
  if (poly.length === 0) return result

  let s = poly[poly.length - 1]
  if (s === undefined) return result
  let sInside = onPiSide(s.x, s.y, mx, my, dx, dy)
  for (const p of poly) {
    const pInside = onPiSide(p.x, p.y, mx, my, dx, dy)
    if (pInside) {
      if (!sInside) {
        result.push(bisectorIntersection(s, p, mx, my, dx, dy))
      }
      result.push(p)
    } else if (sInside) {
      result.push(bisectorIntersection(s, p, mx, my, dx, dy))
    }
    s = p
    sInside = pInside
  }
  return result
}

/**
 * Computes Voronoi cells for a list of players, clipped to the given pitch bounds.
 */
export function computeVoronoi(
  players: VoronoiInputPlayer[],
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
): VoronoiCell[] {
  const cells: VoronoiCell[] = []

  // Ensure there are no exact duplicate coordinate players which could cause division by zero.
  const uniquePlayers: VoronoiInputPlayer[] = []
  const seen = new Set<string>()
  for (const p of players) {
    const key = `${p.x.toFixed(6)},${p.y.toFixed(6)}`
    if (!seen.has(key)) {
      seen.add(key)
      uniquePlayers.push(p)
    }
  }

  for (const pi of uniquePlayers) {
    // Start with the full pitch bounding box
    let poly: Point[] = [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY },
    ]

    // Clip with the bisector of all other players
    for (const pj of uniquePlayers) {
      if (pi.playerId === pj.playerId && pi.teamId === pj.teamId) {
        continue
      }
      poly = clipPolygon(poly, pi, pj)
    }

    cells.push({
      playerId: pi.playerId,
      teamId: pi.teamId,
      isHome: pi.isHome,
      polygon: poly,
    })
  }

  return cells
}
