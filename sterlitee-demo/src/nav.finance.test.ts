import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS, FINANCE_PAGES, ROLES, canOpenFinance, canView, sanitizePermissions, withPermissions, type Role } from './auth/roles'
import { financePagesFor } from './nav'
import { SECTIONS } from './pages/CrmSettings'
import { groupSections } from './pages/crmSettings/navGroups'

const role = (id: string) => ROLES.find(item => item.id === id) as Role
const custom: Role = { id: 'site-engineer', label: 'Site Engineer', person: '', email: '', description: '', home: 'leads', view: ['leads'], create: [] }
const sees = (r: Role, financeRoles: string[]) => financePagesFor(withPermissions(r, sanitizePermissions({ financeRoles })))

describe('Finance pages by financeRoles', () => {
  it('admin always sees all five', () => {
    expect(sees(role('admin'), [])).toEqual(FINANCE_PAGES)
    expect(FINANCE_PAGES).toEqual(['payables', 'commissions', 'partners', 'bank-cash', 'profitability', 'tax-registers'])
  })
  it('accounts sees them by default', () => {
    expect(financePagesFor(withPermissions(role('accounts'), DEFAULT_PERMISSIONS))).toEqual(FINANCE_PAGES)
  })
  it('an executive and a manager do not, until the admin adds them', () => {
    expect(financePagesFor(withPermissions(role('executive'), DEFAULT_PERMISSIONS))).toEqual([])
    expect(financePagesFor(withPermissions(role('manager'), DEFAULT_PERMISSIONS))).toEqual([])
    expect(sees(role('manager'), ['accounts', 'manager'])).toEqual(FINANCE_PAGES)
  })
  it('a custom role sees them when it is in financeRoles, and not otherwise', () => {
    expect(sees(custom, ['accounts', 'site-engineer'])).toEqual(FINANCE_PAGES)
    expect(sees(custom, ['accounts'])).toEqual([])
    expect(canView(withPermissions(custom, sanitizePermissions({ financeRoles: ['site-engineer'] })), 'leads')).toBe(true)
  })
  it('gre-desk never does, even when listed', () => {
    expect(sees(role('gre-desk'), ['accounts', 'gre-desk'])).toEqual([])
    expect(canOpenFinance({ id: 'gre-desk' }, { financeRoles: ['gre-desk'] })).toBe(false)
  })
  it('removing accounts from financeRoles takes the pages away', () => {
    expect(sees(role('accounts'), [])).toEqual([])
  })
  it('does not change what a role could view before', () => {
    expect(withPermissions(role('executive'), DEFAULT_PERMISSIONS).view).toEqual(role('executive').view)
    expect(withPermissions(role('accounts'), DEFAULT_PERMISSIONS).view).toEqual(expect.arrayContaining(role('accounts').view))
  })
})

describe('Finance registration', () => {
  const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  it('adds a Finance group to the side menu and routes every page', () => {
    expect(app).toContain('<div className="nav-h">Finance</div>')
    for (const id of FINANCE_PAGES) expect(app).toContain(`pageBase === '${id}'`)
  })
  it('passes canAct from the per-action finance roles and links settings for admin only', () => {
    expect(app).toContain("mayFinance(role.id, 'commission', crmSettings.finance)")
    expect(app).toContain("mayFinance(role.id, 'bankImport', crmSettings.finance)")
    expect(app).toContain("role.id === 'admin' ? () => go('settings/crm/' + section)")
    expect(app).toContain("openFinanceSettings('commission')")
  })
  it('registers the three settings sections, grouped under bookings and finance', () => {
    for (const id of ['finance', 'finance-lists', 'commission']) expect(SECTIONS.some(section => section.id === id)).toBe(true)
    const group = groupSections(SECTIONS, '').find(item => item.heading === 'Bookings and finance')
    expect(group?.items.map(item => item.id)).toEqual(expect.arrayContaining(['finance', 'finance-lists', 'commission']))
  })
})
