import { describe, expect, it } from 'vitest'
import { DEFAULT_DASHBOARD, computeKpis, type DashboardSettings } from './summaryLib'
import { sanitizeLists } from './listsLib'

// Edge cases for RR-E1 (unverified deals out of bookings/revenue) and RR-E2 (funnel by lead).
const NOW = new Date('2026-12-18T10:00:00.000Z')
const LISTS = sanitizeLists(undefined)
type Rows = Array<Record<string, unknown>>
type Lead = Record<string, any>
const WITH_TARGETS: DashboardSettings = { ...DEFAULT_DASHBOARD, targets: { bookings: 10, revenue: 1e8, visits: 0 } }
const run = (store: Record<string, Rows>, isFinal?: (lead: Lead) => boolean, now = NOW, dashboard = DEFAULT_DASHBOARD) =>
  computeKpis(store, LISTS, dashboard, now, 'Asia/Kolkata', isFinal)
const tile = (result: ReturnType<typeof run>, id: string) => result.kpis.find(kpi => kpi.id === id)!
const row = (result: ReturnType<typeof run>, id: string) => result.stageCounts.find(stage => stage.id === id)?.count ?? 0
const FINALS = new Set(['sm-lost', 'pre-not-interested', 'sm-sold'])
const isFinal = (lead: Lead) => FINALS.has(String(lead.status))

describe('RR-E1 edge: which deals count as bookings and revenue', () => {
  it('a deal that is both placeholder-flagged and archived is left out once, not twice', () => {
    const result = run({ deals: [{ id: 'X', stage: 'Agreement', value: 5e7, needsVerification: true, archived: true, placeholder: true }] })
    expect(tile(result, 'bookings').value).toBe(0)
    expect(tile(result, 'bookings').note).toContain('· 1 unverified not counted')
    expect(tile(result, 'revenue').value).toBe('₹0.0 Cr')
  })

  it('needsVerification given as the string "false" is not a flag, so the deal counts', () => {
    const result = run({ deals: [{ id: 'S', stage: 'Token Paid', value: 2e7, needsVerification: 'false' }] })
    expect(tile(result, 'bookings').value).toBe(1)
    expect(tile(result, 'revenue').value).toBe('₹2.0 Cr')
    expect(tile(result, 'bookings').note).not.toContain('unverified')
  })

  it('placeholder:false and archived:false explicitly set still count', () => {
    const result = run({ deals: [{ id: 'F', stage: 'Registration', value: 1e7, placeholder: false, archived: false, needsVerification: false }] })
    expect(tile(result, 'bookings').value).toBe(1)
  })

  it('a placeholder with a large amount adds nothing to revenue', () => {
    const result = run({ deals: [{ id: 'P', stage: 'Possession', value: 9e9, placeholder: true }] })
    expect(tile(result, 'revenue').value).toBe('₹0.0 Cr')
    expect(result.bookings).toEqual([])
  })

  it('a verified deal with a zero amount counts as a booking but adds ₹0', () => {
    const result = run({ deals: [{ id: 'Z', stage: 'Token Paid', value: 0 }] })
    expect(tile(result, 'bookings').value).toBe(1)
    expect(tile(result, 'revenue').value).toBe('₹0.0 Cr')
  })

  it('a verified deal with a non-numeric amount counts as ₹0, never NaN', () => {
    const result = run({ deals: [{ id: 'N', stage: 'Token Paid', value: '70,00,000' }, { id: 'M', stage: 'Token Paid', value: Number.NaN }] })
    expect(tile(result, 'bookings').value).toBe(2)
    expect(tile(result, 'revenue').value).toBe('₹0.0 Cr')
  })

  it('totals equal only the verified deals when mixed with flagged ones', () => {
    const deals = [
      { id: 'V1', stage: 'Token Paid', value: 1.5e7, created: '2026-12-05T00:00:00Z' },
      { id: 'V2', stage: 'Agreement', value: 2.5e7, created: '2026-10-05T00:00:00Z' },
      { id: 'U1', stage: 'Token Paid', value: 7e7, placeholder: true },
      { id: 'U2', stage: 'Agreement', value: 7e7, needsVerification: true },
      { id: 'U3', stage: 'Registration', value: 7e7, archived: true },
      { id: 'E1', stage: 'Enquiry', value: 7e5 },
    ]
    const result = run({ deals })
    expect(tile(result, 'bookings').value).toBe(2)
    expect(tile(result, 'revenue').value).toBe('₹4.0 Cr')
    expect(result.bookings.map(deal => deal.id).sort()).toEqual(['V1', 'V2'])
    expect(tile(result, 'bookings').note).toContain('· 3 unverified not counted')
  })

  it('flagged deals outside counting stages are not in the unverified note (archived demo deal at Enquiry)', () => {
    const result = run({ deals: [{ id: 'D', stage: 'Enquiry', value: 7e5, archived: true }] })
    expect(tile(result, 'bookings').note).not.toContain('unverified')
    expect(tile(result, 'revenue').note).not.toContain('unverified')
  })

  it('the note reads "1 unverified" for one and "2 unverified" for two; zero shows no note', () => {
    const one = run({ deals: [{ id: 'A', stage: 'Agreement', value: 1, placeholder: true }] })
    const two = run({ deals: [{ id: 'A', stage: 'Agreement', value: 1, placeholder: true }, { id: 'B', stage: 'Agreement', value: 1, placeholder: true }] })
    expect(tile(one, 'bookings').note).toMatch(/· 1 unverified not counted$/)
    expect(tile(one, 'revenue').note).toMatch(/· 1 unverified not counted$/)
    expect(tile(two, 'bookings').note).toMatch(/· 2 unverified not counted$/)
    expect(tile(run({ deals: [] }), 'bookings').note).toBe('token paid and beyond')
  })

  it('the unverified note follows the target text', () => {
    const result = run({ deals: [{ id: 'A', stage: 'Agreement', value: 1e7, created: '2026-12-02T00:00:00Z' }, { id: 'B', stage: 'Agreement', value: 1, placeholder: true, created: '2026-12-02T00:00:00Z' }] }, undefined, NOW, WITH_TARGETS)
    expect(tile(result, 'bookings').note).toBe('token paid and beyond · 10% of 10 target · 1 unverified not counted')
  })

  it('IST month boundary: 23:59:59 IST on 30 Nov is last month, 00:00 IST on 1 Dec is this month', () => {
    const before = run({ deals: [{ id: 'B', stage: 'Token Paid', value: 1e7, created: '2026-11-30T18:29:59.000Z' }] }, undefined, NOW, WITH_TARGETS)
    const after = run({ deals: [{ id: 'A', stage: 'Token Paid', value: 1e7, created: '2026-11-30T18:30:00.000Z' }] }, undefined, NOW, WITH_TARGETS)
    expect(tile(before, 'bookings').note).toContain('0% of 10 target')
    expect(tile(after, 'bookings').note).toContain('10% of 10 target')
  })

  it('a flagged deal created this month does not move the monthly target', () => {
    const result = run({ deals: [{ id: 'P', stage: 'Token Paid', value: 1e7, placeholder: true, created: '2026-12-10T00:00:00Z' }] }, undefined, NOW, WITH_TARGETS)
    expect(tile(result, 'bookings').note).toContain('0% of 10 target')
    expect(tile(result, 'revenue').note).toContain('0% of ₹10.0 Cr target')
  })

  it('at 00:00 IST on 1 Jan the month keys roll to January', () => {
    const result = run({ deals: [] }, undefined, new Date('2026-12-31T18:30:00.000Z'))
    expect(result.monthKeys.at(-1)).toBe('2027-01')
  })
})

describe('RR-E2 edge: Enquiry row counts each open lead once', () => {
  it('a final lead with a completed visit is out of Enquiry but still in Site Visit', () => {
    const result = run({ leads: [{ id: 'L1', status: 'sm-lost' }], visits: [{ id: 'V', leadId: 'L1', status: 'Completed' }] }, isFinal)
    expect(row(result, 'Enquiry')).toBe(0)
    expect(row(result, 'Site Visit')).toBe(1)
  })

  it('an archived lead (archived: true) is not an open lead', () => {
    expect(row(run({ leads: [{ id: 'L1', status: 'pre-fresh', archived: true }] }, isFinal), 'Enquiry')).toBe(0)
  })

  // Callers drop archived leads first, but summaryLib itself checks only `=== true` while isArchivedLead also accepts 1.
  it('an archived lead stored as archived: 1 is not an open lead either', () => {
    expect(row(run({ leads: [{ id: 'L1', status: 'pre-fresh', archived: 1 }] }, isFinal), 'Enquiry')).toBe(0)
  })

  it('a lead with an unknown status is treated as open', () => {
    expect(row(run({ leads: [{ id: 'L1', status: 'something-old' }, { id: 'L2' }] }, isFinal), 'Enquiry')).toBe(2)
  })

  it('a lead with two Enquiry deals is counted once', () => {
    const result = run({ leads: [{ id: 'L1', status: 'pre-fresh' }], deals: [{ id: 'D1', leadId: 'L1', stage: 'Enquiry' }, { id: 'D2', leadId: 'L1', stage: 'Enquiry' }] }, isFinal)
    expect(row(result, 'Enquiry')).toBe(1)
  })

  it('deals at Enquiry with no lead each count once by deal id', () => {
    const result = run({ deals: [{ id: 'D1', stage: 'Enquiry' }, { id: 'D2', stage: 'Enquiry' }] }, isFinal)
    expect(row(result, 'Enquiry')).toBe(2)
  })

  it('a final lead whose deal sits at Enquiry still counts via the deal', () => {
    expect(row(run({ leads: [{ id: 'L1', status: 'sm-lost' }], deals: [{ id: 'D1', leadId: 'L1', stage: 'Enquiry' }] }, isFinal), 'Enquiry')).toBe(1)
  })

  it('a non-done visit (Scheduled) does not move a lead out of Enquiry', () => {
    expect(row(run({ leads: [{ id: 'L1', status: 'pre-fresh' }], visits: [{ id: 'V', leadId: 'L1', status: 'Scheduled' }] }, isFinal), 'Enquiry')).toBe(1)
  })

  it('empty store gives zero rows and does not throw', () => {
    const result = run({}, isFinal)
    expect(result.stageCounts.every(stage => stage.count === 0)).toBe(true)
  })

  // AC: "no lead is counted in two rows". A lead with a completed visit and a deal still at Enquiry lands in both.
  it('a lead with a completed visit and a deal at Enquiry is counted in one row only', () => {
    const result = run({ leads: [{ id: 'L1', status: 'sm-fresh-visit-done' }], visits: [{ id: 'V', leadId: 'L1', status: 'Completed' }], deals: [{ id: 'D1', leadId: 'L1', stage: 'Enquiry' }] }, isFinal)
    expect(row(result, 'Enquiry') + row(result, 'Site Visit')).toBe(1)
  })

  // Pre-existing behaviour kept by "other rows stay as they are": recorded here so a change is deliberate.
  it('a lead with a completed visit and a deal at Negotiation shows in both Site Visit and Negotiation (current behaviour)', () => {
    const result = run({ leads: [{ id: 'L1', status: 'sm-negotiation' }], visits: [{ id: 'V', leadId: 'L1', status: 'Completed' }], deals: [{ id: 'D1', leadId: 'L1', stage: 'Negotiation' }] }, isFinal)
    expect(row(result, 'Enquiry')).toBe(0)
    expect(row(result, 'Site Visit')).toBe(1)
    expect(row(result, 'Negotiation')).toBe(1)
  })

  // Decision: flagged deals are left out of every funnel row, not only bookings and revenue.
  it('archived and placeholder deals appear in no funnel row', () => {
    const result = run({ deals: [{ id: 'D', stage: 'Enquiry', archived: true }, { id: 'P', stage: 'Token Paid', placeholder: true }] }, isFinal)
    expect(row(result, 'Enquiry')).toBe(0)
    expect(row(result, 'Token Paid')).toBe(0)
  })
})
