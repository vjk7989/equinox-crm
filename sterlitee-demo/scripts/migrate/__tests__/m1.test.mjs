import { describe, expect, it } from 'vitest'
import { fromFields } from '../lib.mjs'
import { budgetBucket, buildPlan, cityMapCsv, parseCityMap, suggestCities } from '../m1-leads-clean.mjs'

const NOW = new Date('2026-12-18T00:00:00Z')
const IDS = ['Under ₹50L', '₹50L–1Cr', '₹1–1.5Cr', '₹1.5–2Cr', '₹2Cr+']
const doc = (id, data) => ({ id, data })
const leads = () => [
  doc('L1', { name: 'A', config: 'undefined', budget: 0, city: 'e-city', created: '2026-05-01T00:00:00.000Z', phone: '9876543210' }),
  doc('L2', { name: 'B', config: 'null', budget: '0', city: 'Ecity', created: '2099-01-01T00:00:00.000Z', phone: '9876543211' }),
  doc('L3', { name: 'C', config: '3 BHK', budget: 12_000_000, city: 'Electronic City Phase 1', created: '2020-01-01T00:00:00.000Z', phone: 'Sawan' }),
  doc('L4', { name: 'D', config: '', budget: 3_000_000, budgetRange: 'Under ₹50L', city: 'Bangalore', created: '2026-01-01T00:00:00.000Z', phone: '12345' }),
  doc('L5', { name: 'E', config: 'x', city: 'bangalore ', created: '2000-02-02T00:00:00.000Z', phone: '' }),
  doc('L6', { name: 'F', config: 'x', city: 'Bangalore', created: '2026-02-02T00:00:00.000Z' }),
]
const activities = [
  doc('A1', { lead_id: 'L2', at: '2026-06-02T00:00:00.000Z' }),
  doc('A2', { lead_id: 'L2', at: '2026-06-01T00:00:00.000Z' }),
  doc('A3', { lead_id: 'L3', at: '2019-01-01T00:00:00.000Z' }),
  doc('A4', { lead_id: 'L3', at: '2099-01-01T00:00:00.000Z' }),
]
const run = (cityMap = null, over = {}) => buildPlan({ leads: leads(), activities, ...over }, { budgetRangeIds: IDS, cityMap, now: NOW })
const patch = (writes, id) => {
  const write = writes.find(item => item.update.name.endsWith(`crm_leads/${id}`))
  return write && { set: fromFields(write.update.fields), mask: write.updateMask.fieldPaths }
}

describe('helpers', () => {
  it('budget buckets for the default list only', () => {
    expect([1, 4_999_999, 5_000_000, 12_000_000, 17_000_000, 20_000_000, 90_000_000].map(value => budgetBucket(value, IDS))).toEqual(['Under ₹50L', 'Under ₹50L', '₹50L–1Cr', '₹1–1.5Cr', '₹1.5–2Cr', '₹2Cr+', '₹2Cr+'])
    expect(budgetBucket(0, IDS)).toBe('')
    expect(budgetBucket(12_000_000, ['Cheap', 'Dear'])).toBe('')
  })
  it('suggests Electronic City for its spellings and the commonest spelling for case variants', () => {
    const suggestions = Object.fromEntries(suggestCities(['e-city', 'E City', 'ecity', 'Electronic City', 'electronics city', 'Electronic City Phase 2', 'Bangalore', 'Bangalore', 'bangalore ', ' ']).map(item => [item.raw, item]))
    for (const raw of ['e-city', 'E City', 'ecity', 'Electronic City', 'electronics city', 'Electronic City Phase 2']) expect(suggestions[raw].suggested).toBe('Electronic City')
    expect(suggestions.Bangalore).toMatchObject({ count: 2, suggested: 'Bangalore' })
    expect(suggestions.bangalore.suggested).toBe('Bangalore')
    expect(Object.keys(suggestions)).not.toContain('')
  })
  it('city map CSV round-trips', () => {
    expect(parseCityMap(cityMapCsv([{ raw: 'e,city', suggested: 'Electronic City' }]))).toEqual({ 'e,city': 'Electronic City' })
    expect(parseCityMap('raw,canonical\nx,Y\n')).toEqual({ x: 'Y' })
  })
})

describe('plan', () => {
  it('fixes literal undefined/null config, removes zero budgets', () => {
    const { writes, report } = run()
    expect(patch(writes, 'L1')).toEqual({ set: { config: '' }, mask: ['config', 'budget'] })
    expect(report.configFixed).toEqual(['L1', 'L2'])
    expect(report.budgetRemoved).toEqual(['L1', 'L2'])
  })
  it('maps a non-zero budget to its bucket only when the range is empty', () => {
    const { writes, report } = run()
    expect(patch(writes, 'L3').set).toMatchObject({ budgetRange: '₹1–1.5Cr' })
    expect(patch(writes, 'L4')).toBeUndefined()
    expect(report.budgetBucketed).toEqual([{ id: 'L3', budget: 12_000_000, budgetRange: '₹1–1.5Cr' }])
  })
  it('without a city map it only suggests; with one it rewrites matching cities', () => {
    const dry = run()
    expect(dry.report.citySuggestions.length).toBeGreaterThan(0)
    expect(dry.report.citiesChanged).toEqual([])
    const mapped = run({ 'e-city': 'Electronic City', 'bangalore': 'Bengaluru', Bangalore: 'Bengaluru' })
    expect(patch(mapped.writes, 'L1').set.city).toBe('Electronic City')
    expect(patch(mapped.writes, 'L6').set.city).toBe('Bengaluru')
    expect(mapped.report.citySuggestions).toEqual([])
  })
  it('replaces bad created dates with the earliest plausible activity, else reports them', () => {
    const { writes, report } = run()
    expect(patch(writes, 'L2').set.created).toBe('2026-06-01T00:00:00.000Z')
    expect(writes.find(item => item.update.name.endsWith('crm_leads/L2')).update.fields.created).toHaveProperty('timestampValue')
    expect(report.createdFixed).toEqual([{ id: 'L2', from: '2099-01-01T00:00:00.000Z', to: '2026-06-01T00:00:00.000Z' }])
    expect(report.createdUnfixable.map(item => item.id)).toEqual(['L3', 'L5'])
  })
  it('reports bad phones without touching them', () => {
    const { writes, report } = run()
    expect(report.badPhones).toEqual([{ id: 'L3', name: 'C', phone: 'Sawan' }, { id: 'L4', name: 'D', phone: '12345' }])
    expect(writes.every(write => !write.updateMask.fieldPaths.includes('phone'))).toBe(true)
  })
  it('is idempotent: cleaned leads plan nothing', () => {
    const clean = [doc('L1', { name: 'A', config: '', city: 'Electronic City', created: '2026-05-01T00:00:00.000Z', phone: '9876543210' })]
    expect(buildPlan({ leads: clean, activities: [] }, { budgetRangeIds: IDS, cityMap: { 'e-city': 'Electronic City' }, now: NOW }).writes).toEqual([])
  })
})

describe('--use-suggested and --clear-bad-phones', () => {
  const settings = { doc: { lists: { sources: [] }, other: 1 } }
  const cities = [{ id: 'Bangalore', label: 'Bangalore', active: true }]
  const plan = over => buildPlan({ leads: leads(), activities }, { budgetRangeIds: IDS, now: NOW, ...over })
  const settingsWrite = writes => writes.find(item => item.update.name.endsWith('shared_documents/crm_settings'))

  it('applies the suggested canonical cities and adds the new ones to the cities list, keeping the rest of the settings', () => {
    const { writes, report } = plan({ useSuggested: true, citySettings: { doc: settings, cities } })
    expect(patch(writes, 'L1').set.city).toBe('Electronic City')
    expect(patch(writes, 'L5').set.city).toBe('Bangalore')
    const stored = fromFields(settingsWrite(writes).update.fields).doc
    expect(stored.other).toBe(1)
    expect(stored.lists.cities.map(item => item.label)).toEqual(['Bangalore', 'Electronic City'])
    expect(stored.lists.cities[1]).toMatchObject({ active: true, id: expect.stringMatching(/^c-[0-9a-f]{8}$/) })
    expect(report.citiesAddedToList).toEqual(['Electronic City'])
    expect(settingsWrite(writes).updateMask.fieldPaths).toEqual(['doc'])
  })

  it('does not touch cities without the flag, and does not re-add a city already listed', () => {
    expect(patch(plan({ citySettings: { doc: settings, cities } }).writes, 'L1').set.city).toBeUndefined()
    const listed = [...cities, { id: 'c-aaaaaaaa', label: 'electronic city', active: true }]
    expect(settingsWrite(plan({ useSuggested: true, citySettings: { doc: settings, cities: listed } }).writes)).toBeUndefined()
  })

  it('an explicit city-map wins over suggestions', () => {
    expect(patch(plan({ useSuggested: true, cityMap: { 'e-city': 'E-City HQ' } }).writes, 'L1').set.city).toBe('E-City HQ')
  })

  it('clears bad phones and phoneKey and leaves a timeline note with the old value, never a new number', () => {
    const { writes } = plan({ clearBadPhones: true })
    expect(patch(writes, 'L3').set).toMatchObject({ phone: '', phoneKey: '' })
    expect(patch(writes, 'L4').set).toMatchObject({ phone: '', phoneKey: '' })
    const note = writes.find(item => item.update.name.endsWith('lead_activities/m1-phone-L3'))
    expect(fromFields(note.update.fields)).toMatchObject({ lead_id: 'L3', body: 'Phone needs correction (was Sawan)', kind: 'system' })
    expect(patch(plan().writes, 'L3').set.phone).toBeUndefined()
  })

  it('is idempotent once phones are cleared', () => {
    const cleared = leads().map(lead => (lead.id === 'L3' || lead.id === 'L4' ? doc(lead.id, { ...lead.data, phone: '', phoneKey: '' }) : lead))
    expect(buildPlan({ leads: cleared, activities }, { budgetRangeIds: IDS, now: NOW, clearBadPhones: true }).writes.filter(item => item.update.name.includes('lead_activities'))).toEqual([])
  })
})
