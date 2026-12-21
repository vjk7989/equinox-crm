import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS, FINANCE_PAGES, ROLES, canView, sanitizePermissions, withPermissions, type Role } from './roles'

// A9: built-in landing pages; admin-editable landing is sanitised and never grants access.
const role = (id: string) => ROLES.find(item => item.id === id) as Role

// The finance pages come from financeRoles, not from the landing page, so they are set aside here.
const withoutFinance = (view: readonly string[]) => view.filter(page => !(FINANCE_PAGES as readonly string[]).includes(page))

describe('A9 built-in homes', () => {
  it.each([
    ['admin', 'dashboard'], ['manager', 'dashboard'], ['executive', 'my-day'], ['accounts', 'collections-overview'], ['hr', 'hr-attendance'],
  ])('%s -> %s', (id, home) => {
    expect(role(id).home).toBe(home)
    expect(canView(role(id), role(id).home)).toBe(true)
  })

  it('DEFAULT_PERMISSIONS.landing mirrors the built-in homes', () => {
    expect(DEFAULT_PERMISSIONS.landing).toEqual(Object.fromEntries(ROLES.map(item => [item.id, item.home])))
  })

  it('withPermissions with defaults keeps every built-in home', () => {
    for (const item of ROLES) expect(withPermissions(item, DEFAULT_PERMISSIONS).home).toBe(item.home)
  })
})

describe('A9 landing sanitising', () => {
  it('keeps built-in role ids with real page ids', () => {
    expect(sanitizePermissions({ landing: { manager: 'leads', hr: 'hr-employees' } }).landing).toEqual({ ...DEFAULT_PERMISSIONS.landing, manager: 'leads', hr: 'hr-employees' })
  })

  it.each([
    ['unknown role', { custom: 'leads' }],
    ['unknown page', { manager: 'not-a-page' }],
    ['non-string page', { manager: 5 }],
    ['empty page', { manager: '' }],
    ['prototype key', JSON.parse('{"__proto__": "leads"}')],
    ['constructor key', { constructor: 'leads' }],
    ['page id like toString', { manager: 'toString' }],
  ])('drops %s (built-in defaults remain)', (_name, landing) => {
    const result = sanitizePermissions({ landing }).landing
    expect(result).toEqual(DEFAULT_PERMISSIONS.landing)
    expect(Object.keys(result).sort()).toEqual(ROLES.map(item => item.id).sort())
  })

  it.each([null, undefined, 'dashboard', ['manager', 'leads'], 42])('non-object landing %j -> built-in defaults', landing => {
    expect(sanitizePermissions({ landing }).landing).toEqual(DEFAULT_PERMISSIONS.landing)
  })

  it('missing landing -> built-in defaults', () => {
    const permissions = sanitizePermissions({})
    expect(permissions.landing).toEqual(DEFAULT_PERMISSIONS.landing)
    expect(withPermissions(role('executive'), permissions).home).toBe('my-day')
  })
})

describe('A9 landing never grants access', () => {
  it('a landing the role can view is applied', () => {
    expect(withPermissions(role('manager'), sanitizePermissions({ landing: { manager: 'leads' } })).home).toBe('leads')
  })

  it.each([
    ['manager', 'settings'], ['executive', 'dashboard'], ['accounts', 'hr-payroll'], ['hr', 'leads'], ['executive', 'admin-console'],
  ])('%s landing on %s (not viewable) falls back to the built-in home', (id, page) => {
    const applied = withPermissions(role(id), sanitizePermissions({ landing: { [id]: page } }))
    expect(applied.home).toBe(role(id).home)
    expect(canView(applied, page as never)).toBe(false)
    expect(withoutFinance(applied.view)).toEqual(role(id).view)
  })

  it('my-hr is viewable by everyone, so it is an allowed landing', () => {
    expect(withPermissions(role('hr'), sanitizePermissions({ landing: { hr: 'my-hr' } })).home).toBe('my-hr')
  })

  it('custom roles ignore landing overrides', () => {
    const custom: Role = { id: 'manager', label: 'Clone', person: '', email: '', description: '', home: 'leads', view: ['leads', 'deals'], create: [] }
    expect(withPermissions(custom, sanitizePermissions({ landing: { manager: 'deals' } })).home).toBe('leads')
  })

  it('landing does not change the role\'s view or create lists', () => {
    const applied = withPermissions(role('admin'), sanitizePermissions({ landing: { admin: 'leads' } }))
    expect(applied.home).toBe('leads')
    expect(withoutFinance(applied.view)).toEqual(role('admin').view)
    expect(applied.create).toEqual(role('admin').create)
  })
})
