import { describe, expect, it } from 'vitest'
import { HELP_URLS, helpCenterUrl } from './help-urls'

describe('helpCenterUrl', () => {
  it('opens the translated help center for a language that has one', () => {
    expect(helpCenterUrl('zh')).toBe(`${HELP_URLS.documentation}zh-cn/`)
    expect(helpCenterUrl('de')).toBe(`${HELP_URLS.documentation}de/`)
  })

  it('ignores the region subtag', () => {
    expect(helpCenterUrl('zh-CN')).toBe(`${HELP_URLS.documentation}zh-cn/`)
    expect(helpCenterUrl('de-AT')).toBe(`${HELP_URLS.documentation}de/`)
  })

  it('falls back to English for untranslated languages', () => {
    expect(helpCenterUrl('en')).toBe(HELP_URLS.documentation)
    expect(helpCenterUrl('ja')).toBe(HELP_URLS.documentation)
    expect(helpCenterUrl('')).toBe(HELP_URLS.documentation)
  })
})
