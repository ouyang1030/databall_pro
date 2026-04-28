import { Button } from '@/components/ui/button'
import { FileUp, Loader2 } from 'lucide-react'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { open } from '@tauri-apps/plugin-dialog'
import { readTextFile } from '@tauri-apps/plugin-fs'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'
import { useState } from 'react'
import type { CodeWindowLayout } from '@/lib/bindings'

export function ImportSchemeDialog() {
  const currentProject = useProjectStore(state => state.currentProject)
  const [isLoading, setIsLoading] = useState(false)

  const handleImport = async () => {
    if (!currentProject) {
      toast.error('No project open')
      return
    }

    try {
      const selected = await open({
        filters: [{ name: 'JSON', extensions: ['json'] }],
        multiple: false,
        directory: false,
      })

      if (!selected || typeof selected !== 'string') return

      setIsLoading(true)
      const projectDir = currentProject.projectDir

      // Read file and validate format
      const content = await readTextFile(selected)
      const parsed = JSON.parse(content)

      if (Array.isArray(parsed.buttons)) {
        // Code Window Layout format
        const layout = parsed as CodeWindowLayout
        useCodeWindowStore.getState().setLayout(layout)
        await useCodeWindowStore.getState().saveLayout(projectDir)
        toast.success('Code Window Layout Imported', {
          description: `Loaded ${layout.buttons.length} buttons`,
        })
      } else {
        toast.error('Import Failed', {
          description:
            'Unrecognized JSON format. Expected a code window layout with a "buttons" array.',
        })
      }
    } catch (err) {
      logger.error('Failed to import', { error: err })
      toast.error('Import Failed', { description: String(err) })
    } finally {
      setIsLoading(false)
    }
  }

  if (!currentProject) return null

  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-6 w-6 p-0"
      onClick={handleImport}
      disabled={isLoading}
      title="Import Code Window Layout"
    >
      {isLoading ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <FileUp className="h-3 w-3" />
      )}
    </Button>
  )
}
