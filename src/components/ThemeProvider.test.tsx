import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { listen, type Event as TauriEvent } from '@tauri-apps/api/event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { commands, type AppPreferences } from '@/lib/tauri-bindings'
import { useTheme } from '@/hooks/use-theme'
import type { Theme } from '@/lib/theme-context'
import { ThemeProvider } from './ThemeProvider'

const setNativeTheme = vi.fn().mockResolvedValue(undefined)

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ setTheme: setNativeTheme }),
}))

const persisted: AppPreferences = {
  theme: 'dark',
  pitch_appearance: 'schematic',
  quick_pane_shortcut: 'CommandOrControl+Shift+.',
  language: 'fr',
  check_for_updates: true,
  last_project_path: '/matches/final',
}

function ThemeProbe() {
  const { theme, setTheme } = useTheme()
  return (
    <>
      <span>{theme}</span>
      <button type="button" onClick={() => setTheme('light')}>
        Light
      </button>
    </>
  )
}

function renderProvider() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>
    </QueryClientProvider>
  )
}

describe('ThemeProvider', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.classList.remove('light', 'dark')
    document.documentElement.style.colorScheme = ''
    setNativeTheme.mockClear()
    vi.mocked(listen).mockResolvedValue(() => undefined)
    vi.mocked(commands.loadPreferences).mockClear()
    vi.mocked(commands.savePreferences).mockClear()
    vi.mocked(commands.loadPreferences).mockResolvedValue({
      status: 'ok',
      data: persisted,
    })
    vi.mocked(commands.savePreferences).mockResolvedValue({
      status: 'ok',
      data: null,
    })
  })

  it('hydrates the persisted preference and saves a complete preference object', async () => {
    renderProvider()

    await screen.findByText('dark')
    await waitFor(() => {
      expect(document.documentElement).toHaveClass('dark')
      expect(setNativeTheme).toHaveBeenCalledWith('dark')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Light' }))

    await screen.findByText('light')
    await waitFor(() => {
      expect(commands.savePreferences).toHaveBeenCalledWith({
        ...persisted,
        theme: 'light',
      })
      expect(document.documentElement).toHaveClass('light')
      expect(document.documentElement.style.colorScheme).toBe('light')
      expect(setNativeTheme).toHaveBeenCalledWith('light')
    })
  })

  it('rolls the runtime and early-paint cache back when persistence fails', async () => {
    vi.mocked(commands.savePreferences).mockResolvedValue({
      status: 'error',
      error: 'read-only preferences',
    })
    renderProvider()

    await screen.findByText('dark')
    fireEvent.click(screen.getByRole('button', { name: 'Light' }))

    await waitFor(() => {
      expect(screen.getByText('dark')).toBeInTheDocument()
      expect(localStorage.getItem('ui-theme')).toBe('dark')
      expect(document.documentElement).toHaveClass('dark')
    })
  })

  it('resolves System live and delegates native chrome to the OS', async () => {
    let mediaListener: ((event: MediaQueryListEvent) => void) | undefined
    vi.mocked(window.matchMedia).mockImplementation(
      query =>
        ({
          matches: true,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn((_type, listener) => {
            mediaListener = listener as (event: MediaQueryListEvent) => void
          }),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as MediaQueryList
    )
    vi.mocked(commands.loadPreferences).mockResolvedValue({
      status: 'ok',
      data: { ...persisted, theme: 'system' },
    })

    renderProvider()

    await screen.findByText('system')
    await waitFor(() => {
      expect(document.documentElement).toHaveClass('dark')
      expect(setNativeTheme).toHaveBeenCalledWith(null)
    })

    act(() => {
      mediaListener?.({ matches: false } as MediaQueryListEvent)
    })

    expect(document.documentElement).toHaveClass('light')
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('applies a valid cross-window preference event without re-saving it', async () => {
    let themeListener: ((event: TauriEvent<Theme>) => void) | undefined
    vi.mocked(listen).mockImplementation(async (event, handler) => {
      if (event === 'theme-changed') {
        themeListener = handler as (event: TauriEvent<Theme>) => void
      }
      return () => undefined
    })

    renderProvider()
    await screen.findByText('dark')
    await waitFor(() => expect(themeListener).toBeDefined())

    act(() => {
      themeListener?.({
        event: 'theme-changed',
        id: 1,
        payload: 'light',
      })
    })

    await waitFor(() => {
      expect(screen.getByText('light')).toBeInTheDocument()
      expect(document.documentElement).toHaveClass('light')
      expect(localStorage.getItem('ui-theme')).toBe('light')
      expect(setNativeTheme).toHaveBeenCalledWith('light')
    })
    expect(commands.savePreferences).not.toHaveBeenCalled()
  })
})
