import { describe, expect, it } from 'vitest'
import { followUpDay } from './followUp'

describe('followUpDay', () => {
  const now = new Date('2026-12-20T10:00:00+05:30')
  it('today and offsets', () => { expect(followUpDay(0, now)).toBe('2026-12-20'); expect(followUpDay(1, now)).toBe('2026-12-21'); expect(followUpDay(7, now)).toBe('2026-12-27') })
  it('rolls over month and year', () => expect(followUpDay(12, now)).toBe('2027-01-01'))
  it('uses the India day late at night UTC', () => expect(followUpDay(0, new Date('2026-12-20T20:00:00Z'))).toBe('2026-12-21'))
})
