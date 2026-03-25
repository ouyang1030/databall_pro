import { Button } from '@/components/ui/button'
import { FileUp, Loader2 } from 'lucide-react'
import { useCodeStore } from '@/shared/stores/codeStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { open } from '@tauri-apps/plugin-dialog'
import { logger } from '@/lib/logger'
import { toast } from 'sonner'

export function ImportSchemeDialog() {
  const currentProject = useProjectStore(state => state.currentProject)
  const importScheme = useCodeStore(state => state.importScheme)
  const isLoading = useCodeStore(state => state.isLoading)

  const handleImport = async () => {
    if (!currentProject) {
      toast.error('No project open')
      return
    }

    try {
      logger.info('Opening file dialog for scheme import')
      const selected = await open({
        filters: [
          {
            name: 'JSON Scheme',
            extensions: ['json'],
          },
        ],
        multiple: false,
        directory: false,
      })

      logger.info('File dialog result', { selected })

      if (selected && typeof selected === 'string') {
        logger.info('Importing scheme', {
          projectDir: currentProject.projectDir,
          jsonPath: selected,
        })
        await importScheme(currentProject.projectDir, selected)

        // Check result from store
        const storeError = useCodeStore.getState().error
        const storeScheme = useCodeStore.getState().activeScheme

        if (storeError) {
          toast.error('Import Failed', { description: storeError })
        } else if (storeScheme) {
          toast.success('Scheme Imported', {
            description: `Loaded "${storeScheme.name}" with ${storeScheme.phases.length} phases`,
          })
        }
      } else {
        logger.info('File dialog cancelled')
      }
    } catch (err) {
      logger.error('Failed to open file dialog', { error: err })
      toast.error('Failed to open file dialog', { description: String(err) })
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
      title="Import Coding Scheme"
    >
      {isLoading ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : (
        <FileUp className="h-3 w-3" />
      )}
    </Button>
  )
}
