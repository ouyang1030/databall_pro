import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { open, save } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import {
  commands,
  type ProviderBundlePreflight,
  type ProviderIdentityCandidate,
  type ProviderIdentityResolution,
  type ProviderImportOverrides,
} from '@/lib/tauri-bindings'
import { Button } from '@/components/ui/button'
import {
  captureProjectGuard,
  useProjectStore,
} from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import {
  AlertTriangle,
  Loader2,
  Upload,
  RefreshCw,
  Hexagon,
  LayoutGrid,
  Zap,
  Network,
  Shield,
  Copy,
  Palette,
  Film,
  Settings,
  Pencil,
} from 'lucide-react'
import {
  formatProviderKind,
  providerTeamLabel,
} from '@/features/analysis/utils/providerLabels'
import type {
  FormationPhaseMode,
  ResolvedFormationPhase,
} from '../utils/formation'
import { usePitchExportStore } from '../stores/usePitchExportStore'
import {
  computeTimeRange,
  getAnimationFrameCount,
  makePitchAnimationFrameDir,
  PitchAnimationCancelledError,
  writePitchAnimationFrames,
  type AnimationExportProgress,
} from '../utils/animationExport'
import { PitchAnimationExportDialog } from './PitchAnimationExportDialog'
import { FifaTimelineSelection } from './FifaTimelineSelection'
import {
  defaultTimelineChoice,
  timelineRequest,
  undecidedTeams,
  type FifaTimelineChoice,
  type FifaTimelineRequest,
} from '../utils/fifaTimeline'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { FIFA_CODER_ID } from '@/features/annotation/utils/fifaRows'
import { toast } from 'sonner'
import { logger } from '@/lib/logger'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { TwoBarsIcon } from './TwoBarsIcon'
import { PitchCanvas, type PitchCanvasRef } from './PitchCanvas'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { SyncControls } from '@/features/sync/components/SyncControls'
import { CodeWindowPanel } from '@/features/codewindow/components/CodeWindowPanel'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'
import { usePreferences, useUpdatePreferences } from '@/services/preferences'
import {
  DEFAULT_PITCH_APPEARANCE,
  isPitchAppearance,
  togglePitchAppearance,
  type PitchAppearance,
} from '../pitchPalette'

type DragState = 'idle' | 'accept' | 'reject'

// `json` and `zip` carry FIFA events, metadata and tracking.
const PROVIDER_EXTENSIONS = new Set(['csv', 'xml', 'dat', 'txt', 'json', 'zip'])

/**
 * A provider file, or a folder for the importer to search. A folder has no
 * real extension even when its name holds a dot (`Match 2026.01.01`): a real
 * extension has a letter and no space.
 */
function isProviderPath(p: string) {
  const leaf = fileNameFromPath(p)
  const dot = leaf.lastIndexOf('.')
  if (dot === -1) return true
  const ext = leaf.slice(dot + 1).toLowerCase()
  return PROVIDER_EXTENSIONS.has(ext) || !/^[a-z0-9]*[a-z][a-z0-9]*$/.test(ext)
}

function fileNameFromPath(path: string) {
  return path.split(/[/\\]/).pop() ?? path
}

function groupIdentityCandidates(candidates: ProviderIdentityCandidate[]) {
  const groups = new Map<string, ProviderIdentityCandidate[]>()
  for (const candidate of candidates) {
    const group = groups.get(candidate.leftPlayerId) ?? []
    group.push(candidate)
    groups.set(candidate.leftPlayerId, group)
  }
  return [...groups.entries()].map(([leftPlayerId, options]) => ({
    leftPlayerId,
    options,
  }))
}

/** Assumed clip length when the <video> element reports none yet. */
const DEFAULT_EXPORT_DURATION_SEC = 60

interface VideoTimeline {
  currentTime: number
  maxDuration: number
  wasPlaying: boolean
}

/**
 * Reads the playhead straight off the DOM, because the pitch overlay is driven
 * imperatively from the same element rather than from playback store state.
 * Call this from an event handler — never while rendering.
 */
function readVideoTimeline(): VideoTimeline {
  const video = document.querySelector('video')
  return {
    currentTime: video?.currentTime ?? 0,
    maxDuration: video?.duration || DEFAULT_EXPORT_DURATION_SEC,
    wasPlaying: Boolean(video && !video.paused),
  }
}

/**
 * PitchPanel - 2D pitch visualization with tracking data.
 * When the Code Window is embedded, the panel splits vertically:
 * Code Window on top, pitch on bottom, with a draggable handle (0–100%).
 *
 * Supports drag-and-drop of CSV tracking data files directly onto the panel.
 */
export function PitchPanel() {
  const { t } = useTranslation()
  const isImporting = useTrackingStore(state => state.isImporting)
  const isWindowLoading = useTrackingStore(state => state.isWindowLoading)
  const importPhase = useTrackingStore(state => state.importPhase)
  const providerImportProgress = useTrackingStore(
    state => state.providerImportProgress
  )
  const importTrackingData = useTrackingStore(state => state.importTrackingData)
  const cancelProviderImport = useTrackingStore(
    state => state.cancelProviderImport
  )
  const error = useTrackingStore(state => state.error)
  const hasUnreadablePrePipelineTracking = useTrackingStore(
    state => state.hasUnreadablePrePipelineTracking
  )
  const hasImportedTrackingData = useTrackingStore(
    state => state.hasImportedTrackingData
  )
  const providerFrameCount = useTrackingStore(
    state => state.extent?.frameCount ?? 0
  )
  const pitchFlipped = useTrackingStore(state => state.pitchFlipped)
  const setPitchFlipped = useTrackingStore(state => state.setPitchFlipped)
  const showConvexHull = useTrackingStore(state => state.showConvexHull)
  const setShowConvexHull = useTrackingStore(state => state.setShowConvexHull)
  const showVoronoi = useTrackingStore(state => state.showVoronoi)
  const setShowVoronoi = useTrackingStore(state => state.setShowVoronoi)
  const showTrails = useTrackingStore(state => state.showTrails)
  const setShowTrails = useTrackingStore(state => state.setShowTrails)
  const showFormation = useTrackingStore(state => state.showFormation)
  const setShowFormation = useTrackingStore(state => state.setShowFormation)
  const formationPhaseMode = useTrackingStore(state => state.formationPhaseMode)
  const setFormationPhaseMode = useTrackingStore(
    state => state.setFormationPhaseMode
  )
  const formationWindowSec = useTrackingStore(state => state.formationWindowSec)
  const setFormationWindowSec = useTrackingStore(
    state => state.setFormationWindowSec
  )
  const showFormationAnchors = useTrackingStore(
    state => state.showFormationAnchors
  )
  const setShowFormationAnchors = useTrackingStore(
    state => state.setShowFormationAnchors
  )
  const formationResult = useTrackingStore(state => state.formationResult)
  const providerAnalysis = useTrackingStore(state => state.providerAnalysis)
  const showMarking = useTrackingStore(state => state.showMarking)
  const setShowMarking = useTrackingStore(state => state.setShowMarking)
  const showTeamCenter = useTrackingStore(state => state.showTeamCenter)
  const setShowTeamCenter = useTrackingStore(state => state.setShowTeamCenter)
  const codeWindowEmbedded = useUIStore(state => state.codeWindowEmbedded)
  const { data: preferences } = usePreferences()
  const updatePreferences = useUpdatePreferences()

  const currentProjectId = useProjectStore(state => state.currentProject?.id)
  const projectEpoch = useProjectStore(state => state.projectEpoch)
  // FIFA timelines are placed through the synchronization.
  const videoSynchronized = useProjectStore(
    state => (state.currentProject?.syncOffsetMs ?? 0) !== 0
  )
  const otherCoderAnnotations = useAnnotationStore(
    state => state.annotations.filter(a => a.coderId !== FIFA_CODER_ID).length
  )
  const [editableHomeTeam, setEditableHomeTeam] = useState<string>('')
  const [editableAwayTeam, setEditableAwayTeam] = useState<string>('')
  const [isEditingTeams, setIsEditingTeams] = useState<boolean>(false)
  const [formationPopoverOpen, setFormationPopoverOpen] =
    useState<boolean>(false)
  const formationHoverOpenTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null)
  const formationHoverCloseTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null)

  const clearFormationHoverTimers = () => {
    if (formationHoverOpenTimerRef.current !== null) {
      clearTimeout(formationHoverOpenTimerRef.current)
      formationHoverOpenTimerRef.current = null
    }
    if (formationHoverCloseTimerRef.current !== null) {
      clearTimeout(formationHoverCloseTimerRef.current)
      formationHoverCloseTimerRef.current = null
    }
  }

  useEffect(() => {
    return () => {
      if (formationHoverOpenTimerRef.current !== null) {
        clearTimeout(formationHoverOpenTimerRef.current)
      }
      if (formationHoverCloseTimerRef.current !== null) {
        clearTimeout(formationHoverCloseTimerRef.current)
      }
    }
  }, [])

  const panelRef = useRef<HTMLDivElement>(null)
  const [dragState, setDragState] = useState<DragState>('idle')
  const [selection, setPendingSelection] = useState<{
    epoch: number
    paths: string[]
    preflight: ProviderBundlePreflight
  } | null>(null)
  const pendingSelection = selection?.epoch === projectEpoch ? selection : null
  const [identitySelections, setIdentitySelections] = useState<
    Record<string, string>
  >({})
  const [timelineChoice, setTimelineChoice] =
    useState<FifaTimelineChoice | null>(null)
  const [optimisticPitchAppearance, setOptimisticPitchAppearance] =
    useState<PitchAppearance | null>(null)
  // Track how many drag-enter events we've seen so leave only clears on final exit
  const dragDepth = useRef(0)

  const persistedPitchAppearance = isPitchAppearance(
    preferences?.pitch_appearance
  )
    ? preferences.pitch_appearance
    : DEFAULT_PITCH_APPEARANCE
  const pitchAppearance = optimisticPitchAppearance ?? persistedPitchAppearance

  const importFifaTimeline = async (request: FifaTimelineRequest) => {
    const project = useProjectStore.getState().currentProject
    if (!project) return
    const { fps, duration } = usePlaybackStore.getState()
    try {
      const result = await useAnnotationStore
        .getState()
        .importFifaTimeline(project.projectDir, request.path, {
          kinds: request.kinds,
          teams: request.teams,
          videoFps: fps,
          videoDurationS: duration,
        })
      const details = [
        t('pitch.fifaTimeline.matched', {
          share: Math.round(
            (100 * result.matchedLabels) / Math.max(1, result.playerLabels)
          ),
        }),
        result.outsideVideo > 0 &&
          t('pitch.fifaTimeline.outside', { count: result.outsideVideo }),
        !result.frameIndex && t('pitch.fifaTimeline.noFrameIndex'),
      ].filter(Boolean)
      toast.success(
        t('pitch.fifaTimeline.imported', { count: result.created.length }),
        { description: details.join(' · ') }
      )
    } catch (error) {
      logger.error('FIFA timeline import failed', { error })
      toast.error(
        t('pitch.fifaTimeline.failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      )
    }
  }

  const importAndReport = async (
    paths: string[],
    identityResolutions: ProviderIdentityResolution[] = [],
    overrides?: ProviderImportOverrides,
    timeline: FifaTimelineRequest | null = null
  ) => {
    const inProject = captureProjectGuard()
    const outcome = await importTrackingData(
      paths,
      identityResolutions,
      overrides
    )
    if (!inProject()) return
    if (outcome === 'imported') {
      toast.success(t('pitch.import.success'))
    } else if (outcome === 'unchanged') {
      toast.info(t('pitch.import.unchanged'))
    } else {
      toast.error(t('pitch.import.failed'))
    }
    // Placement needs the imported events and frames.
    if (!timeline) return
    if (outcome === 'failed') {
      toast.error(t('pitch.fifaTimeline.skipped'))
      return
    }
    await importFifaTimeline(timeline)
  }

  const requestProviderImport = async (paths: string[]) => {
    if (isImporting || projectEpoch !== useProjectStore.getState().projectEpoch)
      return
    const preflightResult = await commands.preflightProviderBundle(paths)
    if (projectEpoch !== useProjectStore.getState().projectEpoch) return
    if (preflightResult.status === 'error') {
      toast.error(preflightResult.error.message)
      return
    }
    const preflight = preflightResult.data

    const storageKey = currentProjectId
      ? `provider-teams::${currentProjectId}`
      : 'provider-teams::default'
    let rememberedTeams: { homeTeam?: string; awayTeam?: string } = {}
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw)
        rememberedTeams = JSON.parse(raw) as {
          homeTeam?: string
          awayTeam?: string
        }
    } catch {
      // ignore
    }

    const homeTeam = preflight.homeTeam || rememberedTeams.homeTeam || ''
    const awayTeam = preflight.awayTeam || rememberedTeams.awayTeam || ''

    setEditableHomeTeam(homeTeam)
    setEditableAwayTeam(awayTeam)
    // Only a canonical CSV takes its team names from this dialog; every other
    // bundle carries its own roster, and the importer ignores the override.
    // Offering an edit box there would promise something that never applies.
    setIsEditingTeams(
      preflight.kind === 'canonical_csv' && !homeTeam && !awayTeam
    )

    const initialSelections = Object.fromEntries(
      groupIdentityCandidates(preflight.identityCandidates).map(group => [
        group.leftPlayerId,
        group.options.length === 1
          ? (group.options[0]?.rightPlayerId ?? '')
          : '',
      ])
    )
    setIdentitySelections(initialSelections)
    setTimelineChoice(
      defaultTimelineChoice(
        preflight.timelines,
        (useProjectStore.getState().currentProject?.syncOffsetMs ?? 0) !== 0
      )
    )
    setPendingSelection({ paths, preflight, epoch: projectEpoch })
  }
  const requestProviderImportEvent = useEffectEvent(requestProviderImport)

  // ── Tauri drag-drop event listeners
  useEffect(() => {
    // Tauri sends the paths with drag-enter and drag-drop only: drag-over
    // carries the position alone.
    interface DragPosition {
      position: { x: number; y: number }
    }
    interface DragPayload extends DragPosition {
      paths: string[]
    }
    // What the drag holds, from its drag-enter, which may come over
    // another panel before the drag moves over this one.
    let dragHint: DragState = 'reject'

    // Check whether the drag position is over this panel element
    const isOverPanel = (pos: { x: number; y: number }) => {
      const el = panelRef.current
      if (!el) return false
      const rect = el.getBoundingClientRect()
      return (
        pos.x >= rect.left &&
        pos.x <= rect.right &&
        pos.y >= rect.top &&
        pos.y <= rect.bottom
      )
    }

    const unlisteners: (() => void)[] = []
    let disposed = false
    const registerUnlistener = (unlisten: () => void) => {
      if (disposed) {
        unlisten()
      } else {
        unlisteners.push(unlisten)
      }
    }

    listen<DragPayload>('tauri://drag-enter', event => {
      dragHint = event.payload.paths.some(isProviderPath) ? 'accept' : 'reject'
      if (!isOverPanel(event.payload.position)) return
      dragDepth.current += 1
      setDragState(dragHint)
    }).then(registerUnlistener)

    listen<DragPosition>('tauri://drag-over', event => {
      if (!isOverPanel(event.payload.position)) {
        // Cursor moved outside panel — reset, whether or not the drag
        // entered over it
        dragDepth.current = 0
        setDragState('idle')
        return
      }
      // Functional setState reads the latest value without forcing the effect
      // to re-subscribe whenever `dragState` changes (which would tear down
      // and rebuild every Tauri listener on each drag transition).
      const hint = dragHint
      setDragState(prev => (prev === 'idle' ? hint : prev))
    }).then(registerUnlistener)

    listen<DragPayload>('tauri://drag-drop', event => {
      dragDepth.current = 0
      setDragState('idle')

      if (!isOverPanel(event.payload.position)) return

      const providerPaths = event.payload.paths.filter(isProviderPath)
      if (providerPaths.length > 0) {
        void requestProviderImportEvent(providerPaths)
      }
    }).then(registerUnlistener)

    listen('tauri://drag-leave', () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragState('idle')
    }).then(registerUnlistener)

    return () => {
      disposed = true
      dragDepth.current = 0
      unlisteners.forEach(unlisten => unlisten())
    }
  }, [isImporting])

  // ── File dialog import
  const handleImport = async () => {
    const selected = await open({
      multiple: true,
      filters: [
        {
          name: t('pitch.import.providerFiles'),
          extensions: [...PROVIDER_EXTENSIONS],
        },
      ],
      title: t('pitch.import.selectFolder'),
    })
    if (selected) {
      void requestProviderImport(selected)
    }
  }

  // ── Drop overlay
  const dropOverlay = dragState !== 'idle' && (
    <div
      className={[
        'absolute inset-0 z-50 flex flex-col items-center justify-center gap-3',
        'pointer-events-none transition-colors duration-150',
        dragState === 'accept'
          ? 'bg-blue-500/20 border-2 border-dashed border-blue-400'
          : 'bg-red-500/15 border-2 border-dashed border-red-400',
      ].join(' ')}
    >
      <Upload
        className={dragState === 'accept' ? 'text-blue-300' : 'text-red-400'}
        size={32}
      />
      <span
        className={[
          'text-sm font-medium',
          dragState === 'accept' ? 'text-blue-200' : 'text-red-300',
        ].join(' ')}
      >
        {dragState === 'accept'
          ? t(
              hasImportedTrackingData
                ? 'pitch.drop.replace'
                : 'pitch.drop.import'
            )
          : t('pitch.drop.unsupported')}
      </span>
    </div>
  )

  const importOverlay = isImporting && (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/72 backdrop-blur-[2px]">
      <div className="flex min-w-64 flex-col items-center gap-3 rounded-xl border border-border bg-panel/95 px-6 py-5 text-center shadow-xl">
        <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
        <div>
          <p className="text-sm font-medium text-foreground">
            {t(
              importPhase === 'refreshing'
                ? 'pitch.import.refreshing'
                : 'pitch.empty.importing'
            )}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {providerImportProgress
              ? t(`pitch.import.stage.${providerImportProgress.stage}`, {
                  defaultValue: providerImportProgress.message,
                })
              : t('pitch.import.keepOpen')}
          </p>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              'h-full rounded-full bg-blue-500 transition-[width]',
              providerImportProgress?.total ? '' : 'w-1/2 animate-pulse'
            )}
            style={
              providerImportProgress?.total
                ? {
                    width: `${Math.min(
                      100,
                      (providerImportProgress.completed /
                        providerImportProgress.total) *
                        100
                    )}%`,
                  }
                : undefined
            }
          />
        </div>
        {importPhase === 'importing' &&
          providerImportProgress &&
          !['activate', 'publish'].includes(providerImportProgress.stage) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void cancelProviderImport()}
            >
              {t('pitch.import.cancel')}
            </Button>
          )}
      </div>
    </div>
  )

  const pitchCanvasRef = useRef<PitchCanvasRef>(null)

  const handleTogglePitchAppearance = () => {
    const previousAppearance = pitchAppearance
    const nextAppearance = togglePitchAppearance(previousAppearance)
    setOptimisticPitchAppearance(nextAppearance)

    updatePreferences.mutate(
      { pitch_appearance: nextAppearance },
      {
        onSuccess: () => setOptimisticPitchAppearance(null),
        onError: error => {
          logger.error('Failed to save pitch appearance', { error })
          setOptimisticPitchAppearance(current =>
            current === nextAppearance ? null : current
          )
          toast.error(t('pitch.appearanceSaveFailed'))
        },
      }
    )
  }

  const beforeSec = usePitchExportStore(state => state.beforeSec)
  const afterSec = usePitchExportStore(state => state.afterSec)
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  // Snapshot of the playhead taken when the dialog opens. Reading the <video>
  // element while rendering would be an impure render, and the memoized result
  // could go stale; the dialog only ever needs the instant it was opened at.
  const [exportDialogVideo, setExportDialogVideo] = useState<VideoTimeline>({
    currentTime: 0,
    maxDuration: DEFAULT_EXPORT_DURATION_SEC,
    wasPlaying: false,
  })
  const [animationExportProgress, setAnimationExportProgress] =
    useState<AnimationExportProgress | null>(null)
  const animationExportInFlightRef = useRef(false)
  const animationExportAbortRef = useRef<AbortController | null>(null)

  const openAnimationExportDialog = () => {
    // Snapshot, then pause. The dialog shows the clip range it is about to
    // export ("12–18 s"); leaving the video running meant the playhead kept
    // moving behind the dialog and the export wrote a different range than
    // the one on screen. Pausing before the snapshot recorded every opening
    // as "not playing", so closing the dialog never resumed playback.
    const timeline = readVideoTimeline()
    document.querySelector('video')?.pause()
    setExportDialogVideo(timeline)
    setExportDialogOpen(true)
  }

  const closeAnimationExportDialog = (open: boolean) => {
    setExportDialogOpen(open)
    if (!open && exportDialogVideo.wasPlaying) {
      void document
        .querySelector('video')
        ?.play()
        .catch(error => {
          logger.warn('Failed to resume video after closing export dialog', {
            error,
          })
        })
    }
  }

  const cancelAnimationExport = () => {
    animationExportAbortRef.current?.abort()
  }

  const handleCopyPitchImage = async () => {
    try {
      if (pitchCanvasRef.current) {
        await pitchCanvasRef.current.copyImage()
        toast.success(
          t('pitch.copySuccess', {
            defaultValue: 'Pitch image copied to clipboard',
          })
        )
      }
    } catch (err) {
      logger.error('Failed to copy pitch image', { error: err })
      toast.error(
        t('pitch.copyFailed', {
          defaultValue: 'Failed to copy pitch image',
        })
      )
    }
  }

  const handleExportAnimation = async (
    {
      beforeSec: bSec,
      afterSec: aSec,
      fps: exportFps,
    }: {
      beforeSec: number
      afterSec: number
      fps: number
    },
    // Each entry point passes the playhead it captured: the dialog its
    // open-time snapshot, the quick export the instant of the click. A shared
    // snapshot left the quick export on whatever frame the dialog last saw —
    // or on 0 s if it had never been opened.
    { currentTime, maxDuration }: VideoTimeline,
    // Restart playback once the export settles. The dialog passes false: it
    // stays open after a failed or cancelled export, and resumes playback
    // itself when it closes.
    resumeVideo: boolean
  ): Promise<boolean> => {
    if (!pitchCanvasRef.current || animationExportInFlightRef.current) {
      return false
    }
    animationExportInFlightRef.current = true
    const video = document.querySelector('video')
    const defaultFilename = `pitch-animation-${Math.round(currentTime)}s.mp4`
    const abortController = new AbortController()
    animationExportAbortRef.current = abortController

    let frameDir: string | null = null
    video?.pause()
    try {
      const currentProject = useProjectStore.getState().currentProject
      const selectedPath = await save({
        defaultPath: currentProject?.projectDir
          ? `${currentProject.projectDir}/${defaultFilename}`
          : defaultFilename,
        filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
      })
      if (!selectedPath) return false
      const outputPath = selectedPath.toLowerCase().endsWith('.mp4')
        ? selectedPath
        : `${selectedPath}.mp4`

      const trackingScope = useTrackingStore.getState()
      const projectId = currentProject?.id
      const extent = trackingScope.extent
      const syncOffset = trackingScope.syncOffset
      const driftRate = trackingScope.driftRate
      if (!projectId || !extent) {
        throw new Error('Pitch tracking data is not available for export')
      }

      const timeRange = computeTimeRange(currentTime, maxDuration, bSec, aSec)
      const frameCount = getAnimationFrameCount(timeRange.duration, exportFps)
      // Ask the encoder what it will accept *before* rendering. Every frame is
      // a PNG written to app data, so a too-long range used to spend minutes
      // producing a sequence the backend then refused — with the reason only in
      // the log.
      const { maxFrames } = await commands.pitchAnimationLimits()
      if (frameCount > maxFrames) {
        toast.error(t('pitch.exportAnimationTooLong'), {
          description: t('pitch.exportAnimationTooLongDetail', {
            frames: frameCount,
            maxFrames,
            seconds: Math.floor(maxFrames / exportFps),
          }),
        })
        return false
      }

      frameDir = await makePitchAnimationFrameDir()
      setAnimationExportProgress({
        phase: 'render',
        completed: 0,
        total: frameCount,
      })

      const sequence = await writePitchAnimationFrames(
        async targetTime => {
          const store = useTrackingStore.getState()
          if (
            useProjectStore.getState().currentProject?.id !== projectId ||
            store.extent !== extent ||
            store.syncOffset !== syncOffset ||
            store.driftRate !== driftRate
          ) {
            throw new Error('Pitch tracking data changed during export')
          }
          const dataTime = targetTime * driftRate + syncOffset
          await store.ensureWindowFor(dataTime)
          if (abortController.signal.aborted) {
            throw new PitchAnimationCancelledError()
          }
          const current = useTrackingStore.getState()
          if (
            useProjectStore.getState().currentProject?.id !== projectId ||
            current.extent !== extent ||
            current.syncOffset !== syncOffset ||
            current.driftRate !== driftRate
          ) {
            throw new Error('Pitch tracking data changed during export')
          }
          return pitchCanvasRef.current?.renderFrameAtTime(targetTime) ?? null
        },
        {
          frameDir,
          currentTime,
          maxDuration,
          beforeSec: bSec,
          afterSec: aSec,
          fps: exportFps,
          signal: abortController.signal,
          onProgress: progress =>
            setAnimationExportProgress({ phase: 'render', ...progress }),
        }
      )
      // Last chance to bail: FFmpeg runs to completion once it is spawned.
      if (abortController.signal.aborted) {
        throw new PitchAnimationCancelledError()
      }
      setAnimationExportProgress({ phase: 'encode', completed: 0, total: 1 })
      const result = await commands.exportPitchAnimation(
        sequence.frameDir,
        outputPath,
        sequence.fps,
        sequence.frameCount
      )
      if (result.status === 'error') {
        throw new Error(result.error.message)
      }

      setAnimationExportProgress({ phase: 'encode', completed: 1, total: 1 })
      toast.success(t('pitch.exportAnimationSuccess'), {
        description: result.data,
      })
      return true
    } catch (err) {
      if (err instanceof PitchAnimationCancelledError) {
        // The user asked for this; the finally block still cleans up.
        toast.info(t('pitch.exportAnimationCancelled'))
        return false
      }
      logger.error('Failed to export pitch animation', { error: err })
      // Keep the backend's own reason on screen — the generic title alone left
      // the user with no idea what to change.
      toast.error(t('pitch.exportAnimationFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
      return false
    } finally {
      try {
        if (frameDir) {
          pitchCanvasRef.current?.restoreLiveFrame(currentTime)
          const cleanupResult =
            await commands.cleanupPitchAnimationFrames(frameDir)
          if (cleanupResult.status === 'error') {
            logger.warn('Failed to clean pitch animation frames', {
              error: cleanupResult.error,
            })
          }
        }
      } catch (cleanupError) {
        logger.warn('Failed to restore or clean pitch animation export', {
          error: cleanupError,
        })
      }
      setAnimationExportProgress(null)
      if (resumeVideo && video) {
        void video.play().catch(error => {
          logger.warn('Failed to resume video after pitch animation export', {
            error,
          })
        })
      }
      animationExportInFlightRef.current = false
      animationExportAbortRef.current = null
    }
  }

  const handleQuickExportAnimation = async () => {
    const {
      beforeSec: bSec,
      afterSec: aSec,
      fps: exportFps,
    } = usePitchExportStore.getState()
    // Read at the click; handleExportAnimation pauses before its first await,
    // so the range written is the one under the playhead right now.
    const timeline = readVideoTimeline()
    await handleExportAnimation(
      { beforeSec: bSec, afterSec: aSec, fps: exportFps },
      timeline,
      timeline.wasPlaying
    )
  }

  const resolveTeamDisplayName = (side: 'home' | 'away') => {
    const resolved = providerTeamLabel(providerAnalysis, side)
    if (resolved.toLowerCase() === side) {
      return side === 'home'
        ? t('pitch.importReview.homeTeam')
        : t('pitch.importReview.awayTeam')
    }
    return resolved
  }

  const formatPhaseBadge = (phase: ResolvedFormationPhase) => {
    if (phase === 'in_possession') return t('pitch.formation.phaseShortIp')
    if (phase === 'out_of_possession') return t('pitch.formation.phaseShortOop')
    return null
  }

  const formationPhaseOptions: { mode: FormationPhaseMode; label: string }[] = [
    { mode: 'auto', label: t('pitch.formation.phaseAuto') },
    { mode: 'in_possession', label: t('pitch.formation.phaseIp') },
    { mode: 'out_of_possession', label: t('pitch.formation.phaseOop') },
    { mode: 'all', label: t('pitch.formation.phaseAll') },
  ]

  const formationWindowOptions: { seconds: number; label: string }[] = [
    { seconds: 10, label: t('pitch.formation.windowSec', { value: 10 }) },
    { seconds: 20, label: t('pitch.formation.windowSec', { value: 20 }) },
    { seconds: 30, label: t('pitch.formation.windowSec', { value: 30 }) },
    { seconds: 60, label: t('pitch.formation.windowSec', { value: 60 }) },
  ]

  const cancelFormationHoverClose = () => {
    if (formationHoverCloseTimerRef.current !== null) {
      clearTimeout(formationHoverCloseTimerRef.current)
      formationHoverCloseTimerRef.current = null
    }
  }

  const handleFormationMouseEnter = () => {
    cancelFormationHoverClose()
    if (!showFormation || formationPopoverOpen) return
    if (formationHoverOpenTimerRef.current === null) {
      formationHoverOpenTimerRef.current = setTimeout(() => {
        formationHoverOpenTimerRef.current = null
        if (useTrackingStore.getState().showFormation) {
          setFormationPopoverOpen(true)
        }
      }, 150)
    }
  }

  const handleFormationMouseLeave = () => {
    if (formationHoverOpenTimerRef.current !== null) {
      clearTimeout(formationHoverOpenTimerRef.current)
      formationHoverOpenTimerRef.current = null
    }
    if (formationHoverCloseTimerRef.current === null) {
      formationHoverCloseTimerRef.current = setTimeout(() => {
        formationHoverCloseTimerRef.current = null
        setFormationPopoverOpen(false)
      }, 180)
    }
  }

  const handleFormationToggleClick = () => {
    clearFormationHoverTimers()
    if (showFormation) {
      setFormationPopoverOpen(false)
      setShowFormation(false)
    } else {
      setShowFormation(true)
      setFormationPopoverOpen(true)
    }
  }

  // ── Pitch content
  const pitchContent = hasImportedTrackingData ? (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div ref={panelRef} className="relative h-full w-full group">
          <PitchCanvas ref={pitchCanvasRef} appearance={pitchAppearance} />
          {animationExportProgress && (
            <div className="absolute top-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-md border border-border bg-panel/95 px-3 py-1.5 text-xs text-foreground shadow">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
              <span>
                {animationExportProgress.phase === 'encode'
                  ? t('pitch.exportDialog.encoding')
                  : t('pitch.exportDialog.rendering', {
                      current: animationExportProgress.completed,
                      total: animationExportProgress.total,
                    })}
              </span>
              {/* The quick export never opens the dialog, so this chip is the
                  only way out of a render that is going to take minutes. */}
              {animationExportProgress.phase === 'render' && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-5 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                  onClick={cancelAnimationExport}
                >
                  {t('pitch.exportDialog.cancel')}
                </Button>
              )}
            </div>
          )}

          {/* Overlay Toggle Buttons (Top-Left) */}
          <div
            className={cn(
              'absolute top-4 start-4 z-10 flex gap-2 transition-opacity duration-200',
              formationPopoverOpen
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100'
            )}
          >
            <Button
              variant="outline"
              size="icon"
              className={cn(
                'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
                showTrails
                  ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
                  : 'bg-panel/90 border-border text-muted-foreground hover:bg-panel-hover hover:text-foreground'
              )}
              onClick={() => setShowTrails(!showTrails)}
              title={t('pitch.controls.trails')}
            >
              <Zap
                className="h-4 w-4"
                fill={showTrails ? 'currentColor' : 'none'}
              />
            </Button>

            <Button
              variant="outline"
              size="icon"
              className={cn(
                'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
                showVoronoi
                  ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
                  : 'bg-panel/90 border-border text-muted-foreground hover:bg-panel-hover hover:text-foreground'
              )}
              onClick={() => setShowVoronoi(!showVoronoi)}
              title={t('pitch.controls.voronoi')}
            >
              <LayoutGrid
                className="h-4 w-4"
                fill={showVoronoi ? 'currentColor' : 'none'}
              />
            </Button>

            <Button
              variant="outline"
              size="icon"
              className={cn(
                'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
                showConvexHull
                  ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
                  : 'bg-panel/90 border-border text-muted-foreground hover:bg-panel-hover hover:text-foreground'
              )}
              onClick={() => setShowConvexHull(!showConvexHull)}
              title={t('pitch.controls.convexHull')}
            >
              <Hexagon
                className="h-4 w-4"
                fill={showConvexHull ? 'currentColor' : 'none'}
              />
            </Button>

            <Popover
              open={showFormation && formationPopoverOpen}
              onOpenChange={open => {
                clearFormationHoverTimers()
                setFormationPopoverOpen(open)
              }}
            >
              <PopoverAnchor asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className={cn(
                    'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
                    showFormation
                      ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
                      : 'bg-panel/90 border-border text-muted-foreground hover:bg-panel-hover hover:text-foreground'
                  )}
                  onClick={handleFormationToggleClick}
                  onMouseEnter={handleFormationMouseEnter}
                  onMouseLeave={handleFormationMouseLeave}
                  title={t('pitch.controls.formation')}
                  aria-label={t('pitch.controls.formation')}
                >
                  <Network
                    className="h-4 w-4"
                    fill={showFormation ? 'currentColor' : 'none'}
                  />
                </Button>
              </PopoverAnchor>
              <PopoverContent
                align="start"
                sideOffset={6}
                onOpenAutoFocus={e => e.preventDefault()}
                onCloseAutoFocus={e => e.preventDefault()}
                onMouseEnter={cancelFormationHoverClose}
                onMouseLeave={handleFormationMouseLeave}
                className="w-64 space-y-3 border-border bg-panel/95 p-3 text-start text-xs text-foreground shadow-xl backdrop-blur"
              >
                <div className="space-y-1.5 rounded-md border border-border/70 bg-muted/40 p-2">
                  {(
                    [
                      {
                        key: 'home' as const,
                        dotClass: 'bg-red-500',
                        team: formationResult?.home ?? null,
                      },
                      {
                        key: 'away' as const,
                        dotClass: 'bg-blue-500',
                        team: formationResult?.away ?? null,
                      },
                    ] as const
                  ).map(({ key, dotClass, team }) => {
                    const phaseBadge = team
                      ? formatPhaseBadge(team.phase)
                      : null
                    return (
                      <div
                        key={key}
                        className="flex items-center justify-between gap-2"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className={cn(
                              'h-2 w-2 shrink-0 rounded-full',
                              dotClass
                            )}
                          />
                          <span className="truncate font-medium text-foreground">
                            {resolveTeamDisplayName(key)}
                          </span>
                        </div>
                        {team ? (
                          <div className="flex shrink-0 items-center gap-1.5 font-mono">
                            <span className="font-semibold text-foreground">
                              {team.label}
                            </span>
                            {phaseBadge && (
                              <span className="rounded bg-primary/15 px-1 py-0.5 font-sans text-[10px] font-medium text-primary">
                                {phaseBadge}
                              </span>
                            )}
                            <span className="text-muted-foreground">
                              {Math.round(team.confidence * 100)}%
                            </span>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </div>
                    )
                  })}
                </div>

                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-muted-foreground">
                    {t('pitch.formation.phaseLabel')}
                  </span>
                  <div className="grid grid-cols-4 gap-1 rounded-md bg-muted/60 p-0.5">
                    {formationPhaseOptions.map(opt => (
                      <button
                        key={opt.mode}
                        type="button"
                        onClick={() => setFormationPhaseMode(opt.mode)}
                        className={cn(
                          'rounded px-1.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                          formationPhaseMode === opt.mode
                            ? 'bg-blue-600 text-white shadow-xs'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-muted-foreground">
                    {t('pitch.formation.windowLabel')}
                  </span>
                  <div className="grid grid-cols-4 gap-1 rounded-md bg-muted/60 p-0.5">
                    {formationWindowOptions.map(opt => (
                      <button
                        key={opt.seconds}
                        type="button"
                        onClick={() => setFormationWindowSec(opt.seconds)}
                        className={cn(
                          'rounded px-1.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                          formationWindowSec === opt.seconds
                            ? 'bg-blue-600 text-white shadow-xs'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center justify-between gap-2 pt-0.5 cursor-pointer">
                  <span className="text-[11px] font-medium text-foreground">
                    {t('pitch.formation.showAnchors')}
                  </span>
                  <Switch
                    size="sm"
                    checked={showFormationAnchors}
                    onCheckedChange={setShowFormationAnchors}
                    aria-label={t('pitch.formation.showAnchors')}
                  />
                </label>
              </PopoverContent>
            </Popover>

            <Button
              variant="outline"
              size="icon"
              className={cn(
                'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
                showMarking
                  ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
                  : 'bg-panel/90 border-border text-muted-foreground hover:bg-panel-hover hover:text-foreground'
              )}
              onClick={() => setShowMarking(!showMarking)}
              title={t('pitch.controls.marking')}
            >
              <Shield
                className="h-4 w-4"
                fill={showMarking ? 'currentColor' : 'none'}
              />
            </Button>

            <Button
              variant="outline"
              size="icon"
              className={cn(
                'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
                showTeamCenter
                  ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
                  : 'bg-panel/90 border-border text-muted-foreground hover:bg-panel-hover hover:text-foreground'
              )}
              onClick={() => setShowTeamCenter(!showTeamCenter)}
              title={t('pitch.controls.teamCenter')}
            >
              <TwoBarsIcon className="h-4 w-4" />
            </Button>
          </div>

          {/* Pitch Appearance and Flip Buttons */}
          <div className="absolute top-4 end-4 z-10 flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
            <Button
              variant="outline"
              size="icon"
              className={cn(
                'h-8 w-8 backdrop-blur shadow-md transition-all duration-200',
                pitchAppearance === 'grass'
                  ? 'bg-blue-600 border-blue-500 text-white hover:bg-blue-500 hover:text-white'
                  : 'bg-panel/90 border-border text-foreground hover:bg-panel-hover hover:text-foreground'
              )}
              onClick={handleTogglePitchAppearance}
              disabled={updatePreferences.isPending}
              title={t(
                pitchAppearance === 'grass'
                  ? 'pitch.controls.appearanceGrass'
                  : 'pitch.controls.appearanceSchematic'
              )}
              aria-label={t(
                pitchAppearance === 'grass'
                  ? 'pitch.controls.appearanceGrass'
                  : 'pitch.controls.appearanceSchematic'
              )}
            >
              <Palette className="h-4 w-4" />
            </Button>

            <Button
              variant="outline"
              size="icon"
              className="h-8 w-8 bg-panel/90 hover:bg-panel-hover border-border text-foreground hover:text-foreground backdrop-blur shadow-md"
              onClick={() => setPitchFlipped(!pitchFlipped)}
              title={t('pitch.controls.flip')}
            >
              <RefreshCw
                className={cn(
                  'h-4 w-4',
                  pitchFlipped && 'rotate-180 transition-transform duration-300'
                )}
              />
            </Button>
          </div>

          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
            <SyncControls />
          </div>
          {/* A seek outside the resident tracking window loads it first;
              say so instead of leaving an apparently empty pitch. */}
          {isWindowLoading && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-md bg-panel/90 px-3 py-1.5 text-xs text-foreground-subtle shadow">
              <Loader2 className="animate-spin h-3.5 w-3.5" />
              <span>{t('pitch.loadingWindow')}</span>
            </div>
          )}
          {dropOverlay}
          {importOverlay}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="bg-panel border-border text-foreground">
        <ContextMenuItem
          onClick={handleCopyPitchImage}
          className="cursor-pointer gap-2 text-xs"
        >
          <Copy className="h-3.5 w-3.5" />
          <span>
            {t('pitch.contextMenu.copyImage', {
              defaultValue: 'Copy Pitch Image (300 DPI)',
            })}
          </span>
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() => void handleQuickExportAnimation()}
          disabled={animationExportProgress !== null}
          className="cursor-pointer gap-2 text-xs"
        >
          <Film className="h-3.5 w-3.5 text-primary" />
          <span>
            {t('pitch.contextMenu.quickExportAnimation', {
              before: beforeSec.toFixed(1),
              after: afterSec.toFixed(1),
            })}
          </span>
        </ContextMenuItem>
        <ContextMenuItem
          onClick={openAnimationExportDialog}
          disabled={animationExportProgress !== null}
          className="cursor-pointer gap-2 text-xs"
        >
          <Settings className="h-3.5 w-3.5 text-muted-foreground" />
          <span>
            {t('pitch.contextMenu.configureAnimation', {
              defaultValue: 'Animation Export Settings...',
            })}
          </span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  ) : (
    <div
      ref={panelRef}
      className="relative flex h-full w-full items-center justify-center bg-panel text-muted-foreground"
    >
      <div className="max-w-xs text-center">
        {isImporting ? (
          <div className="flex items-center gap-2 justify-center">
            <Loader2 className="animate-spin h-4 w-4" />
            <span className="text-sm">{t('pitch.empty.importing')}</span>
          </div>
        ) : (
          <>
            {/* Pre-pipeline rows are deliberately not migrated, so this project
                really does need its sources imported again. Saying so beats an
                empty panel that looks identical to "nothing was ever imported". */}
            {hasUnreadablePrePipelineTracking && (
              <p className="mb-3 text-xs text-amber-500">
                {t('pitch.empty.legacyFormat')}
              </p>
            )}
            <Button onClick={handleImport} variant="secondary" size="sm">
              {t(
                hasUnreadablePrePipelineTracking
                  ? 'pitch.empty.reimport'
                  : 'pitch.empty.import'
              )}
            </Button>
          </>
        )}
        {error && (
          <p className="text-red-500 mt-2 text-xs max-w-[200px] break-words">
            {error}
          </p>
        )}
      </div>
      {dropOverlay}
    </div>
  )

  const replacementDialog = (
    <AlertDialog
      open={pendingSelection !== null}
      onOpenChange={open => {
        if (!open) {
          setPendingSelection(null)
          setIdentitySelections({})
          setTimelineChoice(null)
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-amber-500" />
            {t(
              hasImportedTrackingData
                ? 'pitch.replace.title'
                : 'pitch.importReview.title'
            )}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3">
              <p>
                {t(
                  hasImportedTrackingData
                    ? 'pitch.replace.description'
                    : 'pitch.importReview.description',
                  {
                    file: pendingSelection
                      ? fileNameFromPath(pendingSelection.paths[0] ?? '')
                      : '',
                    count: providerFrameCount,
                  }
                )}
              </p>
              {pendingSelection && (
                <div className="rounded-lg border border-border bg-muted/40 p-3 text-start text-xs space-y-1.5">
                  <div>
                    {isEditingTeams ? (
                      <div className="flex items-center gap-2 py-0.5">
                        <input
                          type="text"
                          placeholder={t('pitch.importReview.homeTeam', {
                            defaultValue: 'Home Team',
                          })}
                          value={editableHomeTeam}
                          onChange={e => setEditableHomeTeam(e.target.value)}
                          className="h-7 w-1/2 rounded border border-input bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                          autoFocus
                        />
                        <span className="text-muted-foreground font-semibold">
                          {t('pitch.importReview.versus')}
                        </span>
                        <input
                          type="text"
                          placeholder={t('pitch.importReview.awayTeam', {
                            defaultValue: 'Away Team',
                          })}
                          value={editableAwayTeam}
                          onChange={e => setEditableAwayTeam(e.target.value)}
                          className="h-7 w-1/2 rounded border border-input bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>
                    ) : pendingSelection.preflight.kind === 'canonical_csv' ? (
                      <button
                        type="button"
                        className="group/teams inline-flex items-center gap-1.5 font-medium text-foreground hover:text-blue-500 transition-colors text-start cursor-pointer"
                        onClick={() => setIsEditingTeams(true)}
                        title={t('pitch.importReview.clickToEditTeams', {
                          defaultValue: 'Click to edit team names',
                        })}
                      >
                        <span>{editableHomeTeam || '—'}</span>
                        <span className="text-muted-foreground">·</span>
                        <span>{editableAwayTeam || '—'}</span>
                        <Pencil className="h-3 w-3 text-muted-foreground opacity-60 group-hover/teams:opacity-100 transition-opacity" />
                      </button>
                    ) : (
                      // Names come from the bundle's own roster and the
                      // importer will not take an override for it.
                      <div className="inline-flex items-center gap-1.5 font-medium text-foreground">
                        <span>{editableHomeTeam || '—'}</span>
                        <span className="text-muted-foreground">·</span>
                        <span>{editableAwayTeam || '—'}</span>
                      </div>
                    )}
                  </div>
                  <p className="mt-1">
                    {formatProviderKind(
                      pendingSelection.preflight.kind,
                      pendingSelection.preflight.csvSourceHint
                    )}{' '}
                    ·{' '}
                    {pendingSelection.preflight.frameRate
                      ? `${pendingSelection.preflight.frameRate} Hz`
                      : '— Hz'}{' '}
                    · {pendingSelection.preflight.files.length}{' '}
                    {t('pitch.importReview.files')}
                  </p>
                </div>
              )}
              {pendingSelection &&
                pendingSelection.preflight.identityCandidates.length > 0 && (
                  <div className="max-h-64 space-y-3 overflow-y-auto rounded-lg border border-amber-500/35 bg-amber-500/5 p-3 text-start text-xs">
                    <div>
                      <p className="font-medium text-foreground">
                        {t('pitch.identity.title')}
                      </p>
                      <p className="mt-1 text-muted-foreground">
                        {t('pitch.identity.description', {
                          automatic:
                            pendingSelection.preflight.automaticIdentityMatches,
                        })}
                      </p>
                    </div>
                    {groupIdentityCandidates(
                      pendingSelection.preflight.identityCandidates
                    ).map(group => {
                      const source = group.options[0]
                      return (
                        <label
                          className="block space-y-1"
                          key={group.leftPlayerId}
                        >
                          <span className="text-foreground">
                            {source?.leftName ?? group.leftPlayerId}
                            {source?.leftJersey
                              ? ` · #${source.leftJersey}`
                              : ''}
                          </span>
                          <select
                            className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                            value={identitySelections[group.leftPlayerId] ?? ''}
                            onChange={event =>
                              setIdentitySelections(current => ({
                                ...current,
                                [group.leftPlayerId]: event.target.value,
                              }))
                            }
                          >
                            <option value="">
                              {t('pitch.identity.unmatched')}
                            </option>
                            {group.options.map(candidate => (
                              <option
                                key={candidate.identityLinkId}
                                value={candidate.rightPlayerId}
                              >
                                {candidate.rightName ?? candidate.rightPlayerId}
                                {candidate.rightJersey
                                  ? ` · #${candidate.rightJersey}`
                                  : ''}
                                {candidate.confidence !== null
                                  ? ` · ${Math.round(candidate.confidence * 100)}%`
                                  : ''}
                              </option>
                            ))}
                          </select>
                        </label>
                      )
                    })}
                  </div>
                )}
              {pendingSelection &&
                pendingSelection.preflight.timelines.length > 0 &&
                timelineChoice && (
                  <FifaTimelineSelection
                    timelines={pendingSelection.preflight.timelines}
                    choice={timelineChoice}
                    onChange={setTimelineChoice}
                    synchronized={videoSynchronized}
                    otherAnnotations={otherCoderAnnotations}
                    teamNames={{
                      home: editableHomeTeam,
                      away: editableAwayTeam,
                    }}
                  />
                )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('pitch.replace.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            className="bg-blue-600 text-white hover:bg-blue-500"
            // A chosen team code without a side would import nothing for it.
            disabled={
              !!pendingSelection &&
              undecidedTeams(
                pendingSelection.preflight.timelines,
                timelineChoice
              ).length > 0
            }
            onClick={() => {
              const selection = pendingSelection
              setPendingSelection(null)
              if (
                selection &&
                selection.epoch === useProjectStore.getState().projectEpoch
              ) {
                if (
                  currentProjectId &&
                  (editableHomeTeam || editableAwayTeam)
                ) {
                  const storageKey = `provider-teams::${currentProjectId}`
                  try {
                    localStorage.setItem(
                      storageKey,
                      JSON.stringify({
                        homeTeam: editableHomeTeam,
                        awayTeam: editableAwayTeam,
                      })
                    )
                  } catch {
                    // ignore
                  }
                }
                const identityResolutions = groupIdentityCandidates(
                  selection.preflight.identityCandidates
                ).map(group => ({
                  leftPlayerId: group.leftPlayerId,
                  rightPlayerId: identitySelections[group.leftPlayerId] || null,
                }))
                setIdentitySelections({})
                const timeline = timelineRequest(
                  selection.preflight.timelines,
                  timelineChoice
                )
                setTimelineChoice(null)
                void importAndReport(
                  selection.paths,
                  identityResolutions,
                  {
                    homeTeam: editableHomeTeam || null,
                    awayTeam: editableAwayTeam || null,
                  },
                  timeline
                )
              }
            }}
          >
            {t(
              hasImportedTrackingData
                ? 'pitch.replace.confirm'
                : 'pitch.importReview.confirm'
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  const content = codeWindowEmbedded ? (
    <ResizablePanelGroup
      direction="vertical"
      autoSaveId="pitch-panel-embedded-code-window"
    >
      <ResizablePanel defaultSize={50} minSize={0} id="embedded-pitch">
        {pitchContent}
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel defaultSize={50} minSize={0} id="embedded-code-window">
        <CodeWindowPanel embedded />
      </ResizablePanel>
    </ResizablePanelGroup>
  ) : (
    pitchContent
  )

  return (
    <>
      {content}
      {replacementDialog}
      <PitchAnimationExportDialog
        open={exportDialogOpen}
        onOpenChange={closeAnimationExportDialog}
        currentTime={exportDialogVideo.currentTime}
        maxDuration={exportDialogVideo.maxDuration}
        progress={animationExportProgress}
        onExport={options =>
          handleExportAnimation(options, exportDialogVideo, false)
        }
        onCancel={cancelAnimationExport}
      />
    </>
  )
}
