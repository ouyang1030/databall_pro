import { describe, expect, it } from 'vitest'

import { resolveVfxPersistenceRoot } from './persistenceRoot'

describe('resolveVfxPersistenceRoot', () => {
  it('keeps persistence in the open project when browsing a custom clips folder', () => {
    expect(resolveVfxPersistenceRoot('/project', '/external/clips')).toBe(
      '/project'
    )
  })

  it('falls back to the active directory for a standalone editor window', () => {
    expect(resolveVfxPersistenceRoot(null, '/standalone-project')).toBe(
      '/standalone-project'
    )
  })

  it('returns null when neither root is available', () => {
    expect(resolveVfxPersistenceRoot(null, null)).toBeNull()
  })
})
