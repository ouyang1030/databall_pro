import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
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
      lastQuickPaneEntry: null,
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
    expect(state.lastQuickPaneEntry).toBe(null)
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

  it('stores last quick pane entry', () => {
    const { setLastQuickPaneEntry } = useUIStore.getState()

    setLastQuickPaneEntry('test entry')
    expect(useUIStore.getState().lastQuickPaneEntry).toBe('test entry')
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
      useUIStore.getState().setCodeWindowEmbedded(true)
      useUIStore.getState().setCodeWindowOpen(true)
      useUIStore.getState().setCommandPaletteOpen(true)
      useUIStore.getState().setPreferencesOpen(true)
      expect(JSON.parse(localStorage.getItem('ui-store')!).state).toEqual({
        codeWindowEmbedded: true,
      })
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
