import { describe, expect, it } from 'vitest'
import { rupees as alertRupees } from '../crm/metaAlertsClient'
import { rupees as campaignRupees } from '../crm/metaCampaignsClient'
import { fmtDate, fmtDT, fmtStamp, fmtTime, inr, istDate } from './util'

describe('formatters pin India time', () => {
  it('fmtDate rolls to the IST day whatever the process zone', () => expect(fmtDate('2026-12-05T20:00:00Z')).toBe('06 Dec 2026'))
  it('fmtTime, fmtDT, fmtStamp and istDate agree', () => {
    expect(fmtTime('2026-12-05T20:00:00Z')).toMatch(/^01:30 am$/i)
    expect(fmtDT('2026-12-05T20:00:00Z')).toMatch(/^06 Dec 2026, 01:30 am$/i)
    expect(fmtStamp('2026-12-05T20:00:00Z')).toBe('06 Dec 2026 01:30:00')
    expect(istDate('2026-12-05T20:00:00Z')).toBe('2026-12-06')
    expect(istDate('nope')).toBe('')
  })
  it('inr and both rupees helpers share one format', () => {
    expect(inr(42932480)).toBe('₹4,29,32,480')
    expect(campaignRupees(42932480)).toBe('₹4,29,32,480')
    expect(alertRupees(-1500)).toBe('-₹1,500')
    expect(campaignRupees(null)).toBe('–')
  })
})
