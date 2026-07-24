import { Folder, AlertCircle } from 'lucide-react'
import { cn } from '@/lib/utils'

interface RecentProjectItemProps {
  name: string
  path: string
  lastOpened?: string
  hasError?: boolean
  onClick: () => void
}

export function RecentProjectItem({
  name,
  path,
  lastOpened,
  hasError,
  onClick,
}: RecentProjectItemProps) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'w-full flex items-start gap-3 p-3 rounded-lg text-left transition-colors',
        'hover:bg-panel-hover/50',
        hasError && 'opacity-60'
      )}
    >
      <div className="mt-0.5">
        {hasError ? (
          <AlertCircle className="h-5 w-5 text-yellow-500" />
        ) : (
          <Folder className="h-5 w-5 text-muted-foreground" />
        )}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-foreground truncate">{name}</p>
        <p className="text-xs text-foreground-subtle truncate">{path}</p>
        {lastOpened && (
          <p className="text-xs text-foreground-subtle mt-1">{lastOpened}</p>
        )}
      </div>
    </button>
  )
}
