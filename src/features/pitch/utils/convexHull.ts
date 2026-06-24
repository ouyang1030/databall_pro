export interface Point {
  x: number
  y: number
}

/**
 * Computes the convex hull of a set of 2D points using Andrew's Monotone Chain algorithm.
 * Complexity: O(N log N) where N is the number of points.
 * Returns the hull points in counter-clockwise order.
 */
export function computeConvexHull(points: Point[]): Point[] {
  if (points.length <= 1) {
    return [...points]
  }

  // Remove exact duplicates to prevent issues with cross product calculation
  const uniquePoints: Point[] = []
  const seen = new Set<string>()
  for (const p of points) {
    const key = `${p.x.toFixed(6)},${p.y.toFixed(6)}`
    if (!seen.has(key)) {
      seen.add(key)
      uniquePoints.push(p)
    }
  }

  if (uniquePoints.length <= 1) {
    return [...uniquePoints]
  }

  // Sort points lexicographically by x, then by y
  const sorted = [...uniquePoints].sort((a, b) => {
    if (a.x !== b.x) {
      return a.x - b.x
    }
    return a.y - b.y
  })

  // 2D cross product of OA and OB vectors, i.e. z-component of their 3D cross product.
  // Returns a positive value if OA to OB makes a counter-clockwise turn,
  // negative for clockwise turn, and zero if collinear.
  const cross = (o: Point, a: Point, b: Point) => {
    return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  }

  // Build lower hull
  const lower: Point[] = []
  for (const pt of sorted) {
    while (lower.length >= 2) {
      const p1 = lower[lower.length - 2]
      const p2 = lower[lower.length - 1]
      if (p1 && p2 && cross(p1, p2, pt) <= 0) {
        lower.pop()
      } else {
        break
      }
    }
    lower.push(pt)
  }

  // Build upper hull (iterate sorted backward — no array copy)
  const upper: Point[] = []
  for (let i = sorted.length - 1; i >= 0; i--) {
    const pt = sorted[i]
    if (!pt) continue
    while (upper.length >= 2) {
      const p1 = upper[upper.length - 2]
      const p2 = upper[upper.length - 1]
      if (p1 && p2 && cross(p1, p2, pt) <= 0) {
        upper.pop()
      } else {
        break
      }
    }
    upper.push(pt)
  }

  // Remove the last point of each half because it's repeated at the beginning of the other half
  lower.pop()
  upper.pop()

  return lower.concat(upper)
}

/**
 * Computes the area of a polygon using the Shoelace formula (Gauss's area formula).
 * Returns the area in square units (square meters if points are in meters).
 */
export function computePolygonArea(vertices: Point[]): number {
  if (vertices.length < 3) {
    return 0
  }
  let area = 0
  const n = vertices.length
  for (let i = 0; i < n; i++) {
    const p1 = vertices[i]
    const p2 = vertices[(i + 1) % n]
    if (p1 && p2) {
      area += p1.x * p2.y - p2.x * p1.y
    }
  }
  return Math.abs(area) / 2
}
