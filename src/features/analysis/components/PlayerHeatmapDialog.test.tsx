import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PlayerHeatmapDialog } from './PlayerHeatmapDialog'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { commands } from '@/shared/types'
import * as kdeUtils from '../utils/kde'

// ── Mock Dependencies ────────────────────────────────────────────────────────

// 1. Mock Translations
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: any) => {
      const map: Record<string, string> = {
        'analysis.heatmap.title': 'Player Heatmap',
        'analysis.heatmap.description': 'Visualize player positioning density',
        'analysis.heatmap.noData': 'Import tracking data to generate heatmaps',
        'analysis.heatmap.player': 'Player',
        'analysis.heatmap.selectPlayer': 'Select player',
        'analysis.heatmap.bandwidth': 'Bandwidth: {{value}}m',
        'analysis.heatmap.copyClipboard': 'Copy to Clipboard',
        'analysis.heatmap.savePng': 'Save Image',
        'toast.success.heatmapSaved': 'Saved',
        'toast.success.heatmapCopied': 'Copied',
        'toast.error.heatmapSaveFailed': 'Save Failed',
        'toast.error.heatmapCopyFailed': 'Copy Failed',
      }
      if (options?.value)
        return map[key]?.replace('{{value}}', options.value) || key
      return map[key] || key
    },
  }),
}))

// 2. Mock Stores
vi.mock('@/shared/stores/trackingStore', () => ({
  useTrackingStore: vi.fn(),
}))

vi.mock('@/shared/types', async importOriginal => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await importOriginal<typeof import('@/shared/types')>()
  return { ...actual, commands: { loadPlayerTrack: vi.fn() } }
})

vi.mock('@/shared/stores/projectStore', () => ({
  useProjectStore: {
    getState: vi.fn(),
    subscribe: vi.fn(),
  },
}))

// 3. Mock Tauri APIs
vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: vi.fn(),
}))

vi.mock('@tauri-apps/plugin-fs', () => ({
  writeFile: vi.fn(),
  mkdir: vi.fn(),
}))

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeImage: vi.fn(),
}))

vi.mock('@tauri-apps/api/image', () => ({
  Image: {
    fromBytes: vi.fn(() => ({})), // return mock image object
  },
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('../hooks/useAnnotationTimeFilter', () => ({
  useAnnotationTimeFilter: () => ({
    categoryFilter: 'all',
    subcategoryFilter: 'all',
    labelFilter: 'all',
    setCategoryFilter: vi.fn(),
    setSubcategoryFilter: vi.fn(),
    setLabelFilter: vi.fn(),
    categories: [],
    subcategories: [],
    labels: [],
    computeTimeRanges: () => null, // No filtering
    resetFilters: vi.fn(),
  }),
}))

// 4. Mock UI Components (Radix wrappers)
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <div data-testid="mock-select" data-value={value}>
      <span data-testid="select-current-value">{value}</span>
      {/* Hidden button to simulate selection change to Home__P1 */}
      <button
        data-testid="select-trigger-sim"
        onClick={() => onValueChange('Home__P1')}
      >
        Select P1
      </button>
      {children}
    </div>
  ),
  SelectTrigger: ({ children }: any) => <div>{children}</div>,
  SelectValue: ({ placeholder }: any) => <span>{placeholder}</span>,
  SelectContent: ({ children }: any) => <div>{children}</div>,
  SelectItem: ({ children }: any) => <div>{children}</div>,
}))

vi.mock('@/components/ui/slider', () => ({
  Slider: ({ value, onValueChange, max }: any) => (
    <button
      data-testid="slider-mock"
      onClick={() => onValueChange([max])} // Click sets to max
    >
      Value: {value[0]}
    </button>
  ),
}))

vi.mock('@/components/ui/context-menu', () => ({
  ContextMenu: ({ children }: any) => <div>{children}</div>,
  ContextMenuTrigger: ({ children }: any) => (
    <div data-testid="ctx-trigger">{children}</div>
  ),
  ContextMenuContent: ({ children }: any) => (
    <div data-testid="ctx-content">{children}</div>
  ),
  ContextMenuItem: ({ children, onClick }: any) => (
    <button data-testid="ctx-item" onClick={onClick}>
      {children}
    </button>
  ),
}))

// 5. Mock Canvas
// Simple mock for canvas context to prevent errors during rendering
const mockContext = {
  scale: vi.fn(),
  fillStyle: '',
  strokeStyle: '',
  lineWidth: 0,
  fillRect: vi.fn(),
  strokeRect: vi.fn(),
  beginPath: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  stroke: vi.fn(),
  arc: vi.fn(),
  fill: vi.fn(),
  closePath: vi.fn(),
  createImageData: vi.fn(() => ({
    data: new Uint8ClampedArray(4 * 10 * 10),
    width: 10,
    height: 10,
  })),
  putImageData: vi.fn((_image: ImageData, _x: number, _y: number) => {}),
  save: vi.fn(),
  restore: vi.fn(),
  drawImage: vi.fn(),
  font: '',
  textAlign: '',
  fillText: vi.fn(),
}

// 6. Mock KDE to be lightweight
vi.spyOn(kdeUtils, 'computeKDE').mockReturnValue({
  max: 10,
  grid: new Float64Array(100).fill(1), // Dummy grid
  width: 10,
  height: 10,
})

// ─────────────────────────────────────────────────────────────────────────────

describe('PlayerHeatmapDialog', () => {
  const defaultPlayers = [
    { teamId: 'Home', playerId: 'P1', side: 'home' },
    { teamId: 'Away', playerId: 'P2', side: 'away' },
  ]

  const defaultTrack = [
    { timestamp: 0, x: 50, y: 30 },
    { timestamp: 0.1, x: 51, y: 31 },
  ]

  beforeEach(() => {
    vi.clearAllMocks()

    // Setup HTMLCanvasElement mock
    // @ts-expect-error -- mock canvas for testing
    HTMLCanvasElement.prototype.getContext = vi.fn(() => mockContext)
    HTMLCanvasElement.prototype.toBlob = vi.fn(cb =>
      cb(new Blob(['fake-image'], { type: 'image/png' }))
    )

    // Polyfill ArrayBuffer for Blob if missing (JSDOM environment)
    if (!Blob.prototype.arrayBuffer) {
      Blob.prototype.arrayBuffer = vi.fn().mockResolvedValue(new ArrayBuffer(8))
    }

    // Setup Stores
    ;(useTrackingStore as any).mockImplementation((selector: any) =>
      selector({
        trackedPlayers: defaultPlayers,
        hasData: true,
        providerAnalysis: null,
      })
    )
    vi.mocked(commands.loadPlayerTrack).mockResolvedValue({
      status: 'ok',
      data: defaultTrack,
    })
    ;(useProjectStore.getState as any).mockReturnValue({
      currentProject: { id: 'test-project', projectDir: '/tmp/test-project' },
    })
  })

  it('renders nothing when closed', () => {
    render(<PlayerHeatmapDialog open={false} onOpenChange={() => {}} />)
    expect(screen.queryByText('Player Heatmap')).not.toBeInTheDocument()
  })

  it('renders main elements when open', async () => {
    render(<PlayerHeatmapDialog open={true} onOpenChange={() => {}} />)

    // Header
    expect(screen.getByText('Player Heatmap')).toBeInTheDocument()

    // Check for Select mock (Player select is the first one)
    const selects = screen.getAllByTestId('mock-select')
    const playerSelect = selects[0]
    expect(playerSelect).toBeDefined()
    expect(playerSelect).toBeInTheDocument()
    // Initial value should be 'none'
    expect(
      within(playerSelect!).getByTestId('select-current-value')
    ).toHaveTextContent('none')

    // Bandwidth slider label
    expect(screen.getByText('Bandwidth: 3.0m')).toBeInTheDocument()

    // Canvas context requested
    await waitFor(() => {
      expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalled()
    })
  })

  it('shows "No data available" when hasData is false', () => {
    ;(useTrackingStore as any).mockImplementation((selector: any) =>
      selector({
        trackedPlayers: [],
        hasData: false,
        providerAnalysis: null,
      })
    )
    render(<PlayerHeatmapDialog open={true} onOpenChange={() => {}} />)

    expect(
      screen.getByText('Import tracking data to generate heatmaps')
    ).toBeInTheDocument()
  })

  it('updates bandwidth state when slider changes', async () => {
    render(<PlayerHeatmapDialog open={true} onOpenChange={() => {}} />)

    const slider = screen.getByTestId('slider-mock')
    fireEvent.click(slider) // Sets to max (10)

    expect(screen.getByText('Bandwidth: 10.0m')).toBeInTheDocument()
  })

  it('calculates KDE when a player is selected', async () => {
    render(<PlayerHeatmapDialog open={true} onOpenChange={() => {}} />)

    // Select Player P1 (First select component's trigger)
    const triggers = screen.getAllByTestId('select-trigger-sim')
    const playerTrigger = triggers[0]
    expect(playerTrigger).toBeDefined()
    fireEvent.click(playerTrigger!)

    // Verify state update reflected in UI
    const selects = screen.getAllByTestId('mock-select')
    const playerSelect = selects[0]
    expect(playerSelect).toBeDefined()
    expect(
      within(playerSelect!).getByTestId('select-current-value')
    ).toHaveTextContent('Home__P1')

    // Verify KDE computation called
    await waitFor(() => {
      expect(kdeUtils.computeKDE).toHaveBeenCalled()
    })
  })

  it('draws unknown players neutrally without an attacking arrow', async () => {
    vi.mocked(useTrackingStore).mockImplementation(selector =>
      selector({
        trackedPlayers: defaultPlayers.map(player => ({
          ...player,
          side: null,
        })),
        hasData: true,
        providerAnalysis: null,
      } as ReturnType<typeof useTrackingStore.getState>)
    )
    render(<PlayerHeatmapDialog open onOpenChange={vi.fn()} />)
    fireEvent.click(screen.getAllByTestId('select-trigger-sim')[0]!)
    await waitFor(() => expect(mockContext.putImageData).toHaveBeenCalled())
    const pixels = mockContext.putImageData.mock.calls.at(
      -1
    )?.[0] as unknown as ImageData
    expect(pixels.data[0]).toBeGreaterThan(0)
    expect(pixels.data[0]).toBe(pixels.data[1])
    expect(Math.abs(pixels.data[2]! - pixels.data[0]!)).toBeLessThan(5)
    expect(mockContext.closePath).not.toHaveBeenCalled()
  })

  it('ends the loading state when a track query fails', async () => {
    vi.mocked(commands.loadPlayerTrack).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Database', message: 'query failed' },
    })
    render(<PlayerHeatmapDialog open onOpenChange={vi.fn()} />)
    fireEvent.click(screen.getAllByTestId('select-trigger-sim')[0]!)
    await waitFor(() =>
      expect(
        screen.queryByText('analysis.heatmap.loadingTrack')
      ).not.toBeInTheDocument()
    )
    expect(commands.loadPlayerTrack).toHaveBeenCalled()
    expect(screen.getByText(/analysis.heatmap.infoPts/)).toBeInTheDocument()
  })

  it('triggers export actions from context menu', async () => {
    const { save } = await import('@tauri-apps/plugin-dialog')
    const { writeImage } = await import('@tauri-apps/plugin-clipboard-manager')

    render(<PlayerHeatmapDialog open={true} onOpenChange={() => {}} />)

    // Context menu items are rendered in our mock
    const items = screen.getAllByTestId('ctx-item')
    // Item 0: Copy, Item 1: Save

    expect(items.length).toBeGreaterThanOrEqual(2)
    const copyItem = items[0]
    const saveItem = items[1]

    if (!copyItem || !saveItem) {
      throw new Error('Context menu items not found')
    }

    // Test Copy
    fireEvent.click(copyItem)
    await waitFor(() => expect(writeImage).toHaveBeenCalled())

    // Test Save
    fireEvent.click(saveItem)
    await waitFor(() => expect(save).toHaveBeenCalled())
  })
})
