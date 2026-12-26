import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { toast } from 'sonner'

import type { AiTrackingEventScope } from '@/features/tracking-ai/utils/aiTrackingEvent'
import { useAsyncListener } from '@/hooks/useAsyncListener'
import i18n from '@/i18n/config'
import { logger } from '@/lib/logger'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { clipStartSec } from '../lib/clipTime'
import {
  loadPlayerMatch,
  type PlayerMatchRequest,
  type PlayerMatchResult,
} from '../lib/loadPlayerMatch'
import type { PlayerMatch } from '../lib/playerMatch'
import type { ProjSource } from '../lib/projection'

/** Nearly every clip fits in one stretch. */
const STRETCH_MS = 60_000
/** Read on both sides, so that a player hidden where two stretches meet is seen
 *  before and after in either. */
const OVERLAP_MS = 2_000
/** The export works through a long clip while the editor stays where it was. */
const MAX_STRETCHES = 3

/** Why the players of a tracked clip stay unknown. */
export const PLAYER_MATCH_PROBLEM = {
  'no-data': 'telestration.vfx.playerPlateNoData',
  'no-match': 'telestration.vfx.playerPlateNoMatch',
} as const

interface Stretch {
  /** Null while it is being read. */
  result: PlayerMatchResult | null
  reading: Promise<PlayerMatchResult>
}

interface UsePlayerMatchOptions {
  matchEpoch: number
  projectId: string | null
  clip: { name: string; path: string } | null
  videoId: string | null
  /** Null until the clip has been probed. */
  durationMs: number | null
  fps: number | null
  source: ProjSource | null
}

interface UsePlayerMatchResult {
  /** The clip around `timeSec` matched to the match data, or why it is not;
   *  null while the clip is still opening. `again` repeats a failed attempt:
   *  data may have been imported since. */
  preparePlayerMatchAt: (
    timeSec: number,
    again?: boolean
  ) => Promise<PlayerMatchResult | null>
  /** The same for drawing: null until it has been read. */
  getPlayerMatchAt: (timeSec: number) => PlayerMatch | null
}

const onTrackingComplete = (handler: (scope: AiTrackingEventScope) => void) =>
  listen<AiTrackingEventScope>('ai-tracking-complete', event =>
    handler(event.payload)
  )

/** Who is who in the open clip, read a minute at a time when asked for. */
export function usePlayerMatch({
  matchEpoch,
  projectId,
  clip,
  videoId,
  durationMs,
  fps,
  source,
}: UsePlayerMatchOptions): UsePlayerMatchResult {
  const project = useProjectStore(state => state.currentProject)
  const calibrationEpoch = useCalibrationStore(state => state.calibrationEpoch)
  const [trackingEpoch, setTrackingEpoch] = useState(0)
  useAsyncListener(
    onTrackingComplete,
    scope => {
      if (scope.projectId === projectId && scope.videoId === videoId) {
        setTrackingEpoch(epoch => epoch + 1)
      }
    },
    { label: 'AI tracking completion' }
  )

  let clipTime: Omit<PlayerMatchRequest, 'startMs' | 'endMs'> | null = null
  let fromMatch = true
  if (
    project &&
    projectId &&
    clip &&
    videoId &&
    source &&
    durationMs !== null
  ) {
    const start =
      clip.path === project.videoPath
        ? 0
        : clipStartSec(clip.name, durationMs / 1000, fps)
    fromMatch = start !== null
    clipTime = {
      projectId,
      videoId,
      source: { width: source.width, height: source.height },
      startSec: (start ?? 0) * project.driftRate + project.syncOffsetMs / 1000,
      rate: project.driftRate,
    }
  }
  // What a match depends on. New calibration or boxes make a new one.
  const key = JSON.stringify([
    clipTime,
    fromMatch,
    matchEpoch,
    calibrationEpoch,
    trackingEpoch,
  ])
  // Through a ref, so that a callback kept by a running export asks for the
  // same as the current one.
  const latest = useRef({ key, clipTime, fromMatch })
  useEffect(() => {
    latest.current = { key, clipTime, fromMatch }
  })
  const cache = useRef({
    key,
    stretches: new Map<number, Stretch>(),
    told: false,
  })
  const [revision, setRevision] = useState(0)

  const stretchAt = (timeSec: number, again: boolean): Stretch | null => {
    const { key: wanted, clipTime: request, fromMatch: known } = latest.current
    if (!request) return null
    if (cache.current.key !== wanted) {
      cache.current = { key: wanted, stretches: new Map(), told: false }
    }
    const { stretches } = cache.current
    const index = Math.floor((timeSec * 1000) / STRETCH_MS)
    let stretch = stretches.get(index)
    if (!stretch || (again && typeof stretch.result === 'string')) {
      const reading = (
        known
          ? loadPlayerMatch({
              ...request,
              startMs: Math.max(0, index * STRETCH_MS - OVERLAP_MS),
              endMs: (index + 1) * STRETCH_MS + OVERLAP_MS,
            })
          : Promise.resolve('no-data' as const)
      ).catch((error: unknown) => {
        logger.warn('[vfx] could not read the match data of a clip', { error })
        return 'no-data' as const
      })
      const read: Stretch = { result: null, reading }
      void reading.then(result => {
        // Also for a clip left meanwhile, which finds it there when it is back.
        read.result = result
        if (latest.current.key !== wanted) return
        setRevision(count => count + 1)
      })
      stretch = read
    }
    // The least recently used one goes.
    stretches.delete(index)
    stretches.set(index, stretch)
    for (const oldest of stretches.keys()) {
      if (stretches.size <= MAX_STRETCHES) break
      stretches.delete(oldest)
    }
    return stretch
  }

  const preparePlayerMatchAt = async (timeSec: number, again = false) => {
    const wanted = latest.current.key
    const result = await stretchAt(timeSec, again)?.reading
    return latest.current.key === wanted ? (result ?? null) : null
  }

  const getPlayerMatchAt = (timeSec: number): PlayerMatch | null => {
    // A new key or a finished read replaces this callback, which draws a paused
    // frame again.
    void key
    void revision
    const result = stretchAt(timeSec, false)?.result ?? null
    if (typeof result !== 'string') return result
    // Asked for by a plate that now stays hidden.
    if (!cache.current.told && result !== 'no-boxes') {
      cache.current.told = true
      toast.warning(i18n.t(PLAYER_MATCH_PROBLEM[result]))
    }
    return null
  }

  return { preparePlayerMatchAt, getPlayerMatchAt }
}
