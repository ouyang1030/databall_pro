import { describe, it, expect, beforeEach } from 'vitest'
import { useUIStore } from './ui-store'

describe('UIStore', () => {
  beforeEach(() => {
    // Reset store state before each test
    useUIStore.setState({
      commandPaletteOpen: false,
      preferencesOpen: false,
      lastQuickPaneEntry: null,
    })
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
})
