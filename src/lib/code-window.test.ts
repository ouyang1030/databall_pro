import { describe, it, expect, vi, beforeEach } from 'vitest'

const setFocus = vi.fn().mockResolvedValue(undefined)
const getByLabel = vi.fn()
const webviewCtor = vi.fn()
const onceFn = vi.fn()

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: Object.assign(
    function MockWebviewWindow(label: string, options: unknown) {
      webviewCtor(label, options)
      return { once: onceFn }
    },
    {
      getByLabel: (label: string) => getByLabel(label),
    }
  ),
}))

import { openCodeWindow } from './code-window'
import { useUIStore } from '@/shared/stores/uiStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import i18n from '@/i18n/config'

describe('openCodeWindow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useUIStore.setState({ codeWindowEmbedded: false })
    useProjectStore.setState({ currentProject: null })
  })

  it('clears the embedded flag before opening so we never duplicate windows', async () => {
    useUIStore.setState({ codeWindowEmbedded: true })
    getByLabel.mockResolvedValue(null)

    await openCodeWindow()

    expect(useUIStore.getState().codeWindowEmbedded).toBe(false)
    expect(webviewCtor).toHaveBeenCalledTimes(1)
  })

  it('focuses an existing window instead of constructing a new one', async () => {
    const existing = { setFocus }
    getByLabel.mockResolvedValue(existing)

    await openCodeWindow()

    expect(setFocus).toHaveBeenCalledTimes(1)
    expect(webviewCtor).not.toHaveBeenCalled()
  })

  it('constructs the code-window with project info when no instance exists', async () => {
    getByLabel.mockResolvedValue(null)
    useProjectStore.setState({
      currentProject: {
        id: 'p1',
        name: 'Match A',
        projectDir: '/tmp/match-a',
      } as never,
    })

    await openCodeWindow()

    expect(webviewCtor).toHaveBeenCalledTimes(1)
    const [label, opts] = (webviewCtor.mock.calls[0] as any[]) || []
    expect(label).toBe('code-window')
    expect((opts as { url: string }).url).toContain('window=codewindow')
    expect((opts as { url: string }).url).toContain(
      `projectDir=${encodeURIComponent('/tmp/match-a')}`
    )
    expect((opts as { title: string }).title).toBe('Code Window — Match A')
  })

  it('uses localized title based on current language', async () => {
    getByLabel.mockResolvedValue(null)
    useProjectStore.setState({
      currentProject: {
        id: 'p1',
        name: 'Match A',
        projectDir: '/tmp/match-a',
      } as never,
    })

    await i18n.changeLanguage('zh')
    await openCodeWindow()

    const [, opts] = (webviewCtor.mock.calls[0] as any[]) || []
    expect((opts as { title: string }).title).toBe('代码窗口 — Match A')

    await i18n.changeLanguage('en')
  })
})
