import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS, sanitizePermissions } from '../auth/roles'
import { DEFAULT_FINANCE, FINANCE_ROLE_KEYS } from '../../functions/src/crm/financeSettingsLib'
import { DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'

const DEFAULT_COMMISSION = DEFAULT_CRM_SETTINGS.commission

describe('a bad stored commission falls back without throwing', () => {
  it.each([
    ['a string', 'garbage'],
    ['null', null],
    ['a number', 42],
    ['rules not an array', { rules: 'x' }],
    ['a null rule', { rules: [null] }],
    ['a rule with no kind', { rules: [{ id: 'r1' }] }],
    ['a rate over 100%', { rules: [{ id: 'r1', kind: 'percent', rateBp: 10_001 }] }],
    ['a negative rate', { rules: [{ id: 'r1', kind: 'percent', rateBp: -1 }] }],
    ['a fractional rate', { rules: [{ id: 'r1', kind: 'percent', rateBp: 1.5 }] }],
    ['a slab rule without slabs', { rules: [{ id: 'r1', kind: 'slab' }] }],
    ['a slab with both rate and flat', { rules: [{ id: 'r1', kind: 'slab', slabs: [{ fromCount: 1, rateBp: 1, flatPaise: 1 }] }] }],
    ['a percent clawback without a rate', { clawback: { mode: 'percent' } }],
  ])('%s', (_label, commission) => {
    expect(() => sanitizeCrmSettings({ commission })).not.toThrow()
    const settings = sanitizeCrmSettings({ commission })
    // Non-object values have no rules to reject, so they also end at the default.
    expect(settings.commission).toEqual(DEFAULT_COMMISSION)
  })
  it('one bad rule drops the whole stored commission, not just that rule', () => {
    const settings = sanitizeCrmSettings({ commission: { rules: [{ id: 'ok', kind: 'percent', rateBp: 200 }, { id: 'bad', kind: 'percent', rateBp: -1 }] } })
    expect(settings.commission).toEqual(DEFAULT_COMMISSION)
  })
  it('a bad commission does not disturb the other keys', () => {
    const settings = sanitizeCrmSettings({ commission: { rules: [{ id: 'a' }] }, finance: { budget: { overBudget: 'block' } }, permissions: { financeRoles: ['manager'] } })
    expect(settings.finance.budget.overBudget).toBe('block')
    expect(settings.permissions.financeRoles).toEqual(['admin', 'manager'])
  })
  it('the default commission has no rule: nothing accrues until admin sets a rate', () => {
    // Orchestrator ruling (21 Dec 2026): no invented default rate. Rule editors default to basis 'agreement'.
    expect(DEFAULT_COMMISSION.rules).toEqual([])
  })
})

describe('financeRoles always keeps admin', () => {
  it.each([
    [['accounts'], ['admin', 'accounts']],
    [['accounts', 'admin'], ['admin', 'accounts']],
    [[' admin ', 'admin', 'accounts'], ['admin', 'accounts']],
    [['manager', '', 5, null], ['admin', 'manager']],
    [[], ['admin']],
  ])('stored %j gives %j', (stored, expected) => {
    expect(sanitizePermissions({ financeRoles: stored }).financeRoles).toEqual(expected)
    expect(sanitizeCrmSettings({ permissions: { financeRoles: stored } }).permissions.financeRoles).toEqual(expected)
  })
  it.each([[undefined], [null], ['admin'], [{ 0: 'accounts' }]])('a non-array %j gives the default', stored => {
    expect(sanitizePermissions({ financeRoles: stored }).financeRoles).toEqual(['admin', 'accounts'])
  })
  it('the per-key finance roles keep admin too, even when stored without it', () => {
    const roles = sanitizeCrmSettings({ finance: { roles: Object.fromEntries(FINANCE_ROLE_KEYS.map(key => [key, ['accounts']])) } }).finance.roles
    for (const key of FINANCE_ROLE_KEYS) expect(roles[key]).toEqual(['admin', 'accounts'])
  })
  it('custom role ids are kept in the per-key finance roles, prototype keys and gre-desk are not', () => {
    expect(sanitizeCrmSettings({ finance: { roles: { recordBill: ['accounts', 'site-engineer', '__proto__', 'gre-desk'] } } }).finance.roles.recordBill).toEqual(['admin', 'accounts', 'site-engineer'])
  })
})

describe('old settings documents with no finance keys get the defaults', () => {
  it.each([[undefined], [null], [{}], [{ permissions: { crmReadRoles: ['admin'] } }], [{ lists: { sources: [] }, entities: [] }]])('%j', raw => {
    const settings = sanitizeCrmSettings(raw)
    expect(settings.finance).toEqual(DEFAULT_FINANCE)
    expect(settings.commission).toEqual(DEFAULT_COMMISSION)
    expect(settings.permissions.financeRoles).toEqual(DEFAULT_PERMISSIONS.financeRoles)
    expect(settings.permissions.financeRoles).toEqual(['admin', 'accounts'])
  })
  it('the default budget policy is yearly, flag and notify admin and accounts (Q3, Q4)', () => {
    expect(sanitizeCrmSettings({}).finance.budget).toEqual({ period: 'year', overBudget: 'flag', notify: ['admin', 'accounts'], warnBp: 8000 })
  })
  it('the default GST follows the decision: land exempt, construction taxed on top (Q11)', () => {
    const { trackDefault } = sanitizeCrmSettings({}).finance.tax
    expect(trackDefault.ats.mode).toBe('exempt')
    expect(trackDefault.atb.mode).toBe('exclusive')
    expect(trackDefault.atb.rateBp).toBeGreaterThan(0)
  })
  it('a partly stored finance key keeps the rest at defaults', () => {
    const settings = sanitizeCrmSettings({ finance: { budget: { overBudget: 'approval' } } })
    expect(settings.finance.budget).toEqual({ period: 'year', overBudget: 'approval', notify: ['admin', 'accounts'], warnBp: 8000 })
    expect(settings.finance.roles).toEqual(DEFAULT_FINANCE.roles)
  })
  it('the sanitised finance is not the shared default object', () => {
    const settings = sanitizeCrmSettings({})
    settings.finance.roles.recordBill.push('executive')
    expect(DEFAULT_FINANCE.roles.recordBill).toEqual(['admin', 'accounts'])
    expect(sanitizeCrmSettings({}).finance.roles.recordBill).toEqual(['admin', 'accounts'])
  })
})
