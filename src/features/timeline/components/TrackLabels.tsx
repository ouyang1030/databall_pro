import type { TrackGroup } from '../hooks/useGroupedTracks'

interface TrackLabelsProps {
  groups: TrackGroup[]
}

export function TrackLabels({ groups }: TrackLabelsProps) {
  if (groups.length === 0) {
    return (
      <div className="h-24 flex items-center justify-center text-zinc-700 text-[10px] italic px-2 text-center">
        No tracks
      </div>
    )
  }

  return (
    <div className="w-full flex flex-col min-h-[100px] bg-zinc-900">
      {groups.map(group => (
        <div
          key={group.category}
          className="flex items-center h-8 px-3 border-b border-zinc-800/50 text-[10px] font-medium text-zinc-400 truncate bg-zinc-900 border-r border-zinc-800 z-10"
          title={group.category}
        >
          {group.category}
        </div>
      ))}
    </div>
  )
}
