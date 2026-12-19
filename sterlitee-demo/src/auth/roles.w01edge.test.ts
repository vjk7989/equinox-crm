import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS, PAGE_LABELS, ROLES, canOpenMarketing, canView, isPageId, sanitizePermissions, withPermissions, type Role, type RolePermissions } from './roles'
import { DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from '../crm/crmSettings'
import { DEFAULT_WHATSAPP } from '../../functions/src/waSettings'

const role = (id: string) => ROLES.find(item => item.id === id) as Role
const custom = (id: string, view: Role['view'] = ['dashboard', 'leads']): Role => ({ id, label: 'Custom', person: '', email: '', description: '', home: 'dashboard', view, create: [] })
const marketing = (value: unknown) => sanitizePermissions({ marketingRoles: value }).marketingRoles

describe('W0.1 pages meta and whatsapp', () => {
  it('are page ids with the planned labels', () => {
    expect(isPageId('meta')).toBe(true)
    expect(isPageId('whatsapp')).toBe(true)
    expect(PAGE_LABELS.meta).toBe('Meta Ads')
    expect(PAGE_LABELS.whatsapp).toBe('WhatsApp')
    expect(isPageId('Meta')).toBe(false)
    expect(isPageId('wa')).toBe(false)
  })

  it('admin can view both by default', () => {
    expect(canView(role('admin'), 'meta')).toBe(true)
    expect(canView(role('admin'), 'whatsapp')).toBe(true)
  })

  for (const id of ['manager', 'executive', 'accounts', 'hr', 'gre-desk']) {
    it(`built-in ${id} cannot view meta or whatsapp by default`, () => {
      expect(canView(role(id), 'meta')).toBe(false)
      expect(canView(role(id), 'whatsapp')).toBe(false)
    })
  }

  it('every built-in role is covered by the loop above', () => {
    expect(ROLES.map(item => item.id).sort()).toEqual(['accounts', 'admin', 'executive', 'gre-desk', 'hr', 'manager'])
  })

  it('a custom role with no meta access cannot view meta or whatsapp', () => {
    const role = custom('marketing-intern')
    expect(canView(role, 'meta')).toBe(false)
    expect(canView(role, 'whatsapp')).toBe(false)
  })

  it('withPermissions never grants the meta pages to a non-admin built-in role', () => {
    const permissions = sanitizePermissions({ marketingRoles: ['manager', 'executive'], landing: { manager: 'meta', executive: 'whatsapp' } })
    const manager = withPermissions(role('manager'), permissions)
    const executive = withPermissions(role('executive'), permissions)
    expect(canView(manager, 'meta')).toBe(false)
    expect(manager.home).toBe('dashboard')
    expect(executive.home).toBe('my-day')
  })

  it('admin may land on meta when configured', () => {
    expect(withPermissions(role('admin'), sanitizePermissions({ landing: { admin: 'meta' } })).home).toBe('meta')
  })
})

describe('W0.1 marketingRoles sanitizer', () => {
  it('defaults to an empty list (admin only)', () => {
    expect(DEFAULT_PERMISSIONS.marketingRoles).toEqual([])
    expect(sanitizePermissions(undefined).marketingRoles).toEqual([])
    expect(sanitizePermissions({}).marketingRoles).toEqual([])
  })

  for (const raw of ['manager', 1, true, null, { manager: true }, { 0: 'manager', length: 1 }]) {
    it(`non-array ${JSON.stringify(raw)} gives the empty default`, () => {
      expect(marketing(raw)).toEqual([])
    })
  }

  it('strips admin in any spacing, keeps other ids', () => {
    expect(marketing(['admin', ' admin ', 'manager'])).toEqual(['manager'])
    expect(marketing(['admin'])).toEqual([])
  })

  it('trims, drops blanks and non-strings, and dedupes after trimming', () => {
    expect(marketing([' manager', 'manager ', '', '   ', '\t', null, 3, {}, ['x'], 'marketing'])).toEqual(['manager', 'marketing'])
  })

  it('keeps custom role ids (the sanitizer cannot know them)', () => {
    expect(marketing(['custom-marketing'])).toEqual(['custom-marketing'])
  })

  it('caps the list at 100 ids', () => {
    expect(marketing(Array.from({ length: 150 }, (_, i) => `r${i}`))).toHaveLength(100)
  })

  it('is idempotent and does not alias the default', () => {
    const once = sanitizePermissions({ marketingRoles: [' manager ', 'admin', 'manager', 'hr'] })
    expect(sanitizePermissions(once)).toEqual(once)
    sanitizePermissions(undefined).marketingRoles.push('leak')
    expect(DEFAULT_PERMISSIONS.marketingRoles).toEqual([])
  })

  it('does not change the other permission lists', () => {
    const out = sanitizePermissions({ marketingRoles: ['manager'] })
    expect({ ...out, marketingRoles: [] }).toEqual(DEFAULT_PERMISSIONS)
  })
})

describe('W0.1/W0.2 crm settings expose permissions.marketingRoles and whatsapp', () => {
  it('defaults carry marketingRoles [] and the WhatsApp defaults', () => {
    expect(DEFAULT_CRM_SETTINGS.permissions.marketingRoles).toEqual([])
    expect(DEFAULT_CRM_SETTINGS.whatsapp).toEqual(DEFAULT_WHATSAPP)
    expect(sanitizeCrmSettings(undefined).whatsapp).toEqual(DEFAULT_WHATSAPP)
  })

  it('stored values are sanitised through crm settings', () => {
    const out = sanitizeCrmSettings({ permissions: { marketingRoles: ['admin', 'manager', 'manager'] }, whatsapp: { enabled: true, limits: { dailyRecipientCap: 0 }, quietHours: { start: '24:00' }, junk: 1 } })
    expect(out.permissions.marketingRoles).toEqual(['manager'])
    expect(out.whatsapp.enabled).toBe(true)
    expect(out.whatsapp.limits.dailyRecipientCap).toBe(1)
    expect(out.whatsapp.quietHours.start).toBe('21:00')
    expect(out.whatsapp).not.toHaveProperty('junk')
  })

  it('a malformed whatsapp block gives the defaults', () => {
    expect(sanitizeCrmSettings({ whatsapp: 'on' }).whatsapp).toEqual(DEFAULT_WHATSAPP)
    expect(sanitizeCrmSettings({ whatsapp: [] }).whatsapp).toEqual(DEFAULT_WHATSAPP)
  })

  it('meta adAccountId and pageId pass through crm settings when valid only', () => {
    expect(sanitizeCrmSettings({ meta: { adAccountId: 'act_5', pageId: '6' } }).meta).toMatchObject({ adAccountId: 'act_5', pageId: '6' })
    expect(sanitizeCrmSettings({ meta: { adAccountId: 'ACT_5', pageId: 'x' } }).meta).not.toHaveProperty('adAccountId')
  })
})

describe('W3.7 canOpenMarketing (nav entry and /meta route gate)', () => {
  const perms = (marketingRoles: unknown) => sanitizePermissions({ marketingRoles })
  const BUILT_IN = ['admin', 'manager', 'executive', 'accounts', 'hr', 'gre-desk']

  for (const id of BUILT_IN) {
    it(`${id}: marketingRoles undefined, [] and [executive]`, () => {
      const expectFor = (list: string[]) => id === 'admin' || list.includes(id)
      expect(canOpenMarketing(role(id), perms(undefined))).toBe(expectFor([]))
      expect(canOpenMarketing(role(id), perms([]))).toBe(expectFor([]))
      expect(canOpenMarketing(role(id), perms(['executive']))).toBe(expectFor(['executive']))
    })
  }

  it('each built-in role opens it once listed', () => {
    for (const id of BUILT_IN) expect(canOpenMarketing(role(id), perms([id]))).toBe(true)
  })

  it('a custom role opens it only when listed by its id', () => {
    const intern = custom('marketing-intern')
    expect(canOpenMarketing(intern, perms([]))).toBe(false)
    expect(canOpenMarketing(intern, perms(['manager']))).toBe(false)
    expect(canOpenMarketing(intern, perms(['marketing-intern']))).toBe(true)
    expect(canOpenMarketing(intern, perms([' marketing-intern ']))).toBe(true)
  })

  it('role ids match exactly: a differently-cased id does not open it', () => {
    expect(canOpenMarketing(role('manager'), perms(['Manager']))).toBe(false)
  })

  it('admin listed in marketingRoles: stripped by the sanitizer, admin still opens it', () => {
    const permissions = perms(['admin'])
    expect(permissions.marketingRoles).toEqual([])
    expect(canOpenMarketing(role('admin'), permissions)).toBe(true)
    expect(canOpenMarketing(role('manager'), permissions)).toBe(false)
  })

  it('a custom role with id admin is treated as admin (allowed() keys on the id)', () => {
    expect(canOpenMarketing(custom('admin', ['dashboard']), perms([]))).toBe(true)
  })

  // The rules cannot see role views, so view access to 'meta' alone must not open an empty page.
  it("a role whose view includes 'meta' but is not in marketingRoles does not open it", () => {
    expect(canOpenMarketing(custom('ads-viewer', ['dashboard', 'meta']), perms([]))).toBe(false)
  })

  it('withPermissions output is gated the same way as the raw role', () => {
    const permissions = perms(['manager'])
    expect(canOpenMarketing(withPermissions(role('manager'), permissions), permissions)).toBe(true)
    expect(canOpenMarketing(withPermissions(role('executive'), permissions), permissions)).toBe(false)
  })

  it('settings sanitised through crm settings feed the gate (missing permissions block = admin only)', () => {
    const fromStore = sanitizeCrmSettings({}).permissions
    expect(canOpenMarketing(role('manager'), fromStore)).toBe(false)
    expect(canOpenMarketing(role('admin'), fromStore)).toBe(true)
  })

  // Probe: unsanitised permissions (null, or no marketingRoles key) should fail closed, not throw during render.
  it('null permissions fail closed for a non-admin role and do not throw', () => {
    expect(() => canOpenMarketing(role('executive'), null as unknown as RolePermissions)).not.toThrow()
    expect(canOpenMarketing(role('executive'), null as unknown as RolePermissions)).toBe(false)
  })

  it('permissions without marketingRoles fail closed for a non-admin role and do not throw', () => {
    const { marketingRoles: _omit, ...rest } = DEFAULT_PERMISSIONS
    expect(() => canOpenMarketing(role('manager'), rest as unknown as RolePermissions)).not.toThrow()
    expect(canOpenMarketing(role('manager'), rest as unknown as RolePermissions)).toBe(false)
    expect(canOpenMarketing(role('admin'), rest as unknown as RolePermissions)).toBe(true)
  })
})
