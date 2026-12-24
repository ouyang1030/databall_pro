/**
 * Cross-window synchronization via Tauri events.
 *
 * Main window emits playback frame updates → Code Window receives them.
 * Code Window emits annotation changes → Main window reloads annotations.
 */
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event'
import { logger } from './logger'
import type { RetagSession } from '@/shared/stores/annotationRetagStore'
import type { FilterOptions } from '@/features/timeline/hooks/useTimelineFilter'
import type { Qualifier, TeamSide } from '@/lib/bindings'
import type { TimelineGroupingMode } from '@/features/timeline/utils/groupAnnotations'
import type { TimelineFilter } from '@/features/timeline/utils/timelineFilter'
import type { ClipPlaylistSource } from '@/features/timeline/stores/clipPlaylistStore'
import type {
  MatrixColumn,
  MatrixRowRef,
  QualifierMatrix,
} from '@/features/timeline/utils/qualifierMatrix'
import type { TimelineRows } from '@/features/timeline/utils/timelineRows'

const PLAYBACK_SYNC_EVENT = 'cross:playback-sync'
const TOGGLE_PLAYBACK_EVENT = 'cross:toggle-playback'
const STEP_FRAME_EVENT = 'cross:step-frame'
const ANNOTATION_CHANGED_EVENT = 'cross:annotation-changed'
const LAYOUT_CHANGED_EVENT = 'cross:layout-changed'
const EMBED_CODE_WINDOW_EVENT = 'cross:embed-code-window'
const PROJECT_CHANGED_EVENT = 'cross:project-changed'
const PROJECT_CLEARED_EVENT = 'cross:project-cleared'
const REQUEST_CURRENT_PROJECT_EVENT = 'cross:request-current-project'
const LANGUAGE_CHANGED_EVENT = 'cross:language-changed'

interface PlaybackSyncPayload {
  currentFrame: number
  isPlaying: boolean
}

interface AnnotationChangedPayload {
  projectDir: string
  projectId: string
}

export type MatchInputsChange = {
  projectId: string
  projectDir: string
} & (
  | { kind: 'clock'; syncOffsetMs: number; driftRate: number }
  | { kind: 'dataset' }
)

const MATCH_INPUTS_EVENT = 'cross:match-inputs-changed'

export function emitMatchInputsChanged(change: MatchInputsChange): void {
  // A failed notification cannot undo a successful save or import.
  void emit(MATCH_INPUTS_EVENT, change).catch(error =>
    logger.warn('Failed to notify Telestration of match changes', { error })
  )
}

export function onMatchInputsChanged(
  handler: (change: MatchInputsChange) => void
): Promise<UnlistenFn> {
  return listen<MatchInputsChange>(MATCH_INPUTS_EVENT, event =>
    handler(event.payload)
  )
}

function logEmit(event: string, payload?: unknown): void {
  logger.debug('[cross-sync] emit', { event, payload })
}

function logReceive(event: string, payload?: unknown): void {
  logger.debug('[cross-sync] receive', { event, payload })
}

/** Main window: broadcast currentFrame changes to other windows */
export function emitPlaybackSync(payload: PlaybackSyncPayload): void {
  logEmit(PLAYBACK_SYNC_EVENT, payload)
  emit(PLAYBACK_SYNC_EVENT, payload)
}

/** Code Window: listen for playback sync from main window */
export function onPlaybackSync(
  callback: (payload: PlaybackSyncPayload) => void
): Promise<UnlistenFn> {
  return listen<PlaybackSyncPayload>(PLAYBACK_SYNC_EVENT, event => {
    logReceive(PLAYBACK_SYNC_EVENT, event.payload)
    callback(event.payload)
  })
}

/** Code Window: request main window to toggle play/pause */
export function emitTogglePlayback(): void {
  logEmit(TOGGLE_PLAYBACK_EVENT)
  emit(TOGGLE_PLAYBACK_EVENT)
}

/** Main window: listen for toggle-playback request from Code Window */
export function onTogglePlayback(callback: () => void): Promise<UnlistenFn> {
  return listen(TOGGLE_PLAYBACK_EVENT, () => {
    logReceive(TOGGLE_PLAYBACK_EVENT)
    callback()
  })
}

/** Code Window: request main window to step frame forward/backward */
export function emitStepFrame(direction: 'forward' | 'backward'): void {
  logEmit(STEP_FRAME_EVENT, { direction })
  emit(STEP_FRAME_EVENT, { direction })
}

/** Main window: listen for step-frame request from Code Window */
export function onStepFrame(
  callback: (direction: 'forward' | 'backward') => void
): Promise<UnlistenFn> {
  return listen<{ direction: 'forward' | 'backward' }>(
    STEP_FRAME_EVENT,
    event => {
      logReceive(STEP_FRAME_EVENT, event.payload)
      callback(event.payload.direction)
    }
  )
}

/** Code Window: notify main window that annotations changed */
export function emitAnnotationChanged(payload: AnnotationChangedPayload): void {
  logEmit(ANNOTATION_CHANGED_EVENT, payload)
  emit(ANNOTATION_CHANGED_EVENT, payload)
}

/** Main window: listen for annotation changes from Code Window */
export function onAnnotationChanged(
  callback: (payload: AnnotationChangedPayload) => void
): Promise<UnlistenFn> {
  return listen<AnnotationChangedPayload>(ANNOTATION_CHANGED_EVENT, event => {
    logReceive(ANNOTATION_CHANGED_EVENT, event.payload)
    callback(event.payload)
  })
}

/** Code Window: notify main window that button layout changed (shortcuts may have changed) */
export function emitLayoutChanged(payload: { projectDir: string }): void {
  logEmit(LAYOUT_CHANGED_EVENT, payload)
  emit(LAYOUT_CHANGED_EVENT, payload)
}

/** Main window: listen for layout changes from Code Window */
export function onLayoutChanged(
  callback: (payload: { projectDir: string }) => void
): Promise<UnlistenFn> {
  return listen<{ projectDir: string }>(LAYOUT_CHANGED_EVENT, event => {
    logReceive(LAYOUT_CHANGED_EVENT, event.payload)
    callback(event.payload)
  })
}

/** Code Window: request main window to embed/un-embed it into the pitch panel */
export function emitEmbedCodeWindow(embed: boolean): Promise<void> {
  logEmit(EMBED_CODE_WINDOW_EVENT, { embed })
  return emit(EMBED_CODE_WINDOW_EVENT, { embed })
}

/** Main window: listen for embed requests from Code Window */
export function onEmbedCodeWindow(
  callback: (embed: boolean) => void
): Promise<UnlistenFn> {
  return listen<{ embed: boolean }>(EMBED_CODE_WINDOW_EVENT, event => {
    logReceive(EMBED_CODE_WINDOW_EVENT, event.payload)
    callback(event.payload.embed)
  })
}

/** Main window: notify auxiliary windows (Code Window) that a project was opened/created */
export function emitProjectChanged(payload: { projectDir: string }): void {
  logger.info('[cross-sync] emit project-changed', {
    projectDir: payload.projectDir,
  })
  emit(PROJECT_CHANGED_EVENT, payload)
}

/** Auxiliary windows: listen for project-opened/created events from the main window */
export function onProjectChanged(
  callback: (payload: { projectDir: string }) => void
): Promise<UnlistenFn> {
  return listen<{ projectDir: string }>(PROJECT_CHANGED_EVENT, event => {
    logger.info('[cross-sync] receive project-changed', {
      projectDir: event.payload?.projectDir,
    })
    callback(event.payload)
  })
}

/** Main window: notify auxiliary windows that the current project was closed */
export function emitProjectCleared(): void {
  logger.info('[cross-sync] emit project-cleared')
  emit(PROJECT_CLEARED_EVENT)
}

/** Auxiliary windows: listen for project-closed events from the main window */
export function onProjectCleared(callback: () => void): Promise<UnlistenFn> {
  return listen(PROJECT_CLEARED_EVENT, () => {
    logger.info('[cross-sync] receive project-cleared')
    callback()
  })
}

/** Auxiliary windows: ask the main window to re-broadcast its current project.
 *  Used as a fallback when the child window can't reliably read the project
 *  from its URL params (Windows path encoding edge cases, late spawn, etc.). */
export function emitRequestCurrentProject(): void {
  logger.info('[cross-sync] emit request-current-project (handshake)')
  emit(REQUEST_CURRENT_PROJECT_EVENT)
}

/** Main window: respond to a child-window request by re-emitting the current
 *  project (or `cleared` if nothing is open). */
export function onRequestCurrentProject(
  callback: () => void
): Promise<UnlistenFn> {
  return listen(REQUEST_CURRENT_PROJECT_EVENT, () => {
    logger.info('[cross-sync] receive request-current-project (handshake)')
    callback()
  })
}

/** Broadcast language change to all windows (Code Window, Telestration Window, Main Window) */
export function emitLanguageChanged(language: string): void {
  logEmit(LANGUAGE_CHANGED_EVENT, { language })
  emit(LANGUAGE_CHANGED_EVENT, { language })
}

/** Listen for language change events from other windows */
export function onLanguageChanged(
  callback: (language: string) => void
): Promise<UnlistenFn> {
  return listen<{ language: string }>(LANGUAGE_CHANGED_EVENT, event => {
    logReceive(LANGUAGE_CHANGED_EVENT, event.payload)
    if (event.payload?.language) {
      callback(event.payload.language)
    }
  })
}

export interface CodeWindowSnapshot {
  authorityId: string
  clientId: string | null
  authorityStartedAt: number
  revision: number
  sequence: number
  connected: boolean
  projectId: string | null
  projectDir: string | null
  session: RetagSession | null
  error: string | null
  isEditMode: boolean
  pendingButtonId: string | null
  pendingAnnotationId: string | null
  /** The qualifiers of the annotation a qualifier button would act on, so
   *  the independent window highlights the same qualifier buttons. */
  targetQualifiers: Qualifier[] | null
  /** That annotation's team, so the independent window lights the same
   *  team button. Absent from a main window older than teams. */
  targetTeam?: TeamSide | null
  /** That annotation's codes, so the independent window shows the same
   *  linked qualifier buttons. */
  targetCodes: string[] | null
}

export type CodeWindowRequest = {
  id: string
  clientId: string
  sourceWindow: 'code-window'
  authorityId: string | null
  revision: number
  sessionId: string | null
  projectId: string | null
} & CodeWindowAction

export type CodeWindowAction =
  | { kind: 'tag'; buttonId: string }
  | { kind: 'edit'; isEditMode: boolean }
  | { kind: 'commit' | 'cancel' | 'snapshot' | 'ready' | 'closed' }

export type ButtonFeedback =
  `${'qualifiers' | 'annotation.team'}.${'noTarget' | 'retagSession' | 'saveFailed'}`

export interface CodeWindowResult {
  requestId: string
  authorityId: string
  clientId: string
  projectId: string | null
  feedback: ButtonFeedback | null
}

export function emitCodeWindowResult(result: CodeWindowResult): Promise<void> {
  return emit('cross:code-window-result', result)
}

export function onCodeWindowResult(
  handler: (result: CodeWindowResult) => void
): Promise<UnlistenFn> {
  return listen<CodeWindowResult>('cross:code-window-result', event =>
    handler(event.payload)
  )
}

export function emitCodeWindowSnapshot(
  payload: CodeWindowSnapshot
): Promise<void> {
  return emit('cross:code-window-state', payload)
}

export function onCodeWindowSnapshot(
  callback: (payload: CodeWindowSnapshot) => void
): Promise<UnlistenFn> {
  return listen<CodeWindowSnapshot>('cross:code-window-state', event =>
    callback(event.payload)
  )
}

export function emitCodeWindowRequest(
  payload: CodeWindowRequest
): Promise<void> {
  return emit('cross:code-window-request', payload)
}

export function onCodeWindowRequest(
  callback: (payload: CodeWindowRequest) => void
): Promise<UnlistenFn> {
  return listen<CodeWindowRequest>('cross:code-window-request', event =>
    callback(event.payload)
  )
}

/** The list of clips a matrix number plays, as the Matrix window shows it. */
export interface MatrixPlaylistView {
  row: ClipPlaylistSource['row']
  column: MatrixColumn | null
  index: number
  count: number
}

/**
 * Main window → Matrix window: everything the Matrix window shows. It computes
 * nothing itself; the main window sends a new snapshot whenever it changes.
 */
export interface MatrixWindowSnapshot {
  /** Changes when the main window reloads; `sequence` orders within one. */
  authorityId: string
  sequence: number
  project: { id: string; name: string } | null
  rows: TimelineRows | null
  /** The Timeline's filter, and what its panel offers. */
  filter: TimelineFilter
  options: FilterOptions | null
  matrix: QualifierMatrix | null
  hiddenGroups: (string | null)[]
  playlist: MatrixPlaylistView | null
  /** Why a number cannot start a list now. */
  blocked: 'noVideo' | 'retag' | null
}

/** Matrix window → main window. */
export type MatrixWindowRequest =
  | { kind: 'snapshot' }
  | {
      kind: 'play'
      projectId: string
      row: MatrixRowRef
      /** A qualifier, or null for all the annotations. */
      column: MatrixColumn | null
    }
  | {
      kind: 'playlist'
      projectId: string
      action: 'previous' | 'next' | 'close'
    }
  | { kind: 'grouping'; projectId: string; mode: TimelineGroupingMode }
  | { kind: 'filter'; projectId: string; filter: TimelineFilter }
  | { kind: 'hiddenGroups'; projectId: string; groups: (string | null)[] }

const MATRIX_STATE_EVENT = 'cross:matrix-state'
const MATRIX_REQUEST_EVENT = 'cross:matrix-request'

export function emitMatrixSnapshot(
  payload: MatrixWindowSnapshot
): Promise<void> {
  return emit(MATRIX_STATE_EVENT, payload)
}

export function onMatrixSnapshot(
  callback: (payload: MatrixWindowSnapshot) => void
): Promise<UnlistenFn> {
  return listen<MatrixWindowSnapshot>(MATRIX_STATE_EVENT, event =>
    callback(event.payload)
  )
}

export function emitMatrixRequest(payload: MatrixWindowRequest): Promise<void> {
  return emit(MATRIX_REQUEST_EVENT, payload)
}

export function onMatrixRequest(
  callback: (payload: MatrixWindowRequest) => void
): Promise<UnlistenFn> {
  return listen<MatrixWindowRequest>(MATRIX_REQUEST_EVENT, event =>
    callback(event.payload)
  )
}
