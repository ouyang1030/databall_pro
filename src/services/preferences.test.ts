import { beforeEach, describe, expect, it, vi } from 'vitest'

import { commands, type AppPreferences } from '@/lib/tauri-bindings'
import { savePreferencesPatch } from './preferences'

const current: AppPreferences = {
  theme: 'dark',
  pitch_appearance: 'schematic',
  quick_pane_shortcut: 'CommandOrControl+Shift+.',
  language: 'de',
  check_for_updates: false,
  last_project_path: '/matches/final',
}

describe('savePreferencesPatch', () => {
  beforeEach(() => {
    vi.mocked(commands.savePreferences).mockResolvedValue({
      status: 'ok',
      data: null,
    })
  })

  it('persists a theme without overwriting unrelated preferences', async () => {
    await expect(
      savePreferencesPatch(current, { theme: 'light' })
    ).resolves.toEqual({
      ...current,
      theme: 'light',
    })
    expect(commands.savePreferences).toHaveBeenCalledWith({
      ...current,
      theme: 'light',
    })
  })

  it('rejects a failed backend save', async () => {
    vi.mocked(commands.savePreferences).mockResolvedValue({
      status: 'error',
      error: 'disk full',
    })

    await expect(
      savePreferencesPatch(current, { theme: 'system' })
    ).rejects.toThrow('disk full')
  })

  it('persists pitch appearance without changing the application theme', async () => {
    await expect(
      savePreferencesPatch(current, { pitch_appearance: 'grass' })
    ).resolves.toEqual({
      ...current,
      pitch_appearance: 'grass',
    })

    expect(commands.savePreferences).toHaveBeenCalledWith({
      ...current,
      pitch_appearance: 'grass',
    })
  })
})
