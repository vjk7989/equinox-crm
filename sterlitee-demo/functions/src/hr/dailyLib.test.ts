import { describe, expect, it } from 'vitest'
import { upcomingCelebrations } from './dailyLib'
import type { Employee } from './types'

type Person = Pick<Employee, 'id' | 'name' | 'status' | 'joinDate'> & { email?: string }
const person = (id: string, joinDate = '2026-11-01', status: Employee['status'] = 'confirmed'): Person => ({ id, name: id, status, joinDate, email: `${id}@sterlitee.com` })
const TODAY = '2026-12-17' // window 12-17 .. 12-30 (14 dates)

describe('upcomingCelebrations: birthdays', () => {
  it('a birthday today is listed with day and month only, never the year', () => {
    const result = upcomingCelebrations([person('Asha')], { Asha: '1990-12-17' }, TODAY)
    expect(result).toEqual([{ name: 'Asha', kind: 'birthday', mmdd: '12-17' }])
    expect(JSON.stringify(result)).not.toContain('1990')
  })

  it('the 14th date (12-30) is in; the 15th (12-31) and yesterday are out', () => {
    const dobs = { A: '1990-12-30', B: '1990-12-31', C: '1990-12-16' }
    expect(upcomingCelebrations([person('A'), person('B'), person('C')], dobs, TODAY).map(item => item.name)).toEqual(['A'])
  })

  it('a longer window can be asked for', () => {
    expect(upcomingCelebrations([person('B')], { B: '1990-12-31' }, TODAY, 15)).toHaveLength(1)
  })

  it('wraps the year end: from 2026-12-25 a 3 Jan birthday is listed after December ones', () => {
    const result = upcomingCelebrations([person('Jan'), person('Dec')], { Jan: '1985-01-03', Dec: '1985-12-28' }, '2026-12-25')
    expect(result.map(item => [item.name, item.mmdd])).toEqual([['Dec', '12-28'], ['Jan', '01-03']])
  })

  it('29 Feb is celebrated on 28 Feb in a non-leap year', () => {
    expect(upcomingCelebrations([person('Leap')], { Leap: '1992-02-29' }, '2027-02-20')).toEqual([{ name: 'Leap', kind: 'birthday', mmdd: '02-28' }])
  })

  it('29 Feb stays on 29 Feb in a leap year', () => {
    expect(upcomingCelebrations([person('Leap')], { Leap: '1992-02-29' }, '2028-02-20')).toEqual([{ name: 'Leap', kind: 'birthday', mmdd: '02-29' }])
  })

  it('a non-leap window starting 1 March misses a 29 Feb birthday', () => {
    expect(upcomingCelebrations([person('Leap')], { Leap: '1992-02-29' }, '2027-03-01')).toEqual([])
  })

  it('a malformed or missing dob is ignored', () => {
    const dobs = { A: '17/12/1990', B: 19901217, C: '' }
    expect(upcomingCelebrations([person('A'), person('B'), person('C'), person('D')], dobs, TODAY)).toEqual([])
  })
})

describe('upcomingCelebrations: work anniversaries', () => {
  it('one full year on 12-20 -> years 1', () => {
    expect(upcomingCelebrations([person('A', '2025-12-20')], {}, TODAY)).toEqual([{ name: 'A', kind: 'anniversary', mmdd: '12-20', years: 1 }])
  })

  it('joining this year (0 years) is not an anniversary', () => {
    expect(upcomingCelebrations([person('A', '2026-12-20')], {}, TODAY)).toEqual([])
  })

  it('ten years', () => {
    expect(upcomingCelebrations([person('A', '2016-12-18')], {}, TODAY)[0]).toMatchObject({ years: 10 })
  })

  it('across the year end the years count the new year: joined 2020-01-03, seen from 2026-12-25 -> 7', () => {
    expect(upcomingCelebrations([person('A', '2020-01-03')], {}, '2026-12-25')).toEqual([{ name: 'A', kind: 'anniversary', mmdd: '01-03', years: 7 }])
  })

  it('joined 29 Feb 2024 -> 28 Feb 2027, 3 years', () => {
    expect(upcomingCelebrations([person('A', '2024-02-29')], {}, '2027-02-20')).toEqual([{ name: 'A', kind: 'anniversary', mmdd: '02-28', years: 3 }])
  })
})

describe('upcomingCelebrations: who is included', () => {
  it('exited employees are left out of both lists; people on notice are kept', () => {
    const people = [person('Gone', '2020-12-20', 'exited'), person('Leaving', '2020-12-21', 'notice')]
    const result = upcomingCelebrations(people, { Gone: '1990-12-18', Leaving: '1990-12-19' }, TODAY)
    expect(result.map(item => item.name)).toEqual(['Leaving', 'Leaving'])
  })

  it('no contact details: only name, kind, mmdd and years', () => {
    const result = upcomingCelebrations([person('A', '2020-12-20')], { A: '1990-12-18' }, TODAY)
    for (const item of result) expect(Object.keys(item).every(key => ['name', 'kind', 'mmdd', 'years'].includes(key))).toBe(true)
    expect(JSON.stringify(result)).not.toContain('@')
  })

  it('soonest first, then by name', () => {
    const people = [person('Zed'), person('Amy'), person('Bob', '2019-12-18')]
    const result = upcomingCelebrations(people, { Zed: '1990-12-18', Amy: '1990-12-18' }, TODAY)
    expect(result.map(item => `${item.mmdd} ${item.name} ${item.kind}`)).toEqual(['12-18 Amy birthday', '12-18 Bob anniversary', '12-18 Zed birthday'])
  })

  it('a zero-day window or nobody -> []', () => {
    expect(upcomingCelebrations([person('A', '2020-12-17')], { A: '1990-12-17' }, TODAY, 0)).toEqual([])
    expect(upcomingCelebrations([], {}, TODAY)).toEqual([])
  })
})
