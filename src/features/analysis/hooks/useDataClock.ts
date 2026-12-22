import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import type { DataClock } from '../utils/eventScope'

/** The data's clock and the video's, as they are synchronized now. */
export function useDataClock(): DataClock & {
  /** Data to video seconds; null without a mapping. */
  toVideo: ((time: number) => number) | null
} {
  const starts = useTrackingStore(s => s.providerAnalysis?.periodStarts)
  const ends = useTrackingStore(s => s.providerAnalysis?.periodEnds)
  const drift = useTrackingStore(s => s.driftRate)
  const offset = useTrackingStore(s => s.syncOffset)
  const frameIndex = usePlaybackStore(s => s.frameIndex)
  const fps = usePlaybackStore(s => s.fps)
  const index = frameIndex ?? { fps, count: 0, ptsMs: [] }
  const isMapped =
    drift > 0 &&
    Number.isFinite(offset) &&
    (index.ptsMs.length > 0 || index.fps > 0)
  return {
    at: frame =>
      isMapped ? presentationTimeOfFrame(index, frame) * drift + offset : NaN,
    toVideo: isMapped ? time => (time - offset) / drift : null,
    starts: starts ?? [],
    ends: ends ?? [],
  }
}
