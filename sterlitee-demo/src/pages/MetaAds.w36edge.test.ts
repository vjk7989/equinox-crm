import { describe, expect, it } from 'vitest'
import { freshDefaultLists } from '../../functions/src/crm/listsLib'
import { summarize, type AdStat, type AdSummaryRow } from '../../functions/src/metaAdsLib'
import { toCsv, type CsvColumn } from '../crm/csvExport'
import { bookingDeals, countDoneVisits, defaultRange, fmtInr, syncMessage, toIso, totalsOf, withVisits } from './MetaAds'

const lists = freshDefaultLists()
const RANGE = { from: '2026-12-01', to: '2026-12-31' }

const stat = (over: Partial<AdStat> = {}): AdStat => ({
  date: '2026-12-10', campaignId: 'c1', campaignName: 'Camp 1', adsetId: 's1', adsetName: 'Set 1', adId: 'a1', adName: 'Ad 1',
  spend: 0, impressions: 0, clicks: 0, metaLeads: 0, ...over,
})
const row = (over: Partial<AdSummaryRow>): AdSummaryRow => ({ id: 'x', name: '', spend: 0, metaLeads: 0, crmLeads: 0, cpl: null, siteVisits: 0, bookings: 0, costPerBooking: null, ...over })
const attribution = { campaignId: 'c1', adsetId: 's1', adId: 'a1' }

describe('W3.6 defaultRange around IST midnight', () => {
  it('18:29Z is still the previous India day', () => {
    expect(defaultRange(new Date('2026-12-18T18:29:00Z'))).toEqual({ from: '2026-11-19', to: '2026-12-18' })
  })
  it('18:31Z is already the next India day', () => {
    expect(defaultRange(new Date('2026-12-18T18:31:00Z'))).toEqual({ from: '2026-11-20', to: '2026-12-19' })
  })
  it('spans exactly 30 India days inclusive', () => {
    const { from, to } = defaultRange(new Date('2026-03-01T00:00:00Z'))
    expect((Date.parse(to) - Date.parse(from)) / 86_400_000).toBe(29)
  })
})

describe('W3.6 countDoneVisits', () => {
  it('ignores unknown statuses and visits without a leadId', () => {
    const counts = countDoneVisits([{ leadId: 'a', status: 'Mystery' }, { status: 'Completed' }, { leadId: '', status: 'Completed' }, { leadId: 'a' }], lists)
    expect(counts.size).toBe(0)
  })
  it('matches status case-sensitively against the list ids', () => {
    expect(countDoneVisits([{ leadId: 'a', status: 'completed' }], lists).size).toBe(0)
  })
  it('follows admin-configured done states, not hardcoded names', () => {
    const custom = freshDefaultLists()
    custom.visitStatuses = custom.visitStatuses.map(item => (item.id === 'Completed' ? { ...item, state: 'open' as const } : item))
    custom.visitStatuses.push({ ...custom.visitStatuses[0], id: 'Walked in', label: 'Walked in', state: 'done' })
    const counts = countDoneVisits([{ leadId: 'a', status: 'Completed' }, { leadId: 'a', status: 'Walked in' }], custom)
    expect(counts.get('a')).toBe(1)
  })
  it('returns an empty map for no visits', () => {
    expect(countDoneVisits([], lists).size).toBe(0)
  })
})

describe('W3.6 bookingDeals', () => {
  it('drops a deal whose stage is missing from the settings', () => {
    expect(bookingDeals([{ stage: 'Deleted stage', leadId: 'a' }, { leadId: 'b' }], lists)).toEqual([])
  })
  it('follows an admin countsAsBooking flag on a custom stage', () => {
    const custom = freshDefaultLists()
    custom.dealStages.push({ ...custom.dealStages[0], id: 'EOI', label: 'EOI', countsAsBooking: true })
    expect(bookingDeals([{ stage: 'EOI', leadId: 'a' }], custom)).toEqual([{ leadId: 'a' }])
  })
  it('a booking deal with no leadId does not count a booking', () => {
    const deals = bookingDeals([{ stage: 'Token Paid' }], lists)
    const rows = summarize([], withVisits([{ id: 'L1', created: '2026-12-05T00:00:00Z', attribution }], new Map()), deals, RANGE, 'campaign')
    expect(rows[0].bookings).toBe(0)
  })
  it('two booking deals for one lead count one booking', () => {
    const deals = bookingDeals([{ stage: 'Token Paid', leadId: 'L1' }, { stage: 'Agreement', leadId: 'L1' }], lists)
    const rows = summarize([stat({ spend: 1000 })], withVisits([{ id: 'L1', created: '2026-12-05T00:00:00Z', attribution }], new Map()), deals, RANGE, 'campaign')
    expect(rows[0]).toMatchObject({ bookings: 1, costPerBooking: 1000 })
  })
})

describe('W3.6 lead with multiple visits', () => {
  it('counts the lead once and all its done visits', () => {
    const visits = countDoneVisits([{ leadId: 'L1', status: 'Completed' }, { leadId: 'L1', status: 'Completed' }, { leadId: 'L1', status: 'Scheduled' }], lists)
    const rows = summarize([stat({ spend: 900 })], withVisits([{ id: 'L1', created: '2026-12-05T00:00:00Z', attribution }], visits), [], RANGE, 'campaign')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ crmLeads: 1, siteVisits: 2, cpl: 900 })
  })
  it('groups by the chosen level', () => {
    const leads = withVisits([{ id: 'L1', created: '2026-12-05T00:00:00Z', attribution }], new Map())
    expect(summarize([], leads, [], RANGE, 'adset')[0].id).toBe('s1')
    expect(summarize([], leads, [], RANGE, 'ad')[0].id).toBe('a1')
  })
  it('accepts a Firestore Timestamp-like created through withVisits', () => {
    const when = new Date('2026-12-05T00:00:00Z')
    const leads = withVisits([{ id: 'L1', created: { toDate: () => when }, attribution }, { id: 'L2', created: { seconds: when.getTime() / 1000, nanoseconds: 0 }, attribution }], new Map())
    expect(summarize([], leads, [], RANGE, 'campaign')[0].crmLeads).toBe(2)
  })
})

describe('W3.6 totalsOf', () => {
  it('total CPL is total spend / total crm leads, not an average of row CPLs', () => {
    const totals = totalsOf([row({ spend: 1000, crmLeads: 1, cpl: 1000 }), row({ spend: 0, crmLeads: 9, cpl: 0 })])
    expect(totals.cpl).toBe(100)
  })
  it('CPL and cost per booking are null when the totals are 0', () => {
    const totals = totalsOf([row({ spend: 5000, metaLeads: 3 })])
    expect(totals.cpl).toBeNull()
    expect(totals.costPerBooking).toBeNull()
    expect(fmtInr(totals.cpl)).toBe('—')
  })
  it('one crm lead is the boundary for a non-null CPL', () => {
    expect(totalsOf([row({ spend: 250, crmLeads: 1, bookings: 1 })])).toMatchObject({ cpl: 250, costPerBooking: 250 })
  })
  it('zero spend with leads gives a CPL of 0, not null', () => {
    expect(totalsOf([row({ crmLeads: 2 })]).cpl).toBe(0)
  })
})

describe('W3.6 fmtInr', () => {
  it('formats zero', () => {
    expect(fmtInr(0)).toBe('₹0')
  })
  it('rounds decimals half up', () => {
    expect(fmtInr(999.5)).toBe('₹1,000')
    expect(fmtInr(0.49)).toBe('₹0')
  })
  it('groups lakhs and crores the Indian way', () => {
    expect(fmtInr(100000)).toBe('₹1,00,000')
    expect(fmtInr(12345678)).toBe('₹1,23,45,678')
    expect(fmtInr(1234567890)).toBe('₹1,23,45,67,890')
  })
  it('keeps the sign of a negative amount', () => {
    const shown = fmtInr(-1234)
    expect(shown).toContain('1,234')
    expect(shown).toContain('-')
  })
  it('does not show a negative zero for a tiny negative', () => {
    expect(fmtInr(-0.4)).toBe('₹0')
  })
})

describe('W3.6 syncMessage', () => {
  it('reports the no-ad-account skip', () => {
    expect(syncMessage({ skipped: 'no-ad-account', fetched: 0, written: 0 })).toBe('No ad account set')
  })
  it('reports zero counts and missing counts as 0', () => {
    expect(syncMessage({ fetched: 0, written: 0 })).toBe('Fetched 0, wrote 0')
    expect(syncMessage({})).toBe('Fetched 0, wrote 0')
  })
})

describe('W3.6 toIso', () => {
  const iso = '2026-12-01T05:00:00.000Z'
  it('reads a Timestamp-like {toDate}', () => {
    expect(toIso({ toDate: () => new Date(iso), seconds: 1 })).toBe(iso)
  })
  it('reads {seconds, nanoseconds} to the right instant (day-accurate at least)', () => {
    const out = toIso({ seconds: Date.parse(iso) / 1000, nanoseconds: 500_000_000 })
    expect(out.slice(0, 19)).toBe(iso.slice(0, 19))
  })
  it('passes an empty string through as empty', () => {
    expect(toIso('')).toBe('')
    expect(toIso(undefined)).toBe('')
  })
  it('does not throw on NaN epoch ms', () => {
    expect(() => toIso(Number.NaN)).not.toThrow()
    expect(toIso(Number.NaN)).toBe('')
  })
  it('does not throw on an invalid Date from toDate', () => {
    expect(() => toIso({ toDate: () => new Date('not a date') })).not.toThrow()
    expect(toIso({ toDate: () => new Date('not a date') })).toBe('')
  })
  it('does not throw on non-finite seconds', () => {
    expect(() => toIso({ seconds: Number.NaN })).not.toThrow()
  })
  it('one bad created does not break the whole summary', () => {
    expect(() => withVisits([{ id: 'ok', created: iso }, { id: 'bad', created: Number.NaN }], new Map())).not.toThrow()
  })
})

describe('W3.6 CSV escaping via toCsv', () => {
  // The page's column list is module-private, so this mirrors its Name column.
  const columns: CsvColumn<AdSummaryRow>[] = [{ header: 'Name', value: item => item.name || item.id }, { header: 'CPL', value: item => (item.cpl === null ? '' : Math.round(item.cpl)) }]
  it('quotes a campaign name with commas and doubles embedded quotes', () => {
    const csv = toCsv(columns, [row({ name: 'Diwali, "Big" Sale', cpl: null })])
    expect(csv).toBe('Name,CPL\r\n"Diwali, ""Big"" Sale",\r\n')
  })
  it('quotes a name with a newline', () => {
    expect(toCsv(columns, [row({ name: 'Line1\nLine2', cpl: 12.6 })]).split('\r\n')[1]).toBe('"Line1\nLine2",13')
  })
  it('falls back to the id when the name is blank', () => {
    expect(toCsv(columns, [row({ id: 'c9', name: '' })]).split('\r\n')[1]).toBe('c9,')
  })
})
