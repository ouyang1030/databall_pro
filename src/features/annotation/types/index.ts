/**
 * Annotation feature types
 */

export interface Annotation {
  id: string
  sessionId: string
  startFrame: number
  endFrame: number
  type: AnnotationType
  label: string
  notes?: string
  tags: string[]
  createdAt: string
  updatedAt: string
}

export type AnnotationType =
  | 'event'
  | 'phase'
  | 'tactical'
  | 'individual'
  | 'custom'

export interface AnnotationFilter {
  types?: AnnotationType[]
  tags?: string[]
  search?: string
}
