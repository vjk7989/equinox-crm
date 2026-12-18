import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS, ROLES, canCreate, canView, sanitizePermissions, withPermissions, type PageId, type Role } from './roles'

// A1: admin may create/edit dashboard, team and settings; nobody else gains them.
const ADMIN_ONLY_CREATE: PageId[] = ['dashboard', 'team', 'settings']
const role = (id: string) => ROLES.find(item => item.id === id) as Role
const admin = role('admin')

describe('A1 admin create rights', () => {
  it.each(ADMIN_ONLY_CREATE)('admin canCreate %s', page => {
    expect(canCreate(admin, page)).toBe(true)
  })

  it.each(ADMIN_ONLY_CREATE)('no other built-in role canCreate %s', page => {
    const others = ROLES.filter(item => item.id !== 'admin' && canCreate(item, page)).map(item => item.id)
    expect(others).toEqual([])
  })

  it('admin can still view every page it can create (create never outruns view)', () => {
    expect(admin.create.filter(page => !canView(admin, page))).toEqual([])
  })

  it('admin create list has no duplicates', () => {
    expect(new Set(admin.create).size).toBe(admin.create.length)
  })

  it('a custom (non built-in) role is not granted these pages by default', () => {
    const custom: Role = { id: 'custom', label: 'Custom', person: '', email: '', description: '', home: 'leads', view: ['leads'], create: [] }
    for (const page of ADMIN_ONLY_CREATE) expect(canCreate(custom, page)).toBe(false)
  })
})

describe('A1 withPermissions still applies on top', () => {
  it('admin keeps the new create rights after withPermissions with defaults', () => {
    const applied = withPermissions(admin, DEFAULT_PERMISSIONS)
    for (const page of ADMIN_ONLY_CREATE) expect(canCreate(applied, page)).toBe(true)
  })

  it('admin keeps create rights after overrides from crm_settings (landing, ownOnly)', () => {
    const permissions = sanitizePermissions({ ownOnlyRoles: ['admin', 'manager'], landing: { admin: 'dashboard', manager: 'settings' } })
    const applied = withPermissions(admin, permissions)
    expect(applied.home).toBe('dashboard')
    expect(applied.ownOnly).toBe(false)
    for (const page of ADMIN_ONLY_CREATE) expect(canCreate(applied, page)).toBe(true)
  })

  it('overrides never grant the pages to a non-admin role', () => {
    const permissions = sanitizePermissions({ ownOnlyRoles: [], landing: { manager: 'settings', executive: 'dashboard' } })
    for (const item of ROLES.filter(r => r.id !== 'admin')) {
      const applied = withPermissions(item, permissions)
      for (const page of ADMIN_ONLY_CREATE) expect(canCreate(applied, page)).toBe(false)
      // landing on a page the role cannot view is ignored
      expect(canView(applied, applied.home)).toBe(true)
    }
  })

  it('own-records override applies to manager on top of built-in role', () => {
    const applied = withPermissions(role('manager'), sanitizePermissions({ ownOnlyRoles: ['manager'] }))
    expect(applied.ownOnly).toBe(true)
  })

  it('malformed crm_settings permissions fall back to defaults and admin keeps rights', () => {
    for (const raw of [null, undefined, 'x', [], { ownOnlyRoles: 'admin', landing: [] }]) {
      const applied = withPermissions(admin, sanitizePermissions(raw))
      for (const page of ADMIN_ONLY_CREATE) expect(canCreate(applied, page)).toBe(true)
    }
  })
})

describe('A1 Homes sync copy', () => {
  const homes = readFileSync(fileURLToPath(new URL('../pages/Homes.tsx', import.meta.url)), 'utf8')
  it('says "Visible to signed-in staff only"', () => {
    expect(homes).toContain('Visible to signed-in staff only')
  })
  it('never says "Shared with all visitors"', () => {
    expect(homes.toLowerCase()).not.toContain('shared with all visitors')
    expect(homes.toLowerCase()).not.toContain('all visitors')
  })
})
