/**
 * Identity carried by every per-job AI tracking event.
 *
 * A job id alone prevents cancelled/restarted runs from mixing, while project
 * and video ids prevent a global Tauri event from leaking into another open
 * clip or project.
 */
export interface AiTrackingEventScope {
  jobId: string
  projectId: string
  videoId: string
}

export function matchesAiTrackingEventScope(
  event: AiTrackingEventScope,
  expected: AiTrackingEventScope
): boolean {
  return (
    event.jobId === expected.jobId &&
    event.projectId === expected.projectId &&
    event.videoId === expected.videoId
  )
}
