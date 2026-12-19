import { describe, expect, it } from 'vitest'
import { BUDGET_BANDS, budgetBand, buildPlan, planBudgetBands, planVilla } from '../m8-gre-data.mjs'

const NOW = new Date('2026-12-19T10:00:00Z')
const cand = (sheet, phone, over = {}) => ({
  key: `phone:${phone}`, valid: true, sheet, date: '2026-12-18',
  lead: { name: 'Test', phone, source: sheet === 'Direct Walk IN' ? 'Walk-in' : 'Channel Partner', budget: 0, config: '', project: 'Sterlitee Regal Park', status: 'sm-fresh-visit-done', exec: '', created: '2026-12-18T00:00:00.000Z', ...over },
  remarks: [{ sheet, date: '2026-12-18', text: 'note' }],
})
const access = { doc: { users: [{ name: 'Sushma', email: 'sushma@sterlitee.com' }] } }
const base = { crmSettings: null, units: [], leads: [], visits: [], access, villa: { unitNo: '59 & 60', plotArea: 1310, facing: 'East', buaOverride: 0, status: 'Available', plot1: '59', plot2: '60', note: 'Combined' }, candidates: [] }

describe('m8 budget bands', () => {
  it('sets the five bands and keeps the old items as inactive entries; idempotent', () => {
    const { report, writes } = planBudgetBands(null, NOW)
    expect(report).toMatchObject({ bands: 5, retired: 5, unchanged: false })
    const fields = writes[0].update.fields.doc.mapValue.fields.lists.mapValue.fields.budgetRanges.arrayValue.values.map(v => v.mapValue.fields)
    expect(fields.map(f => f.label.stringValue)).toEqual([...BUDGET_BANDS, 'Under ₹50L', '₹50L–1Cr', '₹1–1.5Cr', '₹1.5–2Cr', '₹2Cr+'])
    expect(fields.map(f => f.active.booleanValue)).toEqual([true, true, true, true, true, false, false, false, false, false])
    const stored = { doc: { lists: { budgetRanges: fields.map(f => ({ id: f.id.stringValue, label: f.label.stringValue, active: f.active.booleanValue })) } } }
    expect(planBudgetBands(stored, NOW).writes).toEqual([])
  })
  it('maps rupees to a band', () => {
    expect([0, 3.9e7, 4e7, 4.5e7, 5.5e7, 6e7].map(budgetBand)).toEqual(['', BUDGET_BANDS[0], BUDGET_BANDS[1], BUDGET_BANDS[2], BUDGET_BANDS[3], BUDGET_BANDS[4]])
  })
})

describe('m8 villa 59 & 60', () => {
  it('creates it under the normalised id when missing, skips when present or overlapping', () => {
    expect(planVilla([], base.villa, NOW).writes[0].update.name).toMatch(/crm_units\/59-60$/)
    expect(planVilla([{ id: '59-60', data: {} }], base.villa, NOW)).toMatchObject({ writes: [], report: { action: 'exists' } })
    expect(planVilla([{ id: '59', data: { unitNo: '59' } }], base.villa, NOW).writes).toEqual([])
  })
})

describe('m8 leads', () => {
  const docIds = writes => writes.map(w => w.update.name.split('/documents/')[1])
  it('creates a new walk-in lead with a done legacy visit and round-robin owner', () => {
    const { report, writes } = buildPlan({ ...base, candidates: [cand('Direct Walk IN', '9000000001')] }, NOW)
    expect(report.leads).toMatchObject({ newLeads: 1, existingLeads: 0, visits: 1, ownerRoundRobin: 1 })
    expect(docIds(writes).filter(id => id.startsWith('crm_visits/m8-visit-'))).toHaveLength(1)
    expect(docIds(writes).some(id => id.startsWith('crm_leads/L-RP-'))).toBe(true)
  })
  it('adds only a registration to an existing lead and never touches its other fields', () => {
    const leads = [{ id: 'L-1', data: { phoneKey: '9000000001', exec: 'Sushma', execEmail: 'sushma@sterlitee.com', registrations: [] } }]
    const { report, writes } = buildPlan({ ...base, leads, candidates: [cand('CP LEAD REGISTRATION', '9000000001', { source: 'Channel Partner' })] }, NOW)
    expect(report.leads).toMatchObject({ newLeads: 0, existingLeads: 1, registrationsAdded: 1, visits: 0 })
    const lead = writes.find(w => w.update.name.endsWith('crm_leads/L-1'))
    expect(lead.updateMask.fieldPaths).toEqual(['registrations'])
  })
  it('is idempotent: a registration and a visit already there are not added again', () => {
    const entry = { at: '2026-12-18T00:00:00.000Z', source: 'Walk-in', campaign: 'Regal Park sheet · Direct Walk IN' }
    const leads = [{ id: 'L-1', data: { phoneKey: '9000000001', registrations: [entry] } }]
    const visits = [{ id: 'v', data: { leadId: 'L-1', when: '2026-12-18T00:00:00.000Z' } }]
    const { report } = buildPlan({ ...base, leads, visits, candidates: [cand('Direct Walk IN', '9000000001')] }, NOW)
    expect(report.leads).toMatchObject({ registrationsAdded: 0, registrationsAlreadyThere: 1, visits: 0, visitsAlreadyThere: 1 })
  })
  it('matches the owner by name and reports unmatched names', () => {
    const { report } = buildPlan({ ...base, candidates: [cand('Direct Walk IN', '9000000002', { exec: 'Sushma' }), cand('Direct Walk IN', '9000000003', { exec: 'Nobody' })] }, NOW)
    expect(report.leads).toMatchObject({ ownerMatched: 1, ownerUnmatched: 1, unmatchedOwnerNames: [{ name: 'Nobody', count: 1 }] })
  })
})
