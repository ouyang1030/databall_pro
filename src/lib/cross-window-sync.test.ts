import { describe, it, expect, vi, beforeEach } from 'vitest'

// Capture listeners registered via listen()
const listeners = new Map<string, (event: any) => void>()
const mockEmit = vi.fn()
const mockUnlisten = vi.fn()

vi.mock('@tauri-apps/api/event', () => ({
  emit: (...args: any[]) => mockEmit(...args),
  listen: (event: string, handler: (event: any) => void) => {
    listeners.set(event, handler)
    return Promise.resolve(mockUnlisten)
  },
}))

import {
  emitMatchInputsChanged,
  onMatchInputsChanged,
  emitPlaybackSync,
  onPlaybackSync,
  emitTogglePlayback,
  onTogglePlayback,
  emitStepFrame,
  onStepFrame,
  emitAnnotationChanged,
  onAnnotationChanged,
  emitLayoutChanged,
  onLayoutChanged,
  emitEmbedCodeWindow,
  onEmbedCodeWindow,
  emitLanguageChanged,
  onLanguageChanged,
  emitMatrixSnapshot,
  onMatrixSnapshot,
  emitMatrixRequest,
  onMatrixRequest,
  type MatrixWindowSnapshot,
} from './cross-window-sync'

describe('cross-window-sync', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    listeners.clear()
  })

  it('passes saved match timing with its project scope', async () => {
    const change = {
      kind: 'clock' as const,
      projectDir: '/p',
      projectId: 'id',
      syncOffsetMs: 1250,
      driftRate: 1.002,
    }
    const handler = vi.fn()
    await onMatchInputsChanged(handler)
    mockEmit.mockResolvedValueOnce(undefined)
    emitMatchInputsChanged(change)
    expect(mockEmit).toHaveBeenCalledWith('cross:match-inputs-changed', change)
    listeners.get('cross:match-inputs-changed')!({ payload: change })
    expect(handler).toHaveBeenCalledWith(change)
  })

  describe('playback sync', () => {
    it('emits playback sync with payload', () => {
      emitPlaybackSync({ currentFrame: 42, isPlaying: true })
      expect(mockEmit).toHaveBeenCalledWith('cross:playback-sync', {
        currentFrame: 42,
        isPlaying: true,
      })
    })

    it('listens for playback sync and invokes callback', async () => {
      const cb = vi.fn()
      const unlisten = await onPlaybackSync(cb)

      const handler = listeners.get('cross:playback-sync')!
      handler({ payload: { currentFrame: 10, isPlaying: false } })

      expect(cb).toHaveBeenCalledWith({ currentFrame: 10, isPlaying: false })
      expect(unlisten).toBe(mockUnlisten)
    })
  })

  describe('toggle playback', () => {
    it('emits toggle playback event', () => {
      emitTogglePlayback()
      expect(mockEmit).toHaveBeenCalledWith('cross:toggle-playback')
    })

    it('listens for toggle playback and invokes callback', async () => {
      const cb = vi.fn()
      await onTogglePlayback(cb)

      const handler = listeners.get('cross:toggle-playback')!
      handler({ payload: undefined })

      expect(cb).toHaveBeenCalledTimes(1)
    })
  })

  describe('step frame', () => {
    it('emits step-frame forward', () => {
      emitStepFrame('forward')
      expect(mockEmit).toHaveBeenCalledWith('cross:step-frame', {
        direction: 'forward',
      })
    })

    it('emits step-frame backward', () => {
      emitStepFrame('backward')
      expect(mockEmit).toHaveBeenCalledWith('cross:step-frame', {
        direction: 'backward',
      })
    })

    it('listens for step-frame and passes direction to callback', async () => {
      const cb = vi.fn()
      await onStepFrame(cb)

      const handler = listeners.get('cross:step-frame')!
      handler({ payload: { direction: 'forward' } })
      expect(cb).toHaveBeenCalledWith('forward')

      handler({ payload: { direction: 'backward' } })
      expect(cb).toHaveBeenCalledWith('backward')
    })
  })

  describe('annotation changed', () => {
    it('emits annotation changed with payload', () => {
      emitAnnotationChanged({ projectDir: '/dir', projectId: 'p1' })
      expect(mockEmit).toHaveBeenCalledWith('cross:annotation-changed', {
        projectDir: '/dir',
        projectId: 'p1',
      })
    })

    it('listens for annotation changed', async () => {
      const cb = vi.fn()
      await onAnnotationChanged(cb)

      const handler = listeners.get('cross:annotation-changed')!
      handler({ payload: { projectDir: '/d', projectId: 'p2' } })

      expect(cb).toHaveBeenCalledWith({ projectDir: '/d', projectId: 'p2' })
    })
  })

  describe('layout changed', () => {
    it('emits layout changed with payload', () => {
      emitLayoutChanged({ projectDir: '/proj' })
      expect(mockEmit).toHaveBeenCalledWith('cross:layout-changed', {
        projectDir: '/proj',
      })
    })

    it('listens for layout changed', async () => {
      const cb = vi.fn()
      await onLayoutChanged(cb)

      const handler = listeners.get('cross:layout-changed')!
      handler({ payload: { projectDir: '/proj' } })

      expect(cb).toHaveBeenCalledWith({ projectDir: '/proj' })
    })
  })

  describe('embed code window', () => {
    it('emits embed event with embed=true', () => {
      emitEmbedCodeWindow(true)
      expect(mockEmit).toHaveBeenCalledWith('cross:embed-code-window', {
        embed: true,
      })
    })

    it('emits embed event with embed=false', () => {
      emitEmbedCodeWindow(false)
      expect(mockEmit).toHaveBeenCalledWith('cross:embed-code-window', {
        embed: false,
      })
    })

    it('listens for embed event and passes the boolean to callback', async () => {
      const cb = vi.fn()
      await onEmbedCodeWindow(cb)

      const handler = listeners.get('cross:embed-code-window')!
      handler({ payload: { embed: true } })
      expect(cb).toHaveBeenCalledWith(true)

      handler({ payload: { embed: false } })
      expect(cb).toHaveBeenCalledWith(false)
    })
  })

  describe('language changed', () => {
    it('emits language changed event with language code', () => {
      emitLanguageChanged('zh')
      expect(mockEmit).toHaveBeenCalledWith('cross:language-changed', {
        language: 'zh',
      })
    })

    it('listens for language changed event and invokes callback', async () => {
      const cb = vi.fn()
      await onLanguageChanged(cb)

      const handler = listeners.get('cross:language-changed')!
      handler({ payload: { language: 'zh' } })

      expect(cb).toHaveBeenCalledWith('zh')
    })
  })

  describe('matrix window', () => {
    const snapshot: MatrixWindowSnapshot = {
      authorityId: 'main',
      sequence: 1,
      project: null,
      rows: null,
      filter: {
        codes: [],
        qualifiers: [],
        hasNotes: false,
        openEnded: false,
      },
      options: null,
      matrix: null,
      hiddenGroups: [],
      playlist: null,
      blocked: null,
    }

    it('sends snapshots to the Matrix window', async () => {
      await emitMatrixSnapshot(snapshot)
      expect(mockEmit).toHaveBeenCalledWith('cross:matrix-state', snapshot)
      const cb = vi.fn()
      await onMatrixSnapshot(cb)
      listeners.get('cross:matrix-state')!({ payload: snapshot })
      expect(cb).toHaveBeenCalledWith(snapshot)
    })

    it('sends requests to the main window', async () => {
      const request = {
        kind: 'play' as const,
        projectId: 'p1',
        row: 'Build up',
        column: { group: 'Outcome', text: 'Won' },
      }
      await emitMatrixRequest(request)
      expect(mockEmit).toHaveBeenCalledWith('cross:matrix-request', request)
      const cb = vi.fn()
      await onMatrixRequest(cb)
      listeners.get('cross:matrix-request')!({ payload: request })
      expect(cb).toHaveBeenCalledWith(request)
    })
  })
})
