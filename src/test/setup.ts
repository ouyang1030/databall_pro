import '@testing-library/jest-dom'
import { vi } from 'vitest'
import '@/i18n/config'

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation(query => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(), // deprecated
    removeListener: vi.fn(), // deprecated
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
})

// Mock PointerCapture methods for Radix UI
Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', {
  value: () => false,
  writable: true,
})
Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
  value: () => {},
  writable: true,
})
Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', {
  value: () => {},
  writable: true,
})
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
  value: () => {},
  writable: true,
})

global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// Tauri SDK shim: every public API in @tauri-apps/api ultimately routes
// through `window.__TAURI_INTERNALS__` (invoke, transformCallback, etc.).
// Defining the global here makes ALL plugin SDKs (plugin-os, plugin-dialog,
// plugin-updater, plugin-fs, menu/window/event APIs) no-op cleanly inside
// jsdom — no need to mock each module individually.
Object.defineProperty(window, '__TAURI_INTERNALS__', {
  configurable: true,
  writable: true,
  value: {
    invoke: vi.fn().mockResolvedValue(null),
    transformCallback: vi.fn(() => 0),
    convertFileSrc: vi.fn((src: string) => src),
    metadata: { currentWebview: 'main', currentWindow: 'main' },
    plugins: {},
  },
})

Object.defineProperty(window, '__TAURI_OS_PLUGIN_INTERNALS__', {
  configurable: true,
  writable: true,
  value: { platform: 'macos' },
})

// Higher-level mocks for common APIs whose default mock value matters for
// component behaviour (returning a concrete stub vs. `null`).
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
  emit: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: vi.fn().mockResolvedValue(null),
}))

// Mock typed Tauri bindings (tauri-specta generated)
vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    stopLiveCapture: vi.fn().mockResolvedValue({ status: 'ok', data: '' }),
    loadPreferences: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: { theme: 'system' } }),
    savePreferences: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    sendNativeNotification: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: null }),
    loadImportedTrackingData: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: [] }),
    loadActiveProviderAnalysisData: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: null }),
    loadTrackedPlayers: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
    loadTrackedGoalkeepers: vi.fn().mockResolvedValue({
      status: 'ok',
      data: { homePlayerId: null, awayPlayerId: null },
    }),
    preflightProviderBundle: vi.fn().mockImplementation((paths: string[]) => ({
      status: 'ok',
      data: {
        kind: 'canonical_csv',
        matchId: null,
        homeTeam: null,
        awayTeam: null,
        matchDate: null,
        frameRate: 0,
        files: paths.map(path => ({
          name: path.split(/[/\\]/).pop() ?? path,
          sizeBytes: 0,
        })),
        warnings: [],
        automaticIdentityMatches: 0,
        identityCandidates: [],
        csvSourceHint: null,
        timelines: [],
      },
    })),
    importProviderBundle: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: { imported: true } }),
    cancelProviderImport: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: true }),
    importFifaTimeline: vi.fn().mockResolvedValue({
      status: 'ok',
      data: {
        created: [],
        replaced: [],
        matchedLabels: 0,
        playerLabels: 0,
        matchedPlayers: 0,
        playerRows: 0,
        outsideVideo: 0,
        replacedSeparators: 0,
        frameIndex: false,
      },
    }),
    replaceAnnotations: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    setAnnotationQualifiers: vi.fn().mockResolvedValue({
      status: 'error',
      error: { type: 'NotFound', message: 'Annotation not found' },
    }),
    analyzePlayer: vi.fn().mockResolvedValue({
      status: 'error',
      error: { type: 'NotFound', message: 'Player not found' },
    }),
    exportVideoRanges: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
    stopVideoExport: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    exportAnnotationList: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: null }),
    loadDataExportRows: vi.fn().mockResolvedValue({
      status: 'ok',
      data: { trackingFrames: 0, providerEvents: 0 },
    }),
    setAnnotationTeam: vi.fn().mockResolvedValue({
      status: 'error',
      error: { type: 'NotFound', message: 'Annotation not found' },
    }),
    getProjectAnnotations: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: [] }),
    saveCodeWindowBackup: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: null }),
    loadCodeWindowBackup: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: null }),
    // Infallible command: returns the struct directly, not a Result.
    pitchAnimationLimits: vi
      .fn()
      .mockResolvedValue({ maxFrames: 3600, minFps: 1, maxFps: 60 }),
    // NewLiveProjectDialog's mount-time cleanup calls closeWebPlayer; tests
    // that render MainWindow indirectly trigger this even when the dialog
    // itself never opens. Stub both Web Player commands so they no-op.
    openWebPlayer: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    closeWebPlayer: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    getMediaUrl: vi
      .fn()
      .mockImplementation((path: string) =>
        Promise.resolve({ status: 'ok', data: path })
      ),
    resolveLiveTagFrames: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: false }),
    buildFrameIndex: vi.fn().mockResolvedValue({
      status: 'ok',
      data: { fps: 25, count: 0, ptsMs: [] },
    }),
    probeFrameRate: vi.fn().mockResolvedValue({ status: 'ok', data: 25 }),
    trimVideo: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: '/tmp/trimmed.mp4' }),
    replaceFile: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
  },
}))
