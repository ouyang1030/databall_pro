import { describe, expect, it, vi } from 'vitest'

import {
  applyDocumentTheme,
  isTheme,
  nativeThemeFor,
  readCachedTheme,
  resolveTheme,
} from './theme'

describe('theme helpers', () => {
  it('validates only supported preferences', () => {
    expect(isTheme('light')).toBe(true)
    expect(isTheme('dark')).toBe(true)
    expect(isTheme('system')).toBe(true)
    expect(isTheme('auto')).toBe(false)
  })

  it('resolves forced and system preferences', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(nativeThemeFor('system')).toBeNull()
  })

  it('ignores an invalid early-paint cache', () => {
    const storage = { getItem: vi.fn(() => 'sepia') }
    expect(readCachedTheme(storage, 'dark')).toBe('dark')
  })

  it('applies one resolved class and matching color-scheme', () => {
    const root = document.createElement('html')
    root.classList.add('dark')

    expect(applyDocumentTheme(root, 'system', false)).toBe('light')
    expect(root).toHaveClass('light')
    expect(root).not.toHaveClass('dark')
    expect(root.style.colorScheme).toBe('light')
  })
})
