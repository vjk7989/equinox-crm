import { describe, expect, it } from 'vitest'
import { HR_PAGES, MODULES, PAGE_LABELS, ROLES, canBookUnit, canChangeUnitStatus, canCreate, canEditPricing, canView, isPageId, scopeRows, seesAllRecords, type PageId, type Role } from './roles'

const role = (id: string, person = '') => ({ ...(ROLES.find(item => item.id === id) as Role), person })
const custom = (id: string): Role => ({ id, label: 'Custom', person: '', email: '', description: '', home: 'dashboard', view: ['dashboard', 'inventory', 'rates'], create: ['inventory', 'rates'] })

const LEADS = [
  { id: 'l1', source: 'Channel Partner', partner: 'Acme Realty', exec: 'Ravi' },
  { id: 'l2', source: 'Channel Partner', partner: 'Other Homes', exec: 'Meera' },
  { id: 'l3', source: 'Meta', partner: 'Acme Realty', exec: 'Ravi' },
  { id: 'l4', source: 'Channel Partner', partner: '', exec: '' },
  { id: 'l5', source: 'Channel Partner', exec: 'Ravi' },
  { id: 'l6', source: 'Walk-in', exec: '' },
]
const ids = (rows: Array<Record<string, unknown>>) => rows.map(row => row.id)

describe('built-in roles carry no demo identity (B2)', () => {
  it('every built-in role has empty person and email', () => {
    for (const item of ROLES) expect([item.id, item.person, item.email]).toEqual([item.id, '', ''])
  })

  it('only executive is ownOnly', () => {
    expect(ROLES.filter(item => item.ownOnly).map(item => item.id)).toEqual(['executive'])
  })
})

describe('channel-partner section removed (INV-CP)', () => {
  it('the built-in roles are admin, manager, executive, accounts and hr (no partner)', () => {
    expect(ROLES.map(item => item.id)).toEqual(['admin', 'manager', 'executive', 'accounts', 'hr'])
  })

  it.each(['partners', 'cp-empanelment', 'lead-registrations', 'partner-portal'])('%s is no longer a page', page => {
    expect(isPageId(page)).toBe(false)
    expect(page in PAGE_LABELS).toBe(false)
  })
})

describe('executive ownOnly scoping (B2)', () => {
  it.each(['leads', 'deals', 'visits', 'tasks'] as const)('sees only own %s by exec name', page => {
    expect(ids(scopeRows(role('executive', 'Ravi'), page, LEADS))).toEqual(['l1', 'l3', 'l5'])
    expect(seesAllRecords(role('executive', 'Ravi'), page)).toBe(false)
  })

  it('sees all inventory', () => {
    expect(scopeRows(role('executive', 'Ravi'), 'inventory', LEADS)).toHaveLength(LEADS.length)
  })

  // Unassigned rows have exec '' so an unbound executive must not inherit them.
  it('with empty or blank person sees no leads', () => {
    expect(scopeRows(role('executive'), 'leads', LEADS)).toEqual([])
    expect(scopeRows(role('executive', '   '), 'leads', LEADS)).toEqual([])
  })
})

describe('admin and other roles (B2)', () => {
  it.each(['leads', 'deals', 'visits', 'tasks', 'inventory', 'payments'] as const)('admin sees every %s row', page => {
    expect(scopeRows(role('admin'), page, LEADS)).toHaveLength(LEADS.length)
    expect(seesAllRecords(role('admin'), page)).toBe(true)
  })

  it('manager sees every lead', () => {
    expect(scopeRows(role('manager', 'Someone'), 'leads', LEADS)).toHaveLength(LEADS.length)
  })

  it('returns an empty list for empty input', () => {
    expect(scopeRows(role('admin'), 'leads', [])).toEqual([])
  })
})

describe('inventory permissions (INV-5)', () => {
  it('only admin can edit pricing', () => {
    expect(ROLES.filter(canEditPricing).map(item => item.id)).toEqual(['admin'])
  })

  it('admin, manager and executive can change unit status; accounts cannot', () => {
    expect(ROLES.filter(canChangeUnitStatus).map(item => item.id)).toEqual(['admin', 'manager', 'executive'])
  })

  it('only admin and manager can book a unit', () => {
    expect(ROLES.filter(canBookUnit).map(item => item.id)).toEqual(['admin', 'manager'])
  })

  // The checks are by role id, so a custom role cannot gain them by listing pages.
  it('a custom role that views rates and inventory gets none of the inventory powers', () => {
    const role = custom('site-lead')
    expect([canEditPricing(role), canChangeUnitStatus(role), canBookUnit(role)]).toEqual([false, false, false])
  })

  it("the 'rates' page is admin-only to view and edit", () => {
    expect(isPageId('rates')).toBe(true)
    expect(ROLES.filter(item => canView(item, 'rates')).map(item => item.id)).toEqual(['admin'])
    expect(ROLES.filter(item => canCreate(item, 'rates')).map(item => item.id)).toEqual(['admin'])
  })

  it('every sales/finance built-in role can view inventory; hr cannot', () => {
    expect(ROLES.filter(item => canView(item, 'inventory')).map(item => item.id)).toEqual(['admin', 'manager', 'executive', 'accounts'])
  })
})

describe('HR pages and the hr role (HRMS phase 1)', () => {
  const HR: PageId[] = ['hr-employees', 'hr-recruitment', 'hr-attendance', 'hr-payroll', 'hr-performance', 'hr-exits', 'hr-settings']
  const SALES: PageId[] = ['dashboard', 'leads', 'deals', 'inventory', 'visits', 'payments', 'tasks', 'team', 'settings', 'templates', 'lead-statuses', 'rates', 'admin-console', 'my-day', 'collections-overview']

  it('defines the seven hr-* pages plus my-hr, all labelled', () => {
    expect(HR_PAGES).toEqual(HR)
    for (const page of [...HR, 'my-hr']) {
      expect(isPageId(page), page).toBe(true)
      expect(PAGE_LABELS[page as PageId], page).toBeTruthy()
    }
  })

  it('the seven hr-* pages are grantable modules; my-hr is not', () => {
    expect(MODULES).toEqual(expect.arrayContaining(HR))
    expect(MODULES).not.toContain('my-hr')
  })

  it('the hr role lands on hr-employees and can view and create every hr-* page', () => {
    const hr = role('hr')
    expect(hr.home).toBe('hr-employees')
    for (const page of HR) {
      expect(canView(hr, page), page).toBe(true)
      expect(canCreate(hr, page), page).toBe(true)
    }
  })

  it('the hr role has no sales, rates, inventory or pricing access', () => {
    const hr = role('hr')
    for (const page of SALES) expect(canView(hr, page), page).toBe(false)
    expect([canEditPricing(hr), canChangeUnitStatus(hr), canBookUnit(hr)]).toEqual([false, false, false])
    expect(hr.ownOnly).toBe(false)
  })

  it('admin can view and create every hr-* page', () => {
    for (const page of HR) {
      expect(canView(role('admin'), page), page).toBe(true)
      expect(canCreate(role('admin'), page), page).toBe(true)
    }
  })

  it.each(['manager', 'executive', 'accounts'])('%s gets no hr-* page by default (salaries are HR/admin only)', roleId => {
    for (const page of HR) expect(canView(role(roleId), page), page).toBe(false)
  })

  it('my-hr is viewable by every role, including a custom role that does not list it', () => {
    for (const item of ROLES) expect(canView(item, 'my-hr'), item.id).toBe(true)
    expect(canView(custom('site-lead'), 'my-hr')).toBe(true)
    expect(canCreate(custom('site-lead'), 'my-hr')).toBe(false)
  })
})
