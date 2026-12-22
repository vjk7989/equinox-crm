import { describe, expect, it } from 'vitest'

// C4 edge cases: lists (cities, budgetRanges), validation, lead views, site map path, support contact, forms, permissions.

const { DEFAULT_CRM_SETTINGS, DEFAULT_LEAD_VIEWS, DEFAULT_TOTAL_LABEL, sanitizeCrmSettings, sanitizeLeadViews, sanitizeSiteMapPath, sanitizeSupport, sanitizeValidation } = await import('./crmSettings')
const { CUSTOM_ID, DEFAULT_LISTS, MAX_ITEMS, sanitizeLists } = await import('../../functions/src/crm/listsLib')
const { DEFAULT_FORMS, isFieldRequired, sanitizeForms } = await import('./formSettings')
const { sanitizePermissions } = await import('../auth/roles')

const CITY_IDS = DEFAULT_LISTS.cities.map(item => item.id)
const BUDGET_IDS = DEFAULT_LISTS.budgetRanges.map(item => item.id)

describe('C4 lists: cities and budgetRanges', () => {
  it('both lists are seeded when nothing is stored', () => {
    const lists = sanitizeLists(undefined)
    expect(lists.cities.length).toBeGreaterThan(0)
    expect(lists.budgetRanges.map(item => item.id)).toEqual(['Under ₹50L', '₹50L–1Cr', '₹1–1.5Cr', '₹1.5–2Cr', '₹2Cr+'])
    expect(lists.cities.every(item => item.system && item.active)).toBe(true)
  })

  it.each(['cities', 'budgetRanges'] as const)('%s: a built-in label is editable but its id stays', name => {
    const id = DEFAULT_LISTS[name][0].id
    const lists = sanitizeLists({ [name]: [{ id, label: '  Renamed   item ' }] })
    const item = lists[name].find(entry => entry.id === id)!
    expect(item.label).toBe('Renamed item')
    expect(item.system).toBe(true)
  })

  it.each(['cities', 'budgetRanges'] as const)('%s: built-ins removed from the stored list come back', name => {
    const lists = sanitizeLists({ [name]: [] })
    expect(lists[name].map(item => item.id)).toEqual((name === 'cities' ? CITY_IDS : BUDGET_IDS))
  })

  it.each([
    ['c-abcd', true], ['c-' + 'a'.repeat(24), true], ['c-abc', false], ['c-' + 'a'.repeat(25), false],
    ['c-ABCD', false], ['c-ab_cd', false], ['x-abcd', false], ['', false],
  ])('custom city id %s accepted=%s', (id, accepted) => {
    expect(CUSTOM_ID.test(id)).toBe(accepted)
    const lists = sanitizeLists({ cities: [{ id, label: 'Custom' }] })
    expect(lists.cities.some(item => item.id === id)).toBe(accepted)
  })

  it('a custom item without a label is dropped; duplicates keep the first', () => {
    const lists = sanitizeLists({ budgetRanges: [{ id: 'c-nolabel', label: '   ' }, { id: 'c-twice', label: 'One' }, { id: 'c-twice', label: 'Two' }] })
    expect(lists.budgetRanges.some(item => item.id === 'c-nolabel')).toBe(false)
    expect(lists.budgetRanges.filter(item => item.id === 'c-twice').map(item => item.label)).toEqual(['One'])
  })

  it('custom items beyond the cap are trimmed, built-ins never', () => {
    const many = Array.from({ length: 80 }, (_, index) => ({ id: `c-city${String(index).padStart(3, '0')}`, label: `City ${index}` }))
    const lists = sanitizeLists({ cities: many })
    expect(lists.cities.length).toBe(MAX_ITEMS)
    for (const id of CITY_IDS) expect(lists.cities.some(item => item.id === id)).toBe(true)
  })

  it('all items hidden: at least one stays active', () => {
    const lists = sanitizeLists({ cities: CITY_IDS.map(id => ({ id, label: id, active: false })) })
    expect(lists.cities.some(item => item.active)).toBe(true)
  })
})

describe('C4 validation.phoneLength and countryCode', () => {
  it.each([
    [6, 10], [7, 7], [10, 10], [15, 15], [16, 10], [10.5, 10], ['12', 12], [null, 10], [NaN, 10], [-10, 10], [Infinity, 10],
  ])('phoneLength %s -> %s', (stored, expected) => {
    expect(sanitizeValidation({ phoneLength: stored }).phoneLength).toBe(expected)
  })

  it.each([
    ['+91', '91'], ['1', '1'], ['9999', '9999'], ['99999', '91'], ['', '91'], ['ab', '91'], [91, '91'], ['+', '91'], [' 44 ', '44'],
  ])('countryCode %j -> %s', (stored, expected) => {
    expect(sanitizeValidation({ countryCode: stored }).countryCode).toBe(expected)
  })

  it('missing or junk validation -> defaults', () => {
    expect(sanitizeValidation(undefined)).toEqual({ phoneLength: 10, countryCode: '91' })
    expect(sanitizeValidation([1, 2])).toEqual({ phoneLength: 10, countryCode: '91' })
  })
})

describe('C4 leadViews', () => {
  it('exactly the 8 fixed ids, unknown ids dropped', () => {
    const views = sanitizeLeadViews({ 'my-leads': { label: 'Mine', visible: false }, hacked: { label: 'x', visible: true } })
    expect(Object.keys(views).sort()).toEqual(['my-leads', 'new-today', 'overdue', 'visited-week', 'neglected', 'reactivation', 'data-issues', 'gre-desk'].sort())
    expect(views['my-leads']).toEqual({ label: 'Mine', visible: false })
    expect('hacked' in views).toBe(false)
  })

  it('blank label falls back; long label is cut at 40; non-boolean visible -> true', () => {
    const views = sanitizeLeadViews({ overdue: { label: '   ', visible: 'no' }, 'new-today': { label: 'x'.repeat(60) } })
    expect(views.overdue).toEqual({ label: DEFAULT_LEAD_VIEWS.overdue.label, visible: true })
    expect(views['new-today'].label).toHaveLength(40)
  })

  it('null input -> defaults', () => expect(sanitizeLeadViews(null)).toEqual(DEFAULT_LEAD_VIEWS))
})

describe('C4 inventory.siteMapPath', () => {
  it.each([
    ['site/map.png', 'site/map.png'],
    ['  site/map.png  ', 'site/map.png'],
    ['/site/map.png', ''],
    ['../secret.png', ''],
    ['site/../../x.png', ''],
    ['site/..', ''],
    ['https://evil.example/map.png', ''],
    ['gs://bucket/map.png', ''],
    ['//evil.example/map.png', ''],
    ['site\\map.png', ''],
    ['C:\\maps\\site.png', ''],
    ['site/map.png?alt=media', ''],
    ['site map.png', ''],
    ['', ''],
    [42, ''],
    [null, ''],
  ])('%j -> %j', (raw, expected) => expect(sanitizeSiteMapPath(raw)).toBe(expected))

  it('a path longer than 200 characters is not silently truncated into a different object', () => {
    const long = 'a/'.repeat(120) + 'map.png'
    const result = sanitizeSiteMapPath(long)
    expect(result === '' || result === long).toBe(true)
  })

  it('sanitizeCrmSettings carries it through, and junk inventory -> empty', () => {
    expect(sanitizeCrmSettings({ inventory: { siteMapPath: 'maps/regal.png' } }).inventory.siteMapPath).toBe('maps/regal.png')
    expect(sanitizeCrmSettings({ inventory: 'maps/regal.png' }).inventory.siteMapPath).toBe('')
  })
})

describe('C4 support contact', () => {
  it.each([
    [{ email: 'help@sterlitee.com', phone: '+91 98450 12345' }, { email: 'help@sterlitee.com', phone: '+91 98450 12345' }],
    [{ email: 'not-an-email', phone: '(080) 1234-5678' }, { email: '', phone: '(080) 1234-5678' }],
    [{ email: 'a@b', phone: 'call me' }, { email: '', phone: '' }],
    [{ email: 'a b@c.com', phone: '98450<script>' }, { email: '', phone: '' }],
    [{ email: 42, phone: 98450 }, { email: '', phone: '' }],
    [undefined, { email: '', phone: '' }],
  ])('%j -> %j', (raw, expected) => expect(sanitizeSupport(raw)).toEqual(expected))

  it('javascript: and mailto: style values are not accepted as email', () => {
    expect(sanitizeSupport({ email: 'javascript:alert(1)//@x.com' }).email).not.toMatch(/^javascript:/)
  })
})

describe('C4 whole document: missing -> defaults', () => {
  it.each([undefined, null, 'x', 5, []])('%j gives the defaults for every new section', raw => {
    const settings = sanitizeCrmSettings(raw)
    expect(settings.validation).toEqual(DEFAULT_CRM_SETTINGS.validation)
    expect(settings.leadViews).toEqual(DEFAULT_CRM_SETTINGS.leadViews)
    expect(settings.inventory).toEqual({ siteMapPath: '', totalLabel: DEFAULT_TOTAL_LABEL })
    expect(settings.support).toEqual({ email: '', phone: '' })
    expect(settings.lists.cities.map(item => item.id)).toEqual(CITY_IDS)
    expect(settings.forms.leads.config?.required).toBe(true)
  })

  it('DEFAULT_CRM_SETTINGS.lists is a fresh copy, not the frozen reference', () => {
    expect(Object.isFrozen(DEFAULT_CRM_SETTINGS.lists.cities)).toBe(false)
  })
})

describe('C4 lead config required by default', () => {
  it('no settings: config is required on leads', () => {
    expect(DEFAULT_FORMS.leads.config).toEqual({ required: true })
    expect(isFieldRequired(sanitizeForms(undefined), 'leads', 'config', false)).toBe(true)
  })

  it('admin can relax it, and hiding it makes it optional', () => {
    expect(isFieldRequired(sanitizeForms({ leads: { config: { required: false } } }), 'leads', 'config', false)).toBe(false)
    expect(isFieldRequired(sanitizeForms({ leads: { config: { visible: false } } }), 'leads', 'config', false)).toBe(false)
  })

  it('a label-only rule keeps config required', () => {
    const forms = sanitizeForms({ leads: { config: { label: 'BHK' } } })
    expect(forms.leads.config).toEqual({ required: true, label: 'BHK' })
  })

  it('sanitizing does not mutate DEFAULT_FORMS', () => {
    sanitizeForms({ leads: { config: { required: false } } })
    expect(DEFAULT_FORMS.leads.config).toEqual({ required: true })
  })

  it('exec stays required (locked) whatever is stored', () => {
    expect(isFieldRequired(sanitizeForms({ leads: { exec: { required: false, visible: false } } }), 'leads', 'exec', true)).toBe(true)
  })
})

describe('C4 permissions ownOnlyRoles / crmReadRoles', () => {
  it('stored lists are kept', () => {
    const permissions = sanitizePermissions({ ownOnlyRoles: ['executive', 'manager'], crmReadRoles: ['manager'] })
    expect(permissions.ownOnlyRoles).toEqual(['executive', 'manager'])
    expect(permissions.crmReadRoles).toContain('manager')
  })

  it('admin is always in crmReadRoles, even when the stored list is empty or omits it', () => {
    expect(sanitizePermissions({ crmReadRoles: [] }).crmReadRoles).toContain('admin')
    expect(sanitizePermissions({ crmReadRoles: ['manager'] }).crmReadRoles).toEqual(expect.arrayContaining(['admin', 'manager']))
  })

  it('admin is never own-only', () => {
    expect(sanitizePermissions({ ownOnlyRoles: ['admin', 'executive'] }).ownOnlyRoles).toEqual(['executive'])
  })

  it('missing -> defaults (executive own-only)', () => {
    const permissions = sanitizePermissions(undefined)
    expect(permissions.ownOnlyRoles).toEqual(['executive'])
    expect(permissions.crmReadRoles).toContain('admin')
  })

  it('no duplicate admin in crmReadRoles', () => {
    const roles = sanitizePermissions({ crmReadRoles: ['admin', 'admin', 'manager'] }).crmReadRoles
    expect(roles.filter(role => role === 'admin')).toHaveLength(1)
  })
})
