import { describe, expect, it } from 'vitest'
import { buildPlan, cpKey, suggestPartners } from '../m14-lists-clean.mjs'

const lead = (id, data) => ({ id, data })
const leads = () => [
  lead('1', { city: 'E city', partner: 'Acme Realtors Pvt Ltd' }), lead('2', { city: 'Ecity', partner: 'ACME realtors' }), lead('3', { city: 'Begur', partner: 'acme@acme-realtors.com' }),
  lead('4', { city: '', partner: '' }), lead('5', { city: 'Mystery', partner: 'Other Co' }), lead('6', { partner: 'Acme' }),
]
const lists = () => ({ cities: [{ id: 'x', label: 'Electronic City', active: true }], channelPartners: [] })

describe('m14 cpKey / suggestions', () => {
  it('drops pvt ltd / private limited / realtors suffixes and non-alphanumerics', () => {
    expect(cpKey('Acme Realtors Pvt Ltd')).toBe('acme')
    expect(cpKey('ACME private limited')).toBe('acme')
    expect(cpKey('Acme-Realtors')).toBe('acme')
  })
  it('maps an email to its domain company and groups it with the plain spelling', () => {
    expect(cpKey('sales@acme.co.in')).toBe('acme')
    const rows = suggestPartners(['Acme', 'Acme', 'ACME Realtors', 'sales@acme.com', ' ', ''])
    expect(rows.every(row => row.suggested === 'Acme')).toBe(true)
    expect(rows).toHaveLength(3)
  })
})

describe('m14 buildPlan', () => {
  it('without approved maps writes nothing and offers suggestions', () => {
    const { report, writes, suggestions } = buildPlan({ leads: leads(), crmSettings: null, lists: lists() })
    expect(writes).toHaveLength(0)
    expect(suggestions.cities.length).toBeGreaterThan(0)
    expect(suggestions.partners.length).toBeGreaterThan(0)
    expect(report.city.approved).toBe(false)
  })
  it('maps listed values, leaves unlisted and blank alone, adds items once, case-insensitively', () => {
    const cityMap = { 'E city': 'Electronic City', Ecity: 'Electronic City', Begur: 'Begur' }
    const cpMap = { 'Acme Realtors Pvt Ltd': 'Acme', 'ACME realtors': 'acme' }
    const { report, writes } = buildPlan({ leads: leads(), crmSettings: { doc: { lists: {} } }, lists: lists() }, { cityMap, cpMap })
    expect(report.city).toMatchObject({ changed: 2, unlistedLeads: 1, itemsAdded: 1 })
    expect(report.partner).toMatchObject({ changed: 2, unlistedLeads: 3, itemsAdded: 1 })
    const leadWrites = writes.filter(w => w.update.name.includes('crm_leads'))
    expect(leadWrites).toHaveLength(4)
    const settings = writes.find(w => w.update.name.endsWith('crm_settings'))
    const stored = settings.update.fields.doc.mapValue.fields.lists.mapValue.fields
    expect(stored.cities.arrayValue.values).toHaveLength(2) // existing + Begur; Electronic City not duplicated
    expect(stored.channelPartners.arrayValue.values).toHaveLength(1) // Acme / acme collapse
  })
  it('applies one approved map without the other, and a re-run changes nothing', () => {
    const cityMap = { 'E city': 'Electronic City' }
    const first = buildPlan({ leads: leads(), crmSettings: null, lists: lists() }, { cityMap })
    expect(first.report.partner.approved).toBe(false)
    expect(first.writes.filter(w => w.update.name.includes('crm_leads'))).toHaveLength(1)
    const done = leads().map(l => (l.data.city === 'E city' ? lead(l.id, { ...l.data, city: 'Electronic City' }) : l))
    expect(buildPlan({ leads: done, crmSettings: null, lists: lists() }, { cityMap }).writes).toHaveLength(0)
  })
})
