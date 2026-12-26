import { describe, expect, it } from 'vitest'

import { resolvePersistenceRoot, trackingVideoId } from './persistenceRoot'

describe('trackingVideoId', () => {
  it('distinguishes cameras and does not inherit ambiguous filename-only data', () => {
    const id = (path: string) => trackingVideoId('/project', path)
    const ids = [
      'match.mp4',
      id('/project/clips/match.mp4'),
      id('/project/B/match.mp4'),
      id('/A/match.mp4'),
      id('/B/match.mp4'),
    ]
    expect(new Set(ids).size).toBe(ids.length)
    expect(id('/project2/match.mp4')).toBe('/project2/match.mp4')
  })

  it('keeps internal tracks when the project moves', () => {
    expect(trackingVideoId('/project/', '/project/clips/game.mp4')).toBe(
      trackingVideoId('D:\\Games', 'D:\\Games\\clips\\game.mp4')
    )
  })
})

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
})
