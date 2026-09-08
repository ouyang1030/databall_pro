import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAppMenu } from './menu'

interface FakeItem {
  id?: string
  action?: () => void
}

const items: FakeItem[] = []

vi.mock('@tauri-apps/api/menu', () => {
  const make = (opts: FakeItem = {}) => {
    items.push(opts)
    return Promise.resolve({ ...opts, setAsAppMenu: () => Promise.resolve() })
  }
  return {
    Menu: { new: make },
    MenuItem: { new: make },
    Submenu: { new: make },
    PredefinedMenuItem: { new: make },
  }
})
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({}),
}))
vi.mock('@/hooks/use-platform', () => ({ getPlatform: () => 'macos' }))

afterEach(() => {
  items.length = 0
})

describe('buildAppMenu language items', () => {
  // The menu must not call i18n.changeLanguage() itself: applying the pick
  // without persisting it is what made the choice vanish on restart.
  it('announces the pick as an app:set-language event', async () => {
    await buildAppMenu()

    const german = items.find(item => item.id === 'lang-de')
    expect(german).toBeDefined()

    const seen: string[] = []
    const spy = (event: Event) =>
      seen.push((event as CustomEvent<string>).detail)
    window.document.addEventListener('app:set-language', spy)
    german?.action?.()
    window.document.removeEventListener('app:set-language', spy)

    expect(seen).toEqual(['de'])
  })

  it('offers one item per shipped language', async () => {
    await buildAppMenu()

    const codes = items
      .map(item => item.id)
      .filter((id): id is string => !!id?.startsWith('lang-'))
      .map(id => id.slice('lang-'.length))

    expect(codes.sort()).toEqual(
      ['ar', 'de', 'en', 'es', 'fr', 'ja', 'ko', 'zh'].sort()
    )
  })
})
