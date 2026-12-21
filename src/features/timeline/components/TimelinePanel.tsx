import { TimelineRetagControl } from './TimelineRetagControl'
import { TimelineSeekControl } from './TimelineSeekControl'
import { TimelineOverlapControl } from './TimelineOverlapControl'
import { TimelineOverlapMarkers } from './TimelineOverlapMarkers'
import { detectSourceOverlaps } from '../utils/detectAnnotationOverlaps'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
/**
 * TimelinePanel Component
 *
 * Renders the timeline scrubber and playback controls.
 * Allows seeking through the video by frame.
 */
import { useState, useRef, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { TimelineRuler } from './TimelineRuler'
import { Playhead } from './Playhead'
import { TimelineTracks } from './TimelineTracks'
import { TrackLabels } from './TrackLabels'
import {
  groupAnnotations,
  hasSubcategories,
  supportsSubcategoryGrouping,
  trackGroupLabel,
  type TimelineGroupingMode,
} from '../utils/groupAnnotations'
import { FIFA_CODER_ID } from '@/features/annotation/utils/fifaRows'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'
import { Grid3x3, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'

import { ClipPreviewDialog } from '@/features/annotation/components/ClipPreviewDialog'
import { GapLayer } from './GapLayer'
import type { Annotation } from '@/lib/bindings'
import {
  ALL_TEAMS,
  fifaTeamColor,
  fifaTeamOf,
  fifaTrackGroups,
  isAnnotationShown,
} from '../utils/fifaRowFilter'
import { useFifaRowFilter } from '../hooks/useFifaRowFilter'
import { TimelineRowControl } from './TimelineRowControl'
import { ClipPlaylistBar } from './ClipPlaylistBar'
import { useClipPlaylist } from '../hooks/useClipPlaylist'
import { useClipPlaylistStore } from '../stores/clipPlaylistStore'
import { useQualifierMatrixStore } from '../stores/qualifierMatrixStore'
import { timelineRowsOf } from '../utils/timelineRows'
import { openMatrixWindow } from '@/lib/matrix-window'
import { QualifierFilterMenu } from './QualifierFilterMenu'
import {
  matchesQualifierFilter,
  qualifierOptions,
  type QualifierChoice,
} from '../utils/qualifierFilter'
import { qualifierOrder } from '../utils/qualifierOrder'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'
import { useRenderCounter } from '@/hooks/useRenderCounter'
import {
  frameOfTime,
  presentationTimeOfFrame,
} from '@/features/vfx/lib/frameNav'

/**
 * Decide whether a wheel event should zoom (vs. let the native
 * overflow-auto scroller pan).  Heuristic, tuned for macOS where the
 * OS smooths mouse-wheel deltas into fractional pixel values that
 * look identical to a trackpad scroll:
 *
 *   - Pinch / Cmd+wheel  → zoom  (ctrlKey or metaKey set)
 *   - Trackpad two-finger swipe → pan  (has a horizontal component;
 *     real mice with a vertical wheel never produce deltaX)
 *   - Everything else (vertical-only wheel) → zoom
 *
 * Trade-off: a purely vertical trackpad swipe will also zoom, but in
 * practice trackpad swipes almost always carry some deltaX, so this
 * matches user intent ("mouse wheel any direction = zoom") without
 * breaking horizontal trackpad panning.
 */
function isZoomWheel(event: WheelEvent): boolean {
  if (event.ctrlKey || event.metaKey) return true
  if (event.deltaX !== 0) return false
  return true
}

/** Scroll the tracks viewport vertically until `element` is visible. */
function revealElement(container: HTMLElement, element: HTMLElement) {
  const bounds = container.getBoundingClientRect()
  const target = element.getBoundingClientRect()
  if (target.top < bounds.top) container.scrollTop -= bounds.top - target.top
  else if (target.bottom > bounds.bottom)
    container.scrollTop += target.bottom - bounds.bottom
}

/** Scroll the tracks viewport vertically until the annotation's clip is visible. */
function revealClip(container: HTMLElement, annotationId: string) {
  const clip = [
    ...container.querySelectorAll<HTMLElement>('[data-annotation-id]'),
  ].find(element => element.dataset.annotationId === annotationId)
  if (clip) revealElement(container, clip)
}

/** Scroll the tracks viewport vertically until the row is visible. */
function revealTrack(container: HTMLElement, key: string) {
  const row = [
    ...container.querySelectorAll<HTMLElement>('[data-track-key]'),
  ].find(element => element.dataset.trackKey === key)
  if (row) revealElement(container, row)
}

const NO_CHOICES: QualifierChoice[] = []

export function TimelinePanel() {
  useRenderCounter('TimelinePanel')
  const { t } = useTranslation()
  const [zoomLevel, setZoomLevel] = useState(20) // pixels per second
  const duration = usePlaybackStore(state => state.duration)
  const isVideoLoaded = usePlaybackStore(state => state.isVideoLoaded)
  const currentProject = useProjectStore(state => state.currentProject)

  // Data for tracks
  const annotations = useAnnotationStore(state => state.annotations)
  const codeWindowLayout = useCodeWindowStore(state => state.layout)
  const activeProjectId = currentProject?.id ?? null
  const storedGroupingMode = useUIStore(state =>
    activeProjectId ? state.timelineGroupingModes[activeProjectId] : undefined
  )
  // FIFA rows show by kind and team. Called before the filtering below and
  // reduced to strings so the compiler memoizes the overlaps apart from the
  // grouping.
  const fifaFilter = useFifaRowFilter(activeProjectId)
  const hasFifaRows = fifaFilter.view !== null
  const fifaKind = fifaFilter.view?.kind ?? null
  const fifaTeam = fifaFilter.view?.team ?? ALL_TEAMS
  const [overlapState, setOverlapState] = useState({
    projectId: activeProjectId,
    enabled: false,
  })
  if (overlapState.projectId !== activeProjectId) {
    setOverlapState({ projectId: activeProjectId, enabled: false })
  }
  const overlapsEnabled =
    !!activeProjectId &&
    overlapState.projectId === activeProjectId &&
    overlapState.enabled
  // The qualifier filter lasts while the project stays open.
  const [qualifierFilter, setQualifierFilter] = useState<{
    projectId: string | null
    choices: QualifierChoice[]
  }>({ projectId: activeProjectId, choices: [] })
  if (qualifierFilter.projectId !== activeProjectId) {
    setQualifierFilter({ projectId: activeProjectId, choices: [] })
  }
  const qualifierChoices =
    qualifierFilter.projectId === activeProjectId
      ? qualifierFilter.choices
      : NO_CHOICES
  const setQualifierChoices = (choices: QualifierChoice[]) =>
    setQualifierFilter({ projectId: activeProjectId, choices })
  const selectedAnnotationId = useAnnotationStore(
    state => state.selectedAnnotationId
  )
  const pendingAnnotationId = useCodeWindowStore(
    state => state.pendingAnnotationId
  )
  const projectAnnotations = annotations.filter(
    a => a.projectId === activeProjectId
  )
  // By the active layout, or by the annotations, so that changing to a flat
  // layout keeps the grouping of annotations already filed by subcategory.
  // FIFA's phases have subcategories of their own: they do not count.
  const canGroupBySubcategory =
    supportsSubcategoryGrouping(codeWindowLayout) ||
    hasSubcategories(
      projectAnnotations.filter(a => a.coderId !== FIFA_CODER_ID)
    )
  // FIFA's rows first, then the qualifier filter: the annotations it passes
  // are counted (overlaps, matrix); the one being recorded and the selected
  // one are drawn too, so that a clip does not vanish while it is worked on.
  const fifaShownProjectAnnotations = projectAnnotations.filter(a =>
    isAnnotationShown(a, fifaKind, fifaTeam)
  )
  const shownProjectAnnotations = fifaShownProjectAnnotations.filter(a =>
    matchesQualifierFilter(a, qualifierChoices)
  )
  // Here, not in the markup: a call there would keep the compiler from
  // memoizing the overlaps apart from every render.
  const filterOptions = qualifierOptions(
    fifaShownProjectAnnotations,
    qualifierChoices,
    qualifierOrder(codeWindowLayout)
  )
  const overlapRanges = overlapsEnabled
    ? detectSourceOverlaps(shownProjectAnnotations)
    : []
  // Beside FIFA rows it groups the other coders' rows only.
  const groupingMode = canGroupBySubcategory
    ? (storedGroupingMode ?? 'category')
    : 'category'
  const fifaShownAnnotations = annotations.filter(a =>
    isAnnotationShown(a, fifaKind, fifaTeam)
  )
  const filtering = qualifierChoices.length > 0
  const shownAnnotations = filtering
    ? fifaShownAnnotations.filter(
        a =>
          matchesQualifierFilter(a, qualifierChoices) ||
          a.id === selectedAnnotationId ||
          a.id === pendingAnnotationId
      )
    : fifaShownAnnotations
  const fifaTeams = fifaFilter.view?.teams
  const groupRows = (items: Annotation[]) =>
    hasFifaRows
      ? fifaTrackGroups(items, { ownMode: groupingMode, teams: fifaTeams })
      : groupAnnotations(items, groupingMode)
  const trackGroups = groupRows(shownAnnotations)
  // Each shown annotation's row, which the overlap details name.
  const rowNames = new Map<string, string>()
  for (const group of trackGroups)
    for (const item of group.items)
      rowNames.set(item.id, trackGroupLabel(group.label, t))
  // A FIFA row holds both teams: its clips' tooltips name theirs.
  const fifaTeamText = (annotation: Annotation) => {
    const team = fifaTeamOf(annotation, fifaFilter.view)
    if (!team) return null
    return team.side
      ? t(`timeline.fifaFilter.${team.side}`, { name: team.name ?? team.code })
      : team.code
  }
  // The matrix counts what the filter passes, in the Timeline's rows.
  const matrixGroups = filtering
    ? groupRows(
        fifaShownAnnotations.filter(a =>
          matchesQualifierFilter(a, qualifierChoices)
        )
      )
    : trackGroups
  const fifaView = fifaFilter.view
  const projectName = currentProject?.name ?? ''
  useEffect(() => {
    useQualifierMatrixStore.getState().setSource(
      activeProjectId
        ? {
            projectId: activeProjectId,
            projectName,
            groups: matrixGroups,
            rows: timelineRowsOf(fifaView, groupingMode, canGroupBySubcategory),
            choices: qualifierChoices,
          }
        : null
    )
  }, [
    activeProjectId,
    projectName,
    matrixGroups,
    fifaView,
    groupingMode,
    canGroupBySubcategory,
    qualifierChoices,
  ])
  useEffect(() => () => useQualifierMatrixStore.getState().setSource(null), [])
  const handleGroupingChange = (mode: TimelineGroupingMode) => {
    if (activeProjectId)
      useUIStore.getState().setTimelineGroupingMode(activeProjectId, mode)
  }

  const [clipPreviewOpen, setClipPreviewOpen] = useState(false)
  const [selectedClipAnnotation, setSelectedClipAnnotation] =
    useState<Annotation | null>(null)

  // Refs for sync scrolling
  const sidebarRef = useRef<HTMLDivElement>(null)
  const rulerRef = useRef<HTMLDivElement>(null)
  const tracksRef = useRef<HTMLDivElement>(null)

  const lastRetag = useAnnotationRetagStore(state => state.lastSaved)
  useEffect(() => {
    if (!lastRetag || !tracksRef.current) return
    revealClip(tracksRef.current, lastRetag.annotationId)
  }, [lastRetag])

  // A list of clips from the matrix: its row comes into view as it plays.
  useClipPlaylist()
  const playlist = useClipPlaylistStore(state => state.playlist)
  const playingId = playlist ? (playlist.ids[playlist.index] ?? null) : null
  const revealedRef = useRef<string | null>(null)
  useEffect(() => {
    if (!playingId) {
      revealedRef.current = null
      return
    }
    if (revealedRef.current === playingId || !tracksRef.current) return
    const row = trackGroups.find(group =>
      group.items.some(item => item.id === playingId)
    )
    if (!row) return
    revealedRef.current = playingId
    revealTrack(tracksRef.current, row.key)
  }, [playingId, trackGroups])

  const handleZoomIn = () => setZoomLevel(prev => Math.min(prev * 1.5, 200))
  const handleZoomOut = () => setZoomLevel(prev => Math.max(prev / 1.5, 5))

  // Auto-save and session restore
  const currentFrame = usePlaybackStore(state => state.currentFrame)
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const seekToFrame = usePlaybackStore(state => state.seekToFrame)
  const seekTrigger = usePlaybackStore(state => state.seekTrigger)

  // 1. Restore Session (Zoom & Time)
  const restoredRef = useRef<string | null>(null) // Track which project ID we restored

  useEffect(() => {
    if (currentProject && currentProject.id !== restoredRef.current) {
      // Restore Zoom from saved project state. This is the legitimate "sync
      // React state from an external source on identity change" pattern that
      // useEffect exists for; the set-state-in-effect rule's auto-fix
      // (render-phase prevState comparison) doesn't fit because we also
      // need to call seekToFrame and toast below.
      if (currentProject.lastZoom) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setZoomLevel(currentProject.lastZoom)
      }

      // Restore Time. Runs again when the video finishes loading: the project
      // is only marked restored once `isVideoLoaded` is true.
      if (isVideoLoaded && currentProject.lastVideoTime > 0) {
        const targetFrame = frameOfTime(
          frameIndex,
          currentProject.lastVideoTime
        )
        seekToFrame(targetFrame)
        toast.info(t('timeline.restoredPosition'))
      }

      // Mark as restored so we don't keep seeking
      if (isVideoLoaded) {
        restoredRef.current = currentProject.id
      }
    }
  }, [currentProject, isVideoLoaded, frameIndex, seekToFrame, t])

  // 2. Auto-Save Session (Debounced)
  useEffect(() => {
    if (!currentProject || !isVideoLoaded) return

    const saveState = setTimeout(() => {
      const currentTime = presentationTimeOfFrame(frameIndex, currentFrame)
      commands
        .updateProjectState(currentProject.projectDir, currentTime, zoomLevel)
        .then(result => {
          if (result.status === 'error') {
            logger.error('Auto-save failed', { error: result.error })
          }
        })
        .catch((e: unknown) => logger.error('Auto-save threw', { error: e }))
    }, 2000) // Debounce 2s

    return () => clearTimeout(saveState)
  }, [currentProject, currentFrame, frameIndex, zoomLevel, isVideoLoaded])

  // Auto-scroll timeline to keep playhead visible on seek
  useEffect(() => {
    if (!seekTrigger || !tracksRef.current) return
    const container = tracksRef.current
    const playheadX =
      presentationTimeOfFrame(frameIndex, seekTrigger.frame) * zoomLevel
    const { scrollLeft, clientWidth } = container
    const margin = clientWidth * 0.15

    if (
      playheadX < scrollLeft + margin ||
      playheadX > scrollLeft + clientWidth - margin
    ) {
      container.scrollLeft = playheadX - clientWidth / 2
    }
    // Also sync the ruler
    if (rulerRef.current) {
      rulerRef.current.scrollLeft = container.scrollLeft
    }
  }, [seekTrigger, frameIndex, zoomLevel])

  // Use a default duration if video not loaded (e.g., 60 seconds)
  const effectiveDuration = isVideoLoaded ? duration : 60

  const contentWidth = effectiveDuration * zoomLevel

  // Wheel routing on the tracks scroller — mirrors VfxTimeline.
  // Mouse wheel + pinch both zoom (anchored on cursor X); trackpad
  // two-finger swipe falls through to native overflow-auto pan.
  // Native non-passive listener so preventDefault() actually blocks
  // the default scroll / page-zoom.
  useEffect(() => {
    const el = tracksRef.current
    if (!el) return

    const handleWheel = (event: WheelEvent) => {
      if (!isZoomWheel(event)) return
      event.preventDefault()

      const rect = el.getBoundingClientRect()
      const anchorX = Math.max(
        0,
        Math.min(rect.width, event.clientX - rect.left)
      )
      const anchorTime = (el.scrollLeft + anchorX) / zoomLevel
      const factor = event.deltaY > 0 ? 0.9 : 1.1

      setZoomLevel(prev => {
        const next = Math.min(Math.max(prev * factor, 5), 200)
        requestAnimationFrame(() => {
          el.scrollLeft = Math.max(0, anchorTime * next - anchorX)
          if (rulerRef.current) {
            rulerRef.current.scrollLeft = el.scrollLeft
          }
        })
        return next
      })
    }

    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleWheel)
  }, [zoomLevel])

  // Left-click drag → pan the tracks scroller (both axes).  We skip
  // clip / button / input targets so existing click-and-drag editing
  // on clips keeps working; the ruler lives in its own scroller above
  // tracksRef, so its click-to-seek is unaffected.
  const panRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    startScrollLeft: number
    startScrollTop: number
  } | null>(null)
  const [isPanning, setIsPanning] = useState(false)

  const handleTracksPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    if (target.closest('button, input, select')) return
    panRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startScrollLeft: e.currentTarget.scrollLeft,
      startScrollTop: e.currentTarget.scrollTop,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    setIsPanning(true)
  }

  const handleTracksPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== e.pointerId) return
    const el = e.currentTarget
    el.scrollLeft = pan.startScrollLeft - (e.clientX - pan.startX)
    el.scrollTop = pan.startScrollTop - (e.clientY - pan.startY)
  }

  const handleTracksPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== e.pointerId) return
    panRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setIsPanning(false)
  }

  // Sync scrolling
  const handleScroll = () => {
    if (tracksRef.current) {
      const { scrollTop, scrollLeft } = tracksRef.current
      if (sidebarRef.current) sidebarRef.current.scrollTop = scrollTop
      if (rulerRef.current) rulerRef.current.scrollLeft = scrollLeft
    }
  }

  const handleClipDoubleClick = (annotation: Annotation) => {
    if (useAnnotationRetagStore.getState().session) return
    setSelectedClipAnnotation(annotation)
    setClipPreviewOpen(true)
  }

  // Badge click: next region after the playhead, wrapping to the first.
  const handleNextOverlap = () => {
    const { currentFrame: frame } = usePlaybackStore.getState()
    const next =
      overlapRanges.find(range => range.startFrame > frame) ?? overlapRanges[0]
    if (next) seekToFrame(next.startFrame)
  }

  const handleOverlapSelect = (annotation: Annotation) => {
    const session = useAnnotationRetagStore.getState().session
    if (session && session.annotationId !== annotation.id) return
    useAnnotationStore.getState().selectAnnotation(annotation.id)
    if (tracksRef.current) revealClip(tracksRef.current, annotation.id)
  }

  return (
    <div className="flex flex-col h-full w-full bg-workspace border-t border-border">
      {/* Toolkit Header */}
      <div className="flex items-center justify-between px-2 py-1 bg-panel border-b border-border h-8 shrink-0">
        <span className="text-sm text-muted-foreground font-medium">
          {t('timeline.title')}{' '}
          {!isVideoLoaded && (
            <span className="text-foreground-subtle">
              ({t('timeline.noVideo')})
            </span>
          )}
        </span>
        <div className="flex items-center gap-1 min-w-0">
          {playlist && playlist.projectId === activeProjectId && (
            <ClipPlaylistBar
              source={playlist.source}
              index={playlist.index}
              count={playlist.ids.length}
              onPrevious={() => useClipPlaylistStore.getState().step(-1)}
              onNext={() => useClipPlaylistStore.getState().step(1)}
              onClose={() => useClipPlaylistStore.getState().end()}
            />
          )}
          {(projectAnnotations.length > 0 || qualifierChoices.length > 0) && (
            <QualifierFilterMenu
              options={filterOptions}
              choices={qualifierChoices}
              onChange={setQualifierChoices}
            />
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                aria-label={t('matrix.open')}
                onClick={() =>
                  void openMatrixWindow().catch(error =>
                    logger.error('Failed to open the Matrix window', { error })
                  )
                }
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
                }}
              >
                <Grid3x3 className="h-3 w-3" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t('matrix.open')}</TooltipContent>
          </Tooltip>
          <TimelineSeekControl />
          <TimelineRetagControl />
          {projectAnnotations.length > 0 && (
            <TimelineOverlapControl
              enabled={overlapsEnabled}
              count={overlapRanges.length}
              onToggle={() =>
                setOverlapState({
                  projectId: activeProjectId,
                  enabled: !overlapsEnabled,
                })
              }
              onNext={handleNextOverlap}
            />
          )}
          <Button
            aria-label={t('timeline.retag.zoomOut')}
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={handleZoomOut}
          >
            <ZoomOut className="h-3 w-3" />
          </Button>
          <span className="text-[10px] text-foreground-subtle w-8 text-center">
            {Math.round(zoomLevel)}px/s
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            aria-label={t('timeline.retag.zoomIn')}
            onClick={handleZoomIn}
          >
            <ZoomIn className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {/* Main Content Area - Split View (Resizable) */}
      <div className="flex flex-1 overflow-hidden">
        <ResizablePanelGroup direction="horizontal">
          {/* Left Sidebar (Headers) */}
          <ResizablePanel
            defaultSize={20}
            minSize={5}
            maxSize={40}
            className="flex flex-col bg-panel z-20"
          >
            {/* Grouping selector (aligns with ruler) */}
            <div className="h-8 border-b border-border shrink-0 bg-panel/50 flex items-center px-3">
              <TimelineRowControl
                rows={timelineRowsOf(
                  fifaView,
                  groupingMode,
                  canGroupBySubcategory
                )}
                onGroupingChange={handleGroupingChange}
                onFifaChange={fifaFilter.change}
              />
            </div>

            {/* Track Labels Scroller (Hidden Scrollbar) */}
            <div
              ref={sidebarRef}
              className="flex-1 overflow-hidden border-r border-border"
            >
              <TrackLabels
                groups={trackGroups}
                empty={
                  filtering ? (
                    <>
                      <span>{t('timeline.qualifierFilter.noMatch')}</span>
                      <Button
                        variant="link"
                        size="sm"
                        className="h-5 px-1 text-[10px] not-italic"
                        onClick={() => setQualifierChoices([])}
                      >
                        {t('timeline.qualifierFilter.clear')}
                      </Button>
                    </>
                  ) : undefined
                }
              />
            </div>
          </ResizablePanel>

          <ResizableHandle withHandle />

          {/* Right Timeline Area */}
          <ResizablePanel defaultSize={80}>
            <div className="flex flex-col h-full relative">
              {/* Ruler Container (Syncs Horizontal) */}
              <div
                ref={rulerRef}
                className="h-8 overflow-hidden border-b border-border bg-panel/30 relative shrink-0"
              >
                <div
                  style={{
                    width: `${Math.max(contentWidth, 100)}px`,
                    height: '100%',
                  }}
                >
                  <TimelineRuler
                    zoomLevel={zoomLevel}
                    duration={effectiveDuration}
                  >
                    {overlapsEnabled && (
                      <TimelineOverlapMarkers
                        key={activeProjectId}
                        ranges={overlapRanges}
                        annotations={shownProjectAnnotations}
                        zoomLevel={zoomLevel}
                        groupingMode={groupingMode}
                        rowOf={annotation => rowNames.get(annotation.id)}
                        onSelect={handleOverlapSelect}
                      />
                    )}
                  </TimelineRuler>
                </div>
              </div>

              {/* Tracks Container (Master Scroller) */}
              <div
                ref={tracksRef}
                className={`flex-1 overflow-auto relative ${
                  isPanning ? 'cursor-grabbing' : 'cursor-grab'
                }`}
                onScroll={handleScroll}
                onPointerDown={handleTracksPointerDown}
                onPointerMove={handleTracksPointerMove}
                onPointerUp={handleTracksPointerEnd}
                onPointerCancel={handleTracksPointerEnd}
              >
                <div
                  style={{
                    width: `${Math.max(contentWidth, 100)}px`,
                    minHeight: '100%',
                  }}
                  className="relative"
                >
                  <GapLayer
                    zoomLevel={zoomLevel}
                    duration={effectiveDuration}
                  />

                  <TimelineTracks
                    viewportRef={tracksRef}
                    zoomLevel={zoomLevel}
                    duration={effectiveDuration}
                    groups={trackGroups}
                    groupingMode={groupingMode}
                    clipColor={annotation =>
                      fifaTeamColor(annotation, fifaFilter.view)
                    }
                    clipContext={fifaTeamText}
                    onClipDoubleClick={handleClipDoubleClick}
                  />

                  <Playhead zoomLevel={zoomLevel} />
                </div>
              </div>
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>

      <ClipPreviewDialog
        open={clipPreviewOpen}
        onOpenChange={setClipPreviewOpen}
        annotation={selectedClipAnnotation}
      />
    </div>
  )
}
