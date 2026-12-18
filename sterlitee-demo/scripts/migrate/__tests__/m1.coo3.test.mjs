import { describe, expect, it } from 'vitest'
import { fromFields } from '../lib.mjs'
import { budgetBucket, buildPlan, parseCityMap, suggestCities } from '../m1-leads-clean.mjs'

// M1 edge cases: junk config, zero budget, bucket boundaries, city map, created repair window, phones report-only, idempotency.
const NOW = new Date('2026-12-18T00:00:00Z')
const IDS = ['Under ₹50L', '₹50L–1Cr', '₹1–1.5Cr', '₹1.5–2Cr', '₹2Cr+']
const lead = (id, data) => ({ id, data: { name: id, phone: '9876543210', created: '2025-06-01T00:00:00Z', ...data } })
const plan = (leads, options = {}, activities = []) => buildPlan({ leads, activities }, { budgetRangeIds: IDS, now: NOW, ...options })
const byPath = writes => Object.fromEntries(writes.map(w => [w.update.name.split('/documents/')[1], { set: fromFields(w.update.fields), mask: w.updateMask.fieldPaths }]))

// Apply patch writes to the lead docs the way Firestore would (mask: set listed fields, delete masked-but-absent ones).
const applyWrites = (leads, writes) => leads.map(row => {
  const write = byPath(writes)[`crm_leads/${row.id}`]
  if (!write) return row
  const data = { ...row.data }
  for (const field of write.mask) if (field in write.set) data[field] = write.set[field]; else delete data[field]
  return { id: row.id, data }
})

describe('M1 config', () => {
  it.each(['undefined', 'null', 'UNDEFINED', ' Null '])('%j -> ""', config => {
    expect(byPath(plan([lead('L1', { config })]).writes)['crm_leads/L1'].set.config).toBe('')
  })
  it.each(['', '2BHK', 'undefinedx', undefined])('%j untouched', config => {
    expect(plan([lead('L1', { config })]).writes).toEqual([])
  })
})

describe('M1 budget', () => {
  it.each([0, '0', '0.0'])('budget %j removed (masked, absent from body)', budget => {
    const write = byPath(plan([lead('L1', { budget })]).writes)['crm_leads/L1']
    expect(write.mask).toContain('budget')
    expect('budget' in write.set).toBe(false)
  })

  it.each([
    [1, 'Under ₹50L'], [4_999_999, 'Under ₹50L'], [5_000_000, '₹50L–1Cr'],
    [9_999_999, '₹50L–1Cr'], [10_000_000, '₹1–1.5Cr'],
    [14_999_999, '₹1–1.5Cr'], [15_000_000, '₹1.5–2Cr'],
    [19_999_999, '₹1.5–2Cr'], [20_000_000, '₹2Cr+'], [1e12, '₹2Cr+'],
  ])('budget %d -> %s', (amount, bucket) => expect(budgetBucket(amount, IDS)).toBe(bucket))

  it.each([[0], [-1], [NaN], [Infinity * 0]])('non-positive %s -> no bucket', amount => expect(budgetBucket(amount, IDS)).toBe(''))

  it('custom or renamed list: no guessing', () => {
    expect(budgetBucket(6_000_000, [...IDS, 'c-extra'])).toBe('')
    expect(budgetBucket(6_000_000, [IDS[1], IDS[0], ...IDS.slice(2)])).toBe('')
  })

  it('existing budgetRange is not overwritten; budget kept', () => {
    expect(plan([lead('L1', { budget: 6_000_000, budgetRange: '₹2Cr+' })]).writes).toEqual([])
  })

  it('text budget "6000000" buckets', () => {
    expect(byPath(plan([lead('L1', { budget: '6000000' })]).writes)['crm_leads/L1'].set.budgetRange).toBe('₹50L–1Cr')
  })

  it('negative or junk budget is left alone', () => {
    expect(plan([lead('L1', { budget: -5 }), lead('L2', { budget: 'abc' })]).writes).toEqual([])
  })
})

describe('M1 city map', () => {
  it('mapped raw value is replaced; unmapped kept; trimmed lookup', () => {
    const writes = byPath(plan([lead('L1', { city: ' ecity ' }), lead('L2', { city: 'Pune' })], { cityMap: { ecity: 'Electronic City' } }).writes)
    expect(writes['crm_leads/L1'].set.city).toBe('Electronic City')
    expect(writes['crm_leads/L2']).toBeUndefined()
  })

  it('already canonical value is not rewritten', () => {
    expect(plan([lead('L1', { city: 'Hosur' })], { cityMap: { Hosur: 'Hosur' } }).writes).toEqual([])
  })

  it('no map: suggestions only, no city writes', () => {
    const result = plan([lead('L1', { city: 'E City' }), lead('L2', { city: 'e-city' })])
    expect(result.writes).toEqual([])
    expect(result.report.citySuggestions.every(item => item.suggested === 'Electronic City')).toBe(true)
  })

  it('suggestCities ignores blanks and non-strings', () => {
    expect(suggestCities(['', '  ', null, undefined, 5])).toEqual([])
  })

  it('parseCityMap handles quotes and commas', () => {
    expect(parseCityMap('raw,canonical\n"Hosur, TN","Hosur"\n,Empty\nX,\n')).toEqual({ 'Hosur, TN': 'Hosur' })
  })
})

describe('M1 created repair', () => {
  const act = (leadId, at) => ({ id: `${leadId}-${at}`, data: { lead_id: leadId, at } })

  it('future created -> earliest valid activity', () => {
    const result = plan([lead('L1', { created: '2099-01-01T00:00:00Z' })], {}, [act('L1', '2025-03-01T00:00:00Z'), act('L1', '2025-02-01T00:00:00Z')])
    expect(byPath(result.writes)['crm_leads/L1'].set.created).toBe('2025-02-01T00:00:00.000Z')
  })

  it('pre-2024 created -> earliest activity in range; activities before 2024 or in the future are ignored', () => {
    const result = plan([lead('L1', { created: '2019-01-01T00:00:00Z' })], {}, [act('L1', '2023-12-31T23:59:59Z'), act('L1', '2099-01-01T00:00:00Z'), act('L1', '2024-01-01T00:00:00Z')])
    expect(byPath(result.writes)['crm_leads/L1'].set.created).toBe('2024-01-01T00:00:00.000Z')
  })

  it('boundaries: exactly 2024-01-01 and exactly now are left alone', () => {
    expect(plan([lead('L1', { created: '2024-01-01T00:00:00Z' }), lead('L2', { created: NOW.toISOString() })], {}, [act('L1', '2025-01-01T00:00:00Z'), act('L2', '2025-01-01T00:00:00Z')]).writes).toEqual([])
  })

  it('normal created is never touched even if an earlier activity exists', () => {
    expect(plan([lead('L1', { created: '2025-06-01T00:00:00Z' })], {}, [act('L1', '2024-02-01T00:00:00Z')]).writes).toEqual([])
  })

  it('no usable activity -> reported unfixable, no write', () => {
    const result = plan([lead('L1', { created: '2099-01-01T00:00:00Z' })], {}, [act('L2', '2025-01-01T00:00:00Z')])
    expect(result.writes).toEqual([])
    expect(result.report.createdUnfixable).toEqual([{ id: 'L1', created: '2099-01-01T00:00:00Z' }])
  })

  it('created written back is a Firestore timestamp', () => {
    const result = plan([lead('L1', { created: '2099-01-01T00:00:00Z' })], {}, [act('L1', '2025-02-01T00:00:00Z')])
    expect(result.writes[0].update.fields.created).toEqual({ timestampValue: '2025-02-01T00:00:00.000Z' })
  })
})

describe('M1 phones are report-only', () => {
  it.each(['123', '+91 98765 43210', '98765-43210', '09876543210'])('%j reported, never written', phone => {
    const result = plan([lead('L1', { phone })])
    expect(result.report.badPhones).toHaveLength(1)
    expect(result.writes).toEqual([])
  })
  it('empty phone not reported', () => expect(plan([lead('L1', { phone: '' })]).report.badPhones).toEqual([]))
})

describe('M1 idempotent', () => {
  it('a second run over the patched data writes nothing', () => {
    const leads = [
      lead('L1', { config: 'undefined', budget: 0, city: 'ecity', created: '2099-01-01T00:00:00Z' }),
      lead('L2', { config: 'null', budget: 12_000_000, city: 'Pune', created: '2020-01-01T00:00:00Z' }),
      lead('L3', { config: '2BHK', budget: '0', city: 'Hosur' }),
    ]
    const activities = [{ id: 'a', data: { lead_id: 'L1', at: '2025-02-01T00:00:00Z' } }, { id: 'b', data: { lead_id: 'L2', at: '2024-05-01T00:00:00Z' } }]
    const options = { cityMap: { ecity: 'Electronic City' } }
    const first = plan(leads, options, activities)
    expect(first.writes).toHaveLength(3)
    const second = plan(applyWrites(leads, first.writes), options, activities)
    expect(second.writes).toEqual([])
  })
})
