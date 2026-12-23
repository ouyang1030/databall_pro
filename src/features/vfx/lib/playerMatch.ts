import type { FieldCalibration, TeamSide, TrackingFrame } from '@/lib/bindings'
import type { Vec2Norm } from '../types'
import {
  fieldMToCanvas,
  localGroundScale,
  normToFieldM,
  type Homography,
  type ProjSource,
} from './projection'

/**
 * Who is who in a clip.
 *
 * An AI track knows where a player is in the picture, not which player it is,
 * and it changes players when two of them cross: in five clips of one match, 1
 * to 13 of about 25 tracks did. The match's tracking data knows every player at
 * every moment, and through the clip's calibration that is a place in the
 * picture. So players are followed by the data; the boxes find out how the two
 * line up and correct what the calibration gets wrong.
 */

/** A player of the match's tracking data. */
export interface MatchPlayer {
  teamId: string
  playerId: string
}

export interface SidedPlayer extends MatchPlayer {
  /** Null when the data does not say. */
  side: TeamSide | null
}

export interface PlayerBox {
  feet: Vec2Norm
  /** As a share of the frame height. */
  height: number
  trackId: number | null
}

/** The players' boxes at one clip time. */
export interface PlayerBoxes {
  timeMs: number
  boxes: readonly PlayerBox[]
}

export interface PlayerMatchInput {
  samples: readonly PlayerBoxes[]
  calibrationAt: (timeMs: number) => FieldCalibration | null
  source: ProjSource
  /** Match data around the clip, by time, on the standard pitch. */
  frames: readonly TrackingFrame[]
  /** Data seconds at the clip's first frame, as far as the sync knows. */
  startSec: number
  /** Data seconds per clip second. */
  rate: number
}

export type PlayerSpot = Pick<PlayerBox, 'feet' | 'height'>

export interface PlayerMatch {
  /** Where the player is in the picture; outside 0..1 when out of it, null
   *  when unknown. */
  locate: (player: MatchPlayer, timeMs: number) => PlayerSpot | null
  /** The player whose feet are at `feet`. */
  playerAt: (feet: Vec2Norm, timeMs: number) => SidedPlayer | null
  speedKmh: (player: MatchPlayer, timeMs: number) => number | null
}

const HALF_LENGTH_M = 52.5
const HALF_WIDTH_M = 34

/** Longest hole in the data that is interpolated. */
const MAX_DATA_GAP_SEC = 0.5

/** How far the clip may be from where the project's sync puts it. */
const MAX_SHIFT_SEC = 2
const SHIFT_STEP_SEC = 0.04
/** Moments the alignment is judged on. */
const ALIGN_SAMPLES = 25
/** Metres from a box to the nearest player. The right alignment had 0.2 to
 *  0.5, the best wrong one 2.7. */
const MAX_ALIGN_ERROR_M = 1.2
/** The runner-up must be this many times worse. */
const MIN_ALIGN_LEAD = 1.7

/** Farthest a box may be from the player it is taken for. */
const REACH_M = 1.5
/** A box that puts its player this much farther off than the boxes before and
 *  after it belongs to someone close by. */
const MAX_JUMP_M = 0.5
const JUMP_WINDOW_MS = 500

/** Boxes this close in time are joined by a straight line, as for every other
 *  effect that follows a player. Longer holes are bridged by the data. */
const MAX_JOINED_MS = 250

/** The calibration's error at a place is read off the players around it: one
 *  this far away counts 0.6 times as much as one standing there. */
const NEIGHBOUR_M = 12
/** Fewer players than this say nothing about the calibration. */
const MIN_NEIGHBOURS = 4

/** Speed is taken over half a second, like the maximum speed in the analysis:
 *  suppliers correct positions by decimetres from one frame to the next. */
const SPEED_WINDOW_SEC = 0.5

function playerKey({ teamId, playerId }: MatchPlayer): string {
  return `${teamId}\n${playerId}`
}

/** The match data as one table: `xy` holds x, y per player per frame, in
 *  metres from the pitch centre, NaN where a player is missing. */
interface Positions {
  players: SidedPlayer[]
  index: Map<string, number>
  times: Float64Array
  xy: Float32Array
}

function tabulate(frames: readonly TrackingFrame[]): Positions {
  const players: SidedPlayer[] = []
  const index = new Map<string, number>()
  for (const frame of frames) {
    for (const player of frame.players) {
      const key = playerKey(player)
      if (index.has(key)) continue
      index.set(key, players.length)
      const { teamId, playerId, side } = player
      players.push({ teamId, playerId, side })
    }
  }
  const times = Float64Array.from(frames, frame => frame.timestamp)
  const xy = new Float32Array(frames.length * players.length * 2).fill(NaN)
  frames.forEach((frame, row) => {
    for (const player of frame.players) {
      const column = index.get(playerKey(player))
      if (column === undefined) continue
      const at = (row * players.length + column) * 2
      xy[at] = player.x
      xy[at + 1] = player.y
    }
  })
  return { players, index, times, xy }
}

/** The last index whose time is at or before `time`, or -1. */
function lastAtOrBefore(times: Float64Array, time: number): number {
  let lo = 0
  let hi = times.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if ((times[mid] ?? Infinity) <= time) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found
}

type Point = readonly [x: number, y: number]

/** Where a player is at `sec`, in metres from the pitch centre. */
function positionAt(
  { players, times, xy }: Positions,
  column: number,
  sec: number
): Point | null {
  const row = lastAtOrBefore(times, sec)
  const from = times[row]
  const to = times[row + 1]
  if (from === undefined) return null
  const at = (row * players.length + column) * 2
  const x = xy[at] ?? NaN
  const y = xy[at + 1] ?? NaN
  if (from === sec) return Number.isNaN(x) ? null : [x, y]
  if (to === undefined || to - from > MAX_DATA_GAP_SEC) return null
  const next = at + players.length * 2
  const share = (sec - from) / (to - from)
  const px = x + ((xy[next] ?? NaN) - x) * share
  const py = y + ((xy[next + 1] ?? NaN) - y) * share
  return Number.isNaN(px) || Number.isNaN(py) ? null : [px, py]
}

/** How the data lies on the calibrated pitch. The camera may stand on either
 *  side, so both axes can be mirrored. */
interface Alignment {
  mirrorX: 1 | -1
  mirrorY: 1 | -1
  /** Data seconds at clip time 0. */
  startSec: number
}

const ORIENTATIONS = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const

function toPitch(point: Point, alignment: Alignment): Point {
  return [
    HALF_LENGTH_M + alignment.mirrorX * point[0],
    HALF_WIDTH_M + alignment.mirrorY * point[1],
  ]
}

/** A box on the calibrated pitch. */
interface PlacedBox extends PlayerBox {
  at: Point
  /** Height measured in metres of the ground around the feet. */
  heightM: number
}

interface FieldSample {
  timeMs: number
  boxes: PlacedBox[]
}

function median(values: number[]): number {
  if (values.length === 0) return NaN
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[sorted.length >> 1] ?? NaN
}

function nearestDistance(at: Point, others: readonly (Point | null)[]): number {
  let best = Infinity
  for (const other of others) {
    if (!other) continue
    const distance = (at[0] - other[0]) ** 2 + (at[1] - other[1]) ** 2
    if (distance < best) best = distance
  }
  return Math.sqrt(best)
}

interface AlignmentCost extends Alignment {
  /** Metres from a box to the nearest player, over the clip. */
  error: number
}

/** The start and orientation that put the players under the boxes, or null
 *  when none clearly does. */
function align(
  samples: readonly FieldSample[],
  positions: Positions,
  startSec: number,
  rate: number
): Alignment | null {
  const stride = Math.max(1, Math.floor(samples.length / ALIGN_SAMPLES))
  const judged = samples.filter((_, index) => index % stride === 0)
  if (judged.length === 0) return null
  const steps = Math.round(MAX_SHIFT_SEC / SHIFT_STEP_SEC)
  const [best, second] = ORIENTATIONS.map(([mirrorX, mirrorY]) => {
    let cheapest: AlignmentCost = {
      mirrorX,
      mirrorY,
      startSec,
      error: Infinity,
    }
    for (let step = -steps; step <= steps; step++) {
      const candidate = {
        mirrorX,
        mirrorY,
        startSec: startSec + step * SHIFT_STEP_SEC,
      }
      let sum = 0
      for (const { timeMs, boxes } of judged) {
        const sec = candidate.startSec + (timeMs / 1000) * rate
        const players = playersAt(positions, candidate, sec)
        sum += median(boxes.map(box => nearestDistance(box.at, players)))
      }
      const error = sum / judged.length
      if (error < cheapest.error) cheapest = { ...candidate, error }
    }
    return cheapest
  }).sort((a, b) => a.error - b.error)
  if (!best || !second || !(best.error <= MAX_ALIGN_ERROR_M)) return null
  return second.error >= best.error * MIN_ALIGN_LEAD ? best : null
}

function playersAt(
  positions: Positions,
  alignment: Alignment,
  sec: number
): (Point | null)[] {
  return positions.players.map((_, column) => {
    const point = positionAt(positions, column, sec)
    return point && toPitch(point, alignment)
  })
}

/** Boxes and players that are each other's nearest, within `reach`. */
function mutualPairs(
  boxes: readonly Point[],
  players: readonly (Point | null)[],
  offset: Point,
  reach: number
): { box: number; player: number }[] {
  const nearestPlayer = boxes.map(() => -1)
  const toPlayer = boxes.map(() => reach)
  const nearestBox = players.map(() => -1)
  const toBox = players.map(() => reach)
  boxes.forEach((box, b) => {
    players.forEach((player, p) => {
      if (!player) return
      const away = Math.hypot(
        box[0] - player[0] - offset[0],
        box[1] - player[1] - offset[1]
      )
      if (away < (toPlayer[b] ?? 0)) {
        toPlayer[b] = away
        nearestPlayer[b] = p
      }
      if (away < (toBox[p] ?? 0)) {
        toBox[p] = away
        nearestBox[p] = b
      }
    })
  })
  return nearestPlayer.flatMap((player, box) =>
    player >= 0 && nearestBox[player] === box ? [{ box, player }] : []
  )
}

/** A sample with the players of the data at that time. */
interface Moment extends FieldSample {
  players: (Point | null)[]
  /** From the players to their boxes, over all of them. */
  shared: Point
}

/** A player's box at one moment. */
interface Sighting {
  moment: Moment
  box: PlacedBox
  /** From the player in the data to the box, in metres. */
  offset: Point
}

function sighting(
  moment: Moment,
  box: PlacedBox | undefined,
  column: number
): Sighting | null {
  const player = moment.players[column]
  return box && player ? { moment, box, offset: minus(box.at, player) } : null
}

/** Every player's boxes, by time. */
function sightings(moments: readonly Moment[], columns: number): Sighting[][] {
  const found: Sighting[][] = Array.from({ length: columns }, () => [])
  for (const moment of moments) {
    const at = moment.boxes.map(box => box.at)
    const pairsWithin = (reach: number) =>
      mutualPairs(at, moment.players, moment.shared, reach).flatMap(pair => {
        const seen = sighting(moment, moment.boxes[pair.box], pair.player)
        return seen ? [{ column: pair.player, seen }] : []
      })
    // The calibration errs much the same way for everyone at a moment.
    for (const reach of [2 * REACH_M, REACH_M]) {
      const offsets = pairsWithin(reach).map(pair => pair.seen.offset)
      if (offsets.length < MIN_NEIGHBOURS) break
      moment.shared = [
        median(offsets.map(offset => offset[0])),
        median(offsets.map(offset => offset[1])),
      ]
    }
    for (const { column, seen } of pairsWithin(REACH_M)) {
      found[column]?.push(seen)
    }
  }
  return alongTracks(moments, found.map(withoutJumps))
}

/** Without the moments a neighbour's box was nearer than the player's own. */
function withoutJumps(all: Sighting[]): Sighting[] {
  const own = all.map(({ offset, moment }) => minus(offset, moment.shared))
  const times = all.map(({ moment }) => moment.timeMs)
  let from = 0
  let to = 0
  return all.filter((_, index) => {
    const time = times[index] ?? 0
    while ((times[from] ?? Infinity) < time - JUMP_WINDOW_MS) from++
    while ((times[to] ?? Infinity) <= time + JUMP_WINDOW_MS) to++
    const around = own.slice(from, to)
    const usual: Point = [
      median(around.map(offset => offset[0])),
      median(around.map(offset => offset[1])),
    ]
    return distance(own[index] ?? usual, usual) <= MAX_JUMP_M
  })
}

/**
 * With the boxes the calibration lost: it can be metres off for a moment while
 * the box itself moves on evenly. A track that is the player's before and after
 * was so in between, unless someone else was found on it.
 */
function alongTracks(
  moments: readonly Moment[],
  found: Sighting[][]
): Sighting[][] {
  const taken = new Set(found.flat().map(seen => seen.box))
  const order = new Map(moments.map((moment, index) => [moment, index]))
  return found.map((all, column) =>
    all.flatMap((seen, index) => {
      const next = all[index + 1]
      const { trackId } = seen.box
      if (trackId === null || next?.box.trackId !== trackId) return [seen]
      const between = moments
        .slice((order.get(seen.moment) ?? 0) + 1, order.get(next.moment))
        .map(moment => {
          const box = moment.boxes.find(b => b.trackId === trackId)
          return box && !taken.has(box) ? sighting(moment, box, column) : null
        })
      return [seen, ...between.filter(filled => filled !== null)]
    })
  )
}

/** Reads off the players seen around a place what the calibration gets wrong
 *  there. `except` is the player it is asked for. */
type CalibrationError = (at: Point, timeMs: number, except: number) => Point

function calibrationErrors(
  moments: readonly Moment[],
  found: readonly Sighting[][]
): CalibrationError {
  const seenAt = new Map<Moment, { column: number; offset: Point }[]>()
  found.forEach((all, column) => {
    for (const { moment, offset } of all) {
      const seen = seenAt.get(moment)
      if (seen) seen.push({ column, offset })
      else seenAt.set(moment, [{ column, offset }])
    }
  })
  const telling = moments.filter(
    moment => (seenAt.get(moment)?.length ?? 0) > MIN_NEIGHBOURS
  )
  const errorAt = (moment: Moment, at: Point, except: number): Point => {
    let weight = 0
    let x = 0
    let y = 0
    for (const { column, offset } of seenAt.get(moment) ?? []) {
      const player = moment.players[column]
      if (column === except || !player) continue
      const share = Math.exp(-0.5 * (distance(at, player) / NEIGHBOUR_M) ** 2)
      weight += share
      x += share * offset[0]
      y += share * offset[1]
    }
    return weight > 0 ? [x / weight, y / weight] : moment.shared
  }
  return (at, timeMs, except) => {
    const around = surrounding(telling, moment => moment.timeMs, timeMs)
    if (!around) return [0, 0]
    return mix(
      errorAt(around.before, at, except),
      errorAt(around.after, at, except),
      around.share
    )
  }
}

/** The items before and after `time`, the same one twice at the ends. */
function surrounding<T>(
  items: readonly T[],
  timeOf: (item: T) => number,
  time: number
): { before: T; after: T; share: number } | null {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const item = items[mid]
    if (item !== undefined && timeOf(item) <= time) lo = mid + 1
    else hi = mid
  }
  const before = items[lo - 1] ?? items[lo]
  const after = items[lo] ?? before
  if (before === undefined || after === undefined) return null
  const span = timeOf(after) - timeOf(before)
  return { before, after, share: span > 0 ? (time - timeOf(before)) / span : 0 }
}

function minus(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1]]
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

function mix(a: Point, b: Point, share: number): Point {
  return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]
}

/**
 * Tie the match data to a clip: find the moment and the direction in which the
 * players stand where the boxes are, then every player's box over the clip.
 * Null when they do not clearly fit together: the clip is from elsewhere, the
 * project is not synchronized, or the calibration is wrong.
 */
export function matchPlayers(input: PlayerMatchInput): PlayerMatch | null {
  const { source, rate, calibrationAt } = input
  const samples = fieldSamples(input)
  const positions = tabulate(input.frames)
  const alignment = align(samples, positions, input.startSec, rate)
  if (!alignment) return null
  const dataSec = (timeMs: number) =>
    alignment.startSec + (timeMs / 1000) * rate
  const moments = samples.map(
    (sample): Moment => ({
      ...sample,
      players: playersAt(positions, alignment, dataSec(sample.timeMs)),
      shared: [0, 0],
    })
  )
  const found = sightings(moments, positions.players.length)
  const calibrationError = calibrationErrors(moments, found)
  const tracks = found.map((all, column) =>
    all.map(({ moment, box, offset }) => {
      const player = moment.players[column] ?? box.at
      const error = calibrationError(player, moment.timeMs, column)
      return { timeMs: moment.timeMs, box, own: minus(offset, error) }
    })
  )

  const place = (column: number, timeMs: number): PlayerSpot | null => {
    const around = surrounding(tracks[column] ?? [], s => s.timeMs, timeMs)
    if (!around) return null
    const { before, after, share } = around
    const height = (key: 'height' | 'heightM') =>
      before.box[key] + (after.box[key] - before.box[key]) * share
    const inside = before.timeMs <= timeMs && timeMs <= after.timeMs
    if (inside && after.timeMs - before.timeMs <= MAX_JOINED_MS) {
      const feet = mix(before.box.feet, after.box.feet, share)
      return { feet: [feet[0], feet[1]], height: height('height') }
    }
    const point = positionAt(positions, column, dataSec(timeMs))
    const calibration = calibrationAt(timeMs)
    if (!point || !calibration) return null
    const at = toPitch(point, alignment)
    const error = calibrationError(at, timeMs, column)
    const own = mix(before.own, after.own, share)
    const ground: [number, number] = [
      at[0] + error[0] + own[0],
      at[1] + error[1] + own[1],
    ]
    const inverse = calibration.inverseHomography as Homography
    const feet = fieldMToCanvas(ground, inverse, source, UNIT)
    if (!feet) return null
    const scale = localGroundScale(ground, inverse, source, source)
    return { feet, height: (height('heightM') * scale) / source.height }
  }

  return {
    locate: (player, timeMs) => {
      const column = positions.index.get(playerKey(player))
      return column === undefined ? null : place(column, timeMs)
    },
    playerAt: (feet, timeMs) => {
      let nearest: SidedPlayer | null = null
      let closest = Infinity
      positions.players.forEach((player, column) => {
        const spot = place(column, timeMs)
        if (!spot) return
        const away = Math.hypot(
          (spot.feet[0] - feet[0]) * source.width,
          (spot.feet[1] - feet[1]) * source.height
        )
        // Half a player's height is about a metre.
        if (away < closest && away < spot.height * source.height * 0.5) {
          closest = away
          nearest = player
        }
      })
      return nearest
    },
    speedKmh: (player, timeMs) => {
      const column = positions.index.get(playerKey(player))
      if (column === undefined) return null
      const sec = dataSec(timeMs)
      const from = positionAt(positions, column, sec - SPEED_WINDOW_SEC / 2)
      const to = positionAt(positions, column, sec + SPEED_WINDOW_SEC / 2)
      return from && to ? (distance(from, to) / SPEED_WINDOW_SEC) * 3.6 : null
    },
  }
}

const UNIT = { width: 1, height: 1 }

function fieldSamples({
  samples,
  calibrationAt,
  source,
}: PlayerMatchInput): FieldSample[] {
  return samples.flatMap(({ timeMs, boxes }) => {
    const calibration = calibrationAt(timeMs)
    if (!calibration) return []
    const homography = calibration.homography as Homography
    const inverse = calibration.inverseHomography as Homography
    const placed = boxes.flatMap(box => {
      const at = normToFieldM(box.feet, homography, source)
      const scale = at ? localGroundScale(at, inverse, source, source) : 0
      if (!at || !(scale > 0)) return []
      return [{ ...box, at, heightM: (box.height * source.height) / scale }]
    })
    return placed.length > 0 ? [{ timeMs, boxes: placed }] : []
  })
}
