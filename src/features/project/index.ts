/**
 * Project Feature Module
 *
 * Handles project creation, opening, and management.
 * Stores project metadata in SQLite, tracking data in DuckDB.
 */

export { NewProjectDialog } from './components/NewProjectDialog'
export { WelcomeScreen } from './components/WelcomeScreen'
export { RecentProjectsList } from './components/RecentProjectsList'
export { RecentProjectItem } from './components/RecentProjectItem'

export { useCreateProject } from './hooks/useCreateProject'
export { useOpenProject } from './hooks/useOpenProject'

export type * from './types'
