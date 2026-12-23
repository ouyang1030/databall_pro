import {
  buildPitchJerseyLookup,
  resolvePitchJerseyLabel,
} from '@/features/pitch/utils/playerJersey'
import type { ProviderAnalysisData } from '@/lib/bindings'
import type { VfxDefaults } from '@/shared/stores/vfxStore'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { TextBbox } from '../drawers/drawText'
import type { PlayerPlateEffect, VfxEffect } from '../types'
import { defaultEnterFor } from './enterAnimation'
import type {
  MatchPlayer,
  PlayerMatch,
  PlayerSpot,
  SidedPlayer,
} from './playerMatch'

/** A player of the match data as seen in a frame. */
export interface PlayerInView extends PlayerSpot {
  /** Falls to 0 as the player leaves the picture. */
  opacity: number
  speedKmh: number | null
}

/** How far out of the picture a player still has a plate, fading, as a share of
 *  the frame. */
const LEAVING = 0.04

export function playerInView(
  match: PlayerMatch,
  player: MatchPlayer,
  timeMs: number
): PlayerInView | null {
  const spot = match.locate(player, timeMs)
  if (!spot) return null
  const [x, y] = spot.feet
  const outside = Math.max(0, -x, x - 1, -y, y - spot.height - 1)
  const opacity = 1 - outside / LEAVING
  if (!(opacity > 0)) return null
  return { ...spot, opacity, speedKmh: match.speedKmh(player, timeMs) }
}

/** What a dataset without names has in their place: `Ajax_9`. */
const STAND_IN_NAME = /_\d+$/

/** For a player the data does not give to either team. */
const NO_TEAM_COLOR = '#9ca3af'

/** A plate for `player`, with the number and name from the match data. */
export function makePlayerPlate(
  { teamId, playerId, side }: SidedPlayer,
  roster: ProviderAnalysisData | null,
  { homeColor, awayColor, showSpeed }: VfxDefaults['playerPlate']
): PlayerPlateEffect {
  const name = roster?.players
    .find(entry => entry.playerId === playerId && entry.teamId === teamId)
    ?.name?.trim()
  return {
    id: crypto.randomUUID(),
    kind: 'playerPlate',
    teamId,
    playerId,
    number: resolvePitchJerseyLabel(buildPitchJerseyLookup(roster), {
      teamId,
      playerId,
    }),
    name: name && !STAND_IN_NAME.test(name) ? name : null,
    color: side ? { home: homeColor, away: awayColor }[side] : NO_TEAM_COLOR,
    showSpeed,
    // A plate made on a frame that also freezes would otherwise come in twice:
    // during the freeze, and again when the video goes on.
    enter: defaultEnterFor('playerPlate', 0),
  }
}

/** Like "Mohammed" and "A", unlike "van" and "MESSI". */
const TITLE_CASE = /^\p{Lu}(?!\p{Lu})/u

/**
 * The last name in a full one. Every provider puts the first name first, and it
 * is one word: true of all 720 players in the TRACAB rosters of a season. Only
 * TGV gives Arabic players three or four, each with a capital.
 */
export function lastName(name: string): string {
  const words = name.split(/\s+/)
  if (words.length > 3 && words.every(word => TITLE_CASE.test(word))) {
    return words.slice(words.at(-2) === 'Al' ? -2 : -1).join(' ')
  }
  return words.slice(words.length > 1 ? 1 : 0).join(' ')
}

/** The player's plate that is there at `timeMs` or comes in later. A second one
 *  would stand on top of it. */
export function plateFrom(
  effects: readonly VfxEffect[],
  { teamId, playerId }: MatchPlayer,
  timeMs: number
): PlayerPlateEffect | undefined {
  return effects.find(
    (effect): effect is PlayerPlateEffect =>
      effect.kind === 'playerPlate' &&
      effect.teamId === teamId &&
      effect.playerId === playerId &&
      (effect.endMs ?? Infinity) >= timeMs
  )
}

export const PLATE_HEIGHT = 24
/** From the plate down to the player's head. */
const LEADER = 24
const FRAME_MARGIN = 6
const GAP = 4

/** A plate that has to make way slides to its new place within about 0.4 s,
 *  half of it before it is due. */
const SLIDE_MS = 240
const MOMENT_STEP_MS = 40

export interface PlateToPlace {
  id: string
  width: number
  /** The player around the drawn frame. */
  playerAt: (offsetMs: number) => PlayerInView | null
}

export interface PlacedPlate {
  player: PlayerInView
  box: TextBbox
}

type FrameSize = Pick<VideoOverlayDimensions, 'width' | 'height'>

/**
 * Puts each plate above its player, inside the frame, clear of the plates before
 * it and of every player with a plate. A plate whose player is out of the
 * picture is left out.
 *
 * The plates stand clear at every moment by itself and are drawn at the mean of
 * the moments around: they slide instead of jumping, and none ever stays half
 * behind another one.
 */
export function placePlates(
  plates: readonly PlateToPlace[],
  dims: FrameSize
): Map<string, PlacedPlate> {
  const lifts = plates.map(() => ({ sum: 0, weight: 0 }))
  for (
    let offsetMs = MOMENT_STEP_MS - SLIDE_MS;
    offsetMs < SLIDE_MS;
    offsetMs += MOMENT_STEP_MS
  ) {
    const weight = SLIDE_MS - Math.abs(offsetMs)
    const players = plates.map(plate => plate.playerAt(offsetMs))
    const taken = players.flatMap(player =>
      player ? [playerBox(player, dims)] : []
    )
    for (const [index, plate] of plates.entries()) {
      const player = players[index]
      const lift = lifts[index]
      if (!player || !lift) continue
      const box = standClear(usualBox(player, plate.width, dims), taken)
      taken.push(box)
      lift.sum += weight * (box.y - headOf(player, dims)[1])
      lift.weight += weight
    }
  }
  const placed = new Map<string, PlacedPlate>()
  for (const [index, { id, width, playerAt }] of plates.entries()) {
    const player = playerAt(0)
    const lift = lifts[index]
    if (!player || !lift) continue
    const y = headOf(player, dims)[1] + lift.sum / lift.weight
    placed.set(id, {
      player,
      box: {
        ...usualBox(player, width, dims),
        y: within(y, dims.height - PLATE_HEIGHT),
      },
    })
  }
  return placed
}

export function headOf(
  { feet, height }: PlayerInView,
  dims: FrameSize
): [number, number] {
  return [feet[0] * dims.width, (feet[1] - height) * dims.height]
}

/** The player with the front of the ring. */
function playerBox(player: PlayerInView, dims: FrameSize): TextBbox {
  const [x, y] = headOf(player, dims)
  const height = player.height * dims.height
  return { x: x - 0.2 * height, y, w: 0.4 * height, h: 1.25 * height }
}

function usualBox(
  player: PlayerInView,
  width: number,
  dims: FrameSize
): TextBbox {
  const [x, y] = headOf(player, dims)
  return {
    x: within(x - width / 2, dims.width - width),
    y: within(y - LEADER - PLATE_HEIGHT, dims.height - PLATE_HEIGHT),
    w: width,
    h: PLATE_HEIGHT,
  }
}

function within(value: number, room: number): number {
  return Math.max(FRAME_MARGIN, Math.min(value, room - FRAME_MARGIN))
}

/** Up past everything in the way, or down where the frame ends too soon. */
function standClear(box: TextBbox, taken: readonly TextBbox[]): TextBbox {
  const move = (up: boolean) => {
    let y = box.y
    for (;;) {
      const inTheWay = taken.find(
        other =>
          box.x < other.x + other.w + GAP &&
          other.x < box.x + box.w + GAP &&
          // A little less than the gap: rounding must not find the same one
          // again forever.
          y < other.y + other.h + GAP - 0.01 &&
          other.y < y + box.h + GAP - 0.01
      )
      if (!inTheWay) return y
      y = up ? inTheWay.y - GAP - box.h : inTheWay.y + inTheWay.h + GAP
    }
  }
  const above = move(true)
  return { ...box, y: above >= FRAME_MARGIN ? above : move(false) }
}
