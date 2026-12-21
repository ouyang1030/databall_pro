import { describe, expect, it } from 'vitest'
import {
  detectAnnotationOverlaps,
  detectSourceOverlaps,
  overlapParticipants,
  groupOverlapMarkers,
} from './detectAnnotationOverlaps'

const range = (startFrame: number, endFrame: number | null) => ({
  startFrame,
  endFrame,
})

describe('annotation overlaps across all rows', () => {
  it.each([
    { input: [], expected: [] },
    {
      input: [range(100, 200), range(200, 300), range(150, null)],
      expected: [],
    },
    { input: [range(100, 200), range(199, 250)], expected: [range(199, 200)] },
    { input: [range(100, 200), range(100, 200)], expected: [range(100, 200)] },
    { input: [range(100, 300), range(150, 200)], expected: [range(150, 200)] },
    {
      input: [range(0, 100), range(10, 30), range(30, 40), range(70, 90)],
      expected: [range(10, 40), range(70, 90)],
    },
    {
      input: [range(0, 100), range(10, 50), range(30, 70)],
      expected: [range(10, 70)],
    },
    { input: [range(10, 10), range(20, 10), range(0, 100)], expected: [] },
  ])(
    'detects $input without counting boundary contact',
    ({ input, expected }) => {
      expect(detectAnnotationOverlaps(input)).toEqual(expected)
      expect(detectAnnotationOverlaps([...input].reverse())).toEqual(expected)
    }
  )

  it('includes different categories and excludes boundary-only participants', () => {
    const attack = { ...range(100, 200), category: 'Attack' }
    const defence = { ...range(150, 250), category: 'Defence' }
    const annotations = [
      attack,
      defence,
      range(200, 300),
      range(160, null),
      range(170, 170),
    ]
    expect(detectAnnotationOverlaps([attack, defence])).toEqual([
      range(150, 200),
    ])
    expect(
      overlapParticipants(annotations, { startFrame: 150, endFrame: 200 })
    ).toEqual([attack, defence])
  })

  it('matches a frame-by-frame oracle over varied intervals', () => {
    for (let seed = 0; seed < 50; seed++) {
      const input = Array.from({ length: 20 }, (_, i) => {
        const start = (i * 17 + seed * 7) % 50
        return range(start, start + ((i * 11 + seed) % 15))
      })
      const result = detectAnnotationOverlaps(input)
      for (let frame = 0; frame < 65; frame++) {
        const count = input.filter(
          a => a.startFrame <= frame && a.endFrame! > frame
        ).length
        expect(
          result.some(a => a.startFrame <= frame && a.endFrame > frame)
        ).toBe(count >= 2)
      }
    }
  })

  it('handles 20,000 coincident ranges without enumerating pairs', () => {
    expect(
      detectAnnotationOverlaps(
        Array.from({ length: 20_000 }, () => range(0, 100))
      )
    ).toEqual([range(0, 100)])
  })

  it('groups colliding targets but preserves separate frame ranges', () => {
    const ranges = [
      { startFrame: 0, endFrame: 1 },
      { startFrame: 2, endFrame: 3 },
      { startFrame: 100, endFrame: 110 },
    ]
    const groups = groupOverlapMarkers(ranges, null, 5)
    expect(groups).toHaveLength(2)
    expect(groups[0]!.markers).toHaveLength(2)
    expect(groups[0]!.markers[0]!.width).toBe(3)
    expect(groups[0]!.markers[1]!.startFrame).toBe(2)
  })
})

describe('overlaps within one source', () => {
  const clip = (
    coderId: string,
    team: 'home' | 'away' | null,
    label: string,
    startFrame: number,
    endFrame: number
  ) => ({ coderId, team, label, startFrame, endFrame })

  it('compares annotations of one coder only', () => {
    const mine = clip('user', null, 'Attacking', 100, 200)
    const fifa = clip('FIFA', null, 'KICK OFF', 150, 250)
    expect(detectSourceOverlaps([mine, fifa])).toEqual([])
    expect(
      detectSourceOverlaps([mine, clip('user', null, 'Defending', 150, 250)])
    ).toEqual([{ startFrame: 150, endFrame: 200, source: 'user:' }])
  })

  it("compares a coder's annotations of one team only, yours as FIFA's", () => {
    for (const coder of ['FIFA', 'user']) {
      const buildUp = clip(coder, 'home', 'BUILD UP', 100, 200)
      const press = clip(coder, 'away', 'PRESS', 120, 180)
      const progression = clip(coder, 'home', 'PROGRESSION', 190, 250)
      const all = [buildUp, press, progression]
      const ranges = detectSourceOverlaps(all)
      expect(ranges).toEqual([
        { startFrame: 190, endFrame: 200, source: `${coder}:home` },
      ])
      expect(overlapParticipants(all, ranges[0]!)).toEqual([
        buildUp,
        progression,
      ])
    }
  })

  it('keeps annotations without a team apart from those with one', () => {
    const all = [
      clip('user', null, 'Attacking', 100, 200),
      clip('user', 'home', 'Defending', 150, 250),
    ]
    expect(detectSourceOverlaps(all)).toEqual([])
  })

  it("keeps two sources' overlaps apart at the same time", () => {
    const all = [
      clip('user', null, 'Attacking', 100, 200),
      clip('user', null, 'Defending', 150, 250),
      clip('FIFA', 'home', 'BUILD UP', 120, 210),
      clip('FIFA', 'home', 'PRESS', 160, 300),
    ]
    const ranges = detectSourceOverlaps(all)
    expect(ranges).toEqual([
      { startFrame: 150, endFrame: 200, source: 'user:' },
      { startFrame: 160, endFrame: 210, source: 'FIFA:home' },
    ])
    expect(overlapParticipants(all, ranges[0]!).map(a => a.label)).toEqual([
      'Attacking',
      'Defending',
    ])
    expect(overlapParticipants(all, ranges[1]!).map(a => a.label)).toEqual([
      'BUILD UP',
      'PRESS',
    ])
  })
})
