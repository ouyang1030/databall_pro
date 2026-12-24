import { render, screen, act } from '@/test/test-utils'
import { toast } from 'sonner'
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest'
import App from './App'
import { useProjectStore } from '@/shared/stores/projectStore'

// Tauri bindings are mocked globally in src/test/setup.ts

vi.mock('./features/telestration/components/TelestrationPanel', () => ({
  TelestrationPanel: () => null,
}))
vi.mock('./features/codewindow/components/CodeWindowPanel', () => ({
  CodeWindowPanel: () => null,
}))

/** Render `<App/>` and let its mount-time async effects settle so React-Testing
 *  Library doesn't log "not wrapped in act(...)" warnings on the trailing
 *  setState calls. Each call site previously inlined `render(<App/>)` followed
 *  by sync queries — this helper is the act-wrapped equivalent. */
async function renderApp() {
  await act(async () => {
    render(<App />)
  })
}

describe('App', () => {
  beforeEach(() => {
    // Reset store state before each test
    useProjectStore.setState({
      currentProject: null,
      recentProjects: [], // Now array of { path, lastOpened }
      newProjectDialogOpen: false,
    })
  })

  describe('when no project is open', () => {
    it('renders welcome screen', async () => {
      await renderApp()
      expect(screen.getByText('DataballPro')).toBeInTheDocument()
    })

    it('shows new project button', async () => {
      await renderApp()
      expect(
        screen.getByRole('button', { name: /new project/i })
      ).toBeInTheDocument()
    })

    it('shows open project button', async () => {
      await renderApp()
      expect(
        screen.getByRole('button', { name: /open project/i })
      ).toBeInTheDocument()
    })
  })

  describe('when a project is open', () => {
    beforeEach(() => {
      useProjectStore.setState({
        currentProject: {
          id: 'test-id',
          name: 'Test Project',
          videoPath: '/path/to/video.mp4',
          projectDir: '/path/to/project',
          schemePath: null,
          syncOffsetMs: 0,
          driftRate: 1.0,
          createdAt: '2024-01-01',
          updatedAt: '2024-01-01',
          lastVideoTime: 0,
          lastZoom: 100,
          author: null,
          description: null,
          keywords: null,
          trackingEpoch: 0,
        },
      })
    })

    it('renders three-zone workspace layout', async () => {
      await renderApp()
      // Video panel renders (may show video or loading state based on mock)
      expect(document.querySelector('[id="video-panel"]')).toBeInTheDocument()
      expect(screen.getByText(/import tracking data/i)).toBeInTheDocument()
    })

    it('renders timeline zone', async () => {
      await renderApp()
      expect(screen.getByText(/timeline/i)).toBeInTheDocument()
    })

    it('renders status bar', async () => {
      await renderApp()
      expect(screen.getByText(/frame:/i)).toBeInTheDocument()
    })
  })

  describe('in a window of its own', () => {
    afterEach(() => {
      vi.restoreAllMocks()
      window.history.replaceState(null, '', '/')
    })

    it('releases a project listener that finishes registering after unmount', async () => {
      window.history.replaceState(null, '', '/?window=codewindow')
      vi.resetModules()
      const sync = await import('./lib/cross-window-sync')
      const stopLanguage = vi.fn()
      const stopChanges = vi.fn()
      let finish!: (stop: () => void) => void
      vi.spyOn(sync, 'onLanguageChanged').mockResolvedValue(stopLanguage)
      const changes = vi.spyOn(sync, 'onProjectChanged').mockImplementation(
        () =>
          new Promise(resolve => {
            finish = resolve
          })
      )
      const clears = vi.spyOn(sync, 'onProjectCleared')
      const { default: WindowApp } = await import('./App')
      const view = render(<WindowApp />)
      await vi.waitFor(() => expect(changes).toHaveBeenCalled())
      view.unmount()
      finish(stopChanges)
      await Promise.resolve()
      expect(stopLanguage).toHaveBeenCalledOnce()
      expect(stopChanges).toHaveBeenCalledOnce()
      expect(clears).not.toHaveBeenCalled()
    })

    it.each(['telestration', 'codewindow'])(
      '%s shows its messages',
      async name => {
        window.history.replaceState(null, '', `/?window=${name}`)
        vi.resetModules()
        const { default: WindowApp } = await import('./App')
        await act(async () => {
          render(<WindowApp />)
        })
        act(() => {
          toast.success('Export finished')
        })

        expect(await screen.findByText('Export finished')).toBeInTheDocument()
      }
    )
  })
})
