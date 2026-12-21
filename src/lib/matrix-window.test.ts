import { beforeEach, describe, expect, it, vi } from 'vitest'

const setFocus = vi.fn().mockResolvedValue(undefined)
const getByLabel = vi.fn()
const webviewCtor = vi.fn()
const listeners = new Map<string, () => void>()
const once = vi.fn((event: string, handler: () => void) => {
  listeners.set(event, handler)
  return Promise.resolve(() => {})
})

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: Object.assign(
    function MockWebviewWindow(label: string, options: unknown) {
      webviewCtor(label, options)
      return { once }
    },
    { getByLabel: (label: string) => getByLabel(label) }
  ),
}))

import { openMatrixWindow, watchMatrixWindow } from './matrix-window'
import { useQualifierMatrixStore } from '@/features/timeline/stores/qualifierMatrixStore'
import { useProjectStore } from '@/shared/stores/projectStore'

const isOpen = () => useQualifierMatrixStore.getState().windowOpen

describe('Matrix window', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    listeners.clear()
    useQualifierMatrixStore.setState({ windowOpen: false })
    useProjectStore.setState({
      currentProject: { id: 'p1', name: 'Match', projectDir: '/tmp' } as never,
    })
  })

  it('opens the window, open until it is destroyed', async () => {
    getByLabel.mockResolvedValue(null)
    await openMatrixWindow()
    expect(webviewCtor).toHaveBeenCalledWith(
      'qualifier-matrix',
      expect.objectContaining({
        url: '/?window=matrix',
        title: 'Matrix — Match',
      })
    )
    expect(isOpen()).toBe(true)
    listeners.get('tauri://destroyed')?.()
    expect(isOpen()).toBe(false)
  })

  it('focuses the open window instead of opening another', async () => {
    getByLabel.mockResolvedValue({ setFocus, once })
    await openMatrixWindow()
    expect(setFocus).toHaveBeenCalledOnce()
    expect(webviewCtor).not.toHaveBeenCalled()
    expect(isOpen()).toBe(true)
  })

  it('finds a window opened before the main window reloaded', async () => {
    getByLabel.mockResolvedValue(null)
    expect(await watchMatrixWindow()).toBe(false)
    expect(isOpen()).toBe(false)
    getByLabel.mockResolvedValue({ once })
    expect(await watchMatrixWindow()).toBe(true)
    expect(isOpen()).toBe(true)
  })
})
