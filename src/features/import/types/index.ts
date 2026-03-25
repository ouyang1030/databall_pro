/**
 * Import feature types
 */

export interface ImportConfig {
  videoPath: string
  trackingDataPath?: string
  trackingFormat?: TrackingDataFormat
}

export type TrackingDataFormat = 'csv' | 'json' | 'metrica' | 'statsperform'

export interface ImportProgress {
  stage: 'validating' | 'parsing' | 'storing' | 'complete' | 'error'
  progress: number
  message: string
}
