import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import type { Theme } from '@/lib/theme-context'
import {
  applyDocumentTheme,
  isTheme,
  readCachedTheme,
  syncNativeWindowTheme,
  SYSTEM_DARK_QUERY,
  THEME_STORAGE_KEY,
} from '@/lib/theme'

/** Dismiss the quick pane window, logging any errors */
async function dismissQuickPane() {
  const result = await commands.dismissQuickPane()
  if (result.status === 'error') {
    logger.error('Failed to dismiss quick pane', { error: result.error })
  }
}

/**
 * QuickPaneApp - A minimal floating window for quick text entry.
 *
 * This component demonstrates the quick pane pattern:
 * - Single text input with submit on Enter
 * - Emits 'quick-pane-submit' event with the entered text
 * - Theme synced with main window via local cache + Tauri event
 * - Hides window on submit or Escape
 */
function cachedTheme(): Theme {
  return readCachedTheme(localStorage, 'system')
}

function applyTheme(theme = cachedTheme()) {
  applyDocumentTheme(
    document.documentElement,
    theme,
    window.matchMedia(SYSTEM_DARK_QUERY).matches
  )
  void syncNativeWindowTheme(theme)
}

export default function QuickPaneApp() {
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // Apply theme on mount and listen for theme changes from main window
  useLayoutEffect(() => {
    applyTheme()
    const mediaQuery = window.matchMedia(SYSTEM_DARK_QUERY)
    const handleSystemThemeChange = () => {
      if (cachedTheme() === 'system') applyTheme('system')
    }
    mediaQuery.addEventListener('change', handleSystemThemeChange)

    const unlisten = listen<Theme>('theme-changed', event => {
      if (!isTheme(event.payload)) return
      localStorage.setItem(THEME_STORAGE_KEY, event.payload)
      applyTheme(event.payload)
    })

    return () => {
      mediaQuery.removeEventListener('change', handleSystemThemeChange)
      unlisten.then(fn => fn())
    }
  }, [])

  // Focus input when window becomes visible, hide on blur
  useEffect(() => {
    const currentWindow = getCurrentWindow()
    const unlisten = currentWindow.onFocusChanged(
      async ({ payload: focused }) => {
        if (focused) {
          // Re-apply theme in case it changed while hidden
          applyTheme()
          inputRef.current?.focus()
        } else {
          // Hide window when it loses focus (dismiss on blur)
          // Use dismiss command for consistent behavior (no animation)
          await dismissQuickPane()
        }
      }
    )

    return () => {
      unlisten.then(fn => fn())
    }
  }, [])

  // Handle Escape key to dismiss
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault() // Prevent system "boop" sound
        await dismissQuickPane()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (text.trim()) {
      // Emit the event for main window to handle
      await emit('quick-pane-submit', { text: text.trim() })
      setText('')
    }

    // Use dismiss command to avoid space switching on macOS
    await dismissQuickPane()
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="flex h-screen w-screen items-center rounded-xl border border-border bg-background px-5 shadow-lg"
    >
      <input
        ref={inputRef}
        type="text"
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder="Enter text..."
        className="w-full bg-transparent text-lg text-foreground placeholder:text-muted-foreground outline-none"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
      />
    </form>
  )
}
