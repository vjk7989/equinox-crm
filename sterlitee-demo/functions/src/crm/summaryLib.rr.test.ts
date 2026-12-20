import { describe, expect, it } from 'vitest'
import { DEFAULT_DASHBOARD, computeKpis } from './summaryLib'
import { sanitizeLists } from './listsLib'

const NOW = new Date('2026-12-18T10:00:00.000Z')
const LISTS = sanitizeLists(undefined)
type Rows = Array<Record<string, unknown>>
const run = (store: Record<string, Rows>, isFinal?: (lead: Record<string, any>) => boolean) => computeKpis(store, LISTS, DEFAULT_DASHBOARD, NOW, undefined, isFinal)
const tile = (result: ReturnType<typeof run>, id: string) => result.kpis.find(kpi => kpi.id === id)!
const enquiry = (result: ReturnType<typeof run>) => result.stageCounts.find(stage => stage.id === 'Enquiry')?.count

describe('RR-E1 unverified deals are not counted', () => {
  const placeholders = Array.from({ length: 14 }, (_, i) => ({ id: `P${i}`, stage: 'Token Paid', value: 7000000, placeholder: true, created: '2026-12-10T00:00:00Z' }))
  const demo = { id: 'D1', stage: 'Enquiry', value: 700000, archived: true }

  it('live shape: 0 bookings, 0 revenue, note says 14 unverified, empty bar', () => {
    const result = run({ leads: [], deals: [...placeholders, demo] })
    expect(tile(result, 'bookings').value).toBe(0)
    expect(tile(result, 'bookings').note).toContain('14 unverified not counted')
    expect(tile(result, 'revenue').value).toBe('₹0.0 Cr')
    expect(tile(result, 'revenue').note).toContain('14 unverified')
    expect(result.bookings).toEqual([])
  })

  it('needsVerification and archived are left out too; a deal that loses the flag counts', () => {
    const flagged = [{ id: 'A', stage: 'Agreement', value: 1e7, needsVerification: true }, { id: 'B', stage: 'Agreement', value: 1e7, archived: true }]
    expect(tile(run({ deals: flagged }), 'bookings').note).toContain('2 unverified')
    const cleared = flagged.map(deal => ({ ...deal, needsVerification: false, archived: false }))
    const result = run({ deals: cleared })
    expect(tile(result, 'bookings').value).toBe(2)
    expect(tile(result, 'bookings').note).not.toContain('unverified')
    expect(tile(result, 'revenue').value).toBe('₹2.0 Cr')
  })
})

describe('RR-E2 Enquiry row counts open leads once', () => {
  const finals = new Set(['Lost'])
  const isFinal = (lead: Record<string, any>) => finals.has(lead.status)
  const leads = [{ id: 'L1', status: 'New' }, { id: 'L2', status: 'New' }, { id: 'L3', status: 'Lost' }, { id: 'L4', status: 'New' }, { id: 'L5', status: 'New', archived: true }, { id: 'L6', status: 'New' }]
  const visits = [{ id: 'V1', leadId: 'L2', status: 'Completed' }]
  const deals = [{ id: 'D1', leadId: 'L4', stage: 'Negotiation' }, { id: 'D2', leadId: 'L6', stage: 'Enquiry' }]

  it('open lead with no visit and no deal counts; visited, final, archived, other-stage ones do not; Enquiry deal once', () => {
    expect(enquiry(run({ leads, visits, deals }, isFinal))).toBe(2)
  })

  it('without isFinalLead the row is the deals at Enquiry as before', () => {
    expect(enquiry(run({ leads, visits, deals }))).toBe(1)
  })

  it('other rows are unchanged', () => {
    const result = run({ leads, visits, deals }, isFinal)
    expect(result.stageCounts.find(stage => stage.id === 'Site Visit')?.count).toBe(1)
    expect(result.stageCounts.find(stage => stage.id === 'Negotiation')?.count).toBe(1)
  })
})
