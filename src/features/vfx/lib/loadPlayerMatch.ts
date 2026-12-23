import { calibrationFromCornerSeries } from '@/features/telestration/lib/calibrationMath'
import type { AppError } from '@/lib/bindings'
import { commands, type Result } from '@/lib/tauri-bindings'
import { matchPlayers, type PlayerMatch } from './playerMatch'
import type { ProjSource } from './projection'

/** A stretch of a clip and where the project's sync puts the clip. */
export interface PlayerMatchRequest {
  projectId: string
  videoId: string
  source: ProjSource
  startMs: number
  endMs: number
  /** Data seconds at the clip's first frame. */
  startSec: number
  /** Data seconds per clip second. */
  rate: number
}

/** `no-boxes`: the clip is not tracked there. `no-data`: the match has no
 *  tracking data for it. `no-match`: both are there, but the players do not
 *  stand where the clip shows them. */
export type PlayerMatchResult =
  | PlayerMatch
  | 'no-boxes'
  | 'no-data'
  | 'no-match'

/** Data read around the clip: `matchPlayers` shifts it by up to two seconds and
 *  takes speeds over half of one. */
const DATA_MARGIN_SEC = 2.5

export async function loadPlayerMatch({
  projectId,
  videoId,
  source,
  startMs,
  endMs,
  startSec,
  rate,
}: PlayerMatchRequest): Promise<PlayerMatchResult> {
  const dataSec = (timeMs: number) => startSec + (timeMs / 1000) * rate
  const [series, boxes, data] = await Promise.all([
    commands.calibrationTrackSeries(projectId, videoId).then(dataOf),
    commands
      .loadAiDetectionFrameWindow(projectId, videoId, startMs, endMs)
      .then(dataOf),
    commands
      .loadTrackingWindow(
        projectId,
        dataSec(startMs) - DATA_MARGIN_SEC,
        dataSec(endMs) + DATA_MARGIN_SEC
      )
      .then(dataOf),
  ])
  if (data.frames.length === 0) return 'no-data'
  if (boxes.length === 0) return 'no-boxes'
  const match = matchPlayers({
    samples: boxes.map(({ tsMs, detections }) => ({
      timeMs: tsMs,
      boxes: detections
        .filter(({ cls }) => cls === 'player' || cls === 'goalkeeper')
        .map(({ bbox: [x, y, w, h], trackId }) => ({
          feet: [(x + w / 2) / source.width, (y + h) / source.height] as const,
          height: h / source.height,
          trackId,
        })),
    })),
    calibrationAt: timeMs => calibrationFromCornerSeries(series, timeMs),
    source,
    frames: data.frames,
    startSec,
    rate,
  })
  return match ?? 'no-match'
}

function dataOf<T>(result: Result<T, AppError>): T {
  if (result.status === 'error') throw new Error(result.error.message)
  return result.data
}
