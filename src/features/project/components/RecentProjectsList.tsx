import { useProjectStore } from '@/shared/stores/projectStore'
import { RecentProjectItem } from './RecentProjectItem'
import { useOpenProject } from '../hooks/useOpenProject'

// Format relative time (e.g., "2 hours ago", "Yesterday")
function formatRelativeTime(timestamp: number): string {
  const now = Date.now()
  const diffMs = now - timestamp
  const diffMinutes = Math.floor(diffMs / (1000 * 60))
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60))
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))

  if (diffMinutes < 1) return 'Just now'
  if (diffMinutes < 60)
    return `${diffMinutes} minute${diffMinutes === 1 ? '' : 's'} ago`
  if (diffHours < 24)
    return `${diffHours} hour${diffHours === 1 ? '' : 's'} ago`
  if (diffDays === 1) return 'Yesterday'
  if (diffDays < 7) return `${diffDays} days ago`
  return new Date(timestamp).toLocaleDateString()
}

export function RecentProjectsList() {
  const recentProjects = useProjectStore(state => state.recentProjects)
  const { openProject, isOpening } = useOpenProject()

  if (recentProjects.length === 0) {
    return (
      <div className="text-center py-8 text-foreground-subtle">
        <p className="text-sm">No recent projects</p>
        <p className="text-xs mt-1">Create a new project to get started</p>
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
          Opening project...
        </div>
      )}
    </div>
  )
}
