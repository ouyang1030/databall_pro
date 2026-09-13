import { describe, expect, it } from 'vitest'

import {
  resolvePersistenceRoot,
  resolveVfxPersistenceRoot,
} from './persistenceRoot'

describe('resolvePersistenceRoot', () => {
  it('keeps persistence in the open project when browsing a custom clips folder', () => {
    expect(resolvePersistenceRoot('/project', '/external/clips')).toBe(
      '/project'
    )
  })

  it('keeps persistence in the open project when browsing the project clips subfolder', () => {
    expect(resolvePersistenceRoot('/project', '/project/clips')).toBe(
      '/project'
    )
  })

  it('falls back to the active directory for a standalone editor window', () => {
    expect(resolvePersistenceRoot(null, '/standalone-project')).toBe(
      '/standalone-project'
    )
  })

  it('returns null when neither root is available', () => {
    expect(resolvePersistenceRoot(null, null)).toBeNull()
  })

  it('maintains backwards compatibility alias resolveVfxPersistenceRoot', () => {
    expect(resolveVfxPersistenceRoot('/project', '/project/clips')).toBe(
      '/project'
    )
  })
})
