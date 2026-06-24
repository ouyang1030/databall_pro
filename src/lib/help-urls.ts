import { openUrl } from '@tauri-apps/plugin-opener'
import { logger } from './logger'

export const HELP_URLS = {
  officialWebsite: 'https://github.com/ouyang1030/databallpro',
  documentation: 'https://github.com/ouyang1030/databallpro#readme',
  reportIssue: 'https://github.com/ouyang1030/databallpro/issues',
} as const

export async function openHelpUrl(url: string): Promise<void> {
  try {
    await openUrl(url)
  } catch (error) {
    logger.warn('Failed to open help URL', { url, error })
  }
}
