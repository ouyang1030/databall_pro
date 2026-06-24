import { describe, it, expect } from 'vitest'
import { computeVoronoi, type VoronoiInputPlayer } from './voronoi'

describe('computeVoronoi', () => {
  const bounds = { minX: 0, maxX: 10, minY: 0, maxY: 10 }

  it('handles empty player list', () => {
    const cells = computeVoronoi([], bounds)
    expect(cells).toEqual([])
  })

  it('handles single player (takes full bounds)', () => {
    const players: VoronoiInputPlayer[] = [
      { playerId: '1', teamId: 'Home', isHome: true, x: 5, y: 5 },
    ]
    const cells = computeVoronoi(players, bounds)
    expect(cells.length).toBe(1)
    expect(cells[0]!.polygon).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ])
  })

  it('splits the bounds equally for two players', () => {
    const players: VoronoiInputPlayer[] = [
      { playerId: '1', teamId: 'Home', isHome: true, x: 3, y: 5 },
      { playerId: '2', teamId: 'Away', isHome: false, x: 7, y: 5 },
    ]
    const cells = computeVoronoi(players, bounds)
    expect(cells.length).toBe(2)

    // Player 1 should own x in [0, 5]
    const cell1 = cells.find(c => c.playerId === '1')
    expect(cell1).toBeDefined()
    expect(cell1!.polygon).toContainEqual({ x: 0, y: 0 })
    expect(cell1!.polygon).toContainEqual({ x: 5, y: 0 })
    expect(cell1!.polygon).toContainEqual({ x: 5, y: 10 })
    expect(cell1!.polygon).toContainEqual({ x: 0, y: 10 })

    // Player 2 should own x in [5, 10]
    const cell2 = cells.find(c => c.playerId === '2')
    expect(cell2).toBeDefined()
    expect(cell2!.polygon).toContainEqual({ x: 5, y: 0 })
    expect(cell2!.polygon).toContainEqual({ x: 10, y: 0 })
    expect(cell2!.polygon).toContainEqual({ x: 10, y: 10 })
    expect(cell2!.polygon).toContainEqual({ x: 5, y: 10 })
  })
})
