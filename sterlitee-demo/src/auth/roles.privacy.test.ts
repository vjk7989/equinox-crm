import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS, ROLES, canView, sanitizePermissions, withPermissions, type Role } from './roles'

const clerk: Role = { id: 'clerk', label: 'Clerk', person: '', email: '', description: '', home: 'dashboard', view: ['dashboard'], create: [], ownOnly: false }
const sees = (role: Role, privacyRoles: string[]) => canView(withPermissions(role, { ...DEFAULT_PERMISSIONS, privacyRoles }), 'privacy')
const builtIn = ROLES.map(role => ({ ...role, builtIn: true }))

describe('who gets the Privacy page', () => {
  it('only admin until Privacy settings lists a role', () => {
    for (const role of [...builtIn, clerk]) expect(sees(role, []), role.id).toBe(role.id === 'admin')
  })
  it('a listed role, built in or added, but never the GRE desk', () => {
    for (const role of [...builtIn, clerk]) expect(sees(role, [role.id]), role.id).toBe(role.id !== 'gre-desk')
  })
  it('keeps the stored list, without admin', () => {
    expect(sanitizePermissions({ privacyRoles: ['admin', 'clerk'] }).privacyRoles).toEqual(['clerk'])
  })
})
