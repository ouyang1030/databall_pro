import { PenTool } from 'lucide-react'

/** Placeholder shown in the editor pane when no clip is selected. */
export function EditorEmpty({ hint }: { hint: string }) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-workspace px-6 text-center text-foreground-subtle select-none">
      <PenTool className="h-10 w-10 text-foreground-subtle" />
      <p className="text-sm">{hint}</p>
    </div>
  )
}
