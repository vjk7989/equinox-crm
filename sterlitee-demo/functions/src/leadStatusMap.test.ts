import { describe, expect, it } from 'vitest'
import { normaliseStatus } from './leadStatusMap'

describe('normaliseStatus', () => {
  it('maps legacy labels and ids to current ids', () => {
    expect(normaliseStatus('New')).toBe('pre-fresh')
    expect(normaliseStatus('Booked')).toBe('sm-sold')
    expect(normaliseStatus('sm-booked')).toBe('sm-sold')
    expect(normaliseStatus('pre-lost')).toBe('pre-not-interested')
  })
  it('keeps current ids and unknown values, and survives non-strings', () => {
    expect(normaliseStatus('sm-sold')).toBe('sm-sold')
    expect(normaliseStatus('whatever')).toBe('whatever')
    expect(normaliseStatus(undefined)).toBe('')
    expect(normaliseStatus('constructor')).toBe('constructor')
  })
})
