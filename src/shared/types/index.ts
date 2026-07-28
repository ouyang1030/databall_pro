/**
 * Shared types
 *
 * Re-exports from specific type modules and tauri bindings.
 * Use these types instead of importing directly from @/lib/bindings
 * for types that have known issues with code generation.
 */

// Tracking types (override bindings to fix #[serde(flatten)] issues)
export type {
  PlayerPosition,
  BallPosition,
  TrackingFrame,
  GapInterval,
} from './tracking'

// Re-export other bindings types that work correctly
export type {
  Project,
  CreateProjectInput,
  Annotation,
  CreateAnnotation,
  UpdateAnnotation,
  AppPreferences,
  AppError,
  RecoveryError,
  AICapability,
  StartAITrackingRequest,
  QueuedJob,
  JobStatus,
  ProviderImportDiagnostics,
  ProviderImportOverrides,
  ProviderIdentityResolution,
  ProviderAnalysisData,
  ProviderAnalysisEvent,
  ProviderAnalysisPlayer,
  ProviderAnalysisTeam,
  TrackedGoalkeepers,
  TrackedPlayer,
  TrackedPlayerPoint,
  TrackingExtent,
} from '@/lib/bindings'

// Re-export commands
export { commands } from '@/lib/bindings'
