import { describe, expect, it } from 'vitest'
import { freshDefaultLists } from '../../functions/src/crm/listsLib'
import { bookingDeals, countDoneVisits, defaultRange, fmtInr, syncMessage, toIso, totalsOf, withVisits } from './MetaAds'

const lists = freshDefaultLists()

describe('MetaAds data shaping', () => {
  it('counts only done visits per lead', () => {
    const counts = countDoneVisits([{ leadId: 'a', status: 'Completed' }, { leadId: 'a', status: 'Completed' }, { leadId: 'a', status: 'Scheduled' }, { leadId: 'b', status: 'No-show' }, { status: 'Completed' }], lists)
    expect(counts.get('a')).toBe(2)
    expect(counts.has('b')).toBe(false)
  })
  it('keeps only deals at booking stages', () => {
    expect(bookingDeals([{ stage: 'Token Paid', leadId: 'a' }, { stage: 'Enquiry', leadId: 'b' }], lists)).toEqual([{ leadId: 'a' }])
  })
  it('attaches visit counts to leads', () => {
    expect(withVisits([{ id: 'a', created: '2026-01-01' }, { id: 'b', created: '2026-01-01' }], new Map([['a', 2]])).map(lead => lead.siteVisits)).toEqual([2, 0])
  })
  it('totals rows and nulls a zero divisor', () => {
    const row = { id: '', name: '', cpl: null, costPerBooking: null }
    const totals = totalsOf([{ ...row, spend: 1000, metaLeads: 5, crmLeads: 4, siteVisits: 2, bookings: 1 }, { ...row, spend: 500, metaLeads: 1, crmLeads: 1, siteVisits: 0, bookings: 0 }])
    expect(totals).toEqual({ spend: 1500, metaLeads: 6, crmLeads: 5, cpl: 300, siteVisits: 2, bookings: 1, costPerBooking: 1500 })
    expect(totalsOf([]).cpl).toBeNull()
  })
  it('formats values and sync results', () => {
    expect(fmtInr(null)).toBe('—')
    expect(fmtInr(1234.4)).toBe('₹1,234')
    expect(syncMessage({ skipped: 'no ad account' })).toBe('No ad account set')
    expect(syncMessage({ fetched: 10, written: 8 })).toBe('Fetched 10, wrote 8')
  })
  it('defaults to the last 30 India days', () => {
    expect(defaultRange(new Date('2026-12-19T06:00:00Z'))).toEqual({ from: '2026-11-20', to: '2026-12-19' })
  })
  it('normalises created values to ISO strings', () => {
    const iso = '2026-12-01T05:00:00.000Z'
    const when = new Date(iso)
    expect(toIso({ toDate: () => when })).toBe(iso)
    expect(toIso({ seconds: when.getTime() / 1000 })).toBe(iso)
    expect(toIso(when.getTime())).toBe(iso)
    expect(toIso(iso)).toBe(iso)
    expect(toIso(null)).toBe('')
    expect(toIso({})).toBe('')
  })
})
