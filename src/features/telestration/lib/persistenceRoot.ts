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

/** Bare filenames from older projects cannot identify the original camera.
 * Keep internal IDs portable and leave ambiguous legacy rows untouched. */
export function trackingVideoId(
  projectDir: string | null,
  clipPath: string
): string {
  const normalize = (path: string) =>
    /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('\\', '/') : path
  const path = normalize(clipPath)
  if (projectDir) {
    const root = normalize(projectDir).replace(/\/+$/, '') + '/'
    if (path.startsWith(root)) return './' + path.slice(root.length)
  }
  return path
}
