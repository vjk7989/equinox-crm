import { describe, expect, it, vi } from 'vitest'
import { parseSteps, stepsText } from './legalTypes'
import { nextDate } from './RegisterPanel'

vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))

describe('legal screens', () => {
  it('reads reminder steps; empty means off and more than six is refused', () => {
    expect(parseSteps('90, 30,7')).toEqual([90, 30, 7])
    expect(parseSteps(' ')).toEqual([])
    expect(stepsText([])).toBe('Reminders are off.')
    expect([parseSteps('1,2,3,4,5,6,7'), parseSteps('400'), parseSteps('a week')]).toEqual([null, null, null])
  })
  it('shows a case by its next hearing that is still on', () => {
    const hearings = [{ date: '2026-12-01' }, { date: '2026-12-30', cancelled: true }, { date: '2027-01-05' }]
    expect(nextDate({ hearings } as any, '2026-12-22')).toBe('2027-01-05')
    expect(nextDate({ hearings: [] } as any, '2026-12-22')).toBe('')
  })
})
