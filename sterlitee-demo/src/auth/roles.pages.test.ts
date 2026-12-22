import { describe, expect, it } from 'vitest'
import { pageRolesOf, ROLE_LIST_PAGES, ROLES, sanitizePermissions, withPermissions } from './roles'

const role = (id: string) => ROLES.find(item => item.id === id)!

describe('pages that keep their own role list', () => {
  it('each list opens its own page and no other', () => {
    for (const [key, page] of Object.entries(ROLE_LIST_PAGES)) {
      const view = withPermissions(role('executive'), sanitizePermissions({ [key]: ['executive'] })).view
      expect(view.filter(id => (Object.values(ROLE_LIST_PAGES) as string[]).includes(id))).toEqual([page])
    }
  })
  it('admin has every one without being listed, and the front desk never gets one', () => {
    for (const page of Object.values(ROLE_LIST_PAGES)) expect(role('admin').view).toContain(page)
    expect(withPermissions(role('gre-desk'), sanitizePermissions({ legalRoles: ['gre-desk'] })).view).not.toContain('legal')
  })
  it('a save of the other permissions keeps the lists', () => {
    const stored = sanitizePermissions({ legalRoles: ['manager'], privacyRoles: ['hr'] })
    expect(sanitizePermissions({ ...sanitizePermissions({}), ...pageRolesOf(stored) })).toMatchObject({ legalRoles: ['manager'], privacyRoles: ['hr'] })
  })
})
