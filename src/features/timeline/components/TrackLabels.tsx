import type { TrackGroup } from '../hooks/useGroupedTracks'

interface TrackLabelsProps {
  groups: TrackGroup[]
}

export function TrackLabels({ groups }: TrackLabelsProps) {
  if (groups.length === 0) {
    return (
      <div className="h-24 flex items-center justify-center text-foreground-subtle text-[10px] italic px-2 text-center">
        No tracks
      </div>
    )
  }

  return (
    <div className="w-full flex flex-col min-h-[100px] bg-panel">
      {groups.map(group => (
        <div
          key={group.category}
          className="flex items-center h-8 px-3 border-b border-border/50 text-[10px] font-medium text-muted-foreground truncate bg-panel border-r border-border z-10"
          title={group.category}
        >
          {group.category}
        </div>
      ))}
    </div>
  )
}
