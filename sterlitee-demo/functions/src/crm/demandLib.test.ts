import { describe, expect, it } from 'vitest'
import { dueReminders, planDemand, reminderDates, reminderKey } from './demandLib'

describe('planDemand', () => {
  const rows = [
    { id: 'a', balancePaise: 100 },
    { id: 'b', balancePaise: 100, needsCertification: true },
    { id: 'c', balancePaise: 100, needsCertification: true },
    { id: 'd', balancePaise: 100 },
    { id: 'e', balancePaise: 0 },
  ]
  it('skips uncertified, demanded and settled rows', () => {
    const p = planDemand(rows, ['c'], ['d'])
    expect(p.eligible.map((r) => r.id)).toEqual(['a', 'c'])
    expect(p.skipped).toEqual([
      { id: 'b', reason: 'needs-certificate' }, { id: 'd', reason: 'demanded' }, { id: 'e', reason: 'settled' },
    ])
  })
})
describe('reminders', () => {
  const off = { before: [3, 7], after: [2] }
  it('computes dates around due date across month end', () => {
    expect(reminderDates('2027-03-02', off)).toEqual([
      { offset: 'b7', date: '2027-02-23' }, { offset: 'b3', date: '2027-02-27' }, { offset: 'a2', date: '2027-03-04' },
    ])
  })
  it('dedupes by key', () => {
    expect(reminderKey('D1', 'b3')).toBe('D1:b3')
    const r = dueReminders('D1', '2026-12-20', off, '2026-12-20', ['D1:b7'])
    expect(r.map((x) => x.key)).toEqual(['D1:b3'])
    expect(dueReminders('D1', '2026-12-20', off, '2026-12-20', ['D1:b7', 'D1:b3'])).toEqual([])
  })
  it('ignores duplicate or invalid offsets', () => {
    expect(reminderDates('2026-12-20', { before: [3, 3, -1], after: [] })).toHaveLength(1)
  })
})
