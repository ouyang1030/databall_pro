import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  commands,
  type GapInterval,
  type ProviderAnalysisData,
  type QueuedJob,
  type ProviderImportDiagnostics,
  type ProviderIdentityResolution,
  type ProviderImportOverrides,
  type Project,
  type StartAITrackingRequest,
  type TrackedPlayer,
  type TrackingExtent,
  type TrackingFrame,
} from '@/shared/types'
import { captureProjectGuard, useProjectStore } from './projectStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { getInterpolatedFrame } from '@/features/sync/utils/interpolation'
import {
  computeFormation,
  createFormationStabilizer,
  isFrameDead,
  type DetectFormation,
  type FormationPhaseMode,
  type FormationResult,
} from '@/features/pitch/utils/formation'
import {
  matchesAiTrackingEventScope,
  type AiTrackingEventScope,
} from '@/features/tracking-ai/utils/aiTrackingEvent'
import { FIFA_CODER_ID } from '@/features/annotation/utils/fifaRows'
import { useAnnotationStore } from './annotationStore'
import i18n from '@/i18n/config'
import { toast } from 'sonner'
import { emitMatchInputsChanged } from '@/lib/cross-window-sync'
import { logger } from '@/lib/logger'

// Module-level listener handles so live job subscriptions survive hot reloads.
// The generation prevents an awaited registration/cancel from an older task
// from cleaning up or overwriting the task that replaced it.
let aiTrackingGeneration = 0
let aiTrackingListeners: {
  generation: number
  unlistens: UnlistenFn[]
} | null = null

/**
 * Window indices with a load in flight. Module-level so concurrent render-tick
 * calls to `ensureWindowFor` cannot queue the same window twice.
 */
const pendingWindows = new Map<string, Promise<void>>()
let providerWindowProjectId: string | null = null
let providerWindowGeneration = 0
let formationStabilizer = createFormationStabilizer()

function activateProviderWindowScope(projectId: string | null): number {
  providerWindowGeneration += 1
  providerWindowProjectId = projectId
  pendingWindows.clear()
  formationStabilizer = createFormationStabilizer()
  return providerWindowGeneration
}

function providerWindowRequestKey(
  projectId: string,
  generation: number,
  index: number
): string {
  return `${projectId}:${generation}:${index}`
}

function isCurrentProviderWindowScope(
  projectId: string,
  generation: number
): boolean {
  return (
    providerWindowProjectId === projectId &&
    providerWindowGeneration === generation &&
    useProjectStore.getState().currentProject?.id === projectId
  )
}

interface AiTrackingProgressPayload extends AiTrackingEventScope {
  currentFrame: number
  totalFrames: number
}

interface AiTrackingCompletePayload extends AiTrackingEventScope {
  totalFrames: number
}

interface AiTrackingErrorPayload extends AiTrackingEventScope {
  message: string
  recoverable?: boolean
}

interface AiTrackingBackendPayload {
  provider: string
  fps: number
}

interface ProviderImportProgressPayload {
  datasetId: string
  stage: string
  completed: number
  total: number | null
  message: string
}

type StartAITrackingInput = Omit<
  StartAITrackingRequest,
  'jobId' | 'projectPath'
>

// Window-wide listener, kept outside `subscribeToAiTrackingEvents` because
// `ai-tracking-backend` carries no job id to scope it by. Registered when the
// first AI tracking job starts, and never removed.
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
    .catch(error => {
      logger.error('Failed to subscribe to AI tracking backend events', {
        error,
      })
    })
}

export type TrackingImportOutcome = 'imported' | 'unchanged' | 'failed'
export type TrackingImportPhase = 'idle' | 'importing' | 'refreshing'

/**
 * Resident tracking window, in seconds. Playback only needs the frames around
 * the playhead; at 25 Hz this is ~1,500 frames instead of a whole match.
 */
export const TRACKING_WINDOW_SEC = 60
/**
 * Fraction of the resident window the playhead may reach before the next
 * window is prefetched. 0.75 leaves ~15 s of wall clock for the load to land.
 */
const PREFETCH_THRESHOLD = 0.75
/** Windows kept resident: the current one plus its two neighbours. */
const MAX_RESIDENT_WINDOWS = 3

const windowIndexFor = (timestamp: number, origin: number) =>
  Math.floor((timestamp - origin) / TRACKING_WINDOW_SEC)

const windowRange = (index: number, origin: number) => ({
  start: origin + index * TRACKING_WINDOW_SEC,
  end: origin + (index + 1) * TRACKING_WINDOW_SEC,
})

/**
 * Whether `dataTime` lies in a part of the dataset whose window is not loaded.
 * Until it is, the resident frames belong to another part of the match.
 */
const isWindowMissing = (
  { extent, residentWindows }: TrackingState,
  dataTime: number
) =>
  extent !== null &&
  dataTime >= extent.startTimestamp &&
  dataTime <= extent.endTimestamp &&
  !residentWindows.includes(windowIndexFor(dataTime, extent.startTimestamp))

interface TrackingState {
  isImporting: boolean
  importPhase: TrackingImportPhase
  providerImportProgress: ProviderImportProgressPayload | null
  providerImportDiagnostics: ProviderImportDiagnostics | null
  isLoading: boolean
  error: string | null

  // Data Cache
  /**
   * Frames of the resident windows only, sorted by frame id. Never the whole
   * match — use `extent` for match-level questions and the provider commands
   * for whole-match aggregates.
   */
  frames: TrackingFrame[]
  /** Time span and frame count of the active dataset. */
  extent: TrackingExtent | null
  /** Window indices currently resident, most recently used last. */
  residentWindows: number[]
  /** A window load is in flight for a timestamp that is not resident yet. */
  isWindowLoading: boolean
  /** Distinct players in the active dataset, for the analysis dialogs. */
  trackedPlayers: TrackedPlayer[]
  gaps: GapInterval[]
  /** Provider tracking frames currently loaded for Pitch and analysis. */
  hasData: boolean
  /** Active project-level provider dataset; always separate from video AI rows. */
  hasImportedTrackingData: boolean
  /**
   * The project holds tracking rows from before the provider pipeline, which
   * this build cannot read. Distinguishes "re-import to fix this" from a
   * project that was simply never imported.
   */
  hasUnreadablePrePipelineTracking: boolean
  /** Names and canonical events for the active native provider dataset. */
  providerAnalysis: ProviderAnalysisData | null
  homeGkId: string | null
  awayGkId: string | null

  // Sync State
  syncOffset: number // seconds (Data Time = Video Time * driftRate + syncOffset)
  driftRate: number // default 1.0
  pitchFlipped: boolean
  showConvexHull: boolean
  showVoronoi: boolean
  showTrails: boolean
  showFormation: boolean
  showMarking: boolean
  showTeamCenter: boolean
  /** Sliding analysis window centred on the playhead, in seconds (10 / 20 / 30 / 60). */
  formationWindowSec: number
  /** Possession phase filter applied to formation detection. */
  formationPhaseMode: FormationPhaseMode
  /** Whether to draw average 2D role anchor rings beneath live formation lines. */
  showFormationAnchors: boolean
  formationResult: FormationResult | null

  aiTracking: {
    isRunning: boolean
    jobId: string | null
    projectId: string | null
    videoId: string | null
    progress: number
    currentFrame: number
    totalFrames: number
    backend: string | null
    etaSeconds: number | null
    error: string | null
    queue: QueuedJob[]
  }

  // Actions
  importTrackingData: (
    selectedPaths: string[],
    identityResolutions?: ProviderIdentityResolution[],
    overrides?: ProviderImportOverrides
  ) => Promise<TrackingImportOutcome>
  cancelProviderImport: () => Promise<void>
  /** Loads the dataset extent, roster and the first tracking window. */
  loadTrackingData: () => Promise<boolean>
  /** Ensures the window covering `dataTimestamp` is resident, prefetching ahead. */
  ensureWindowFor: (dataTimestamp: number) => Promise<void>
  loadGaps: () => Promise<void>
  saveSyncParams: () => Promise<void>
  alignToCurrentVideoTime: (
    videoTimestamp: number,
    targetDataTimestamp?: number
  ) => void
  setSyncOffset: (offset: number) => void
  setDriftRate: (rate: number) => void
  getFrameAtTime: (videoTimestamp: number) => TrackingFrame | null
  /** Surface a non-fatal reason AI tracking did not auto-start (e.g. the dense
   *  field track hasn't run yet), shown in the AI Tracking panel. */
  setAITrackingNotice: (message: string | null) => void
  startAITracking: (request: StartAITrackingInput) => Promise<string | null>
  cancelAITracking: (jobId?: string) => Promise<void>
  loadAITrackingQueue: () => Promise<void>
  reset: () => void
  initFromProject: (
    project: Pick<Project, 'syncOffsetMs' | 'driftRate' | 'projectDir'>
  ) => void
  setPitchFlipped: (flipped: boolean) => void
  setShowConvexHull: (show: boolean) => void
  setShowVoronoi: (show: boolean) => void
  setShowTrails: (show: boolean) => void
  setShowFormation: (show: boolean) => void
  setShowMarking: (show: boolean) => void
  setShowTeamCenter: (show: boolean) => void
  setFormationWindowSec: (seconds: number) => void
  setFormationPhaseMode: (mode: FormationPhaseMode) => void
  setShowFormationAnchors: (show: boolean) => void
  /**
   * Detects the formation around a video time without changing any state
   * except the caller's `stabilizer`. Returns `null` when no data is loaded
   * there, and `previous` when there is too little live play to judge.
   */
  detectFormationAt: DetectFormation
  /**
   * Re-detects the live formation around `videoTime`, or around the playhead
   * when omitted.
   */
  recomputeFormation: (videoTime?: number) => void
}

/**
 * Every resettable field, freshly built.
 *
 * A function rather than a constant so `reset()` cannot hand out the same
 * array and nested-object references the previous session was using. Declaring
 * the shape once is what keeps `reset()` honest: a field added to the store but
 * forgotten here would otherwise survive a reset and leak into the next project.
 */
function createInitialState() {
  return {
    isImporting: false,
    importPhase: 'idle' as TrackingImportPhase,
    providerImportProgress: null,
    providerImportDiagnostics: null,
    isLoading: false,
    error: null,
    frames: [],
    extent: null,
    residentWindows: [],
    isWindowLoading: false,
    trackedPlayers: [],
    gaps: [],
    hasData: false,
    hasImportedTrackingData: false,
    hasUnreadablePrePipelineTracking: false,
    providerAnalysis: null,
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
    formationPhaseMode: 'auto' as FormationPhaseMode,
    showFormationAnchors: false,
    formationResult: null,
    aiTracking: {
      isRunning: false,
      jobId: null,
      projectId: null,
      videoId: null,
      progress: 0,
      currentFrame: 0,
      totalFrames: 0,
      backend: null,
      etaSeconds: null,
      error: null,
      queue: [],
    },
  }
}

export const useTrackingStore = create<TrackingState>()(
  devtools(
    (set, get) => ({
      ...createInitialState(),

      reset: () => {
        const activeTracking = get().aiTracking
        nextAiTrackingGeneration()
        if (activeTracking.isRunning && activeTracking.jobId) {
          // Project teardown owns the active UI subscription. Stop the native
          // job too so it cannot occupy the single runner slot after the next
          // project opens. The reset itself remains synchronous.
          void commands.cancelAiTracking(activeTracking.jobId).catch(error => {
            logger.warn('Failed to cancel AI tracking during reset', { error })
          })
        }
        activateProviderWindowScope(null)
        set(createInitialState())
      },

      importTrackingData: async (
        selectedPaths: string[],
        identityResolutions: ProviderIdentityResolution[] = [],
        overrides: ProviderImportOverrides = { homeTeam: null, awayTeam: null }
      ) => {
        const project = useProjectStore.getState().currentProject
        if (!project) {
          set({ error: 'No project open' })
          return 'failed'
        }

        set({
          isImporting: true,
          importPhase: 'importing',
          providerImportProgress: null,
          providerImportDiagnostics: null,
          error: null,
        })
        let unlistenProgress: UnlistenFn | null = null
        const inProject = captureProjectGuard()
        try {
          unlistenProgress = await listen<ProviderImportProgressPayload>(
            'provider-import-progress',
            event => {
              if (inProject()) set({ providerImportProgress: event.payload })
            }
          )
          // Every source — CSV import included — goes through the provider
          // bundle importer, so there is no boolean-returning fallback to
          // branch on. The old `typeof` guard silently routed nothing.
          if (!inProject()) return 'failed'
          const result = await commands.importProviderBundle(
            project,
            selectedPaths,
            identityResolutions,
            overrides
          )
          if (!inProject()) return 'failed'
          if (result.status === 'error') {
            logger.error('Failed to import tracking data', {
              error: result.error,
            })
            set({
              isImporting: false,
              importPhase: 'idle',
              providerImportProgress: null,
              error: result.error.message,
            })
            return 'failed'
          }
          const imported = result.data.imported
          if (imported) {
            emitMatchInputsChanged({
              kind: 'dataset',
              projectId: project.id,
              projectDir: project.projectDir,
            })
          }
          const diagnostics = result.data.diagnostics
          set({ importPhase: 'refreshing' })
          // Keep import status visible until Pitch has swapped to the refreshed
          // provider frames; otherwise replacement briefly reports success
          // while the old dataset is still rendered.
          const loaded = await get().loadTrackingData()
          if (!inProject()) return 'failed'
          if (!loaded) {
            set({
              isImporting: false,
              importPhase: 'idle',
              providerImportProgress: null,
            })
            return 'failed'
          }
          set({
            isImporting: false,
            importPhase: 'idle',
            providerImportProgress: null,
            providerImportDiagnostics: diagnostics,
          })
          // Only surface the post-import data-quality summary when something
          // actually changed — re-picking an unchanged file shouldn't reopen it.
          if (imported) {
            useUIStore.getState().setDataQualityOpen(true)
          }
          return imported ? 'imported' : 'unchanged'
        } catch (error) {
          if (!inProject()) return 'failed'
          logger.error('Failed to import tracking data', { error })
          set({
            isImporting: false,
            importPhase: 'idle',
            providerImportProgress: null,
            error: String(error),
          })
          return 'failed'
        } finally {
          unlistenProgress?.()
        }
      },

      cancelProviderImport: async () => {
        const datasetId = get().providerImportProgress?.datasetId
        if (!datasetId) return
        try {
          const result = await commands.cancelProviderImport(datasetId)
          if (result.status === 'error') {
            set({ error: result.error.message })
          }
        } catch (error) {
          logger.error('Failed to cancel provider import', { error })
          set({ error: String(error) })
        }
      },

      loadGaps: async () => {
        const project = useProjectStore.getState().currentProject
        if (!project) return
        const projectId = project.id
        const inProject = captureProjectGuard()
        const generation = providerWindowGeneration
        try {
          const result = await commands.detectDataGaps(projectId)
          if (result.status === 'error') {
            throw new Error(result.error.message)
          }
          if (inProject() && generation === providerWindowGeneration) {
            set({ gaps: result.data })
          }
        } catch (error) {
          if (!inProject() || generation !== providerWindowGeneration) return
          logger.error('Failed to load gaps', { error })
          set({ error: String(error) })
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

          if (result.status === 'error') {
            throw new Error(result.error.message)
          }
          const current = useProjectStore.getState().currentProject
          const changed =
            current?.syncOffsetMs !== offsetMs ||
            current?.driftRate !== driftRate
          if (changed) {
            emitMatchInputsChanged({
              kind: 'clock',
              projectDir: project.projectDir,
              projectId: project.id,
              syncOffsetMs: result.data.syncOffsetMs,
              driftRate: result.data.driftRate,
            })
          }
          if (
            current?.id !== project.id ||
            current.projectDir !== project.projectDir
          )
            return
          useProjectStore.getState().setCurrentProject(result.data)
          logger.info('Saved sync params', { offsetMs, driftRate })
          // FIFA's timeline stays where its import placed it.
          const hasFifa = useAnnotationStore
            .getState()
            .annotations.some(
              a => a.projectId === project.id && a.coderId === FIFA_CODER_ID
            )
          if (changed && hasFifa)
            toast.info(i18n.t('sync.fifaReminder'), { duration: 10_000 })
        } catch (error) {
          logger.error('Failed to save sync params', { error })
          set({ error: String(error) })
        }
      },

      initFromProject: project => {
        // Restore the per-project pitch flip preference (defaults to false).
        const flipped =
          useProjectStore.getState().pitchFlippedByProject[
            project.projectDir
          ] ?? false
        set({
          syncOffset: project.syncOffsetMs / 1000.0,
          driftRate:
            Number.isFinite(project.driftRate) && project.driftRate > 0
              ? project.driftRate
              : 1,
          pitchFlipped: flipped,
        })
      },

      loadTrackingData: async () => {
        const project = useProjectStore.getState().currentProject
        if (!project) return false
        const loadGeneration = activateProviderWindowScope(project.id)

        const openedAt = performance.now()
        set({ isLoading: true, error: null, gaps: [] })
        try {
          // Sync offset initialization is now handled explicitly via initFromProject
          // to avoid overwriting user changes during re-imports or data updates.

          // Trigger gap loading sequentially to avoid DB contention
          await get().loadGaps()
          if (!isCurrentProviderWindowScope(project.id, loadGeneration)) {
            return false
          }

          // Critical path: only what Pitch needs to draw. The roster, canonical
          // events and goalkeeper identities feed dialogs and overlays, so they
          // load after the first frame rather than delaying it.
          const extentResult = await commands.loadTrackingExtent(project.id)
          if (!isCurrentProviderWindowScope(project.id, loadGeneration)) {
            return false
          }
          if (extentResult.status === 'error') {
            throw new Error(extentResult.error.message)
          }
          const extent = extentResult.data
          const hasImported = extent !== null && extent.frameCount > 0
          set({
            frames: [],
            residentWindows: [],
            isWindowLoading: false,
            providerAnalysis: null,
            trackedPlayers: [],
            homeGkId: null,
            awayGkId: null,
            formationResult: null,
            hasUnreadablePrePipelineTracking: false,
            extent,
            hasData: hasImported,
            hasImportedTrackingData: hasImported,
            isLoading: false,
          })

          // Only worth asking when the panel would otherwise be blank, and it
          // must not delay the first frame — hence after the set() above.
          if (!hasImported) {
            void commands
              .hasUnreadablePrePipelineTracking(project.id)
              .then(result => {
                if (!isCurrentProviderWindowScope(project.id, loadGeneration)) {
                  return
                }
                if (result.status === 'error') {
                  throw new Error(result.error.message)
                }
                set({ hasUnreadablePrePipelineTracking: result.data })
              })
              .catch(error => {
                if (!isCurrentProviderWindowScope(project.id, loadGeneration))
                  return
                logger.warn('Failed to inspect legacy tracking rows', { error })
                set({ error: String(error) })
              })
          }

          // Warm the first window so Pitch renders immediately after opening.
          if (extent) await get().ensureWindowFor(extent.startTimestamp)
          if (!isCurrentProviderWindowScope(project.id, loadGeneration)) {
            return false
          }
          logger.info('Tracking ready for first frame', {
            elapsedMs: Math.round(performance.now() - openedAt),
            datasetFrames: extent?.frameCount ?? 0,
            residentFrames: get().frames.length,
          })

          void (async () => {
            const [analysisResult, playersResult, goalkeeperResult] =
              await Promise.all([
                commands.loadActiveProviderAnalysisData(project.id),
                commands.loadTrackedPlayers(project.id),
                commands.loadTrackedGoalkeepers(project.id),
              ])
            if (!isCurrentProviderWindowScope(project.id, loadGeneration)) {
              return
            }
            if (analysisResult.status === 'error') {
              throw new Error(analysisResult.error.message)
            }
            if (playersResult.status === 'error') {
              throw new Error(playersResult.error.message)
            }
            if (goalkeeperResult.status === 'error') {
              throw new Error(goalkeeperResult.error.message)
            }
            set({
              providerAnalysis: analysisResult.data,
              trackedPlayers: playersResult.data,
              homeGkId: goalkeeperResult.data.homePlayerId,
              awayGkId: goalkeeperResult.data.awayPlayerId,
            })
            if (get().showFormation) get().recomputeFormation()
            logger.info('Tracking metadata ready', {
              elapsedMs: Math.round(performance.now() - openedAt),
            })
          })().catch(error => {
            if (!isCurrentProviderWindowScope(project.id, loadGeneration)) {
              return
            }
            logger.error('Failed to load tracking metadata', { error })
            set({ error: String(error) })
            toast.error(i18n.t('pitch.import.metadataFailed'), {
              action: {
                label: i18n.t('about.retry'),
                onClick: () => {
                  if (isCurrentProviderWindowScope(project.id, loadGeneration))
                    void get().loadTrackingData()
                },
              },
            })
          })

          // Whole-table diagnostics run after the first window so they cannot
          // delay the first frame.
          void commands
            .logTrackingDiagnostics(project.id)
            .then(result => {
              if (result.status === 'error') {
                throw new Error(result.error.message)
              }
            })
            .catch(error =>
              logger.warn('Failed to log tracking diagnostics', { error })
            )
          return true
        } catch (error) {
          if (!isCurrentProviderWindowScope(project.id, loadGeneration)) {
            return false
          }
          logger.error('Failed to load tracking data', { error })
          set({ isLoading: false, error: String(error) })
          return false
        }
      },

      ensureWindowFor: async (dataTimestamp: number) => {
        const { extent, residentWindows } = get()
        if (!extent) return
        const projectId = useProjectStore.getState().currentProject?.id
        if (!projectId) return
        const requestGeneration =
          providerWindowProjectId === projectId
            ? providerWindowGeneration
            : activateProviderWindowScope(projectId)
        const origin = extent.startTimestamp
        const current = windowIndexFor(dataTimestamp, origin)

        // Prefetch the neighbour the playhead is heading towards once it passes
        // the threshold, so the load lands before the window runs out. Windows
        // outside the dataset are never requested.
        const lastIndex = windowIndexFor(extent.endTimestamp, origin)
        const offset = (dataTimestamp - origin) / TRACKING_WINDOW_SEC - current
        const wanted = [current]
        if (offset > PREFETCH_THRESHOLD) wanted.push(current + 1)
        else if (offset < 1 - PREFETCH_THRESHOLD) wanted.push(current - 1)

        const needed = wanted.filter(index => index >= 0 && index <= lastIndex)
        const missing = needed.filter(
          index =>
            !residentWindows.includes(index) &&
            !pendingWindows.has(
              providerWindowRequestKey(projectId, requestGeneration, index)
            )
        )
        if (missing.length === 0) {
          await Promise.all(
            needed.map(index =>
              pendingWindows.get(
                providerWindowRequestKey(projectId, requestGeneration, index)
              )
            )
          )
          return
        }
        const currentIsMissing = missing.includes(current)
        if (currentIsMissing) set({ isWindowLoading: true })
        const operation = (async () => {
          try {
            const loaded = await Promise.all(
              missing.map(async index => {
                const { start, end } = windowRange(index, origin)
                const result = await commands.loadTrackingWindow(
                  projectId,
                  start,
                  end
                )
                return { index, result }
              })
            )
            if (!isCurrentProviderWindowScope(projectId, requestGeneration)) {
              return
            }

            // A seek during the load may have moved the playhead away; only keep
            // windows that are still wanted.
            const state = get()
            const keep = new Set(state.residentWindows)
            const byIndex = new Map<number, TrackingFrame[]>()
            for (const frame of state.frames) {
              const index = windowIndexFor(frame.timestamp, origin)
              const bucket = byIndex.get(index) ?? []
              bucket.push(frame)
              byIndex.set(index, bucket)
            }
            for (const { index, result } of loaded) {
              if (result.status === 'error') {
                throw new Error(
                  `Failed to load tracking window ${index}: ${result.error.message}`
                )
              }
              byIndex.set(index, result.data.frames)
              keep.add(index)
            }

            // Evict the windows furthest from the playhead.
            const retained = [...keep]
              .sort(
                (a, b) => Math.abs(a - current) - Math.abs(b - current) || a - b
              )
              .slice(0, MAX_RESIDENT_WINDOWS)
            const retainedSet = new Set(retained)
            const frames = retained
              .flatMap(index => byIndex.get(index) ?? [])
              .filter(
                (frame, position, all) =>
                  all.findIndex(other => other.frameId === frame.frameId) ===
                  position
              )
              .sort((a, b) => a.timestamp - b.timestamp)

            set({
              frames,
              residentWindows: [...retainedSet],
              isWindowLoading: false,
            })
          } catch (error) {
            if (!isCurrentProviderWindowScope(projectId, requestGeneration)) {
              return
            }
            logger.error('Failed to load tracking window', { error })
            set({ isWindowLoading: false, error: String(error) })
            throw error
          } finally {
            for (const index of missing) {
              pendingWindows.delete(
                providerWindowRequestKey(projectId, requestGeneration, index)
              )
            }
          }
        })()
        for (const index of missing) {
          pendingWindows.set(
            providerWindowRequestKey(projectId, requestGeneration, index),
            operation
          )
        }
        await Promise.all([
          operation,
          ...needed
            .filter(index => !missing.includes(index))
            .map(index =>
              pendingWindows.get(
                providerWindowRequestKey(projectId, requestGeneration, index)
              )
            ),
        ])
      },

      setSyncOffset: offset => set({ syncOffset: offset }),
      setDriftRate: rate => {
        if (Number.isFinite(rate) && rate > 0) set({ driftRate: rate })
      },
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
        formationStabilizer = createFormationStabilizer()
        set({ formationWindowSec: Math.max(5, seconds) })
        if (get().showFormation) get().recomputeFormation()
      },
      setFormationPhaseMode: mode => {
        formationStabilizer = createFormationStabilizer()
        set({ formationPhaseMode: mode })
        if (get().showFormation) get().recomputeFormation()
      },
      setShowFormationAnchors: show => set({ showFormationAnchors: show }),
      setShowFormation: show => {
        set({ showFormation: show })
        // Compute on enable so the overlay never renders a stale result.
        if (show) get().recomputeFormation()
      },
      setShowMarking: show => set({ showMarking: show }),
      setShowTeamCenter: show => set({ showTeamCenter: show }),

      detectFormationAt: (videoTime, stabilizer, previous) => {
        const state = get()
        const { frames, homeGkId, awayGkId } = state
        const { formationWindowSec, formationPhaseMode } = state
        const dataTime = videoTime * state.driftRate + state.syncOffset
        // After a seek the resident frames still belong to the old position.
        // Detecting on them would also make that shape the incumbent here.
        if (isWindowMissing(state, dataTime)) return null

        // Window the frames around the requested time. When filtering by
        // possession phase (IP / OOP), allow a wider fallback span inside the
        // resident window so brief turnovers still retain enough samples.
        const primaryHalf =
          Math.min(Math.max(5, formationWindowSec), TRACKING_WINDOW_SEC) / 2
        const outerHalf =
          formationPhaseMode === 'all'
            ? primaryHalf
            : Math.min(
                Math.max(formationWindowSec * 2, 40),
                TRACKING_WINDOW_SEC
              ) / 2
        let windowed = frames.filter(
          f =>
            f.timestamp >= dataTime - outerHalf &&
            f.timestamp <= dataTime + outerHalf
        )
        if (windowed.length === 0) return null
        // Low-rate data: use every resident frame.
        if (windowed.length < 10) windowed = frames

        // Exclude dead-ball frames so the averaged shape reflects only in-play
        // structure. If too little live play remains, keep the last in-play
        // result rather than computing a meaningless dead-ball shape.
        const alive = windowed.filter(f => !isFrameDead(f))
        if (alive.length < 10) return previous

        try {
          return computeFormation(alive, {
            homeGkId,
            awayGkId,
            maxSamples: 200,
            maxIterations: 6,
            phaseMode: formationPhaseMode,
            referenceTime: dataTime,
            primaryWindowHalfSec: primaryHalf,
            stabilizer,
          })
        } catch (error) {
          logger.error('Failed to compute formation', { error })
          return null
        }
      },

      recomputeFormation: videoTime => {
        const time =
          videoTime ?? document.querySelector('video')?.currentTime ?? 0
        const { detectFormationAt, formationResult } = get()
        set({
          formationResult: detectFormationAt(
            time,
            formationStabilizer,
            formationResult
          ),
        })
      },

      setAITrackingNotice: (message: string | null) =>
        set(state => ({
          aiTracking: { ...state.aiTracking, error: message },
        })),

      startAITracking: async (request: StartAITrackingInput) => {
        const projectAtStart = useProjectStore.getState().currentProject
        const inProject = captureProjectGuard()
        if (!projectAtStart || projectAtStart.id !== request.projectId) {
          logger.error('Refusing AI tracking for a project that is not open', {
            projectId: request.projectId,
          })
          return null
        }
        const active = get().aiTracking
        if (active.isRunning) {
          return active.projectId === request.projectId &&
            active.videoId === request.videoId
            ? active.jobId
            : null
        }
        // Register the backend listener before the Rust command starts the
        // job: the backend event fires as soon as the model has loaded, and
        // the first job of the session must not miss it.
        ensureBackendListener(set)
        const jobId = crypto.randomUUID()
        const eventScope: AiTrackingEventScope = {
          jobId,
          projectId: request.projectId,
          videoId: request.videoId,
        }
        const generation = nextAiTrackingGeneration()
        set(state => ({
          aiTracking: {
            ...state.aiTracking,
            isRunning: true,
            jobId,
            projectId: request.projectId,
            videoId: request.videoId,
            progress: 0,
            currentFrame: 0,
            totalFrames: 0,
            error: null,
          },
        }))
        try {
          // Install all listeners before starting Rust. The client-allocated
          // job id lets them filter exactly even if a tiny clip completes
          // before the command promise resolves.
          const subscribed = await subscribeToAiTrackingEvents(
            eventScope,
            generation,
            set
          )
          if (
            !subscribed ||
            !isCurrentAiTrackingGeneration(generation, eventScope)
          ) {
            return null
          }
          if (!inProject()) {
            throw new Error('Project changed before AI tracking started')
          }
          const result = await commands.startAiTracking({
            ...request,
            jobId,
            projectPath: projectAtStart.projectDir,
          })
          if (result.status === 'error') {
            throw new Error(result.error.message)
          }
          if (!isCurrentAiTrackingGeneration(generation, eventScope)) {
            void commands.cancelAiTracking(jobId)
            return null
          }
          await get().loadAITrackingQueue()
          return isCurrentAiTrackingGeneration(generation, eventScope)
            ? jobId
            : null
        } catch (error) {
          cleanupAiTrackingListeners(generation)
          logger.error('Failed to start AI tracking', { error })
          if (!isCurrentAiTrackingGeneration(generation, eventScope)) {
            return null
          }
          set(state => ({
            aiTracking: {
              ...state.aiTracking,
              isRunning: false,
              jobId: null,
              projectId: null,
              videoId: null,
              error: String(error),
            },
          }))
          return null
        }
      },

      cancelAITracking: async (jobId?: string) => {
        const active = get().aiTracking
        const targetJobId = jobId ?? active.jobId
        if (!targetJobId) return
        const ownsCurrentTask = active.jobId === targetJobId
        const cancelGeneration = ownsCurrentTask
          ? nextAiTrackingGeneration()
          : aiTrackingGeneration
        if (ownsCurrentTask) {
          set(state => ({
            aiTracking: {
              ...state.aiTracking,
              isRunning: false,
              jobId: null,
              projectId: null,
              videoId: null,
            },
          }))
        }
        const result = await commands.cancelAiTracking(targetJobId)
        if (result.status === 'error') {
          if (ownsCurrentTask && aiTrackingGeneration === cancelGeneration) {
            set(state => ({
              aiTracking: {
                ...state.aiTracking,
                error: result.error.message,
              },
            }))
          } else {
            logger.warn('Failed to cancel stale AI tracking job', {
              jobId: targetJobId,
              error: result.error.message,
            })
          }
          return
        }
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

        // Apply Sync Formula: T_data = (T_video * Drift) + Offset
        // syncOffset is in seconds
        const targetTime = videoTimestamp * driftRate + syncOffset

        // Playback and scrubbing both come through here, so this is where the
        // resident window is kept ahead of the playhead. Fire-and-forget: the
        // next tick renders the frames once they land.
        void get()
          .ensureWindowFor(targetTime)
          .catch(() => {
            // ensureWindowFor records the error in the store for the UI.
          })
        // Interpolation clamps to the nearest loaded frame outside its input
        // range. A seek into an unloaded window must not show the old window's
        // players while that request is still pending.
        if (isWindowMissing(get(), targetTime)) return null
        if (frames.length === 0) return null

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
        const { extent, saveSyncParams } = get()
        if (!extent) return

        // Default to the dataset start if no specific target provided (Scene A).
        // Reading the extent avoids depending on which window is resident.
        const dataTime = targetDataTimestamp ?? extent.startTimestamp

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
 * startAITracking can't double-fire. Complete + Error events auto-cleanup,
 * so listeners don't leak: store self-manages, no useEffect needed.
 */
async function subscribeToAiTrackingEvents(
  scope: AiTrackingEventScope,
  generation: number,
  set: (
    fn: (state: { aiTracking: AiTrackingSlice }) => {
      aiTracking: AiTrackingSlice
    }
  ) => void
): Promise<boolean> {
  const registered: UnlistenFn[] = []
  try {
    registered.push(
      await listen<AiTrackingProgressPayload>('ai-tracking-progress', event => {
        if (
          !isCurrentAiTrackingGeneration(generation, scope) ||
          !matchesAiTrackingEventScope(event.payload, scope)
        )
          return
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
      })
    )
    registered.push(
      await listen<AiTrackingCompletePayload>('ai-tracking-complete', event => {
        if (
          !isCurrentAiTrackingGeneration(generation, scope) ||
          !matchesAiTrackingEventScope(event.payload, scope)
        )
          return
        set(state => ({
          aiTracking: {
            ...state.aiTracking,
            isRunning: false,
            progress: 100,
            totalFrames: event.payload.totalFrames,
            currentFrame: event.payload.totalFrames,
          },
        }))
        cleanupAiTrackingListeners(generation)
      })
    )
    registered.push(
      await listen<AiTrackingErrorPayload>('ai-tracking-error', event => {
        if (
          !isCurrentAiTrackingGeneration(generation, scope) ||
          !matchesAiTrackingEventScope(event.payload, scope)
        )
          return
        set(state => ({
          aiTracking: {
            ...state.aiTracking,
            // Recoverable means "a new attempt may succeed", not that this
            // native run continues after emitting its terminal Error.
            isRunning: false,
            error: event.payload.message,
          },
        }))
        cleanupAiTrackingListeners(generation)
      })
    )
    if (!isCurrentAiTrackingGeneration(generation, scope)) {
      for (const unlisten of registered) unlisten()
      return false
    }
    aiTrackingListeners = { generation, unlistens: registered }
    return true
  } catch (error) {
    for (const unlisten of registered) {
      try {
        unlisten()
      } catch {
        // Preserve the original listener-registration failure.
      }
    }
    throw error
  }
}

/** Start a new AI-tracking generation: every older task's listeners and
 *  pending awaits become stale. Returns the new generation. */
function nextAiTrackingGeneration(): number {
  aiTrackingGeneration += 1
  cleanupAiTrackingListeners()
  return aiTrackingGeneration
}

function isCurrentAiTrackingGeneration(
  generation: number,
  scope: AiTrackingEventScope
): boolean {
  const active = useTrackingStore.getState().aiTracking
  return (
    aiTrackingGeneration === generation &&
    active.jobId === scope.jobId &&
    active.projectId === scope.projectId &&
    active.videoId === scope.videoId
  )
}

function cleanupAiTrackingListeners(generation?: number): void {
  if (
    !aiTrackingListeners ||
    (generation !== undefined && aiTrackingListeners.generation !== generation)
  ) {
    return
  }
  for (const fn of aiTrackingListeners.unlistens) {
    try {
      fn()
    } catch {
      // Listener cleanup is best-effort — Tauri unlisten can fail if the
      // backend already dropped the channel; nothing actionable here.
    }
  }
  aiTrackingListeners = null
}

type AiTrackingSlice = TrackingState['aiTracking']
