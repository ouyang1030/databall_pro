import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { TFunction } from 'i18next'
import type { CommandContext, AppCommand } from './types'

const mockUIStore = {
  getState: vi.fn(() => ({
    commandPaletteOpen: false,
    pitchPanelCollapsed: false,
    detailsPanelCollapsed: false,
    togglePitchPanel: vi.fn(),
    toggleDetailsPanel: vi.fn(),
  })),
}

vi.mock('@/shared/stores/uiStore', () => ({
  useUIStore: mockUIStore,
}))

const { registerCommands, getAllCommands, executeCommand } =
  await import('./registry')
const { settingsCommands } = await import('./settings-commands')

const createMockContext = (): CommandContext => ({
  openPreferences: vi.fn(),
  openDataQuality: vi.fn(),
  hasTrackingData: vi.fn(() => true),
  showToast: vi.fn(),
})

// Mock translation function for testing
const mockT = ((key: string): string => {
  const translations: Record<string, string> = {
    'commands.openPreferences.label': 'Open Preferences',
    'commands.openPreferences.description': 'Open the application preferences',
  }
  return translations[key] || key
}) as TFunction

describe('Simplified Command System', () => {
  let mockContext: CommandContext

  beforeEach(() => {
    mockContext = createMockContext()
    registerCommands(settingsCommands)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('Command Registration', () => {
    it('registers commands correctly', () => {
      const commands = getAllCommands(mockContext)
      expect(commands.length).toBeGreaterThan(0)

      const preferencesCommand = commands.find(
        cmd => cmd.id === 'open-preferences'
      )
      expect(preferencesCommand).toBeDefined()
      expect(mockT(preferencesCommand?.labelKey ?? '')).toContain('Preferences')
    })

    it('returns all available commands', () => {
      const availableCommands = getAllCommands(mockContext)
      const preferencesCommand = availableCommands.find(
        cmd => cmd.id === 'open-preferences'
      )

      expect(preferencesCommand).toBeDefined()
    })

    it('filters commands by search term using translations', () => {
      const searchResults = getAllCommands(mockContext, 'preferences', mockT)

      expect(searchResults.length).toBeGreaterThan(0)
      searchResults.forEach(cmd => {
        const label = mockT(cmd.labelKey).toLowerCase()
        const description = cmd.descriptionKey
          ? mockT(cmd.descriptionKey).toLowerCase()
          : ''
        const matchesSearch =
          label.includes('preferences') || description.includes('preferences')

        expect(matchesSearch).toBe(true)
      })
    })
  })

  describe('Command Execution', () => {
    it('executes open-preferences command correctly', async () => {
      const result = await executeCommand('open-preferences', mockContext)

      expect(result.success).toBe(true)
      expect(mockContext.openPreferences).toHaveBeenCalled()
    })

    it('handles non-existent command', async () => {
      const result = await executeCommand('non-existent-command', mockContext)

      expect(result.success).toBe(false)
      expect(result.error).toContain('not found')
    })

    it('handles command execution errors', async () => {
      const errorCommand: AppCommand = {
        id: 'error-command',
        labelKey: 'commands.error.label',
        execute: () => {
          throw new Error('Test error')
        },
      }

      registerCommands([errorCommand])

      const result = await executeCommand('error-command', mockContext)

      expect(result.success).toBe(false)
      expect(result.error).toContain('Test error')
    })
  })
})
