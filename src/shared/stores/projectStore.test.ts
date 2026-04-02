import { describe, it, expect, beforeEach } from 'vitest'
import { useProjectStore } from './projectStore'

describe('projectStore', () => {
  beforeEach(() => {
    // Reset store state before each test
    useProjectStore.setState({
      currentProject: null,
      recentProjects: [],
      newProjectDialogOpen: false,
    })
  })

  it('initializes with null current project', () => {
    const { currentProject } = useProjectStore.getState()
    expect(currentProject).toBeNull()
  })

  it('sets current project', () => {
    const project = {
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
    }

    useProjectStore.getState().setCurrentProject(project)
    expect(useProjectStore.getState().currentProject).toEqual(project)
  })

  it('clears current project', () => {
    const project = {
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
    }

    useProjectStore.getState().setCurrentProject(project)
    useProjectStore.getState().clearProject()
    expect(useProjectStore.getState().currentProject).toBeNull()
  })

  it('adds recent project with timestamp', () => {
    useProjectStore.getState().addRecentProject('/path/to/project1')
    const { recentProjects } = useProjectStore.getState()

    expect(recentProjects.length).toBe(1)
    expect(recentProjects[0]?.path).toBe('/path/to/project1')
    expect(typeof recentProjects[0]?.lastOpened).toBe('number')
  })

  it('moves duplicate project to front with updated timestamp', () => {
    useProjectStore.getState().addRecentProject('/path/to/project1')
    useProjectStore.getState().addRecentProject('/path/to/project2')
    useProjectStore.getState().addRecentProject('/path/to/project1')

    const { recentProjects } = useProjectStore.getState()
    expect(recentProjects[0]?.path).toBe('/path/to/project1')
    expect(recentProjects.length).toBe(2)
  })

  it('limits recent projects to 5', () => {
    for (let i = 0; i < 15; i++) {
      useProjectStore.getState().addRecentProject(`/path/to/project${i}`)
    }

    expect(useProjectStore.getState().recentProjects.length).toBe(5)
  })

  it('removes recent project by path', () => {
    useProjectStore.getState().addRecentProject('/path/to/project1')
    useProjectStore.getState().addRecentProject('/path/to/project2')
    useProjectStore.getState().removeRecentProject('/path/to/project1')

    const { recentProjects } = useProjectStore.getState()
    const paths = recentProjects.map(p => p.path)

    expect(paths).not.toContain('/path/to/project1')
    expect(paths).toContain('/path/to/project2')
  })

  it('toggles new project dialog', () => {
    expect(useProjectStore.getState().newProjectDialogOpen).toBe(false)

    useProjectStore.getState().setNewProjectDialogOpen(true)
    expect(useProjectStore.getState().newProjectDialogOpen).toBe(true)

    useProjectStore.getState().setNewProjectDialogOpen(false)
    expect(useProjectStore.getState().newProjectDialogOpen).toBe(false)
  })
})
