import { describe, it, expect, vi, beforeEach } from 'vitest'
import { initializeLanguage } from './language-init'
import i18n from './config'
import { locale } from '@tauri-apps/plugin-os'

vi.mock('@tauri-apps/plugin-os', () => ({
  locale: vi.fn(),
}))

describe('initializeLanguage', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(i18n, 'changeLanguage').mockImplementation(async () => i18n.t)
  })

  describe('User explicit preference', () => {
    it('uses user preference if available in supported languages', async () => {
      await initializeLanguage('zh')
      expect(i18n.changeLanguage).toHaveBeenCalledWith('zh')
    })

    it('falls back to English if user preference is unsupported', async () => {
      await initializeLanguage('ru')
      expect(i18n.changeLanguage).toHaveBeenCalledWith('en')
    })
  })

  describe('New user (no saved preference)', () => {
    it('follows system locale if system language is supported (e.g., zh-CN -> zh)', async () => {
      vi.mocked(locale).mockResolvedValue('zh-CN')
      await initializeLanguage(null)
      expect(i18n.changeLanguage).toHaveBeenCalledWith('zh')
    })

    it('follows system locale with underscore format (e.g., ja_JP -> ja)', async () => {
      vi.mocked(locale).mockResolvedValue('ja_JP')
      await initializeLanguage(null)
      expect(i18n.changeLanguage).toHaveBeenCalledWith('ja')
    })

    it('supports all 8 core languages from system locale', async () => {
      const supported = [
        { localeStr: 'en-US', expected: 'en' },
        { localeStr: 'fr-FR', expected: 'fr' },
        { localeStr: 'de-DE', expected: 'de' },
        { localeStr: 'es-ES', expected: 'es' },
        { localeStr: 'zh-CN', expected: 'zh' },
        { localeStr: 'ko-KR', expected: 'ko' },
        { localeStr: 'ja-JP', expected: 'ja' },
        { localeStr: 'ar-SA', expected: 'ar' },
      ]

      for (const { localeStr, expected } of supported) {
        vi.mocked(locale).mockResolvedValue(localeStr)
        await initializeLanguage(undefined)
        expect(i18n.changeLanguage).toHaveBeenCalledWith(expected)
      }
    })

    it('defaults to English if system locale is not among our eight languages', async () => {
      const unsupported = [
        'ru-RU',
        'it-IT',
        'pt-BR',
        'nl-NL',
        'sv-SE',
        'tr-TR',
        'pl-PL',
      ]

      for (const localeStr of unsupported) {
        vi.mocked(locale).mockResolvedValue(localeStr)
        await initializeLanguage(null)
        expect(i18n.changeLanguage).toHaveBeenCalledWith('en')
      }
    })

    it('defaults to English if system locale detection fails or is null and navigator language is unsupported/empty', async () => {
      vi.mocked(locale).mockRejectedValue(new Error('IPC error'))
      const languageGetter = vi
        .spyOn(navigator, 'language', 'get')
        .mockReturnValue('it-IT')
      await initializeLanguage(null)
      expect(i18n.changeLanguage).toHaveBeenCalledWith('en')
      languageGetter.mockRestore()
    })
  })
})
