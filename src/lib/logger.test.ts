import { describe, it, expect } from 'vitest'

import { redactForFile } from './logger'

describe('redactForFile', () => {
  it('replaces a home directory with ~ so the user is not named', () => {
    expect(
      redactForFile('/Users/alice/coding/Research/project-tracking.duckdb')
    ).toBe('~/coding/Research/project-tracking.duckdb')
    expect(redactForFile('/home/bob/matches/final')).toBe('~/matches/final')
    expect(redactForFile('C:\\Users\\carol\\matches\\final')).toBe(
      '~\\matches\\final'
    )
  })

  it('drops URL query strings, where tokens and signatures live', () => {
    expect(
      redactForFile('http://127.0.0.1:7813/stream.m3u8?token=s3cret&x=1')
    ).toBe('http://127.0.0.1:7813/stream.m3u8?<redacted>')
  })

  it('reaches values nested in objects and arrays', () => {
    expect(
      redactForFile({
        preferences: { lastProjectPath: '/Users/alice/m/Final' },
        recent: ['/Users/alice/m/A', '/Users/alice/m/B'],
      })
    ).toEqual({
      preferences: { lastProjectPath: '~/m/Final' },
      recent: ['~/m/A', '~/m/B'],
    })
  })

  it('redacts the Code Window href that carries the project directory', () => {
    expect(
      redactForFile(
        'tauri://localhost/index.html?projectDir=/Users/alice/m/Final'
      )
    ).toBe('tauri://localhost/index.html?projectDir=~/m/Final')
  })

  it('leaves non-identifying values alone', () => {
    expect(redactForFile({ theme: 'dark', zoom: 20, on: true })).toEqual({
      theme: 'dark',
      zoom: 20,
      on: true,
    })
    expect(redactForFile('/opt/homebrew/bin/ffmpeg')).toBe(
      '/opt/homebrew/bin/ffmpeg'
    )
  })
})
