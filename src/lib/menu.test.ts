import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAppMenu, removeInheritedMenu } from './menu'

interface FakeItem {
  id?: string
  /** One of the system's own items. */
  item?: string
  items?: FakeItem[]
  action?: () => void
}

const items: FakeItem[] = []
const { platform, setAsWindowMenu } = vi.hoisted(() => ({
  platform: { current: 'macos' },
  setAsWindowMenu: vi.fn(),
}))

vi.mock('@tauri-apps/api/menu', () => {
  const make = (opts: FakeItem = {}) => {
    items.push(opts)
    return Promise.resolve({
      ...opts,
      setAsAppMenu: () => Promise.resolve(),
      setAsWindowMenu,
    })
  }
  return {
    Menu: { new: make },
    MenuItem: { new: make },
    Submenu: { new: make },
    PredefinedMenuItem: { new: make },
  }
})
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'code-window' }),
}))
vi.mock('@/hooks/use-platform', () => ({
  getPlatform: () => platform.current,
}))

afterEach(() => {
  items.length = 0
  platform.current = 'macos'
  setAsWindowMenu.mockReset()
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

describe('window and app commands', () => {
  const ownItems = ['minimize', 'zoom', 'fullscreen', 'close']
  const appItems = ['Hide', 'HideOthers', 'ShowAll', 'Quit']

  // The menu is built in the main window, so items of our own would act on the
  // main window even when another one is in front.
  it('leaves the window commands to the system on macOS', async () => {
    await buildAppMenu()

    expect(items.map(({ item }) => item)).toEqual(
      expect.arrayContaining([
        ...appItems,
        'Minimize',
        'Maximize',
        'Fullscreen',
        'CloseWindow',
      ])
    )
    expect(items.filter(({ id }) => id && ownItems.includes(id))).toEqual([])
  })

  it.each(['windows', 'linux'])(
    'cannot hide the window or skip saving on %s',
    async name => {
      platform.current = name
      await buildAppMenu()

      expect(
        items.filter(({ item }) => item && appItems.includes(item))
      ).toEqual([])
      expect(items.map(({ id }) => id)).toEqual(
        expect.arrayContaining(ownItems)
      )
    }
  )
})

describe('removeInheritedMenu', () => {
  it.each(['windows', 'linux'])('empties the menu bar on %s', async name => {
    platform.current = name
    await removeInheritedMenu()

    expect(items).toEqual([{ items: [] }])
    expect(setAsWindowMenu).toHaveBeenCalledWith({ label: 'code-window' })
  })

  it('leaves the menu that all windows share alone on macOS', async () => {
    await removeInheritedMenu()
    expect(setAsWindowMenu).not.toHaveBeenCalled()
  })
})
