import { afterEach, expect, it, vi } from 'vitest'
import type { TeamSide } from '@/lib/bindings'
import { attackingRight, drawHeatmap } from '../heatmapCanvas'

afterEach(() => vi.restoreAllMocks())

/** Draws a point, and gives the hottest pixel and whether an arrow follows. */
function drawn(side: TeamSide | null) {
  let image: ImageData | undefined
  const closePath = vi.fn()
  const context = new Proxy(
    {
      closePath,
      createImageData: (width: number, height: number) => ({
        data: new Uint8ClampedArray(4 * width * height),
      }),
      putImageData: (of: ImageData) => (image = of),
    } as Record<string, unknown>,
    { get: (of, key: string) => of[key] ?? (() => undefined) }
  ) as unknown as CanvasRenderingContext2D
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context)
  drawHeatmap(context, [{ x: 0, y: 0 }], side, 3)
  const { data } = image!
  let hottest = 0
  for (let i = 0; i < data.length; i += 4)
    if (data[i + 3]! > data[hottest + 3]!) hottest = i
  return {
    color: [...data.slice(hottest, hottest + 3)] as [number, number, number],
    hasArrow: closePath.mock.calls.length > 0,
  }
}

it('turns the away team to attack to the right, as the home team does', () => {
  const points = [{ x: 30, y: -10, timestamp: 0 }]
  expect(attackingRight(points, 'home')).toEqual([{ x: 30, y: -10 }])
  expect(attackingRight(points, 'away')).toEqual([{ x: -30, y: 10 }])
  expect(attackingRight(points, null)).toEqual([{ x: 30, y: -10 }])
})

it('colours by team, and one of no team grey without a direction', () => {
  const [homeRed, , homeBlue] = drawn('home').color
  expect(homeRed).toBeGreaterThan(homeBlue)
  const [awayRed, , awayBlue] = drawn('away').color
  expect(awayBlue).toBeGreaterThan(awayRed)
  const neutral = drawn(null)
  expect(neutral.color[0]).toBe(neutral.color[1])
  expect(neutral.hasArrow).toBe(false)
  expect(drawn('home').hasArrow).toBe(true)
})
