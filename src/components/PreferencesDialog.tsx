import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useUIStore } from '@/shared/stores/uiStore'
import { useTheme } from '@/hooks/use-theme'
import { useUpdatePreferences } from '@/services/preferences'
import i18n from '@/i18n/config'
import type { Theme } from '@/lib/theme-context'

export function PreferencesDialog() {
  const { t } = useTranslation()
  const preferencesOpen = useUIStore(state => state.preferencesOpen)
  const setPreferencesOpen = useUIStore(state => state.setPreferencesOpen)
  const { theme, setTheme } = useTheme()
  const updatePreferences = useUpdatePreferences()

  const handleThemeChange = (newTheme: string) => {
    setTheme(newTheme as Theme)
  }

  const handleLanguageChange = (lang: string) => {
    i18n.changeLanguage(lang)
    updatePreferences.mutate({ language: lang })
  }

  return (
    <Dialog open={preferencesOpen} onOpenChange={setPreferencesOpen}>
      <DialogContent className="sm:max-w-[480px]" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {t('menu.preferences', { defaultValue: 'Preferences' })}
          </DialogTitle>
        </DialogHeader>

        <div className="grid gap-5 py-4">
          {/* Theme */}
          <div className="flex items-center justify-between">
            <Label
              htmlFor="pref-theme"
              className="flex flex-col items-start text-left gap-1 cursor-pointer"
            >
              <span>{t('menu.theme', { defaultValue: 'Theme' })}</span>
              <span className="text-xs text-muted-foreground font-normal">
                {t('preferences.themeHint', {
                  defaultValue: 'Choose application color mode',
                })}
              </span>
            </Label>
            <Select value={theme} onValueChange={handleThemeChange}>
              <SelectTrigger id="pref-theme" className="w-[160px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-panel border-border text-foreground">
                <SelectItem value="system">
                  {t('menu.system', { defaultValue: 'System' })}
                </SelectItem>
                <SelectItem value="light">
                  {t('menu.light', { defaultValue: 'Light' })}
                </SelectItem>
                <SelectItem value="dark">
                  {t('menu.dark', { defaultValue: 'Dark' })}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Language */}
          <div className="flex items-center justify-between">
            <Label
              htmlFor="pref-lang"
              className="flex flex-col items-start text-left gap-1 cursor-pointer"
            >
              <span>{t('menu.language', { defaultValue: 'Language' })}</span>
              <span className="text-xs text-muted-foreground font-normal">
                {t('preferences.languageHint', {
                  defaultValue: 'Interface language',
                })}
              </span>
            </Label>
            <Select
              value={i18n.language.slice(0, 2)}
              onValueChange={handleLanguageChange}
            >
              <SelectTrigger id="pref-lang" className="w-[160px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-panel border-border text-foreground">
                <SelectItem value="en">English</SelectItem>
                <SelectItem value="zh">简体中文</SelectItem>
                <SelectItem value="de">Deutsch</SelectItem>
                <SelectItem value="ja">日本語</SelectItem>
                <SelectItem value="ar">العربية</SelectItem>
                <SelectItem value="ko">한국어</SelectItem>
                <SelectItem value="es">Español</SelectItem>
                <SelectItem value="fr">Français</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
