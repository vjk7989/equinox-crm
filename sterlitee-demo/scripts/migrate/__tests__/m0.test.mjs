import { describe, expect, it, vi } from 'vitest'
import { fromFields } from '../lib.mjs'
import { buildExecMap, buildPlan, normaliseUnitNo, parseExecCsv, phoneKey } from '../m0-collections.mjs'

vi.mock('firebase/firestore', () => ({}))
vi.mock('../../../src/firebase', () => ({ db: {} }))

const NOW = new Date('2026-12-18T00:00:00Z')
const access = { doc: { users: [{ name: 'Sushma K', email: 'Sushma@X.com' }, { name: 'Twin', email: 'a@x.com' }, { name: 'twin', email: 'b@x.com' }, { name: 'Gone', email: 'gone@x.com' }], removed: ['gone@x.com'] } }
const wrap = added => ({ doc: { added, updated: {}, removed: [] } })
const shared = (over = {}) => ({
  leads: wrap([
    { id: 'L1', name: 'A', phone: '+91 98765-43210', exec: ' sushma  k ', city: 'Hyd', created: '2026-01-01' },
    { id: 'L2', name: 'B', phone: '123', exec: 'Nobody', city: 'Hyd', created: 'junk' },
    { id: 'L3', name: 'C', phone: '', exec: '', city: '', created: '2099-01-01' },
    { id: 'L4', name: 'D', phone: '9876543210', exec: 'Twin', city: 'Pune', created: '2026-02-02' },
  ]),
  deals: wrap([{ id: 'D-U1-L1', unitId: 'u3', customer: 'A', exec: '', value: 1, created: '2026-03-03' }]),
  visits: wrap([{ id: 'V1', lead: 'A', leadId: 'L1', exec: '', when: '2026-04-04T10:00:00Z' }]),
  tasks: wrap([{ id: 'T1', title: 't', leadId: 'L2', exec: 'Sushma K', start: '2026-05-05' }]),
  payments: wrap([{ id: 'P1', booking: 'D-U1-L1', customer: 'A', due: '2026-06-06' }]),
  inventory: wrap([{ id: 'u1', unitNo: 'V 1/2', status: 'Available', project: 'RP', plotArea: 1492, facing: 'East' }, { id: 'u2', unitNo: 'v1/2', status: 'Booked', project: 'RP', plotArea: 0 }, { id: 'u3', unitNo: 'V-9', status: 'Available' }]),
  access,
  lead_settings: { doc: { statuses: [{ id: 's1', label: 'New', group: 'Fresh', isFinal: false }, { id: 's2', label: 'Lost', group: 'Closed', isFinal: true }] } },
  ...over,
})
const writeMap = writes => Object.fromEntries(writes.map(w => [w.update.name.split('/documents/')[1], fromFields(w.update.fields)]))

describe('helpers', () => {
  it('unit normalisation matches the app and the rules', async () => {
    const app = await import('../../../src/data/crmCollections.ts')
    for (const value of ['V-12', 'A 1/2 & B', ' x  y/z&q ', 'ABC']) expect(normaliseUnitNo(value)).toBe(app.normaliseUnitNo(value))
    expect(normaliseUnitNo('A 1/2 & B')).toBe('a1-2-b')
  })
  it('phoneKey is the last 10 digits', () => expect(phoneKey('+91 98765-43210')).toBe('9876543210'))
  it('exec map: case/space-insensitive, ambiguous names null, removed dropped, csv overrides', () => {
    const map = buildExecMap(access, parseExecCsv('name,email\nNobody , N@x.com\n'))
    expect(map.get('sushma k')).toBe('sushma@x.com')
    expect(map.get('twin')).toBeNull()
    expect(map.has('gone')).toBe(false)
    expect(map.get('nobody')).toBe('n@x.com')
  })
})

describe('buildPlan', () => {
  const { report, writes } = buildPlan(shared(), {}, { now: NOW })
  const docs = writeMap(writes)
  it('uses old ids, timestamps, lower-case execEmail, phoneKey', () => {
    expect(docs['crm_leads/L1']).toMatchObject({ execEmail: 'sushma@x.com', phoneKey: '9876543210', created: '2026-01-01T00:00:00.000Z' })
    expect(writes.find(w => w.update.name.endsWith('crm_leads/L1')).update.fields.created).toHaveProperty('timestampValue')
    expect(docs['crm_leads/L1']).not.toHaveProperty('id')
  })
  it('deals are re-pointed at the normalised unit doc id', () => expect(docs['crm_deals/D-U1-L1'].unitId).toBe('v-9'))
  it('children inherit execEmail from lead or deal; own exec wins', () => {
    expect(docs['crm_deals/D-U1-L1'].execEmail).toBe('sushma@x.com')
    expect(docs['crm_visits/V1'].execEmail).toBe('sushma@x.com')
    expect(docs['crm_payments/P1'].execEmail).toBe('sushma@x.com')
    expect(docs['crm_tasks/T1'].execEmail).toBe('sushma@x.com')
  })
  it('reports unmatched, unassigned, phones, dates, cities, statuses', () => {
    expect(report.unmatchedExec).toEqual([{ name: 'Nobody', leads: 1 }, { name: 'Twin', leads: 1 }])
    expect(report.unassignedLeads.map(l => l.id)).toEqual(['L2', 'L3', 'L4'])
    expect(report.invalidPhones.map(p => p.id)).toEqual(['L1', 'L2'])
    expect(report.missingCreated.filter(m => m.collection === 'crm_leads')).toEqual([{ collection: 'crm_leads', id: 'L2' }])
    expect(report.oddCreated).toEqual([{ collection: 'crm_leads', id: 'L3', value: '2099-01-01' }])
    expect(report.cities).toContainEqual({ city: 'Hyd', leads: 2 })
    expect(report.leadStatuses).toEqual([{ id: 's1', label: 'New', group: 'Fresh', isFinal: false }, { id: 's2', label: 'Lost', group: 'Closed', isFinal: true }])
    expect(docs['crm_leads/L2'].created).toBe(NOW.toISOString())
  })
  it('duplicate units: both rows reported, booked one written under the normalised id', () => {
    expect(report.duplicateUnits).toHaveLength(1)
    expect(report.duplicateUnits[0].rows.map(r => r.status)).toEqual(['Available', 'Booked'])
    expect(docs['crm_units/v1-2']).toMatchObject({ status: 'Booked', plotArea: 1492, facing: 'East', unitNo: 'v1/2' })
    expect(report.duplicateUnits[0].mergedFields.sort()).toEqual(['facing', 'plotArea'])
    expect(docs['crm_units/v-9']).toBeDefined()
    expect(report.counts.crm_units).toMatchObject({ source: 3, toWrite: 2 })
  })
  it('skips existing docs unless overwrite; counts them', () => {
    const existing = { crm_leads: new Set(['L1', 'L2', 'L3', 'L4']) }
    const skipped = buildPlan(shared(), existing, { now: NOW })
    expect(skipped.report.counts.crm_leads).toMatchObject({ toWrite: 0, existing: 4 })
    expect(buildPlan(shared(), existing, { now: NOW, overwrite: true }).report.counts.crm_leads.toWrite).toBe(4)
  })
  it('honours overlay removed and handles absent docs', () => {
    const plan = buildPlan(shared({ leads: { doc: { added: [{ id: 'L1', name: 'A' }], updated: {}, removed: ['L1'] } }, deals: null }), {}, { now: NOW })
    expect(plan.report.counts.crm_leads.source).toBe(0)
    expect(plan.report.counts.crm_deals.source).toBe(0)
  })
  it('writes only to crm_* collections', () => {
    expect(writes.every(w => /\/documents\/crm_[a-z]+\//.test(w.update.name))).toBe(true)
  })
})

describe('assignUnassigned', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `N${i}`, name: `N${i}`, phone: '', exec: '', created: '2026-01-01' }))
  const withMany = () => shared({ leads: wrap([...many, { id: 'T', name: 'Typo', exec: 'Nobody', created: '2026-01-01' }, { id: 'K', name: 'Known', exec: 'Sushma K', created: '2026-01-01' }]), deals: wrap([{ id: 'D-X-N1', customer: 'c', value: 1, created: '2026-01-01' }]) })
  it('is off by default', () => {
    const { report, writes } = buildPlan(withMany(), {}, { now: NOW })
    expect(report.assignments).toEqual([])
    expect(writeMap(writes)['crm_leads/N0'].execEmail).toBe('')
  })
  it('round-robins empty-exec leads across the 8 salespeople in order', () => {
    const { report, writes } = buildPlan(withMany(), {}, { now: NOW, assignUnassigned: true })
    const docs = writeMap(writes)
    expect(report.assignments.map(a => a.exec)).toEqual(['Sushma', 'Archana', 'Nishanth', 'Sudeep', 'Arnab', 'Surumi', 'Kalpajit', 'Subhangini', 'Sushma', 'Archana'])
    expect(docs['crm_leads/N0']).toMatchObject({ exec: 'Sushma', execEmail: 'sushma@sterlitee.com' })
    expect(docs['crm_leads/N7']).toMatchObject({ exec: 'Subhangini', execEmail: 'subhangini@sterlitee.com' })
    expect(docs['crm_leads/N8'].execEmail).toBe('sushma@sterlitee.com')
  })
  it('leaves misspelt exec names unmatched and known execs alone; children inherit the assignment', () => {
    const { report, writes } = buildPlan(withMany(), {}, { now: NOW, assignUnassigned: true })
    const docs = writeMap(writes)
    expect(docs['crm_leads/T']).toMatchObject({ exec: 'Nobody', execEmail: '' })
    expect(docs['crm_leads/K'].execEmail).toBe('sushma@x.com')
    expect(docs['crm_deals/D-X-N1'].execEmail).toBe('archana@sterlitee.com')
    expect(report.unmatchedExec).toEqual([{ name: 'Nobody', leads: 1 }])
  })
})
