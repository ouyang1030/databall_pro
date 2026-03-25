import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useCodeStore } from './codeStore'
import { commands } from '@/lib/bindings'

// Mock bindings
vi.mock('@/lib/bindings', () => ({
  commands: {
    importCodingScheme: vi.fn(),
    getActiveScheme: vi.fn(),
  },
}))

describe('codeStore', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    useCodeStore.setState({
      activeScheme: null,
      isLoading: false,
      error: null,
      shortcuts: {},
    })
  })

  const mockScheme = {
    name: 'Test Scheme',
    version: '1.0',
    phases: [
      {
        name: 'Phase A',
        subphases: [
          {
            name: 'Sub A',
            formations: [{ name: 'Form 1', shortcut: 'q', color: '#fff' }],
          },
        ],
      },
    ],
  }

  it('imports scheme and maps shortcuts', async () => {
    vi.mocked(commands.importCodingScheme).mockResolvedValue({
      status: 'ok',
      data: mockScheme as any,
    })

    await useCodeStore.getState().importScheme('/path', 'scheme.json')

    const state = useCodeStore.getState()
    expect(state.activeScheme).toEqual(mockScheme)
    expect(state.shortcuts['q']).toBeDefined()
    expect(state.shortcuts['q']!.formation.name).toBe('Form 1')
  })

  it('fetches active scheme', async () => {
    vi.mocked(commands.getActiveScheme).mockResolvedValue({
      status: 'ok',
      data: mockScheme as any,
    })

    await useCodeStore.getState().fetchActiveScheme('/path')

    const state = useCodeStore.getState()
    expect(state.activeScheme).toEqual(mockScheme)
    expect(state.shortcuts['q']).toBeDefined()
  })

  it('handles import error', async () => {
    vi.mocked(commands.importCodingScheme).mockResolvedValue({
      status: 'error',
      error: { message: 'Failed' } as any,
    })

    await useCodeStore.getState().importScheme('/path', 'scheme.json')

    const state = useCodeStore.getState()
    expect(state.error).toBe('Failed')
    expect(state.activeScheme).toBeNull()
  })
})
