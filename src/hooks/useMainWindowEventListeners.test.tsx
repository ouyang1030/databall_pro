import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import i18n from '@/i18n/config'
import { useMainWindowEventListeners } from './useMainWindowEventListeners'

const mutate = vi.fn()

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}))
vi.mock('./use-command-context', () => ({
  useCommandContext: () => ({}),
}))
vi.mock('./use-keyboard-shortcuts', () => ({
  useKeyboardShortcuts: () => {},
}))
vi.mock('@/services/preferences', () => ({
  useUpdatePreferences: () => ({ mutate }),
}))

function dispatchLanguage(code: string) {
  act(() => {
    window.document.dispatchEvent(
      new CustomEvent('app:set-language', { detail: code })
    )
  })
}

describe('useMainWindowEventListeners: app:set-language', () => {
  beforeEach(async () => {
    mutate.mockReset()
    await act(async () => {
      await i18n.changeLanguage('en')
    })
  })

  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en')
    })
  })

  // The native menu previously called i18n.changeLanguage() directly, so the
  // pick applied for the session and was gone on the next launch.
  it('applies the pick and writes it to preferences', () => {
    renderHook(() => useMainWindowEventListeners())

    dispatchLanguage('de')

    expect(i18n.language).toBe('de')
    expect(mutate).toHaveBeenCalledWith(
      { language: 'de' },
      expect.objectContaining({ onError: expect.any(Function) })
    )
  })

  it('rolls the language back when the save fails', () => {
    renderHook(() => useMainWindowEventListeners())

    dispatchLanguage('ja')
    expect(i18n.language).toBe('ja')

    const options = mutate.mock.calls[0]?.[1] as {
      onError: (error: Error) => void
    }
    act(() => options.onError(new Error('disk full')))

    expect(i18n.language).toBe('en')
  })

  it('ignores a language with no translations', () => {
    renderHook(() => useMainWindowEventListeners())

    dispatchLanguage('xx')

    expect(i18n.language).toBe('en')
    expect(mutate).not.toHaveBeenCalled()
  })

  it('stops listening after unmount', () => {
    const { unmount } = renderHook(() => useMainWindowEventListeners())
    unmount()

    dispatchLanguage('fr')

    expect(mutate).not.toHaveBeenCalled()
  })
})
