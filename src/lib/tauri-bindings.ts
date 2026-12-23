/**
 * Re-export generated Tauri bindings with project conventions
 *
 * This file provides type-safe access to all Tauri commands.
 * Types are auto-generated from Rust by tauri-specta.
 *
 * @example
 * ```typescript
 * import { commands } from '@/lib/tauri-bindings'
 *
 * const result = await commands.loadPreferences()
 * if (result.status === 'ok') {
 *   console.log(result.data.theme)
 * }
 * ```
 *
 * @see docs/developer/tauri-commands.md for full documentation
 */

export { commands, type Result } from './bindings'
export type {
  AppPreferences,
  CameraDevice,
  CaptureSource,
  DataExportRows,
  LiveCaptureSession,
  FrameIndex,
  NetworkPreviewSession,
  Project,
  ProviderBundlePreflight,
  ProviderIdentityCandidate,
  ProviderIdentityResolution,
  ProviderImportDiagnostics,
  ProviderImportOverrides,
  ProviderQualityReport,
} from './bindings'
