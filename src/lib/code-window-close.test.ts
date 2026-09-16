import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Event } from '@tauri-apps/api/event'
import { TauriEvent } from '@tauri-apps/api/event'
import capability from '../../src-tauri/capabilities/code-window.json'

// Keep the real Tauri close listener: it calls destroy after the handler, not close.
vi.unmock('@tauri-apps/api/event')
const nativeInvoke = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('__TAURI_INTERNALS__', {
    invoke: nativeInvoke,
    metadata: { currentWindow: { label: 'code-window' } },
  })
  nativeInvoke.mockImplementation(async command => {
    if (command !== 'plugin:window|destroy')
      throw new Error(`Unexpected command: ${command}`)
    if (!capability.permissions.includes('core:window:allow-destroy'))
      throw new Error('Window destroy denied by capability')
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('Code Window native close permissions', () => {
  it('allows the real Tauri native-close listener to destroy the Code Window', async () => {
    const window = getCurrentWindow()
    let handle!: (event: Event<unknown>) => void | Promise<void>
    vi.spyOn(window, 'listen').mockImplementation(async (event, callback) => {
      expect(event).toBe(TauriEvent.WINDOW_CLOSE_REQUESTED)
      handle = callback
      return vi.fn<() => void>()
    })
    const notified = vi.fn()
    await window.onCloseRequested(notified)
    await handle({
      id: 1,
      event: TauriEvent.WINDOW_CLOSE_REQUESTED,
      payload: null,
    })
    expect(notified).toHaveBeenCalledTimes(1)
    expect(nativeInvoke).toHaveBeenCalledExactlyOnceWith(
      'plugin:window|destroy',
      {
        label: 'code-window',
      },
      undefined
    )
    expect(capability.windows).toEqual(['code-window'])
  })
})
