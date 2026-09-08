import { render, screen, act } from '@/test/test-utils'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { WorkspaceLayout } from './WorkspaceLayout'
import { useUIStore } from '@/shared/stores/uiStore'

// react-resizable-panels needs a measured container to collapse, which jsdom
// never gives it. Stub the panel primitives with the slice of
// ImperativePanelHandle this layout drives, so the assertions stay on our own
// wiring: does the store flag reach the right panel, in the right direction.
const panelCalls: Record<string, string[]> = {}
const collapsedPanels = new Set<string>()

vi.mock('@/components/ui/resizable', async () => {
  const { useImperativeHandle } = await import('react')
  return {
    ResizablePanelGroup: ({ children }: { children: React.ReactNode }) => (
      <div>{children}</div>
    ),
    ResizableHandle: () => <div />,
    ResizablePanel: ({
      children,
      id,
      ref,
    }: {
      children: React.ReactNode
      id: string
      ref?: React.Ref<{
        collapse: () => void
        expand: () => void
        isCollapsed: () => boolean
      }>
    }) => {
      useImperativeHandle(ref, () => ({
        collapse: () => {
          collapsedPanels.add(id)
          ;(panelCalls[id] ??= []).push('collapse')
        },
        expand: () => {
          collapsedPanels.delete(id)
          ;(panelCalls[id] ??= []).push('expand')
        },
        isCollapsed: () => collapsedPanels.has(id),
      }))
      return <div data-panel-id={id}>{children}</div>
    },
  }
})

describe('WorkspaceLayout', () => {
  it('renders three zones', () => {
    render(<WorkspaceLayout />)

    // Top zone - Video and Pitch panels
    expect(screen.getByText(/video panel/i)).toBeInTheDocument()
    expect(screen.getByText(/import tracking data/i)).toBeInTheDocument()

    // Middle zone - Timeline (shows "(no video)" when no video loaded)
    expect(screen.getByText(/timeline/i)).toBeInTheDocument()

    // Bottom zone - Details returns null when no project
    // Note: DetailsPanel returns null when no currentProject
  })

  it('renders video panel placeholder', () => {
    render(<WorkspaceLayout />)
    expect(
      screen.getByText(/open a project to load video/i)
    ).toBeInTheDocument()
  })

  it('renders pitch panel placeholder', () => {
    render(<WorkspaceLayout />)
    expect(screen.getByText(/import tracking data/i)).toBeInTheDocument()
  })

  it('renders timeline header', () => {
    render(<WorkspaceLayout />)
    // Timeline shows "(no video)" indicator when no video loaded
    expect(screen.getByText(/no video/i)).toBeInTheDocument()
  })

  // ⌘1 / ⌘2 flip the store; the panels are imperative, so this is where the
  // two have to meet.
  it.each([
    ['pitch-panel', 'togglePitchPanel'],
    ['details-zone', 'toggleDetailsPanel'],
  ] as const)('drives %s from the store', (panelId, toggle) => {
    render(<WorkspaceLayout />)
    panelCalls[panelId] = []

    act(() => useUIStore.getState()[toggle]())
    expect(panelCalls[panelId]).toEqual(['collapse'])

    act(() => useUIStore.getState()[toggle]())
    expect(panelCalls[panelId]).toEqual(['collapse', 'expand'])
  })

  // autoSaveId restores the previous session's layout, so a panel the user
  // dragged shut must stay shut — the store starts at `false` and the mount
  // pass must not act on that.
  it('does not reopen a panel restored collapsed', () => {
    collapsedPanels.add('pitch-panel')
    render(<WorkspaceLayout />)

    expect(panelCalls['pitch-panel'] ?? []).toEqual([])
  })

  it('leaves the other panel untouched', () => {
    render(<WorkspaceLayout />)
    panelCalls['details-zone'] = []

    act(() => useUIStore.getState().togglePitchPanel())

    expect(panelCalls['details-zone']).toEqual([])
  })
})

afterEach(() => {
  collapsedPanels.clear()
  for (const key of Object.keys(panelCalls)) panelCalls[key] = []
  useUIStore.setState({
    pitchPanelCollapsed: false,
    detailsPanelCollapsed: false,
  })
})
