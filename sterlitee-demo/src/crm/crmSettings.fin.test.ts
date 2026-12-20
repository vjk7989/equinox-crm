import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS, sanitizePermissions } from '../auth/roles'
import { DEFAULT_FINANCE } from '../../functions/src/crm/financeSettingsLib'
import { DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'

describe('finance settings keys', () => {
  it('old documents get finance and commission defaults', () => {
    const settings = sanitizeCrmSettings({})
    expect(settings.finance).toEqual(DEFAULT_FINANCE)
    expect(settings.commission).toEqual(DEFAULT_CRM_SETTINGS.commission)
  })
  it('sanitizes stored finance and commission', () => {
    const settings = sanitizeCrmSettings({ finance: { budget: { period: 'month', overBudget: 'block', notify: [] } }, commission: { rules: [{ id: 'r1', kind: 'percent', basis: 'agreement', rateBp: 150 }] } })
    expect(settings.finance.budget.overBudget).toBe('block')
    expect(settings.commission.rules[0]).toMatchObject({ id: 'r1', rateBp: 150 })
  })
  it('a bad stored commission falls back to the default instead of failing the load', () => {
    expect(sanitizeCrmSettings({ commission: { rules: [{ id: 'a' }, { id: 'a' }] } }).commission).toEqual(DEFAULT_CRM_SETTINGS.commission)
  })
  it('financeRoles default to admin and accounts and always keep admin', () => {
    expect(DEFAULT_PERMISSIONS.financeRoles).toEqual(['admin', 'accounts'])
    expect(sanitizePermissions({}).financeRoles).toEqual(['admin', 'accounts'])
    expect(sanitizePermissions({ financeRoles: ['manager'] }).financeRoles).toEqual(['admin', 'manager'])
    expect(sanitizePermissions({ financeRoles: [] }).financeRoles).toEqual(['admin'])
  })
})
