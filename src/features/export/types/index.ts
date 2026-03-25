/**
 * Export feature types
 */

export interface ExportConfig {
  format: ExportFormat
  includeAnnotations: boolean
  includeTrackingData: boolean
  frameRange?: { start: number; end: number }
  outputPath: string
}

export type ExportFormat = 'json' | 'csv' | 'xml'

export interface ExportProgress {
  stage: 'preparing' | 'processing' | 'writing' | 'complete' | 'error'
  progress: number
  message: string
}
