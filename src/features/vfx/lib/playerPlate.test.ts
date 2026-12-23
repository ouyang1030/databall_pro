import { describe, expect, it, vi } from 'vitest'

import type { ProviderAnalysisData } from '@/lib/bindings'
import type { TextBbox } from '../drawers/drawText'
import type { PlayerMatch } from './playerMatch'
import {
  lastName,
  makePlayerPlate,
  PLATE_HEIGHT,
  plateFrom,
  placePlates,
  playerInView,
  type PlateToPlace,
  type PlayerInView,
} from './playerPlate'

const dims = { width: 960, height: 540 }

/** A player of 40 units with the head at `x`, `y` in the 960 × 540 frame. */
function standing(x: number, y: number): PlayerInView {
  return {
    feet: [x / dims.width, (y + 40) / dims.height],
    height: 40 / dims.height,
    opacity: 1,
    speedKmh: 12,
  }
}

function plate(id: string, playerAt: PlateToPlace['playerAt'], width = 200) {
  return { id, width, playerAt }
}

function boxes(...plates: PlateToPlace[]): TextBbox[] {
  return [...placePlates(plates, dims).values()].map(({ box }) => box)
}

const overlap = (a: TextBbox, b: TextBbox) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

const covers = (box: TextBbox | undefined, x: number, head: number) =>
  box !== undefined &&
  box.x < x &&
  x < box.x + box.w &&
  box.y < head + 40 &&
  head < box.y + box.h

describe('placePlates', () => {
  it('puts a plate above the player', () => {
    const [box] = boxes(plate('a', () => standing(480, 300)))

    expect(box?.x).toBeCloseTo(380)
    expect(box?.y).toBeCloseTo(300 - 24 - PLATE_HEIGHT)
    expect(box).toMatchObject({ w: 200, h: PLATE_HEIGHT })
  })

  it('keeps it inside the frame', () => {
    const [left, right] = boxes(
      plate('a', () => standing(20, 300)),
      plate('b', () => standing(950, 400))
    )

    expect(left?.x).toBe(6)
    expect(right?.x).toBe(960 - 6 - 200)
  })

  it.each<{ name: string; a: [number, number]; b: [number, number] }>([
    { name: 'side by side', a: [480, 300], b: [500, 302] },
    { name: 'one behind the other', a: [480, 300], b: [490, 340] },
    { name: 'the later one farther away', a: [480, 340], b: [490, 300] },
    { name: 'far enough apart', a: [480, 300], b: [700, 300] },
  ])('covers neither the other plate nor a player: $name', ({ a, b }) => {
    const [first, second] = boxes(
      plate('a', () => standing(...a)),
      plate('b', () => standing(...b))
    )

    if (!first || !second) throw new Error('two plates')
    expect(overlap(first, second)).toBe(false)
    for (const box of [first, second]) {
      expect(covers(box, ...a)).toBe(false)
      expect(covers(box, ...b)).toBe(false)
    }
  })

  it('goes under the feet where the frame ends too soon', () => {
    const [box] = boxes(plate('a', () => standing(480, 20)))

    expect(box?.y).toBeGreaterThan(60)
    expect(box?.y).toBeLessThan(80)
  })

  it('slides past another plate instead of jumping', () => {
    // One player runs down past another who stands still.
    const headAt = (timeMs: number) => 150 + timeMs * 0.06
    const lines: number[] = []
    let covered = 0
    for (let timeMs = 0; timeMs <= 5_000; timeMs += 40) {
      const [other, box] = boxes(
        plate('a', () => standing(480, 300)),
        plate('b', offsetMs => standing(500, headAt(timeMs + offsetMs)))
      )
      if (!other || !box) throw new Error('two plates')
      lines.push(headAt(timeMs) - box.y)
      if (overlap(other, box)) covered++
    }

    const way = Math.max(...lines) - Math.min(...lines)
    const steps = lines.slice(1).map((line, i) => line - (lines[i] ?? line))
    expect(way).toBeGreaterThan(40)
    expect(Math.max(...steps.map(Math.abs))).toBeLessThan(way / 5)
    expect(covered / lines.length).toBeLessThan(0.1)
  })

  it('leaves out a player who is out of the picture', () => {
    const placed = placePlates(
      [plate('gone', () => null), plate('here', () => standing(480, 300))],
      dims
    )

    expect([...placed.keys()]).toEqual(['here'])
  })
})

describe('playerInView', () => {
  const player = { teamId: 'home-id', playerId: 'p9' }
  const at = (feet: [number, number]): PlayerMatch => ({
    locate: () => ({ feet, height: 0.1 }),
    playerAt: () => null,
    speedKmh: () => 21,
  })

  it('shows a player in the picture with the speed', () => {
    expect(playerInView(at([0.5, 0.5]), player, 0)).toEqual({
      feet: [0.5, 0.5],
      height: 0.1,
      opacity: 1,
      speedKmh: 21,
    })
  })

  it('fades beyond every edge', () => {
    expect(playerInView(at([1.02, 0.5]), player, 0)?.opacity).toBeCloseTo(0.5)
    expect(playerInView(at([-0.02, 0.5]), player, 0)?.opacity).toBeCloseTo(0.5)
    // Off the lower edge once the head is.
    expect(playerInView(at([0.5, 1.1]), player, 0)?.opacity).toBeCloseTo(1)
    expect(playerInView(at([0.5, 1.12]), player, 0)?.opacity).toBeCloseTo(0.5)
    expect(playerInView(at([1.05, 0.5]), player, 0)).toBeNull()
  })

  it('has nothing for a player without a place', () => {
    const match = { ...at([0.5, 0.5]), locate: vi.fn(() => null) }
    expect(playerInView(match, player, 80)).toBeNull()
    expect(match.locate).toHaveBeenCalledWith(player, 80)
  })
})

describe('lastName', () => {
  it.each([
    ['Mia Smit', 'Smit'],
    ['Mia van den Berg', 'van den Berg'],
    ['Mia', 'Mia'],
    // FIFA writes names in capitals.
    ['MIA SMIT', 'SMIT'],
    ['MIA VAN DEN BERG', 'VAN DEN BERG'],
    // Arabic names in TGV rosters, the first ones cut off after 19 letters.
    ['Noor Amal Salem Haddad', 'Haddad'],
    ['Noor Amal Salem A Al Harbi', 'Al Harbi'],
  ])('of "%s" is "%s"', (name, last) => {
    expect(lastName(name)).toBe(last)
  })
})

describe('makePlayerPlate', () => {
  const look = { homeColor: '#111111', awayColor: '#eeeeee', showSpeed: false }
  const roster = (name: string | null, jersey: number | null) =>
    ({
      teams: [],
      players: [
        { teamId: 'h', playerId: 'p1', side: 'home', name: 'Other', jersey: 3 },
        { teamId: 'a', playerId: 'p1', side: 'away', name, jersey },
      ],
    }) as unknown as ProviderAnalysisData
  const player = { teamId: 'a', playerId: 'p1', side: 'away' as const }

  it('takes number and name from the roster and the colour of the team', () => {
    expect(
      makePlayerPlate(player, roster(' Mia van Dijk ', 14), look)
    ).toMatchObject({
      kind: 'playerPlate',
      teamId: 'a',
      playerId: 'p1',
      number: '14',
      name: 'Mia van Dijk',
      color: '#eeeeee',
      showSpeed: false,
    })
  })

  it.each(['Ajax_9', 'PEC Zwolle_9', '', null])(
    'shows no stand-in for a missing name or number: %j',
    name => {
      expect(makePlayerPlate(player, roster(name, null), look)).toMatchObject({
        number: null,
        name: null,
      })
    }
  )

  it('shows neither without a roster', () => {
    expect(makePlayerPlate(player, null, look)).toMatchObject({
      number: null,
      name: null,
    })
  })

  it('comes in once, also when its first frame freezes', () => {
    // Presentation time runs on through a freeze, source time does not.
    expect(makePlayerPlate(player, null, look).enter).toEqual({
      kind: 'auto',
      durationMs: 900,
      delayMs: 0,
    })
  })

  it('is found again at its time and before, not after it ended', () => {
    const present = {
      ...makePlayerPlate(player, null, look),
      startMs: 4_000,
      endMs: 9_000,
    }
    const effects = [
      { ...present, id: 'another', playerId: 'p2' },
      { ...present, id: 'other-team', teamId: 'h' },
      present,
    ]

    expect(plateFrom(effects, player, 1_000)).toBe(present)
    expect(plateFrom(effects, player, 6_000)).toBe(present)
    expect(plateFrom(effects, player, 9_500)).toBeUndefined()
    const open = { ...present, endMs: undefined }
    expect(plateFrom([open], player, 60_000)).toBe(open)
  })

  it('stays neutral for a player of neither team', () => {
    const { color } = makePlayerPlate({ ...player, side: null }, null, look)
    expect([look.homeColor, look.awayColor]).not.toContain(color)
  })
})
