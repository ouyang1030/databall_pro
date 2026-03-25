/**
 * Video feature types
 */

export interface VideoMetadata {
  duration: number
  width: number
  height: number
  frameRate: number
}

export interface PlaybackState {
  currentTime: number
  isPlaying: boolean
  playbackRate: number
}
