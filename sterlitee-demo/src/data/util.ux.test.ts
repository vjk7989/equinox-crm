import { describe, expect, it } from 'vitest'

// fmtDT formats in the host zone; pin it to IST so the boundaries below are deterministic.
process.env.TZ = 'Asia/Kolkata'
const { fmtDT, fmtDate } = await import('./util')

const time = (text: string) => text.split(', ')[1]?.replace(/\s/g, ' ')

describe('C: fmtDT date-only vs real time', () => {
  it.each(['2026-12-18', '2026-12-18T00:00:00Z', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00Z', '2026-12-18T00:00:00+00:00', '2026-12-18T00:00'])('%s prints the date only', iso => {
    expect(fmtDT(iso)).toBe(fmtDate(iso))
    expect(fmtDT(iso)).not.toContain(',')
    expect(fmtDT(iso)).toMatch(/18 Dec 2026/)
  })

  it('T18:30:00Z is IST midnight of the next day and keeps its time', () => {
    const out = fmtDT('2026-12-17T18:30:00Z')
    expect(out).toMatch(/^18 Dec 2026, /)
    expect(time(out)).toMatch(/^12:00 am$/i)
  })

  it('one millisecond past UTC midnight is a real time (05:30 am IST)', () => {
    expect(time(fmtDT('2026-12-18T00:00:00.001Z'))).toMatch(/^05:30 am$/i)
    expect(time(fmtDT('2026-12-18T00:00:01Z'))).toMatch(/^05:30 am$/i)
  })

  it('IST-offset midnight (+05:30) is not UTC midnight, so the time is kept', () => {
    const out = fmtDT('2026-12-18T00:00:00+05:30')
    expect(out).toMatch(/^18 Dec 2026, /)
    expect(time(out)).toMatch(/^12:00 am$/i)
  })

  it('a normal afternoon time keeps IST time', () => {
    expect(time(fmtDT('2026-12-18T09:15:00Z'))).toMatch(/^02:45 pm$/i)
  })

  it('negative-offset midnight (-05:00) is 10:30 am IST, time kept', () => {
    expect(time(fmtDT('2026-12-18T00:00:00-05:00'))).toMatch(/^10:30 am$/i)
  })

  it.each(['2026-12-18T', '2026-12-18 00:00', '20261218'])('near-miss %j does not throw', iso => {
    expect(() => fmtDT(iso)).not.toThrow()
  })

  it.each([[''], ['garbage']])('invalid/empty %j does not throw and is not mistaken for a date-only value', iso => {
    expect(() => fmtDT(iso)).not.toThrow()
    expect(fmtDT(iso)).not.toMatch(/\d{2} [A-Z][a-z]{2} \d{4}$/)
  })
})
