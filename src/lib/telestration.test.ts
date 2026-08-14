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

import { openTelestrationWindow } from './telestration'
import { useProjectStore } from '@/shared/stores/projectStore'
import i18n from '@/i18n/config'

describe('openTelestrationWindow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useProjectStore.setState({ currentProject: null })
  })

  it('focuses an existing window instead of constructing a new one', async () => {
    const existing = { setFocus }
    getByLabel.mockResolvedValue(existing)

    await openTelestrationWindow()

    expect(setFocus).toHaveBeenCalledTimes(1)
    expect(webviewCtor).not.toHaveBeenCalled()
  })

  it('constructs the telestration window with project info when no instance exists', async () => {
    getByLabel.mockResolvedValue(null)
    useProjectStore.setState({
      currentProject: {
        id: 'p1',
        name: 'Match B',
        projectDir: '/tmp/match-b',
      } as never,
    })

    await i18n.changeLanguage('en')
    await openTelestrationWindow()

    expect(webviewCtor).toHaveBeenCalledTimes(1)
    const [label, opts] = (webviewCtor.mock.calls[0] as any[]) || []
    expect(label).toBe('telestration')
    expect((opts as { url: string }).url).toContain('window=telestration')
    expect((opts as { url: string }).url).toContain(
      `projectDir=${encodeURIComponent('/tmp/match-b')}`
    )
    expect((opts as { title: string }).title).toBe('Telestration — Match B')
  })

  it('uses localized title based on current language', async () => {
    getByLabel.mockResolvedValue(null)
    useProjectStore.setState({
      currentProject: {
        id: 'p1',
        name: 'Match B',
        projectDir: '/tmp/match-b',
      } as never,
    })

    await i18n.changeLanguage('zh')
    await openTelestrationWindow()

    const [, opts] = (webviewCtor.mock.calls[0] as any[]) || []
    expect((opts as { title: string }).title).toBe('战术标注 — Match B')

    await i18n.changeLanguage('en')
  })
})
