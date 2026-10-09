import { openUrl } from '@tauri-apps/plugin-opener'
import { logger } from './logger'

export const HELP_URLS = {
  officialWebsite: 'https://github.com/ouyang1030/databallpro',
  documentation: 'https://ouyang1030.github.io/DataballPro/',
  reportIssue: 'https://github.com/ouyang1030/databallpro/issues',
} as const

// App language → help-center locale directory (docs-site/astro.config.mjs).
// English is served at the root, and is the fallback for every language the
// help center has no translation for.
const HELP_CENTER_LOCALES: Record<string, string> = {
  zh: 'zh-cn/',
  de: 'de/',
}

/** The help center's home page in the app's language, when it has one. */
export function helpCenterUrl(language: string): string {
  const locale = HELP_CENTER_LOCALES[language.split('-')[0] ?? ''] ?? ''
  return `${HELP_URLS.documentation}${locale}`
}

export async function openHelpUrl(url: string): Promise<void> {
  try {
    await openUrl(url)
  } catch (error) {
    logger.warn('Failed to open help URL', { url, error })
  }
}
