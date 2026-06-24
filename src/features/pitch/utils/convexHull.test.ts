import { describe, it, expect } from 'vitest'
import { computeConvexHull, computePolygonArea, type Point } from './convexHull'

describe('computeConvexHull', () => {
  it('handles empty input and single point cases', () => {
    expect(computeConvexHull([])).toEqual([])

    const singlePoint: Point[] = [{ x: 1, y: 2 }]
    expect(computeConvexHull(singlePoint)).toEqual(singlePoint)
  })

  it('handles duplicate points', () => {
    const points: Point[] = [
      { x: 1, y: 1 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
      { x: 2, y: 2 },
    ]
    const hull = computeConvexHull(points)
    expect(hull.length).toBe(2)
  })

  it('computes simple convex hull for a square plus inner point', () => {
    const points: Point[] = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
      { x: 1, y: 1 }, // Inner point
    ]
    const hull = computeConvexHull(points)

    // Hull should consist only of the 4 outer corners
    expect(hull.length).toBe(4)
    expect(hull).toContainEqual({ x: 0, y: 0 })
    expect(hull).toContainEqual({ x: 2, y: 0 })
    expect(hull).toContainEqual({ x: 2, y: 2 })
    expect(hull).toContainEqual({ x: 0, y: 2 })
    expect(hull).not.toContainEqual({ x: 1, y: 1 })
  })

  it('excludes collinear boundary points', () => {
    const points: Point[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 }, // Collinear on bottom edge
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
    ]
    const hull = computeConvexHull(points)

    // Hull should only contain the 4 main corners
    expect(hull.length).toBe(4)
    expect(hull).toContainEqual({ x: 0, y: 0 })
    expect(hull).toContainEqual({ x: 2, y: 0 })
    expect(hull).toContainEqual({ x: 2, y: 2 })
    expect(hull).toContainEqual({ x: 0, y: 2 })
    expect(hull).not.toContainEqual({ x: 1, y: 0 })
  })

  it('returns vertices in counter-clockwise order starting from leftmost-bottommost', () => {
    const points: Point[] = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
    ]
    const hull = computeConvexHull(points)

    // Lexicographical leftmost-bottommost is (0,0)
    // Counter-clockwise: (0,0) -> (2,0) -> (2,2) -> (0,2)
    expect(hull).toEqual([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
    ])
  })
})

describe('computePolygonArea', () => {
  it('returns 0 for fewer than 3 vertices', () => {
    expect(computePolygonArea([])).toBe(0)
    expect(computePolygonArea([{ x: 0, y: 0 }])).toBe(0)
    expect(
      computePolygonArea([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ])
    ).toBe(0)
  })

  it('calculates the area of a square', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
    ]
    expect(computePolygonArea(square)).toBe(4)
  })

  it('calculates the area of a triangle', () => {
    const triangle = [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 0, y: 3 },
    ]
    expect(computePolygonArea(triangle)).toBe(6)
  })
})
