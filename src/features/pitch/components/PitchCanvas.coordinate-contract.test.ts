import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('PitchCanvas coordinate contract', () => {
  const canvasSource = readFileSync(
    resolve(process.cwd(), 'src/features/pitch/components/PitchCanvas.tsx'),
    'utf8'
  )

  it('does not use the legal pitch centre as a missing-player sentinel', () => {
    expect(canvasSource).not.toMatch(
      /Math\.abs\((?:player|p)\.x\)\s*<\s*0\.0001/
    )
    expect(canvasSource).not.toContain(
      'invalid default/placeholder coordinates (0, 0)'
    )
  })

  it('feeds every returned player row into rendering and tactical overlays', () => {
    expect(canvasSource).toContain('frame.players.forEach(player => {')
    expect(canvasSource).toContain('processedIds.add(id)')
    expect(canvasSource).toContain('voronoiPlayers.push({')
    expect(canvasSource).toContain(
      'livePos.set(`${player.teamId}-${player.playerId}`, pt)'
    )
  })

  it('renders trustworthy jersey labels inside cached player groups', () => {
    expect(canvasSource).toContain('resolvePitchJerseyLabel(')
    expect(canvasSource).toContain("name: 'jersey-label'")
    expect(canvasSource).toContain("verticalAlign: 'middle'")
    expect(canvasSource).toContain('listening: false')
    expect(canvasSource).toContain(
      'const playerRadius = Math.min(10, Math.max(7, 0.75 * ppm))'
    )
    expect(canvasSource).toContain('node.opacity(isGhost ? 0.3 : 1)')
  })
})
