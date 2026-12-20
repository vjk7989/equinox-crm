import { describe, expect, it } from 'vitest'
import { forecastByMonth, forecastByWeek, overdueByOwner, weekStart, type ForecastRow } from './collectionForecastLib'

const rows: ForecastRow[] = [
  { id: 'a', dueOn: '2026-12-21', balancePaise: 100 }, // Monday
  { id: 'b', dueOn: '2026-12-27', balancePaise: 200, needsCertification: true }, // Sunday, same week
  { id: 'c', dueOn: '2026-12-28', balancePaise: 400, needsCertification: true, certified: true },
  { id: 'd', dueOn: '2026-12-10', balancePaise: 800, ownerEmail: 'x@y.com' },
  { id: 'e', dueOn: '2026-12-01', balancePaise: 1600, ownerEmail: 'x@y.com' },
  { id: 'f', dueOn: '2026-11-01', balancePaise: 50 },
]
describe('forecast', () => {
  it('weekStart is Monday', () => {
    expect(weekStart('2026-12-27')).toBe('2026-12-21')
    expect(weekStart('2026-12-21')).toBe('2026-12-21')
  })
  it('by week, uncertified separate, overdue excluded', () => {
    expect(forecastByWeek(rows, '2026-12-20')).toEqual([
      { key: '2026-12-21', certifiedPaise: 100, uncertifiedPaise: 200, totalPaise: 300 },
      { key: '2026-12-28', certifiedPaise: 400, uncertifiedPaise: 0, totalPaise: 400 },
    ])
  })
  it('by month', () => {
    expect(forecastByMonth(rows, '2026-12-20')).toEqual([
      { key: '2026-12', certifiedPaise: 500, uncertifiedPaise: 200, totalPaise: 700 },
    ])
  })
})
describe('overdueByOwner', () => {
  it('groups and sorts by amount', () => {
    expect(overdueByOwner(rows, '2026-12-20')).toEqual([
      { owner: 'x@y.com', count: 2, paise: 2400 }, { owner: 'unassigned', count: 1, paise: 50 },
    ])
  })
})
