import { describe, expect, it } from 'vitest'
import { buildPlan, latestAnswers } from '../m19-finance-seed.mjs'

const response = (answers, updated = '2026-12-01T10:00:00.000000Z') => ({ id: updated, data: { answers, updated } })
const tds = [{ id: '194C', label: 'C', active: true }, { id: '194H', label: 'H', active: true }]
const lists = (departments = [{ id: 'Sales', label: 'Sales', active: true }]) => ({ departments, tdsDefaults: tds })
const docOf = write => write.update.fields.doc.mapValue.fields
const NOT_SURE = "Not sure — let's discuss"
const all = {
  'finance.over-budget': 'Needs approval', 'finance.budget-period': 'Monthly', 'finance.cash-horizon': '12 months', 'finance.cost-alloc': 'Equal share',
  'finance.cancel-charge': 'Fixed amount', 'partners.comm-recover': 'We deduct it from the next payout', 'finance.tds-sections': ['Commission (194H)'], 'finance.departments': ['Other: Land team'],
}
// Feed a plan's output back in as the stored document, the way the next run would read it.
const asStored = plan => {
  const decode = value => {
    if ('mapValue' in value) return Object.fromEntries(Object.entries(value.mapValue.fields ?? {}).map(([key, inner]) => [key, decode(inner)]))
    if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decode)
    if ('stringValue' in value) return value.stringValue
    if ('booleanValue' in value) return value.booleanValue
    if ('integerValue' in value) return Number(value.integerValue)
    if ('doubleValue' in value) return value.doubleValue
    return null
  }
  return { doc: decode({ mapValue: { fields: docOf(plan.writes[0]) } }) }
}

describe('m19 idempotent', () => {
  it('a second run over the first run\'s result writes nothing', () => {
    const first = buildPlan({ responses: [response(all)], crmSettings: null, lists: lists() })
    expect(first.writes).toHaveLength(1)
    const stored = asStored(first)
    const second = buildPlan({ responses: [response(all)], crmSettings: stored, lists: lists(stored.doc.lists.departments) })
    expect(second.writes).toHaveLength(0)
    expect(second.report.set).toEqual([])
    expect(second.report.departmentsAdded).toBe(0)
  })
  it('the generated department id is stable across runs and a valid custom id', () => {
    const a = buildPlan({ responses: [response({ 'finance.departments': ['Other: Land team'] })], crmSettings: null, lists: lists() })
    const b = buildPlan({ responses: [response({ 'finance.departments': ['Other: land TEAM'] })], crmSettings: null, lists: lists() })
    const idOf = plan => docOf(plan.writes[0]).lists.mapValue.fields.departments.arrayValue.values.at(-1).mapValue.fields.id.stringValue
    expect(idOf(a)).toBe(idOf(b))
    expect(idOf(a)).toMatch(/^c-[a-z0-9]{4,24}$/)
  })
})

describe('m19 never overwrites admin values', () => {
  it('every mapped setting already stored is kept, even falsy ones', () => {
    const crmSettings = { doc: { finance: { budget: { overBudget: 'flag', period: 'year' }, cash: { horizonMonths: 3 }, profit: { costAlloc: 'none' }, refund: { kind: 'percent' }, tax: { tdsSections: [] } }, commission: { clawback: { enabled: false } } } }
    const plan = buildPlan({ responses: [response({ ...all, 'finance.departments': [] })], crmSettings, lists: lists() })
    expect(plan.writes).toHaveLength(0)
    expect(plan.report.keptAdminValue).toHaveLength(7)
  })
  it('an admin value set to null is still the admin\'s', () => {
    const plan = buildPlan({ responses: [response({ 'finance.over-budget': 'Needs approval' })], crmSettings: { doc: { finance: { budget: { overBudget: null } } } }, lists: lists() })
    expect(plan.writes).toHaveLength(0)
  })
  it('unrelated settings in the document survive the write', () => {
    const crmSettings = { doc: { finance: { budget: { notify: ['admin'] } }, scoring: { hot: 80 }, lists: { sources: [{ id: 'Web', label: 'Web', active: true }] } } }
    const plan = buildPlan({ responses: [response(all)], crmSettings, lists: lists() })
    const stored = asStored(plan).doc
    expect(stored.finance.budget).toMatchObject({ notify: ['admin'], overBudget: 'approval', period: 'month' })
    expect(stored.scoring).toEqual({ hot: 80 })
    expect(stored.lists.sources).toEqual([{ id: 'Web', label: 'Web', active: true }])
  })
  it('an admin-archived department with the same name is not re-added', () => {
    const plan = buildPlan({ responses: [response({ 'finance.departments': ['Other: Land team'] })], crmSettings: null, lists: lists([{ id: 'c-aaaa1111', label: 'Land Team', active: false }]) })
    expect(plan.report.departmentsAdded).toBe(0)
    expect(plan.writes).toHaveLength(0)
  })
  it('does not mutate the input settings', () => {
    const crmSettings = { doc: { finance: {} } }
    buildPlan({ responses: [response(all)], crmSettings, lists: lists() })
    expect(crmSettings).toEqual({ doc: { finance: {} } })
  })
})

describe('m19 skips "Not sure"', () => {
  it('a single Not sure answer sets nothing', () => {
    const answers = Object.fromEntries(['finance.over-budget', 'finance.budget-period', 'finance.cash-horizon', 'finance.cost-alloc', 'finance.cancel-charge', 'partners.comm-recover'].map(id => [id, NOT_SURE]))
    expect(buildPlan({ responses: [response(answers)], crmSettings: null, lists: lists() }).writes).toHaveLength(0)
  })
  it('a multi answer of only Not sure sets no TDS sections and adds no department', () => {
    const plan = buildPlan({ responses: [response({ 'finance.tds-sections': [NOT_SURE], 'finance.departments': [NOT_SURE] })], crmSettings: null, lists: lists() })
    expect(plan.writes).toHaveLength(0)
  })
  it('an unknown option and an empty "Other:" are ignored', () => {
    const plan = buildPlan({ responses: [response({ 'finance.over-budget': 'Ask the owner', 'finance.departments': ['Other:', 'Other:   '] })], crmSettings: null, lists: lists() })
    expect(plan.writes).toHaveLength(0)
  })
  it('"Per project" budget period has no mapping and is skipped', () => {
    expect(buildPlan({ responses: [response({ 'finance.budget-period': 'Per project' })], crmSettings: null, lists: lists() }).writes).toHaveLength(0)
  })
})

describe('m19 newest response wins', () => {
  it('order of the input does not matter', () => {
    const responses = [response({ q: 'mid' }, '2026-12-05T09:00:00Z'), response({ q: 'new' }, '2026-12-10T09:00:00Z'), response({ q: 'old' }, '2026-12-01T09:00:00Z')]
    expect(latestAnswers(responses).q).toBe('new')
    expect(latestAnswers([...responses].reverse()).q).toBe('new')
  })
  it('a later hour on the same day wins', () => {
    expect(latestAnswers([response({ q: 'late' }, '2026-12-05T18:00:00Z'), response({ q: 'early' }, '2026-12-05T08:00:00Z')]).q).toBe('late')
  })
  it('a newer response that skipped a question does not erase an older answer', () => {
    expect(latestAnswers([response({ a: '1', b: 'kept' }, '2026-12-01T00:00:00Z'), response({ a: '2' }, '2026-12-02T00:00:00Z')])).toEqual({ a: '2', b: 'kept' })
  })
  it('the newest choice drives the plan', () => {
    const responses = [response({ 'finance.over-budget': 'Blocked until budget is raised' }, '2026-12-09T00:00:00Z'), response({ 'finance.over-budget': 'Just flag it' }, '2026-12-01T00:00:00Z')]
    expect(asStored(buildPlan({ responses, crmSettings: null, lists: lists() })).doc.finance.budget.overBudget).toBe('block')
  })
  it('a response with no answers or no updated stamp does not crash', () => {
    expect(() => latestAnswers([{ id: 'x', data: {} }, { id: 'y', data: { answers: null, updated: undefined } }])).not.toThrow()
  })
})

describe('m19 partners.comm-* answers are report notes, not rules', () => {
  // Orchestrator ruling (21 Dec 2026): a commission rule cannot exist without a rate, so no rule is seeded;
  // the answer is reported so the admin sets the rate in Settings.
  it('commission basis is noted and no commission rule is written', () => {
    const plan = buildPlan({ responses: [response({ 'partners.comm-basis': 'Percentage of sale value' })], crmSettings: null, lists: lists() })
    expect(plan.report.set.some(path => path.startsWith('commission.rules'))).toBe(false)
    expect(plan.writes).toHaveLength(0)
    expect(plan.report.notes).toEqual(['commission basis answered as Percentage of sale value; set the rate in Settings'])
  })
  it('"Not sure" gives no note', () => {
    expect(buildPlan({ responses: [response({ 'partners.comm-basis': NOT_SURE })], crmSettings: null, lists: lists() }).report.notes).toEqual([])
  })
})
