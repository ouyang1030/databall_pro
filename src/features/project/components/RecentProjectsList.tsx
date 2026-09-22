import { useTranslation } from 'react-i18next'

import i18n from '@/i18n/config'
import { useProjectStore } from '@/shared/stores/projectStore'
import { RecentProjectItem } from './RecentProjectItem'
import { useOpenProject } from '../hooks/useOpenProject'

/**
 * Relative time in the active language.
 *
 * `Intl.RelativeTimeFormat` rather than hand-built strings: the previous
 * version wrote its own English plural rule (`minute${n === 1 ? '' : 's'}`),
 * which is both untranslatable and wrong for languages with more than two
 * plural forms. The platform already knows every locale's rules.
 */
function formatRelativeTime(timestamp: number): string {
  const diffMs = Date.now() - timestamp
  const diffMinutes = Math.floor(diffMs / (1000 * 60))
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60))
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const locale = i18n.language || 'en'

  if (diffMinutes < 1) return i18n.t('recent.justNow')

  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (diffMinutes < 60) return rtf.format(-diffMinutes, 'minute')
  if (diffHours < 24) return rtf.format(-diffHours, 'hour')
  // `numeric: 'auto'` turns -1 day into the locale's own "yesterday".
  if (diffDays < 7) return rtf.format(-diffDays, 'day')
  return new Date(timestamp).toLocaleDateString(locale)
}

export function RecentProjectsList() {
  const { t } = useTranslation()
  const recentProjects = useProjectStore(state => state.recentProjects)
  const { openProject, isOpening } = useOpenProject()

  if (recentProjects.length === 0) {
    return (
      <div className="text-center py-8 text-foreground-subtle">
        <p className="text-sm">{t('recent.empty')}</p>
        <p className="text-xs mt-1">{t('recent.emptyHint')}</p>
      </div>
    )
  }

  // Extract project name from path (last folder name)
  const getProjectName = (path: string) => {
    const parts = path.split(/[\\/]/)
    return parts[parts.length - 1] || 'Unnamed Project'
  }

  // Filter out any invalid entries (e.g., from corrupted localStorage)
  const validProjects = recentProjects
    .filter(
      (project): project is { path: string; lastOpened: number } =>
        typeof project?.path === 'string' && project.path.length > 0
    )
    .slice(0, 5)

  if (validProjects.length === 0) {
    return (
      <div className="text-center py-8 text-foreground-subtle">
        <p className="text-sm">No recent projects</p>
        <p className="text-xs mt-1">Create a new project to get started</p>
      </div>
    )
  }

  return (
    <div className="space-y-1">
      {validProjects.map(({ path, lastOpened }) => (
        <RecentProjectItem
          key={path}
          name={getProjectName(path)}
          path={path}
          lastOpened={formatRelativeTime(lastOpened)}
          onClick={() => openProject(path)}
        />
      ))}
      {isOpening && (
        <div className="text-center py-2 text-foreground-subtle text-sm">
          {t('recent.opening')}
        </div>
      )}
    </div>
  )
}
