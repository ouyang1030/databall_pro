import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, renderHook } from '@testing-library/react'
import { useKeyboardShortcuts } from './use-keyboard-shortcuts'
import { useUIStore } from '@/shared/stores/uiStore'
import type { CommandContext } from '@/lib/commands/types'

const executeCommand = vi.fn()
vi.mock('@/lib/commands', () => ({
  executeCommand: (...args: unknown[]) => executeCommand(...args),
}))

function makeContext(): CommandContext {
  return {
    openPreferences: vi.fn(),
    openDataQuality: vi.fn(),
    hasTrackingData: () => false,
    showToast: vi.fn(),
  }
}

function press(key: string, modifier: 'metaKey' | 'ctrlKey' = 'metaKey') {
  fireEvent.keyDown(document.body, { key, [modifier]: true })
}

describe('useKeyboardShortcuts', () => {
  beforeEach(() => {
    executeCommand.mockReset()
    useUIStore.setState({
      pitchPanelCollapsed: false,
      detailsPanelCollapsed: false,
    })
  })

  afterEach(() => {
    useUIStore.setState({
      pitchPanelCollapsed: false,
      detailsPanelCollapsed: false,
    })
  })

  it.each([['metaKey'], ['ctrlKey']] as const)(
    'opens preferences on %s + comma',
    modifier => {
      const context = makeContext()
      renderHook(() => useKeyboardShortcuts(context))

      press(',', modifier)

      expect(context.openPreferences).toHaveBeenCalledTimes(1)
    }
  )

  // ⌘1 / ⌘2 were documented but never implemented — the store had no panel
  // state at all, so both keystrokes fell through to the browser.
  it.each([['metaKey'], ['ctrlKey']] as const)(
    'toggles the pitch panel on %s + 1',
    modifier => {
      renderHook(() => useKeyboardShortcuts(makeContext()))

      press('1', modifier)
      expect(useUIStore.getState().pitchPanelCollapsed).toBe(true)

      press('1', modifier)
      expect(useUIStore.getState().pitchPanelCollapsed).toBe(false)
    }
  )

  it.each([['metaKey'], ['ctrlKey']] as const)(
    'toggles the details panel on %s + 2',
    modifier => {
      renderHook(() => useKeyboardShortcuts(makeContext()))

      press('2', modifier)
      expect(useUIStore.getState().detailsPanelCollapsed).toBe(true)

      press('2', modifier)
      expect(useUIStore.getState().detailsPanelCollapsed).toBe(false)
    }
  )

  it('leaves the panels alone without a modifier', () => {
    renderHook(() => useKeyboardShortcuts(makeContext()))

    fireEvent.keyDown(document.body, { key: '1' })
    fireEvent.keyDown(document.body, { key: '2' })

    expect(useUIStore.getState().pitchPanelCollapsed).toBe(false)
    expect(useUIStore.getState().detailsPanelCollapsed).toBe(false)
  })

  it('stops listening after unmount', () => {
    const { unmount } = renderHook(() => useKeyboardShortcuts(makeContext()))
    unmount()

    press('1')

    expect(useUIStore.getState().pitchPanelCollapsed).toBe(false)
  })
})
