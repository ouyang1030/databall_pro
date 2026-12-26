import { describe, it, expect } from 'vitest'
import { formatDriftRate, parseDriftRate, roundDriftRate } from './drift'

describe('parseDriftRate', () => {
  it('keeps seven decimals', () => {
    expect(parseDriftRate('0.9999308')).toBe(0.9999308)
  })

  it('rounds input beyond seven decimals', () => {
    expect(parseDriftRate('0.99993085')).toBe(0.9999309)
    expect(parseDriftRate('0.99993084')).toBe(0.9999308)
  })

  it('accepts whole numbers, surrounding spaces and a decimal comma', () => {
    expect(parseDriftRate('1')).toBe(1)
    expect(parseDriftRate(' 1.0 ')).toBe(1)
    expect(parseDriftRate('1.')).toBe(1)
    expect(parseDriftRate('0,9999721')).toBe(0.9999721)
  })

  it('rejects text that is not a positive number', () => {
    for (const text of [
      '9'.repeat(400),
      '',
      'abc',
      '1.2.3',
      '-1',
      '0',
      '0.00000001',
      '1e-3',
      'Infinity',
    ]) {
      expect(parseDriftRate(text)).toBeNull()
    }
  })
})

describe('formatDriftRate', () => {
  it('shows three decimals for rates on the 0.001 step grid', () => {
    expect(formatDriftRate(1)).toBe('1.000')
    expect(formatDriftRate(1.001)).toBe('1.001')
    expect(formatDriftRate(0.999)).toBe('0.999')
  })

  it('shows every decimal of a rate off the grid, up to seven', () => {
    expect(formatDriftRate(0.9999308)).toBe('0.9999308')
    expect(formatDriftRate(1.0005)).toBe('1.0005')
    expect(formatDriftRate(0.99993085)).toBe('0.9999309')
  })
})

describe('roundDriftRate', () => {
  it('keeps the precision a step of 0.001 would otherwise lose', () => {
    expect(roundDriftRate(0.9999308 + 0.001)).toBe(1.0009308)
    expect(roundDriftRate(0.9999308 - 0.001)).toBe(0.9989308)
  })
})
