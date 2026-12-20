import { describe, expect, it } from 'vitest'
import { extendDays, isIsoDay, revisionPreview } from './revision'

describe('revisionPreview', () => {
  it('shows the difference and percent', () => {
    expect(revisionPreview(50000, 55000)).toEqual({ valid: true, diff: 5000, percent: 10 })
    expect(revisionPreview(50000, 45000).diff).toBe(-5000)
  })
  it('rejects zero, negative and NaN', () => {
    for (const bad of [0, -1, NaN]) expect(revisionPreview(50000, bad).valid).toBe(false)
    expect(revisionPreview(0, 100).valid).toBe(false)
  })
})
describe('isIsoDay', () => {
  it('accepts real dates only', () => {
    expect(isIsoDay('2026-12-20')).toBe(true)
    expect(isIsoDay('2026-02-30')).toBe(false)
    expect(isIsoDay('20-12-2026')).toBe(false)
    expect(isIsoDay('')).toBe(false)
  })
})
describe('extendDays', () => {
  it('accepts whole days 1 to 365', () => {
    expect(extendDays('30')).toBe(30)
    for (const bad of ['0', '-3', '1.5', 'abc', '', '400']) expect(extendDays(bad)).toBe(0)
  })
})
