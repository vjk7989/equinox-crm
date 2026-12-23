import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS, HR_PAGES, MODULES, PAGE_LABELS, ROLES, canBookUnit, canChangeUnitStatus, canCreate, canEditPricing, canOpenMarketing, canReleaseUnit, canView, isPageId, permissionChecks, sanitizePermissions, scopeRows, seesAllRecords, withPermissions, type PageId, type Role } from './roles'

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
  it('the built-in roles are admin, manager, executive, accounts, hr and gre-desk (no partner)', () => {
    expect(ROLES.map(item => item.id)).toEqual(['admin', 'manager', 'executive', 'accounts', 'hr', 'gre-desk'])
  })

  it('partners is a page again (partners release)', () => {
    expect(isPageId('partners')).toBe(true)
    expect(PAGE_LABELS.partners).toBe('Partners')
  })

  it.each(['cp-empanelment', 'lead-registrations', 'partner-portal'])('%s is no longer a page', page => {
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
    expect(hr.home).toBe('hr-attendance')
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

describe('configurable permissions (T15)', () => {
  // The fixed rules permissions replaced.
  const OLD = {
    canEditPricing: (item: Role) => item.id === 'admin',
    canChangeUnitStatus: (item: Role) => ['admin', 'manager', 'executive'].includes(item.id),
    canBookUnit: (item: Role) => ['admin', 'manager'].includes(item.id),
  }
  const everyone = [...ROLES, custom('site-lead'), custom('accounts-lead')]

  it('defaults', () => {
    expect(DEFAULT_PERMISSIONS).toEqual({ privacyRoles: [], legalRoles: [], purchaseRoles: [], constructionRoles: [], pricingRoles: [], unitStatusRoles: ['manager', 'executive'], bookingRoles: ['manager'], releaseRoles: [], ownOnlyRoles: ['executive'], crmReadRoles: ['admin', 'manager', 'executive', 'accounts'], marketingRoles: [], financeRoles: ['admin', 'accounts'], landing: { admin: 'dashboard', manager: 'dashboard', executive: 'my-day', accounts: 'collections-overview', hr: 'hr-attendance', 'gre-desk': 'gre-desk' } })
  })

  it.each(['canEditPricing', 'canChangeUnitStatus', 'canBookUnit'] as const)('%s under defaults matches the old rule for every built-in and custom role', check => {
    const checks = permissionChecks(DEFAULT_PERMISSIONS)
    for (const item of everyone) expect(checks[check](item), `${check} ${item.id}`).toBe(OLD[check](item))
  })

  it('the exported checks are the defaults', () => {
    for (const item of everyone) {
      expect(canEditPricing(item)).toBe(OLD.canEditPricing(item))
      expect(canChangeUnitStatus(item)).toBe(OLD.canChangeUnitStatus(item))
      expect(canBookUnit(item)).toBe(OLD.canBookUnit(item))
    }
  })

  it('canReleaseUnit is admin-only by default', () => {
    expect(everyone.filter(canReleaseUnit).map(item => item.id)).toEqual(['admin'])
  })

  it("releaseRoles ['manager'] lets a manager release, nobody else new", () => {
    const checks = permissionChecks({ ...DEFAULT_PERMISSIONS, releaseRoles: ['manager'] })
    expect(everyone.filter(checks.canReleaseUnit).map(item => item.id)).toEqual(['admin', 'manager'])
  })

  it('a custom role id can be granted a permission', () => {
    const checks = permissionChecks({ ...DEFAULT_PERMISSIONS, pricingRoles: ['site-lead'] })
    expect(checks.canEditPricing(custom('site-lead'))).toBe(true)
    expect(checks.canEditPricing(role('manager'))).toBe(false)
  })

  it('admin is always allowed, even with every list empty', () => {
    const checks = permissionChecks({ privacyRoles: [], legalRoles: [], purchaseRoles: [], constructionRoles: [], pricingRoles: [], unitStatusRoles: [], bookingRoles: [], releaseRoles: [], ownOnlyRoles: [], crmReadRoles: [], marketingRoles: [], financeRoles: [], landing: {} })
    expect([checks.canEditPricing, checks.canChangeUnitStatus, checks.canBookUnit, checks.canReleaseUnit].every(check => check(role('admin')))).toBe(true)
    expect(checks.canChangeUnitStatus(role('executive'))).toBe(false)
  })

  it('sanitizePermissions: bad input -> defaults; strings trimmed and de-duplicated; admin never own-only', () => {
    expect(sanitizePermissions(undefined)).toEqual(DEFAULT_PERMISSIONS)
    expect(sanitizePermissions([])).toEqual(DEFAULT_PERMISSIONS)
    expect(sanitizePermissions({ bookingRoles: [' manager ', 'manager', '', 5, 'executive'], ownOnlyRoles: ['admin', 'executive', 'manager'], releaseRoles: 'manager' })).toEqual({
      ...DEFAULT_PERMISSIONS, bookingRoles: ['manager', 'executive'], ownOnlyRoles: ['executive', 'manager'],
    })
    expect(sanitizePermissions({ unitStatusRoles: [] }).unitStatusRoles).toEqual([])
  })
})

describe('withPermissions: own-records rule (T15)', () => {
  it('defaults keep the old flags: executive own-only, others not', () => {
    for (const item of ROLES) expect(withPermissions(item, DEFAULT_PERMISSIONS).ownOnly, item.id).toBe(item.id === 'executive')
  })

  it('applies to built-in roles: manager can be made own-only, executive freed', () => {
    const permissions = { ...DEFAULT_PERMISSIONS, ownOnlyRoles: ['manager'] }
    expect(withPermissions(role('manager'), permissions).ownOnly).toBe(true)
    expect(withPermissions(role('executive'), permissions).ownOnly).toBe(false)
  })

  it('never applies to admin, even if listed (bypassing the sanitizer)', () => {
    expect(withPermissions(role('admin'), { ...DEFAULT_PERMISSIONS, ownOnlyRoles: ['admin'] }).ownOnly).toBe(false)
  })

  it('custom roles keep their own flag whatever the list says', () => {
    const own = { ...custom('site-lead'), ownOnly: true }
    expect(withPermissions(own, { ...DEFAULT_PERMISSIONS, ownOnlyRoles: [] }).ownOnly).toBe(true)
    expect(withPermissions(custom('site-lead'), { ...DEFAULT_PERMISSIONS, ownOnlyRoles: ['site-lead'] }).ownOnly).toBeUndefined()
  })

  it('does not mutate the role passed in', () => {
    const manager = role('manager')
    withPermissions(manager, { ...DEFAULT_PERMISSIONS, ownOnlyRoles: ['manager'] })
    expect(manager.ownOnly).toBe(false)
  })

  it("'crm-settings' is an admin page, labelled, and not a grantable module", () => {
    expect(isPageId('crm-settings')).toBe(true)
    expect(PAGE_LABELS['crm-settings']).toBe('CRM Settings')
    expect(ROLES.filter(item => canView(item, 'crm-settings')).map(item => item.id)).toEqual(['admin'])
    expect(MODULES).not.toContain('crm-settings')
  })
})

describe('admin can edit dashboard, team and settings (#33)', () => {
  it('admin create covers every page it can view', () => {
    const admin = role('admin')
    for (const page of ['dashboard', 'team', 'settings'] as PageId[]) expect([page, canCreate(admin, page)]).toEqual([page, true])
  })

  it('other built-in roles do not gain create on them', () => {
    for (const id of ['manager', 'executive', 'accounts', 'hr']) for (const page of ['dashboard', 'team', 'settings'] as PageId[]) expect(canCreate(role(id), page)).toBe(false)
  })
})

describe('landing pages (#41)', () => {
  it('built-in homes', () => {
    expect(Object.fromEntries(ROLES.map(item => [item.id, item.home]))).toEqual({ admin: 'dashboard', manager: 'dashboard', executive: 'my-day', accounts: 'collections-overview', hr: 'hr-attendance', 'gre-desk': 'gre-desk' })
    expect(DEFAULT_PERMISSIONS.landing).toEqual(Object.fromEntries(ROLES.map(item => [item.id, item.home])))
  })

  it('sanitizePermissions keeps only built-in roles and real page ids', () => {
    expect(sanitizePermissions({ landing: { manager: 'leads', ghost: 'leads', executive: 'nope', hr: 5 } }).landing).toEqual({ ...DEFAULT_PERMISSIONS.landing, manager: 'leads' })
    expect(sanitizePermissions({ landing: 'x' }).landing).toEqual(DEFAULT_PERMISSIONS.landing)
  })

  it('withPermissions applies a landing page the role can view', () => {
    expect(withPermissions(role('manager'), { ...DEFAULT_PERMISSIONS, landing: { manager: 'leads' } }).home).toBe('leads')
  })

  it('a landing page never grants access: unviewable pages fall back to the built-in home', () => {
    const permissions = { ...DEFAULT_PERMISSIONS, landing: { executive: 'settings' as PageId } }
    const applied = withPermissions(role('executive'), permissions)
    expect(applied.home).toBe('my-day')
    expect(canView(applied, 'settings')).toBe(false)
  })
})

describe('canOpenMarketing (W3.7)', () => {
  const perms = (marketingRoles: string[]) => ({ ...DEFAULT_PERMISSIONS, marketingRoles })
  it('admin always opens it', () => expect(canOpenMarketing(ROLES.find(r => r.id === 'admin')!, perms([]))).toBe(true))
  it('executive is blocked by default', () => expect(canOpenMarketing(ROLES.find(r => r.id === 'executive')!, perms([]))).toBe(false))
  it('a role listed in marketingRoles can open it', () => expect(canOpenMarketing(ROLES.find(r => r.id === 'manager')!, perms(['manager']))).toBe(true))
})
