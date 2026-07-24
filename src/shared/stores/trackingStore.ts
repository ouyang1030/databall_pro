import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  commands,
  type AICapability,
  type GapInterval,
  type QueuedJob,
  type StartAITrackingRequest,
  type TrackingFrame,
} from '@/shared/types'
import { useProjectStore } from './projectStore'
import { useUIStore } from '@/store/ui-store'
import { getInterpolatedFrame } from '@/features/sync/utils/interpolation'
import {
  computeFormation,
  isFrameDead,
  type FormationResult,
} from '@/features/pitch/utils/formation'
import { logger } from '@/lib/logger'

// Module-level listener handles so live job subscriptions survive hot
// reloads and aren't tied to any React component lifecycle. The store's
// startAITracking / cancelAITracking actions are the only mutators.
let aiTrackingUnlistens: UnlistenFn[] = []

interface AiTrackingProgressPayload {
  jobId: string
  currentFrame: number
  totalFrames: number
}

interface AiTrackingCompletePayload {
  jobId: string
  totalFrames: number
}

interface AiTrackingErrorPayload {
  jobId?: string
  message: string
  recoverable?: boolean
}

interface AiTrackingBackendPayload {
  provider: string
  fps: number
}

// Sidecar-wide listener (lives outside `subscribeToAiTrackingEvents` since
// BackendBenchmark fires once per sidecar warm-up, not per job). Registered
// lazily on first store read so SSR / non-Tauri test environments don't
// crash; cleaned up only on hot reload.
let backendUnlisten: UnlistenFn | null = null

function ensureBackendListener(
  set: (
    fn: (state: { aiTracking: TrackingState['aiTracking'] }) => {
      aiTracking: TrackingState['aiTracking']
    }
  ) => void
): void {
  if (backendUnlisten) return
  void listen<AiTrackingBackendPayload>('ai-tracking-backend', event => {
    set(state => ({
      aiTracking: {
        ...state.aiTracking,
        backend: event.payload.provider,
      },
    }))
  })
    .then(fn => {
      backendUnlisten = fn
    })
    .catch(() => {
      // Non-Tauri context (unit tests) — silently skip.
    })
}

export type TrackingImportOutcome = 'imported' | 'unchanged' | 'failed'
export type TrackingImportPhase = 'idle' | 'importing' | 'refreshing'

interface TrackingState {
  isImporting: boolean
  importPhase: TrackingImportPhase
  isLoading: boolean
  error: string | null

  // Data Cache
  frames: TrackingFrame[]
  gaps: GapInterval[]
  /** Provider tracking frames currently loaded for Pitch and analysis. */
  hasData: boolean
  /** User-imported provider tracking data, currently CSV rows with source='csv'. */
  hasImportedTrackingData: boolean
  homeGkId: string | null
  awayGkId: string | null

  // Sync State
  syncOffset: number // ms (Data Time = Video Time + syncOffset)
  driftRate: number // default 1.0
  pitchFlipped: boolean
  showConvexHull: boolean
  showVoronoi: boolean
  showTrails: boolean
  showFormation: boolean
  showMarking: boolean
  showTeamCenter: boolean
  /** Sliding analysis window centred on the playhead, in seconds. 0 = whole dataset. */
  formationWindowSec: number
  formationResult: FormationResult | null

  aiTracking: {
    isRunning: boolean
    jobId: string | null
    progress: number
    currentFrame: number
    totalFrames: number
    backend: string | null
    etaSeconds: number | null
    error: string | null
    capability: AICapability | null
    queue: QueuedJob[]
  }

  // Actions
  importTrackingData: (filePath: string) => Promise<TrackingImportOutcome>
  loadFullTrackingData: () => Promise<boolean>
  loadGaps: () => Promise<void>
  saveSyncParams: () => Promise<void>
  alignToCurrentVideoTime: (
    videoTimestamp: number,
    targetDataTimestamp?: number
  ) => void
  setSyncOffset: (offset: number) => void
  setDriftRate: (rate: number) => void
  getFrameAtTime: (videoTimestamp: number) => TrackingFrame | null
  detectAICapability: () => Promise<AICapability>
  /** Surface a non-fatal reason AI tracking did not auto-start (e.g. the dense
   *  field track hasn't run yet), shown in the AI Tracking panel. */
  setAITrackingNotice: (message: string | null) => void
  startAITracking: (request: StartAITrackingRequest) => Promise<string | null>
  cancelAITracking: (jobId?: string) => Promise<void>
  loadAITrackingQueue: () => Promise<void>
  reset: () => void
  initFromProject: (project: {
    syncOffsetMs: number
    driftRate: number
    projectDir?: string
  }) => void
  setPitchFlipped: (flipped: boolean) => void
  setShowConvexHull: (show: boolean) => void
  setShowVoronoi: (show: boolean) => void
  setShowTrails: (show: boolean) => void
  setShowFormation: (show: boolean) => void
  setShowMarking: (show: boolean) => void
  setShowTeamCenter: (show: boolean) => void
  setFormationWindowSec: (seconds: number) => void
  /** Recomputes the role-based formation over the current analysis window. */
  recomputeFormation: () => void
}

export const useTrackingStore = create<TrackingState>()(
  devtools(
    (set, get) => ({
      isImporting: false,
      importPhase: 'idle',
      isLoading: false,
      error: null,
      frames: [],
      gaps: [],
      hasData: false,
      hasImportedTrackingData: false,
      homeGkId: null,
      awayGkId: null,
      syncOffset: 0,
      driftRate: 1.0,
      pitchFlipped: false,
      showConvexHull: false,
      showVoronoi: false,
      showTrails: false,
      showFormation: false,
      showMarking: false,
      showTeamCenter: false,
      formationWindowSec: 20,
      formationResult: null,
      aiTracking: {
        isRunning: false,
        jobId: null,
        progress: 0,
        currentFrame: 0,
        totalFrames: 0,
        backend: null,
        etaSeconds: null,
        error: null,
        capability: null,
        queue: [],
      },

      reset: () => {
        set({
          isImporting: false,
          importPhase: 'idle',
          isLoading: false,
          error: null,
          frames: [],
          gaps: [],
          hasData: false,
          hasImportedTrackingData: false,
          homeGkId: null,
          awayGkId: null,
          syncOffset: 0,
          driftRate: 1.0,
          pitchFlipped: false,
          showConvexHull: false,
          showVoronoi: false,
          showTrails: false,
          showFormation: false,
          showMarking: false,
          showTeamCenter: false,
          formationWindowSec: 20,
          formationResult: null,
          aiTracking: {
            isRunning: false,
            jobId: null,
            progress: 0,
            currentFrame: 0,
            totalFrames: 0,
            backend: null,
            etaSeconds: null,
            error: null,
            capability: null,
            queue: [],
          },
        })
      },

      importTrackingData: async (filePath: string) => {
        const project = useProjectStore.getState().currentProject
        if (!project) {
          set({ error: 'No project open' })
          return 'failed'
        }

        set({ isImporting: true, importPhase: 'importing', error: null })
        try {
          const result = await commands.importTrackingCsv(project, filePath)
          if (result.status === 'error') {
            logger.error('Failed to import tracking data', {
              error: result.error,
            })
            set({
              isImporting: false,
              importPhase: 'idle',
              error: result.error.message,
            })
            return 'failed'
          }
          // `true` = new data imported; `false` = skipped (file unchanged).
          const imported = result.data
          set({ importPhase: 'refreshing' })
          // Keep import status visible until Pitch has swapped to the refreshed
          // provider frames; otherwise replacement briefly reports success
          // while the old dataset is still rendered.
          const loaded = await get().loadFullTrackingData()
          if (!loaded) {
            set({ isImporting: false, importPhase: 'idle' })
            return 'failed'
          }
          set({ isImporting: false, importPhase: 'idle' })
          // Only surface the post-import data-quality summary when something
          // actually changed — re-picking an unchanged file shouldn't reopen it.
          if (imported) {
            useUIStore.getState().setDataQualityOpen(true)
          }
          return imported ? 'imported' : 'unchanged'
        } catch (error) {
          logger.error('Failed to import tracking data', { error })
          set({
            isImporting: false,
            importPhase: 'idle',
            error: String(error),
          })
          return 'failed'
        }
      },

      loadGaps: async () => {
        const project = useProjectStore.getState().currentProject
        if (!project) return
        try {
          const result = await commands.detectDataGaps(project.id)
          if (result.status === 'ok') {
            set({ gaps: result.data })
          }
        } catch (e) {
          logger.error('Failed to load gaps', { error: e })
        }
      },

      saveSyncParams: async () => {
        const { syncOffset, driftRate } = get()
        const project = useProjectStore.getState().currentProject
        if (!project) return

        try {
          const offsetMs = Math.round(syncOffset * 1000)
          const result = await commands.updateProjectSyncOffset(
            project.projectDir,
            offsetMs,
            driftRate
          )

          if (result.status === 'ok') {
            // Update project store with new metadata
            useProjectStore.getState().setCurrentProject(result.data)
          }

          logger.info('Saved sync params', { offsetMs, driftRate })
        } catch (error) {
          logger.error('Failed to save sync params', { error })
        }
      },

      initFromProject: (project: {
        syncOffsetMs: number
        driftRate: number
        projectDir?: string
      }) => {
        // Restore the per-project pitch flip preference (defaults to false).
        const flipped = project.projectDir
          ? (useProjectStore.getState().pitchFlippedByProject[
              project.projectDir
            ] ?? false)
          : false
        set({
          syncOffset:
            project.syncOffsetMs !== undefined
              ? project.syncOffsetMs / 1000.0
              : 0,
          driftRate: project.driftRate ?? 1.0,
          pitchFlipped: flipped,
        })
      },

      loadFullTrackingData: async () => {
        const project = useProjectStore.getState().currentProject
        if (!project) return false

        set({ isLoading: true, error: null })
        try {
          // Sync offset initialization is now handled explicitly via initFromProject
          // to avoid overwriting user changes during re-imports or data updates.

          // Trigger gap loading sequentially to avoid DB contention
          await get().loadGaps()

          const result = await commands.loadImportedTrackingData(project.id)

          if (result.status === 'error') {
            throw new Error(
              typeof result.error === 'string'
                ? result.error
                : JSON.stringify(result.error)
            )
          }

          const frames = result.data
          // Sort frames just in case, though backend does it
          frames.sort(
            (a: TrackingFrame, b: TrackingFrame) => a.timestamp - b.timestamp
          )

          // Detect goalkeeper IDs based on furthest back positions
          let homeGkId: string | null = null
          let awayGkId: string | null = null
          if (frames.length > 0) {
            const homeCounts: Record<string, number> = {}
            const awayCounts: Record<string, number> = {}
            const step = Math.max(1, Math.floor(frames.length / 500))
            for (let i = 0; i < frames.length; i += step) {
              const f = frames[i]
              if (!f) continue
              let minHomeX = Infinity
              let minHomeId: string | null = null
              let maxAwayX = -Infinity
              let maxAwayId: string | null = null
              for (const p of f.players) {
                const isHome = p.teamId.includes('Home') || p.teamId === '0'
                if (isHome) {
                  if (p.x < minHomeX) {
                    minHomeX = p.x
                    minHomeId = p.playerId
                  }
                } else {
                  if (p.x > maxAwayX) {
                    maxAwayX = p.x
                    maxAwayId = p.playerId
                  }
                }
              }
              if (minHomeId) {
                homeCounts[minHomeId] = (homeCounts[minHomeId] || 0) + 1
              }
              if (maxAwayId) {
                awayCounts[maxAwayId] = (awayCounts[maxAwayId] || 0) + 1
              }
            }
            let maxHomeCount = -1
            for (const [id, count] of Object.entries(homeCounts)) {
              if (count > maxHomeCount) {
                maxHomeCount = count
                homeGkId = id
              }
            }
            let maxAwayCount = -1
            for (const [id, count] of Object.entries(awayCounts)) {
              if (count > maxAwayCount) {
                maxAwayCount = count
                awayGkId = id
              }
            }
          }

          set({
            frames,
            homeGkId,
            awayGkId,
            hasData: frames.length > 0,
            hasImportedTrackingData: frames.length > 0,
            isLoading: false,
          })
          return true
        } catch (error) {
          logger.error('Failed to load tracking data', { error })
          set({ isLoading: false, error: String(error) })
          return false
        }
      },

      setSyncOffset: offset => set({ syncOffset: offset }),
      setDriftRate: rate => set({ driftRate: rate }),
      setPitchFlipped: flipped => {
        set({ pitchFlipped: flipped })
        // Persist per-project so the orientation survives reopening the project.
        const dir = useProjectStore.getState().currentProject?.projectDir
        if (dir) {
          useProjectStore.getState().setProjectPitchFlipped(dir, flipped)
        }
      },
      setShowConvexHull: show => set({ showConvexHull: show }),
      setShowVoronoi: show => set({ showVoronoi: show }),
      setShowTrails: show => set({ showTrails: show }),
      setFormationWindowSec: seconds => {
        set({ formationWindowSec: Math.max(0, seconds) })
        if (get().showFormation) get().recomputeFormation()
      },
      setShowFormation: show => {
        set({ showFormation: show })
        // Compute on enable so the overlay never renders a stale result.
        if (show) get().recomputeFormation()
      },
      setShowMarking: show => set({ showMarking: show }),
      setShowTeamCenter: show => set({ showTeamCenter: show }),

      recomputeFormation: () => {
        const { frames, homeGkId, awayGkId, formationWindowSec } = get()
        if (frames.length === 0) {
          set({ formationResult: null })
          return
        }

        // Window the frames to a span centred on the playhead, so the detected
        // formation reflects the current phase of play rather than a whole-match
        // average. The playhead is read from the <video> element (the same source
        // the canvas uses); 0 means analyse the whole dataset.
        let windowed = frames
        if (formationWindowSec > 0) {
          const video = document.querySelector('video')
          const videoTime = video ? video.currentTime : 0
          const { syncOffset, driftRate } = get()
          const dataTime = videoTime * driftRate + syncOffset
          const half = formationWindowSec / 2
          windowed = frames.filter(
            f =>
              f.timestamp >= dataTime - half && f.timestamp <= dataTime + half
          )
          // Fall back to the whole dataset if the window is too sparse.
          if (windowed.length < 10) windowed = frames
        }

        // Exclude dead-ball frames so the averaged shape reflects only in-play
        // structure (the window spans ±formationWindowSec/2, so it routinely
        // straddles throw-ins / free kicks where players aren't in formation).
        // If too little live play remains, keep the last in-play result rather
        // than computing a meaningless dead-ball shape.
        const alive = windowed.filter(f => !isFrameDead(f))
        if (alive.length < 10) return
        windowed = alive

        try {
          // A sliding window is recomputed repeatedly during playback, so keep
          // the solver light; whole-match analysis (windowSec 0) can afford more.
          const tuned = formationWindowSec > 0
          const formationResult = computeFormation(windowed, {
            homeGkId,
            awayGkId,
            maxSamples: tuned ? 200 : 400,
            maxIterations: tuned ? 6 : 8,
          })
          set({ formationResult })
        } catch (error) {
          logger.error('Failed to compute formation', { error })
          set({ formationResult: null })
        }
      },

      detectAICapability: async () => {
        const capability = await commands.detectAiCapability()
        set(state => ({
          aiTracking: { ...state.aiTracking, capability },
        }))
        return capability
      },

      setAITrackingNotice: (message: string | null) =>
        set(state => ({
          aiTracking: { ...state.aiTracking, error: message },
        })),

      startAITracking: async (request: StartAITrackingRequest) => {
        // Register the backend listener before the Rust command spawns the
        // sidecar — BackendBenchmark fires within ~hundreds of ms of warm-up
        // and we don't want to miss it on the first job of the session.
        ensureBackendListener(set)
        set(state => ({
          aiTracking: {
            ...state.aiTracking,
            isRunning: true,
            progress: 0,
            currentFrame: 0,
            totalFrames: 0,
            error: null,
          },
        }))
        try {
          const result = await commands.startAiTracking(request)
          if (result.status === 'error') {
            throw new Error(JSON.stringify(result.error))
          }
          set(state => ({
            aiTracking: {
              ...state.aiTracking,
              isRunning: true,
              jobId: result.data,
            },
          }))
          await subscribeToAiTrackingEvents(result.data, set)
          await get().loadAITrackingQueue()
          return result.data
        } catch (error) {
          logger.error('Failed to start AI tracking', { error })
          set(state => ({
            aiTracking: {
              ...state.aiTracking,
              isRunning: false,
              error: String(error),
            },
          }))
          return null
        }
      },

      cancelAITracking: async (jobId?: string) => {
        const targetJobId = jobId ?? get().aiTracking.jobId
        if (!targetJobId) return
        const result = await commands.cancelAiTracking(targetJobId)
        if (result.status === 'error') {
          set(state => ({
            aiTracking: {
              ...state.aiTracking,
              error: JSON.stringify(result.error),
            },
          }))
          return
        }
        cleanupAiTrackingListeners()
        set(state => ({
          aiTracking: {
            ...state.aiTracking,
            isRunning: false,
            jobId:
              state.aiTracking.jobId === targetJobId
                ? null
                : state.aiTracking.jobId,
          },
        }))
        await get().loadAITrackingQueue()
      },

      loadAITrackingQueue: async () => {
        const result = await commands.listAiTrackingQueue()
        if (result.status === 'ok') {
          set(state => ({
            aiTracking: { ...state.aiTracking, queue: result.data },
          }))
        }
      },

      getFrameAtTime: (videoTimestamp: number) => {
        const { frames, syncOffset, driftRate } = get()
        if (frames.length === 0) return null

        // Apply Sync Formula: T_data = (T_video * Drift) + Offset
        // syncOffset is in seconds
        const targetTime = videoTimestamp * driftRate + syncOffset

        // Use smoothing by default with user-recommended settings
        return getInterpolatedFrame(frames, targetTime, {
          smoothing: true,
          playerWindow: 0.2, // 200ms
          ballWindow: 0.3, // 300ms
        })
      },

      alignToCurrentVideoTime: (
        videoTimestamp: number,
        targetDataTimestamp?: number
      ) => {
        const { frames, saveSyncParams } = get()
        if (frames.length === 0) return

        let dataTime = targetDataTimestamp

        // Default to first frame if no specific target provided (Scene A)
        if (dataTime === undefined) {
          const firstFrame = frames[0]
          if (!firstFrame) return
          dataTime = firstFrame.timestamp
        }

        // T_data = T_video + Offset  =>  Offset = T_data - T_video

        const drift = get().driftRate
        const newOffset = dataTime - videoTimestamp * drift

        set({ syncOffset: newOffset })
        saveSyncParams()

        logger.info('Aligned sync', {
          video: videoTimestamp.toFixed(3),
          data: dataTime.toFixed(3),
          offset: newOffset.toFixed(3),
        })
      },
    }),
    { name: 'tracking-store' }
  )
)

/**
 * Subscribe the store to the three Rust-emitted AI tracking events for a
 * specific jobId. Old subscriptions are cleared first so a re-run of
 * startAITracking can't double-fire. Complete + Error events auto-cleanup
 * — that's the F8 leak fix: store self-manages, no useEffect needed.
 */
async function subscribeToAiTrackingEvents(
  jobId: string,
  set: (
    fn: (state: { aiTracking: AiTrackingSlice }) => {
      aiTracking: AiTrackingSlice
    }
  ) => void
): Promise<void> {
  cleanupAiTrackingListeners()

  const progress = await listen<AiTrackingProgressPayload>(
    'ai-tracking-progress',
    event => {
      if (event.payload.jobId !== jobId) return
      const total = event.payload.totalFrames
      const current = event.payload.currentFrame
      const pct = total > 0 ? Math.min(100, (current / total) * 100) : 0
      set(state => ({
        aiTracking: {
          ...state.aiTracking,
          currentFrame: current,
          totalFrames: total,
          progress: pct,
        },
      }))
    }
  )

  const complete = await listen<AiTrackingCompletePayload>(
    'ai-tracking-complete',
    event => {
      if (event.payload.jobId !== jobId) return
      set(state => ({
        aiTracking: {
          ...state.aiTracking,
          isRunning: false,
          progress: 100,
          totalFrames: event.payload.totalFrames,
          currentFrame: event.payload.totalFrames,
        },
      }))
      cleanupAiTrackingListeners()
    }
  )

  const errored = await listen<AiTrackingErrorPayload>(
    'ai-tracking-error',
    event => {
      if (event.payload.jobId && event.payload.jobId !== jobId) return
      set(state => ({
        aiTracking: {
          ...state.aiTracking,
          isRunning: event.payload.recoverable ?? false,
          error: event.payload.message,
        },
      }))
      if (event.payload.recoverable !== true) {
        cleanupAiTrackingListeners()
      }
    }
  )

  aiTrackingUnlistens = [progress, complete, errored]
}

function cleanupAiTrackingListeners(): void {
  for (const fn of aiTrackingUnlistens) {
    try {
      fn()
    } catch {
      // Listener cleanup is best-effort — Tauri unlisten can fail if the
      // backend already dropped the channel; nothing actionable here.
    }
  }
  aiTrackingUnlistens = []
}

type AiTrackingSlice = TrackingState['aiTracking']
