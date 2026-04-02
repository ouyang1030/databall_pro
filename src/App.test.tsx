import { render, screen } from '@/test/test-utils'
import { describe, it, expect, beforeEach } from 'vitest'
import App from './App'
import { useProjectStore } from '@/shared/stores/projectStore'

// Tauri bindings are mocked globally in src/test/setup.ts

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
    it('renders welcome screen', () => {
      render(<App />)
      expect(screen.getByText('Research')).toBeInTheDocument()
      expect(screen.getByText(/video annotation/i)).toBeInTheDocument()
    })

    it('shows new project button', () => {
      render(<App />)
      expect(
        screen.getByRole('button', { name: /new project/i })
      ).toBeInTheDocument()
    })

    it('shows open project button', () => {
      render(<App />)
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

    it('renders three-zone workspace layout', () => {
      render(<App />)
      // Video panel renders (may show video or loading state based on mock)
      expect(document.querySelector('[id="video-panel"]')).toBeInTheDocument()
      expect(screen.getByText(/pitch panel/i)).toBeInTheDocument()
    })

    it('renders timeline zone', () => {
      render(<App />)
      expect(screen.getByText(/timeline/i)).toBeInTheDocument()
    })

    it('renders status bar', () => {
      render(<App />)
      expect(screen.getByText(/frame:/i)).toBeInTheDocument()
    })
  })
})
