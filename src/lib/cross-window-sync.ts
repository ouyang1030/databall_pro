/**
 * Cross-window synchronization via Tauri events.
 *
 * Main window emits playback frame updates → Code Window receives them.
 * Code Window emits annotation changes → Main window reloads annotations.
 */
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event'

const PLAYBACK_SYNC_EVENT = 'cross:playback-sync'
const TOGGLE_PLAYBACK_EVENT = 'cross:toggle-playback'
const STEP_FRAME_EVENT = 'cross:step-frame'
const ANNOTATION_CHANGED_EVENT = 'cross:annotation-changed'
const LAYOUT_CHANGED_EVENT = 'cross:layout-changed'
const EMBED_CODE_WINDOW_EVENT = 'cross:embed-code-window'
const PROJECT_CHANGED_EVENT = 'cross:project-changed'
const PROJECT_CLEARED_EVENT = 'cross:project-cleared'

interface PlaybackSyncPayload {
  currentFrame: number
  isPlaying: boolean
}

interface AnnotationChangedPayload {
  projectDir: string
  projectId: string
}

/** Main window: broadcast currentFrame changes to other windows */
export function emitPlaybackSync(payload: PlaybackSyncPayload): void {
  emit(PLAYBACK_SYNC_EVENT, payload)
}

/** Code Window: listen for playback sync from main window */
export function onPlaybackSync(
  callback: (payload: PlaybackSyncPayload) => void
): Promise<UnlistenFn> {
  return listen<PlaybackSyncPayload>(PLAYBACK_SYNC_EVENT, event => {
    callback(event.payload)
  })
}

/** Code Window: request main window to toggle play/pause */
export function emitTogglePlayback(): void {
  emit(TOGGLE_PLAYBACK_EVENT)
}

/** Main window: listen for toggle-playback request from Code Window */
export function onTogglePlayback(callback: () => void): Promise<UnlistenFn> {
  return listen(TOGGLE_PLAYBACK_EVENT, () => {
    callback()
  })
}

/** Code Window: request main window to step frame forward/backward */
export function emitStepFrame(direction: 'forward' | 'backward'): void {
  emit(STEP_FRAME_EVENT, { direction })
}

/** Main window: listen for step-frame request from Code Window */
export function onStepFrame(
  callback: (direction: 'forward' | 'backward') => void
): Promise<UnlistenFn> {
  return listen<{ direction: 'forward' | 'backward' }>(
    STEP_FRAME_EVENT,
    event => {
      callback(event.payload.direction)
    }
  )
}

/** Code Window: notify main window that annotations changed */
export function emitAnnotationChanged(payload: AnnotationChangedPayload): void {
  emit(ANNOTATION_CHANGED_EVENT, payload)
}

/** Main window: listen for annotation changes from Code Window */
export function onAnnotationChanged(
  callback: (payload: AnnotationChangedPayload) => void
): Promise<UnlistenFn> {
  return listen<AnnotationChangedPayload>(ANNOTATION_CHANGED_EVENT, event => {
    callback(event.payload)
  })
}

/** Code Window: notify main window that button layout changed (shortcuts may have changed) */
export function emitLayoutChanged(payload: { projectDir: string }): void {
  emit(LAYOUT_CHANGED_EVENT, payload)
}

/** Main window: listen for layout changes from Code Window */
export function onLayoutChanged(
  callback: (payload: { projectDir: string }) => void
): Promise<UnlistenFn> {
  return listen<{ projectDir: string }>(LAYOUT_CHANGED_EVENT, event => {
    callback(event.payload)
  })
}

/** Code Window: request main window to embed/un-embed it into the pitch panel */
export function emitEmbedCodeWindow(embed: boolean): void {
  emit(EMBED_CODE_WINDOW_EVENT, { embed })
}

/** Main window: listen for embed requests from Code Window */
export function onEmbedCodeWindow(
  callback: (embed: boolean) => void
): Promise<UnlistenFn> {
  return listen<{ embed: boolean }>(EMBED_CODE_WINDOW_EVENT, event => {
    callback(event.payload.embed)
  })
}

/** Main window: notify auxiliary windows (Code Window) that a project was opened/created */
export function emitProjectChanged(payload: { projectDir: string }): void {
  emit(PROJECT_CHANGED_EVENT, payload)
}

/** Auxiliary windows: listen for project-opened/created events from the main window */
export function onProjectChanged(
  callback: (payload: { projectDir: string }) => void
): Promise<UnlistenFn> {
  return listen<{ projectDir: string }>(PROJECT_CHANGED_EVENT, event => {
    callback(event.payload)
  })
}

/** Main window: notify auxiliary windows that the current project was closed */
export function emitProjectCleared(): void {
  emit(PROJECT_CLEARED_EVENT)
}

/** Auxiliary windows: listen for project-closed events from the main window */
export function onProjectCleared(callback: () => void): Promise<UnlistenFn> {
  return listen(PROJECT_CLEARED_EVENT, () => {
    callback()
  })
}
