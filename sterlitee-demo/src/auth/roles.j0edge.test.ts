import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { hostsFrom, sanitizeGre } from '../../functions/src/crm/greLib'
import { DEFAULT_CRM_SETTINGS } from '../crm/crmSettings'
import { pickableStaff } from '../crm/staff'
import { PermissionsSection } from '../pages/crmSettings/PermissionsSection'
import { DEFAULT_PERMISSIONS, HR_PAGES, MODULES, PAGE_LABELS, ROLES, canCreate, canView, sanitizePermissions, type PageId } from './roles'

// J0.2 edges: gre-desk is a built-in role that only reaches the desk, and is never a host, salesperson or permission checkbox.
const desk = ROLES.find(role => role.id === 'gre-desk')!
const PAGES = Object.keys(PAGE_LABELS) as PageId[]

describe('gre-desk role definition', () => {
  it('is built in, lands on the desk, and views and creates the desk page only', () => {
    expect(desk).toMatchObject({ label: 'GRE Desk', home: 'gre-desk', view: ['gre-desk'], create: ['gre-desk'], builtIn: true, ownOnly: false })
    for (const page of PAGES.filter(page => page !== 'gre-desk' && page !== 'my-hr')) {
      expect(canView(desk, page), page).toBe(false)
      expect(canCreate(desk, page), page).toBe(false)
    }
  })
  it('the desk page is not a grantable module and no built-in role but admin (view only) gets it', () => {
    expect(MODULES).not.toContain('gre-desk')
    expect(HR_PAGES).not.toContain('gre-desk')
    for (const role of ROLES.filter(item => item.id !== 'gre-desk')) {
      if (role.id !== 'admin') expect(role.view, role.id).not.toContain('gre-desk')
      expect(role.create, role.id).not.toContain('gre-desk')
    }
  })
  it('the existing roles keep their homes', () => {
    expect(Object.fromEntries(ROLES.map(role => [role.id, role.home]))).toEqual({ admin: 'dashboard', manager: 'dashboard', executive: 'my-day', accounts: 'collections-overview', hr: 'hr-attendance', 'gre-desk': 'gre-desk' })
  })
  it('no default permission list grants gre-desk anything', () => {
    for (const key of ['pricingRoles', 'unitStatusRoles', 'bookingRoles', 'releaseRoles', 'ownOnlyRoles', 'crmReadRoles'] as const) {
      expect(DEFAULT_PERMISSIONS[key], key).not.toContain('gre-desk')
      expect(sanitizePermissions({})[key], key).not.toContain('gre-desk')
    }
  })
})

describe('gre-desk is never a pickable salesperson', () => {
  it('drops Active and Invited desk accounts and keeps everyone else as before', () => {
    expect(pickableStaff([
      { email: 'Desk@X.com', name: 'Desk', status: 'Active', roleId: 'gre-desk' },
      { email: 'desk2@x.com', name: 'Desk 2', status: 'Invited', roleId: 'gre-desk' },
      { email: 'exec@x.com', name: 'Exec', status: 'Active', roleId: 'executive' },
      { email: 'new@x.com', name: 'New', status: 'Invited', roleId: 'manager' },
      { email: 'gone@x.com', name: 'Gone', status: 'Deactivated', roleId: 'executive' },
      { email: 'legacy@x.com', name: 'Legacy', status: 'Active' },
    ])).toEqual([{ email: 'exec@x.com', name: 'Exec' }, { email: 'new@x.com', name: 'New' }, { email: 'legacy@x.com', name: 'Legacy' }])
  })
  it('empty input gives an empty list', () => {
    expect(pickableStaff([])).toEqual([])
  })
})

describe('gre-desk is never a host', () => {
  const access = (users: unknown[], overrides: Record<string, unknown> = {}) => ({ doc: { users, overrides } })
  it('is skipped even when the admin lists the desk role as a host role', () => {
    const doc = access([{ email: 'desk@x.com', name: 'Desk', roleId: 'gre-desk', status: 'Active' }, { email: 'exec@x.com', name: 'Exec', roleId: 'executive', status: 'Active' }])
    expect(hostsFrom(doc, ['gre-desk', 'executive'])).toEqual([{ email: 'exec@x.com', name: 'Exec' }])
    expect(hostsFrom(doc, ['gre-desk'])).toEqual([])
  })
  it('an override that turns a salesperson into a desk account removes them from hosts', () => {
    const doc = access([{ email: 'exec@x.com', name: 'Exec', roleId: 'executive', status: 'Active' }], { 'exec@x.com': { roleId: 'gre-desk' } })
    expect(hostsFrom(doc, ['executive'])).toEqual([])
  })
  it('the GRE settings drop gre-desk from hostRoles and fall back to the defaults when nothing else is left', () => {
    expect(sanitizeGre({ hostRoles: ['gre-desk', 'manager'] }).hostRoles).toEqual(['manager'])
    expect(sanitizeGre({ hostRoles: ['gre-desk'] }).hostRoles).toEqual(['manager', 'executive'])
  })
  it('an empty or missing access document gives no hosts', () => {
    expect(hostsFrom(undefined, ['executive'])).toEqual([])
    expect(hostsFrom({ doc: {} }, ['executive'])).toEqual([])
  })
})

describe('gre-desk is never a permission checkbox or landing row', () => {
  const roles = ROLES.map(role => ({ id: role.id, label: role.label }))
  const html = renderToStaticMarkup(createElement(PermissionsSection, { settings: DEFAULT_CRM_SETTINGS, save: () => {}, notify: () => {}, roles }))
  it('does not render GRE Desk anywhere in the Permissions section', () => {
    expect(html).not.toContain('GRE Desk')
    expect(html).not.toContain('Front-desk tablet')
  })
  it('still renders the other roles in the checkboxes and landing rows', () => {
    for (const label of ['Sales Manager', 'Sales Executive', 'Accounts', 'HR']) expect(html).toContain(label)
    const landingRows = html.split('<label class="in">').length - 1
    expect(landingRows).toBe(ROLES.length - 1)
  })
  it('a custom role is unaffected (the filter is by id)', () => {
    const custom = renderToStaticMarkup(createElement(PermissionsSection, { settings: DEFAULT_CRM_SETTINGS, save: () => {}, notify: () => {}, roles: [...roles, { id: 'front', label: 'Front office' }] }))
    expect(custom).toContain('Front office')
  })
})
