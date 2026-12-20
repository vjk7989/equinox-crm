import { describe, expect, it } from 'vitest'
import { buildPlan, latestAnswers } from '../m19-finance-seed.mjs'

const response = (answers, updated = '2026-12-01') => ({ id: updated, data: { answers, updated } })
const tds = [{ id: '194C', label: 'C', active: true }, { id: '194H', label: 'H', active: true }, { id: '194I', label: 'I', active: true }]
const lists = () => ({ departments: [{ id: 'Sales', label: 'Sales', active: true }], tdsDefaults: tds })
const stored = write => write.update.fields.doc.mapValue.fields
const answers = { 'finance.over-budget': 'Needs approval', 'finance.budget-period': 'Quarterly', 'finance.cash-horizon': '6 months', 'finance.cost-alloc': "Not sure — let's discuss", 'partners.comm-recover': 'We do nothing' }

describe('m19 latestAnswers', () => {
  it('newest response wins per question', () => {
    expect(latestAnswers([response({ a: '1', b: '2' }, '2026-12-02'), response({ a: 'old' }, '2026-12-01')])).toEqual({ a: '1', b: '2' })
  })
})

describe('m19 buildPlan', () => {
  it('maps answers, skips "Not sure", and writes the settings document', () => {
    const { report, writes } = buildPlan({ responses: [response(answers)], crmSettings: null, lists: lists() })
    expect([...report.set].sort()).toEqual(['commission.clawback.enabled', 'finance.budget.overBudget', 'finance.budget.period', 'finance.cash.horizonMonths'])
    expect(writes).toHaveLength(1)
    expect(writes[0].update.name).toContain('shared_documents/crm_settings')
    expect(stored(writes[0]).finance.mapValue.fields.budget.mapValue.fields.overBudget.stringValue).toBe('approval')
    expect(stored(writes[0]).commission.mapValue.fields.clawback.mapValue.fields.enabled.booleanValue).toBe(false)
  })
  it('never overwrites an admin value, and a second run changes nothing', () => {
    const first = buildPlan({ responses: [response(answers)], crmSettings: { doc: { finance: { budget: { overBudget: 'block' } } } }, lists: lists() })
    expect(first.report.keptAdminValue).toEqual(['finance.over-budget -> finance.budget.overBudget'])
    expect(first.report.set).not.toContain('finance.budget.overBudget')
    const settled = { doc: { finance: { budget: { overBudget: 'block', period: 'quarter' }, cash: { horizonMonths: 6 } }, commission: { clawback: { enabled: false } } } }
    expect(buildPlan({ responses: [response(answers)], crmSettings: settled, lists: lists() }).writes).toHaveLength(0)
  })
  it('activates only the chosen TDS sections', () => {
    const { writes } = buildPlan({ responses: [response({ 'finance.tds-sections': ['Commission (194H)', 'Salary (192)', "Not sure — let's discuss"] })], crmSettings: null, lists: lists() })
    const rows = stored(writes[0]).finance.mapValue.fields.tax.mapValue.fields.tdsSections.arrayValue.values.map(v => [v.mapValue.fields.id.stringValue, v.mapValue.fields.active.booleanValue])
    expect(rows).toEqual([['194C', false], ['194H', true], ['194I', false]])
  })
  it('adds a new department once, keeps existing ones as they are', () => {
    const responses = [response({ 'finance.departments': ['Sales', 'sales', 'Other: Land team', 'Other: land team'] })]
    const { report, writes } = buildPlan({ responses, crmSettings: { doc: { lists: { sources: [] } } }, lists: lists() })
    expect(report.departmentsAdded).toBe(1)
    const fields = stored(writes[0]).lists.mapValue.fields
    expect(fields.departments.arrayValue.values.map(v => v.mapValue.fields.label.stringValue)).toEqual(['Sales', 'Land team'])
    expect(fields.sources).toBeDefined()
  })
  it('no responses writes nothing', () => {
    expect(buildPlan({ responses: [], crmSettings: null, lists: lists() }).writes).toHaveLength(0)
  })
})
