import type { ProviderAnalysisData, TeamSide } from '@/lib/bindings'
import { eventSide } from './eventScope'

export type Point = [number, number]
/** Two opposite corners, in any order. */
export type Box = [number, number, number, number]

const HALF_LENGTH = 52.5
const HALF_WIDTH = 34
const THIRD = 17.5
/** The goal area's and the penalty area's half widths bound the channels. */
const CENTRE = 9.16
const WING = 20.16
const PENALTY = 36
/**
 * Balls played out and throw-ins lie on the line in one feed and just beyond
 * it in another. Dropping them would lose failed passes above all.
 */
const LINE_MARGIN = 1

/** The areas of the 105 × 68 pitch for a team attacking right. */
export const ZONES = {
  ownThird: {
    box: [-HALF_LENGTH, -HALF_WIDTH, -THIRD, HALF_WIDTH],
    has: ([x]: Point) => x < -THIRD,
  },
  middleThird: {
    box: [-THIRD, -HALF_WIDTH, THIRD, HALF_WIDTH],
    has: ([x]: Point) => x >= -THIRD && x < THIRD,
  },
  finalThird: {
    box: [THIRD, -HALF_WIDTH, HALF_LENGTH, HALF_WIDTH],
    has: ([x]: Point) => x >= THIRD,
  },
  leftWing: {
    box: [-HALF_LENGTH, WING, HALF_LENGTH, HALF_WIDTH],
    has: ([, y]: Point) => y > WING,
  },
  leftHalfSpace: {
    box: [-HALF_LENGTH, CENTRE, HALF_LENGTH, WING],
    has: ([, y]: Point) => y > CENTRE && y <= WING,
  },
  centre: {
    box: [-HALF_LENGTH, -CENTRE, HALF_LENGTH, CENTRE],
    has: ([, y]: Point) => Math.abs(y) <= CENTRE,
  },
  rightHalfSpace: {
    box: [-HALF_LENGTH, -WING, HALF_LENGTH, -CENTRE],
    has: ([, y]: Point) => y < -CENTRE && y >= -WING,
  },
  rightWing: {
    box: [-HALF_LENGTH, -HALF_WIDTH, HALF_LENGTH, -WING],
    has: ([, y]: Point) => y < -WING,
  },
  ownBox: {
    box: [-HALF_LENGTH, -WING, -PENALTY, WING],
    has: ([x, y]: Point) => x <= -PENALTY && Math.abs(y) <= WING,
  },
  opponentBox: {
    box: [PENALTY, -WING, HALF_LENGTH, WING],
    has: ([x, y]: Point) => x >= PENALTY && Math.abs(y) <= WING,
  },
} satisfies Record<string, { box: Box; has: (point: Point) => boolean }>

export type Zone = keyof typeof ZONES
export const ZONE_GROUPS: {
  name: 'thirds' | 'channels' | 'boxes'
  zones: Zone[]
}[] = [
  { name: 'thirds', zones: ['ownThird', 'middleThird', 'finalThird'] },
  {
    name: 'channels',
    zones: [
      'leftWing',
      'leftHalfSpace',
      'centre',
      'rightHalfSpace',
      'rightWing',
    ],
  },
  { name: 'boxes', zones: ['ownBox', 'opponentBox'] },
]

/** The penalty area a point lies in, else its third. */
export function zoneOf(point: Point): Zone | undefined {
  return (
    ['ownBox', 'opponentBox', 'ownThird', 'middleThird', 'finalThird'] as const
  ).find(zone => ZONES[zone].has(point))
}

export interface Place {
  area: Zone | Box
  outside: boolean
}

/** Where a pass starts and ends; null is anywhere, a known point or not. */
export interface Route {
  start: Place | null
  end: Place | null
}
export type RouteEnd = keyof Route

export const ANYWHERE: Route[] = [{ start: null, end: null }]

const inside = (area: Zone): Place => ({ area, outside: false })
const outside = (area: Zone): Place => ({ area, outside: true })
export const LEFT_TO_RIGHT: Route = {
  start: inside('leftWing'),
  end: inside('rightWing'),
}
export const RIGHT_TO_LEFT: Route = {
  start: inside('rightWing'),
  end: inside('leftWing'),
}
/** Common questions; a pass answers one by any of its routes. */
export const SHORTCUTS = {
  leaveOwnThird: [{ start: inside('ownThird'), end: outside('ownThird') }],
  enterFinalThird: [
    { start: outside('finalThird'), end: inside('finalThird') },
  ],
  enterBox: [{ start: outside('opponentBox'), end: inside('opponentBox') }],
  switchWings: [LEFT_TO_RIGHT, RIGHT_TO_LEFT],
} satisfies Record<string, Route[]>

const clamp = (value: number, limit: number) =>
  Math.max(-limit, Math.min(limit, value))

/** The point, moved onto a line it lies just beyond; null further out. */
export function onPitch(x: number, y: number): Point | null {
  return Math.abs(x) <= HALF_LENGTH + LINE_MARGIN &&
    Math.abs(y) <= HALF_WIDTH + LINE_MARGIN
    ? [clamp(x, HALF_LENGTH), clamp(y, HALF_WIDTH)]
    : null
}

/** Corners in order and on the pitch; null without an area. */
export function normalizedBox([x1, y1, x2, y2]: Box): Box | null {
  const xs = [clamp(x1, HALF_LENGTH), clamp(x2, HALF_LENGTH)]
  const ys = [clamp(y1, HALF_WIDTH), clamp(y2, HALF_WIDTH)]
  const box: Box = [
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
  ]
  return box[0] < box[2] && box[1] < box[3] ? box : null
}

/** An area by its corners in metres. */
export function boxText(box: Box): string {
  return box.map(value => value.toFixed(1).replace('-', '−')).join(', ')
}

export function areaBox(area: Zone | Box): Box {
  return typeof area === 'string' ? ZONES[area].box : area
}

function isIn(point: Point, area: Zone | Box): boolean {
  if (typeof area === 'string') return ZONES[area].has(point)
  const [x1, y1, x2, y2] = area
  const [x, y] = point
  return x >= x1 && x <= x2 && y >= y1 && y <= y2
}

const fits = (point: Point | null, place: Place | null) =>
  !place || (point !== null && isIn(point, place.area) !== place.outside)

export type PassResult = 'completed' | 'failed' | 'unknown'
export const RESULTS: PassResult[] = ['completed', 'failed', 'unknown']
export const RESULT_COLORS: Record<PassResult, string> = {
  completed: '#34D399',
  failed: '#F87171',
  unknown: '#A1A1AA',
}

/** Which points of the passes a map draws. */
export type PassView = RouteEnd | 'route'
/** What the maps show, y pointing down as SVG has it. */
export const PITCH_VIEW = { x: -57, y: -38, width: 114, height: 76 }

export interface Pass {
  id: string
  time: number
  period: number
  /** Timed by the frame it was matched to, not by its period's clock. */
  synced: boolean
  side: TeamSide | null
  playerId: string | null
  receiverId: string | null
  subtype: string | null
  offside: boolean
  result: PassResult
  /** On the pitch, its team attacking right if the dataset's direction is
   *  known; null without a usable position. */
  start: Point | null
  end: Point | null
  /** Real metres. */
  length: number | null
  gain: number | null
}

export function passesOf(data: ProviderAnalysisData): Pass[] {
  const directed = data.homeAttacksRight
  return data.events
    .filter(event => event.eventType === 'pass')
    .map((event): Pass => {
      const side = eventSide(event, data.teams)
      const turn = directed && side === 'away' ? -1 : 1
      // Without a team there is no direction of attack to show it in.
      const place = (point: Point | null) =>
        point && (side || !directed)
          ? onPitch(turn * point[0], turn * point[1])
          : null
      const move = event.displacement
      const outcome =
        data.passOutcomes === 'missing'
          ? null
          : event.offside
            ? false
            : event.outcome
      return {
        id: event.eventId,
        time: event.timestamp,
        period: event.periodId,
        synced: event.frameId !== null,
        side,
        playerId: event.playerId,
        receiverId: event.receiverId,
        subtype: event.subtype,
        offside: event.offside,
        result: outcome === null ? 'unknown' : outcome ? 'completed' : 'failed',
        start: place(
          event.x === null || event.y === null ? null : [event.x, event.y]
        ),
        end: place(event.end),
        length: move && Math.hypot(...move),
        gain: move && directed && side ? turn * move[0] : null,
      }
    })
    .sort(
      (a, b) =>
        a.time - b.time ||
        a.id.localeCompare(b.id, undefined, { numeric: true })
    )
}

export function followsRoute(pass: Pass, routes: Route[]): boolean {
  return routes.some(
    route => fits(pass.start, route.start) && fits(pass.end, route.end)
  )
}

/** A mean and how many passes have the value. */
export interface Mean {
  value: number | null
  n: number
}

function mean(values: (number | null)[]): Mean {
  const known = values.filter(value => value !== null)
  return {
    value: known.length
      ? known.reduce((sum, value) => sum + value, 0) / known.length
      : null,
    n: known.length,
  }
}

export interface PassStats extends Record<PassResult, number> {
  count: number
  /** Completed of the known outcomes. */
  rate: number | null
  length: Mean
  gain: Mean
  perMinute: number | null
}

export function passStats(
  passes: Pass[],
  outcomes: ProviderAnalysisData['passOutcomes'],
  seconds: number | null
): PassStats {
  const count = (result: PassResult) =>
    passes.filter(pass => pass.result === result).length
  const completed = count('completed')
  const failed = count('failed')
  return {
    count: passes.length,
    completed,
    failed,
    unknown: count('unknown'),
    // Receptions alone leave most lost passes unknown: 95% and more.
    rate:
      outcomes === 'recorded' && completed + failed > 0
        ? completed / (completed + failed)
        : null,
    length: mean(passes.map(pass => pass.length)),
    gain: mean(passes.map(pass => pass.gain)),
    perMinute: seconds && (passes.length * 60) / seconds,
  }
}
