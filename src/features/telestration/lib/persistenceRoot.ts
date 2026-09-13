/**
 * Project persistent assets (VFX database rows, playback proxies, and frame
 * PTS indexes) belong to the open project directory, even when the editor
 * temporarily browses clips from a custom or subfolder. Fall back to the active
 * media directory only for standalone windows that were opened without a project.
 */
export function resolvePersistenceRoot(
  projectDir: string | null,
  activeDir: string | null
): string | null {
  return projectDir ?? activeDir
}

export const resolveVfxPersistenceRoot = resolvePersistenceRoot
