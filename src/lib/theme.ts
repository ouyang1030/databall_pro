import { getCurrentWindow } from '@tauri-apps/api/window'

import type { Theme } from './theme-context'
import { logger } from './logger'

export type ResolvedTheme = Exclude<Theme, 'system'>

export const THEME_STORAGE_KEY = 'ui-theme'
export const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)'

export function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark' || value === 'system'
}

export function readCachedTheme(
  storage: Pick<Storage, 'getItem'>,
  fallback: Theme,
  storageKey = THEME_STORAGE_KEY
): Theme {
  const cached = storage.getItem(storageKey)
  return isTheme(cached) ? cached : fallback
}

export function resolveTheme(
  preference: Theme,
  systemPrefersDark: boolean
): ResolvedTheme {
  return preference === 'system'
    ? systemPrefersDark
      ? 'dark'
      : 'light'
    : preference
}

export function nativeThemeFor(preference: Theme): ResolvedTheme | null {
  return preference === 'system' ? null : preference
}

export function applyDocumentTheme(
  root: HTMLElement,
  preference: Theme,
  systemPrefersDark: boolean
): ResolvedTheme {
  const resolved = resolveTheme(preference, systemPrefersDark)
  root.classList.remove('light', 'dark')
  root.classList.add(resolved)
  root.style.colorScheme = resolved
  return resolved
}

export async function syncNativeWindowTheme(preference: Theme): Promise<void> {
  try {
    await getCurrentWindow().setTheme(nativeThemeFor(preference))
  } catch (error) {
    logger.warn('Failed to synchronize native window theme', {
      preference,
      error,
    })
  }
}
