import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NO_FILTER } from '@/features/timeline/utils/timelineFilter'
import { useUIStore } from './uiStore'
import { getCurrentWindow } from '@tauri-apps/api/window'

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(),
}))

describe('UIStore', () => {
  beforeEach(() => {
    vi.mocked(getCurrentWindow).mockReturnValue({ label: 'main' } as ReturnType<
      typeof getCurrentWindow
    >)
    // Reset store state before each test
    useUIStore.setState({
      commandPaletteOpen: false,
      preferencesOpen: false,
      codeWindowOpen: false,
      codeWindowEmbedded: false,
    })
    localStorage.removeItem('ui-store')
  })

  afterEach(() => {
    localStorage.removeItem('ui-store')
  })

  it('has correct initial state', () => {
    const state = useUIStore.getState()
    expect(state.commandPaletteOpen).toBe(false)
    expect(state.preferencesOpen).toBe(false)
  })

  it('toggles preferences dialog', () => {
    const { togglePreferences } = useUIStore.getState()

    togglePreferences()
    expect(useUIStore.getState().preferencesOpen).toBe(true)

    togglePreferences()
    expect(useUIStore.getState().preferencesOpen).toBe(false)
  })

  it('toggles command palette', () => {
    const { toggleCommandPalette } = useUIStore.getState()

    toggleCommandPalette()
    expect(useUIStore.getState().commandPaletteOpen).toBe(true)

    toggleCommandPalette()
    expect(useUIStore.getState().commandPaletteOpen).toBe(false)
  })

  it('sets command palette open state directly', () => {
    const { setCommandPaletteOpen } = useUIStore.getState()

    setCommandPaletteOpen(true)
    expect(useUIStore.getState().commandPaletteOpen).toBe(true)

    setCommandPaletteOpen(false)
    expect(useUIStore.getState().commandPaletteOpen).toBe(false)
  })

  describe('codeWindowEmbedded', () => {
    beforeEach(() => {
      useUIStore.setState({ codeWindowEmbedded: false })
    })

    it('defaults to false', () => {
      expect(useUIStore.getState().codeWindowEmbedded).toBe(false)
    })

    it('setCodeWindowEmbedded toggles the flag', () => {
      const { setCodeWindowEmbedded } = useUIStore.getState()
      setCodeWindowEmbedded(true)
      expect(useUIStore.getState().codeWindowEmbedded).toBe(true)
      setCodeWindowEmbedded(false)
      expect(useUIStore.getState().codeWindowEmbedded).toBe(false)
    })

    it('persists only embedding choice when temporary UI state changes', () => {
      useUIStore.setState({
        timelineFilters: {},
        timelineGroupingModes: {},
        timelineMatrixHiddenGroups: {},
      })
      useUIStore.getState().setCodeWindowEmbedded(true)
      useUIStore.getState().setCodeWindowOpen(true)
      useUIStore.getState().setCommandPaletteOpen(true)
      useUIStore.getState().setPreferencesOpen(true)
      expect(JSON.parse(localStorage.getItem('ui-store')!).state).toEqual({
        codeWindowEmbedded: true,
        timelineFilters: {},
        timelineGroupingModes: {},
        timelineMatrixHiddenGroups: {},
      })
    })

    it('remembers each project’s Timeline filter and drops malformed parts', async () => {
      const filter = {
        codes: [{ source: null, path: ['Build up', null, 'Short'] }],
        qualifiers: [{ group: null, text: 'Won' }],
        hasNotes: true,
        openEnded: false,
      }
      useUIStore.setState({ timelineFilters: {} })
      useUIStore.getState().setTimelineFilter('project-1', filter)
      const saved = JSON.parse(localStorage.getItem('ui-store')!)
      saved.state.timelineFilters['project-2'] = 'Build up'
      saved.state.timelineFilters['project-3'] = {
        codes: [
          { source: 'other', path: ['A'] },
          { source: null, path: [] },
        ],
        qualifiers: [null, { group: 3, text: 'Won' }],
        openEnded: true,
      }
      useUIStore.setState({ timelineFilters: {} })
      localStorage.setItem('ui-store', JSON.stringify(saved))
      await useUIStore.persist.rehydrate()
      expect(useUIStore.getState().timelineFilters).toEqual({
        'project-1': filter,
        'project-3': {
          codes: [],
          qualifiers: [],
          hasNotes: false,
          openEnded: true,
        },
      })
    })

    it('remembers each project’s hidden matrix groups and drops malformed ones', async () => {
      useUIStore.setState({ timelineMatrixHiddenGroups: {} })
      useUIStore
        .getState()
        .setTimelineMatrixHiddenGroups('project-1', ['Player', null])
      const saved = JSON.parse(localStorage.getItem('ui-store')!)
      saved.state.timelineMatrixHiddenGroups['project-2'] = 'Player'
      saved.state.timelineMatrixHiddenGroups['project-3'] = [7]
      useUIStore.setState({ timelineMatrixHiddenGroups: {} })
      localStorage.setItem('ui-store', JSON.stringify(saved))
      await useUIStore.persist.rehydrate()
      expect(useUIStore.getState().timelineMatrixHiddenGroups).toEqual({
        'project-1': ['Player', null],
      })
    })

    it('remembers each project’s Timeline grouping and drops malformed ones', async () => {
      useUIStore.setState({ timelineGroupingModes: {} })
      useUIStore.getState().setTimelineGroupingMode('project-1', 'subcategory')
      const saved = JSON.parse(localStorage.getItem('ui-store')!)
      saved.state.timelineGroupingModes['project-2'] = 'label'
      useUIStore.setState({ timelineGroupingModes: {} })
      localStorage.setItem('ui-store', JSON.stringify(saved))
      await useUIStore.persist.rehydrate()
      expect(useUIStore.getState().timelineGroupingModes).toEqual({
        'project-1': 'subcategory',
      })
    })

    it('takes over the FIFA kind and team remembered before one filter held them', async () => {
      useUIStore.setState({ timelineFilters: {} })
      useUIStore.getState().setTimelineFilter('both', {
        ...NO_FILTER,
        hasNotes: true,
      })
      const saved = JSON.parse(localStorage.getItem('ui-store')!)
      saved.state.timelineFifaFilters = {
        both: { kind: 'player', team: 'away' },
        // The kind shown by default, and a FIFA team code from before teams
        // were home or away: nothing chosen.
        usual: { kind: 'phase', team: 'XA' },
        unknown: { kind: 'all', team: 'all' },
        events: { kind: 'event', team: 'all' },
        broken: 'event',
      }
      localStorage.setItem('ui-store', JSON.stringify(saved))
      await useUIStore.persist.rehydrate()
      const filters = useUIStore.getState().timelineFilters
      expect(filters).toEqual({
        both: {
          ...NO_FILTER,
          hasNotes: true,
          sources: [null, 'player'],
          team: 'away',
        },
        events: { ...NO_FILTER, sources: [null, 'event'] },
      })
      // Kept in the one filter from now on.
      useUIStore.getState().setTimelineFilter('usual', NO_FILTER)
      expect(
        JSON.parse(localStorage.getItem('ui-store')!).state
      ).not.toHaveProperty('timelineFifaFilters')
    })

    it('restores embedding on the next session without restoring windows or dialogs', async () => {
      useUIStore.getState().setCodeWindowEmbedded(true)
      const saved = localStorage.getItem('ui-store')!
      useUIStore.setState({
        codeWindowEmbedded: false,
        codeWindowOpen: false,
        commandPaletteOpen: false,
      })
      localStorage.setItem('ui-store', saved)
      await useUIStore.persist.rehydrate()
      expect(useUIStore.getState().codeWindowEmbedded).toBe(true)
      expect(useUIStore.getState().codeWindowOpen).toBe(false)
      expect(useUIStore.getState().commandPaletteOpen).toBe(false)
    })

    it('remembers detaching and ignores unrelated or malformed persisted values', async () => {
      useUIStore.getState().setCodeWindowEmbedded(false)
      const saved = localStorage.getItem('ui-store')!
      useUIStore.setState({ codeWindowEmbedded: true })
      localStorage.setItem('ui-store', saved)
      await useUIStore.persist.rehydrate()
      expect(useUIStore.getState().codeWindowEmbedded).toBe(false)
      localStorage.setItem(
        'ui-store',
        JSON.stringify({
          version: 0,
          state: {
            codeWindowEmbedded: 'true',
            codeWindowOpen: true,
            commandPaletteOpen: true,
          },
        })
      )
      await useUIStore.persist.rehydrate()
      expect(useUIStore.getState().codeWindowEmbedded).toBe(false)
      expect(useUIStore.getState().codeWindowOpen).toBe(false)
      expect(useUIStore.getState().commandPaletteOpen).toBe(false)
    })

    it('does not let auxiliary-window UI changes overwrite the main window choice', () => {
      useUIStore.getState().setCodeWindowEmbedded(true)
      const saved = localStorage.getItem('ui-store')
      vi.mocked(getCurrentWindow).mockReturnValue({
        label: 'code-window',
      } as ReturnType<typeof getCurrentWindow>)
      useUIStore.getState().setCodeWindowEmbedded(false)
      useUIStore.getState().setCommandPaletteOpen(true)
      expect(localStorage.getItem('ui-store')).toBe(saved)
    })
  })

  describe('updater integration', () => {
    beforeEach(() => {
      useUIStore.setState({ aboutOpen: false, pendingUpdateCheck: false })
    })

    it('pendingUpdateCheck defaults to false', () => {
      expect(useUIStore.getState().pendingUpdateCheck).toBe(false)
    })

    it('setPendingUpdateCheck toggles the flag', () => {
      const { setPendingUpdateCheck } = useUIStore.getState()
      setPendingUpdateCheck(true)
      expect(useUIStore.getState().pendingUpdateCheck).toBe(true)
      setPendingUpdateCheck(false)
      expect(useUIStore.getState().pendingUpdateCheck).toBe(false)
    })

    it('openAboutAndCheckUpdates opens About and arms pending check', () => {
      useUIStore.getState().openAboutAndCheckUpdates()
      const s = useUIStore.getState()
      expect(s.aboutOpen).toBe(true)
      expect(s.pendingUpdateCheck).toBe(true)
    })

    it('openAboutAndCheckUpdates re-arms even when About already open', () => {
      useUIStore.setState({ aboutOpen: true, pendingUpdateCheck: false })
      useUIStore.getState().openAboutAndCheckUpdates()
      const s = useUIStore.getState()
      expect(s.aboutOpen).toBe(true)
      expect(s.pendingUpdateCheck).toBe(true)
    })
  })
})
