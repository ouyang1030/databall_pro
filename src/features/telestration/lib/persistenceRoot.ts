/**
 * VFX rows belong to the open project's SQLite database, even when the editor
 * temporarily browses clips from another folder. Fall back to the active media
 * directory only for standalone windows that were opened without a project.
 */
export function resolveVfxPersistenceRoot(
  projectDir: string | null,
  activeDir: string | null
): string | null {
  return projectDir ?? activeDir
}
