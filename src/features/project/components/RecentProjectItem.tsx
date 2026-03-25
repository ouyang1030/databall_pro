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
        'hover:bg-zinc-800/50',
        hasError && 'opacity-60'
      )}
    >
      <div className="mt-0.5">
        {hasError ? (
          <AlertCircle className="h-5 w-5 text-yellow-500" />
        ) : (
          <Folder className="h-5 w-5 text-zinc-400" />
        )}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-zinc-100 truncate">{name}</p>
        <p className="text-xs text-zinc-500 truncate">{path}</p>
        {lastOpened && (
          <p className="text-xs text-zinc-600 mt-1">{lastOpened}</p>
        )}
      </div>
    </button>
  )
}
