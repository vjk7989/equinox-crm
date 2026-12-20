import { describe, expect, it } from 'vitest'
import { whenLabel } from './whenLabel'

const now = new Date('2026-12-20T10:00:00+05:30')
describe('whenLabel', () => {
  it('today and tomorrow with time', () => { expect(whenLabel('2026-12-20T11:30:00+05:30', now)).toBe('Today 11:30'); expect(whenLabel('2026-12-21T16:00:00+05:30', now)).toBe('Tomorrow 16:00') })
  it('later dates carry the weekday', () => expect(whenLabel('2026-12-26T11:30:00+05:30', now)).toBe('Sat 26 Dec, 11:30'))
  it('a date-only value has no time', () => { expect(whenLabel('2026-12-20T00:00:00.000Z', now)).toBe('Today'); expect(whenLabel('2026-12-26T00:00:00.000Z', now)).toBe('Sat 26 Dec') })
  it('blank or invalid is empty', () => { expect(whenLabel('', now)).toBe(''); expect(whenLabel('x', now)).toBe(''); expect(whenLabel(undefined, now)).toBe('') })
})
