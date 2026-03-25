/**
 * Timeline feature types
 */

export interface TimelineMarker {
  id: string
  time: number
  type: 'annotation' | 'event' | 'segment'
  label?: string
  color?: string
}

export interface TimelineSegment {
  id: string
  startTime: number
  endTime: number
  label: string
  color?: string
}
