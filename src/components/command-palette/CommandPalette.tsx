import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '@/shared/stores/uiStore'
import { useCommandContext } from '@/hooks/use-command-context'
import { getAllCommands, executeCommand } from '@/lib/commands'
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
} from '@/components/ui/command'

export function CommandPalette() {
  const { t } = useTranslation()
  const commandPaletteOpen = useUIStore(state => state.commandPaletteOpen)
  const setCommandPaletteOpen = useUIStore(state => state.setCommandPaletteOpen)
  const toggleCommandPalette = useUIStore(state => state.toggleCommandPalette)
  const commandContext = useCommandContext()
  const [search, setSearch] = useState('')

  // Get all available commands grouped by category
  const commands = getAllCommands(commandContext, search, t)
  const commandGroups = commands.reduce(
    (groups, command) => {
      const group = command.group || 'other'
      if (!groups[group]) {
        groups[group] = []
      }
      groups[group].push(command)
      return groups
    },
    {} as Record<string, typeof commands>
  )

  // Handle command execution
  const handleCommandSelect = async (commandId: string) => {
    setCommandPaletteOpen(false)
    setSearch('') // Clear search when closing

    const result = await executeCommand(commandId, commandContext)

    if (!result.success && result.error) {
      commandContext.showToast(result.error, 'error')
    }
  }

  // Handle dialog open/close with search clearing
  const handleOpenChange = (open: boolean) => {
    setCommandPaletteOpen(open)
    if (!open) {
      setSearch('') // Clear search when closing
    }
  }

  // Keyboard shortcut handler
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        toggleCommandPalette()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [toggleCommandPalette])

  // Helper function to get readable group labels
  const getGroupLabel = (groupName: string): string => {
    const key = `commands.group.${groupName}`
    const translated = t(key)
    // If translation exists, use it; otherwise capitalize the group name
    return translated !== key
      ? translated
      : groupName.charAt(0).toUpperCase() + groupName.slice(1)
  }

  return (
    <CommandDialog
      open={commandPaletteOpen}
      onOpenChange={handleOpenChange}
      title={t('commandPalette.title')}
      description={t('commandPalette.placeholder')}
    >
      <CommandInput
        placeholder={t('commandPalette.placeholder')}
        value={search}
        onValueChange={setSearch}
      />
      <CommandList>
        <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>

        {Object.entries(commandGroups).map(([groupName, groupCommands]) => (
          <CommandGroup key={groupName} heading={getGroupLabel(groupName)}>
            {groupCommands.map(command => (
              <CommandItem
                key={command.id}
                value={command.id}
                onSelect={() => handleCommandSelect(command.id)}
                className="gap-3"
              >
                {command.icon && <command.icon className="h-4 w-4 shrink-0" />}
                {/* Fixed min-width label column so descriptions line up across
                    rows; `shrink-0` (no truncate) keeps longer localized labels
                    intact — they just push their own description right. */}
                <span className="min-w-[9.5rem] shrink-0 font-medium">
                  {t(command.labelKey)}
                </span>
                {/* Always rendered (empty when no description) so it fills the
                    middle and the shortcut stays in a consistent right column. */}
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {command.descriptionKey ? t(command.descriptionKey) : ''}
                </span>
                {command.shortcut && (
                  <CommandShortcut className="shrink-0 whitespace-nowrap">
                    {command.shortcut}
                  </CommandShortcut>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </CommandDialog>
  )
}
