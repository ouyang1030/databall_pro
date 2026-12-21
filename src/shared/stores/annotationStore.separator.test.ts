import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commands } from '@/lib/bindings'
import type { Project } from '@/lib/bindings'
import { useAnnotationStore } from './annotationStore'
import { useProjectStore } from './projectStore'

vi.mock('@/lib/bindings', () => ({
  commands: { retagAnnotation: vi.fn() },
}))

describe('annotationStore retag tag separator', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useProjectStore.setState({
      currentProject: { id: 'p', projectDir: '/p' } as Project,
      projectEpoch: 0,
    })
  })

  it('explains a semicolon instead of reporting a tag conflict', async () => {
    await expect(
      useAnnotationStore.getState().retagAnnotation('/p', {
        id: 'a',
        projectId: 'p',
        expectedTag: { category: 'Attack', subcategory: null, label: 'Pass' },
        tag: { category: 'Attack', subcategory: null, label: 'Pass; long' },
        expectedTeam: null,
        team: null,
      })
    ).rejects.toThrow('"Pass; long" contains ";"')
    expect(commands.retagAnnotation).not.toHaveBeenCalled()
  })
})
