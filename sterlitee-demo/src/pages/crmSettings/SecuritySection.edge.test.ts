import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, textOf } from '../../auth/miniRender.testutil'

type Watch = { path: string; max?: number; next: (snapshot: unknown) => void; error: () => void; off: ReturnType<typeof vi.fn> }
const remote = vi.hoisted(() => ({ watches: [] as unknown[] }))
vi.mock('react', async original => (await import('../../auth/miniRender.testutil')).miniHooks(await original<typeof import('react')>()))
vi.mock('../../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/firestore', async original => ({
  ...(await original<typeof import('firebase/firestore')>()),
  doc: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }), collection: (_db: unknown, path: string) => ({ path }),
  orderBy: () => ({}), limit: (max: number) => ({ max }), query: (source: object, ...parts: object[]) => Object.assign({}, source, ...parts),
  onSnapshot: (source: object, next: unknown, error: unknown) => { const off = vi.fn(); remote.watches.push({ ...source, next, error, off }); return off },
}))

import { DEFAULT_SECURITY, securitySettings } from '../../../functions/src/security/securitySettingsLib'
import { ROLES } from '../../auth/roles'
import { DEFAULT_CRM_SETTINGS, sanitizeCrmSettings, type CrmSettings } from '../../crm/crmSettings'
import { SecuritySection, setExportRole } from './SecuritySection'

const watches = remote.watches as Watch[]
const roles = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }, { id: 'executive', label: 'Executive' }, { id: 'site-head', label: 'Site head' }, { id: 'gre-desk', label: 'Desk' }]
const save = vi.fn()
let settings: CrmSettings
const open = (isAdmin: boolean | undefined = true) => mount(() => createElement(SecuritySection, { settings, save, notify: vi.fn(), roles, isAdmin }))
type View = ReturnType<typeof open>
const audit = () => watches.filter(item => item.path === 'settings_audit')
const marker = () => watches.find(item => item.path === 'migrations/m20-visible-to')!
const box = (view: View, group: string, role: string) => {
  const found = view.find(host => host.props['aria-label'] === group)[0]
  const label = found.children.find(child => textOf(child) === role)
  if (!label || typeof label === 'string') throw new Error(`no ${role} in ${group}`)
  return label.children[0] as unknown as { props: { checked: boolean; disabled?: boolean; onChange: (event: unknown) => void } }
}
const tick = (view: View, group: string, role: string, checked: boolean) => { box(view, group, role).props.onChange({ target: { checked } }); view.refresh() }
const type = (view: View, label: string, value: string) => { const host = view.find(item => item.type === 'label' && textOf(item).startsWith(label))[0].children[1] as unknown as { props: { onChange: (event: unknown) => void } }; host.props.onChange({ target: { value } }); view.refresh() }
const saveOnto = (view: View, current: CrmSettings = settings) => { view.click(view.button('Save')); return (save.mock.calls.slice(-1)[0][0] as (value: CrmSettings) => CrmSettings)(current) }

beforeEach(() => { watches.length = 0; save.mockReset(); settings = structuredClone(DEFAULT_CRM_SETTINGS) })

describe('stored values', () => {
  it.each([undefined, null, 'x', 5, [], { security: null }, { security: [] }, { security: 'x' }, { security: { idleMinutes: '30', maxHours: null, exportRoles: [], settingsRoles: 'x', maskedRoles: 'manager', deskTimeout: 'true' } }])('junk (%j) falls back to the defaults', raw => {
    expect(sanitizeCrmSettings(raw).security).toEqual(DEFAULT_SECURITY)
  })
  it.each([['idleMinutes', 1, 1440, 30], ['maxHours', 1, 168, 12], ['exportPerHour', 0, 1000, 20], ['exportAlertRows', 0, 1_000_000, 500]] as const)('%s keeps %i to %i and nothing outside', (key, low, high, fallback) => {
    const read = (value: unknown) => sanitizeCrmSettings({ security: { [key]: value } }).security[key]
    expect([low, high].map(read)).toEqual([low, high])
    expect([low - 1, high + 1, low + 0.5, NaN, Infinity, String(low)].map(read)).toEqual(Array(6).fill(fallback))
  })
  it('editing a returned default never changes the defaults', () => {
    securitySettings({}).settingsRoles.templates.push('executive')
    expect(DEFAULT_SECURITY.settingsRoles.templates).toEqual(['manager'])
  })
})

describe('the form', () => {
  it.each([false, undefined])('isAdmin %s: no form and no reads', isAdmin => {
    const view = mount(() => createElement(SecuritySection, { settings, save, notify: vi.fn(), roles, isAdmin }))
    expect(view.text()).toBe('Only an admin can change security settings.')
    expect(watches).toHaveLength(0)
  })
  it('saves one change and keeps every other group and every other CRM setting', () => {
    settings.security = securitySettings({ idleMinutes: 45, maxHours: 9, deskTimeout: true, exportRoles: { leads: ['manager'] }, exportPerHour: 7, exportAlertRows: 9, maskedRoles: ['executive'], teamOnlyRoles: ['manager'], settingsRoles: { templates: ['site-head'], leadStatuses: ['manager'] } })
    const view = open()
    expect(view.button('Save').props.disabled).toBe(true)
    type(view, 'Longest session', '10')
    const current = { ...settings, support: { email: 'new@x.com', phone: '1' } } as CrmSettings
    expect(saveOnto(view, current)).toEqual({ ...current, security: { ...settings.security, maxHours: 10 } })
  })
  it('edits in two groups are saved together', () => {
    const view = open()
    tick(view, 'Hide phone numbers', 'Executive', true)
    tick(view, 'Edit lead statuses', 'Manager', true)
    tick(view, 'Edit templates', 'Manager', false)
    expect(saveOnto(view).security).toEqual({ ...DEFAULT_SECURITY, maskedRoles: ['executive'], settingsRoles: { templates: [], leadStatuses: ['manager'] } })
  })
  it.each(['', '0', '1441', '2.5', '-3'])('idle minutes %j blocks Save', value => {
    const view = open()
    type(view, 'Sign out after idle', value)
    expect(view.button('Save').props.disabled).toBe(true)
    expect(view.text()).toContain('Enter a whole number')
  })
  it('a change saved elsewhere reaches the form', () => {
    const view = open()
    settings = { ...settings, security: { ...DEFAULT_SECURITY, maskedRoles: ['manager'] } }
    view.refresh()
    expect(box(view, 'Hide phone numbers', 'Manager').props.checked).toBe(true)
  })
  it('exports: unticking one role limits that dataset only; ticking it back removes the entry', () => {
    const view = open()
    tick(view, 'Leads export', 'Executive', false)
    expect(box(view, 'Call logs export', 'Executive').props.checked).toBe(true)
    expect(saveOnto(view).security.exportRoles).toEqual({ leads: ['manager', 'site-head'] })
    tick(view, 'Leads export', 'Executive', true)
    expect(view.button('Save').props.disabled).toBe(true)
  })
  it('exports: every role can be shut out, and a deleted role in the list does no harm', () => {
    expect(setExportRole({ leads: ['manager'] }, 'leads', 'manager', false, ['manager', 'executive'])).toEqual({ leads: [] })
    expect(setExportRole({ leads: ['gone', 'manager'] }, 'leads', 'executive', true, ['manager', 'executive'])).toEqual({})
  })
})

describe('team-only roles wait for the marker', () => {
  const locked = (view: View) => Boolean(box(view, 'Team-only records', 'Manager').props.disabled)
  it('opens when the marker exists and closes again when it goes or cannot be read', () => {
    const view = open()
    expect(locked(view)).toBe(true)
    marker().next({ exists: () => false }); view.refresh()
    expect(locked(view)).toBe(true)
    marker().next({ exists: () => true }); view.refresh()
    expect(locked(view)).toBe(false)
    expect(view.text()).not.toContain('Existing records need to be prepared first')
    marker().error(); view.refresh()
    expect(locked(view)).toBe(true)
  })
  it('leaves no listener behind', () => {
    const view = open()
    view.unmount()
    expect(watches.every(item => item.off.mock.calls.length === 1)).toBe(true)
  })
})

describe('recent changes', () => {
  const row = (id: number, extra: object = {}) => ({ id: `r${id}`, data: () => ({ at: '2026-12-22T08:00:00Z', by: 'a@x.com', doc: 'crm_settings', path: `path${id}`, before: null, after: '1', ...extra }) })
  const show = (view: View, docs: object[]) => { audit().slice(-1)[0].next({ docs }); view.refresh() }
  const many = (count: number) => Array.from({ length: count }, (_, index) => row(index))
  it('empty', () => {
    const view = open()
    expect(view.text()).not.toContain('No changes recorded yet.')
    show(view, [])
    expect(view.text()).toContain('No changes recorded yet.')
  })
  it('an error offers Retry, which reads again', () => {
    const view = open()
    audit()[0].error(); view.refresh()
    expect(view.text()).toContain('Could not load the changes.')
    view.click(view.button('Retry'))
    expect(audit()).toHaveLength(2)
    expect(audit()[0].off).toHaveBeenCalled()
    show(view, many(1))
    expect(view.text()).toContain('CRM settings: path0')
    expect(view.text()).not.toContain('Could not load')
  })
  it('loads 50 at a time and stops when there are no more', () => {
    const view = open()
    expect(audit()[0].max).toBe(50)
    show(view, many(49))
    expect(view.button('Load more')).toBeUndefined()
    show(view, many(50))
    view.click(view.button('Load more'))
    expect(audit().slice(-1)[0].max).toBe(100)
    show(view, many(73))
    expect(view.text()).toContain('path72')
    expect(view.button('Load more')).toBeUndefined()
  })
  it('shows capped events, unknown documents and long values', () => {
    const view = open()
    show(view, [row(1, { path: '(capped)', skipped: 12, after: null }), row(2, { doc: 'other_doc' }), row(3, { before: 'y'.repeat(2000) })])
    expect(view.text()).toContain('12 more changes not recorded')
    expect(view.text()).toContain('other_doc: path2')
    expect(view.find(host => host.type === 'details').length).toBeGreaterThan(0)
  })
})

describe('who may edit templates and lead statuses by default', () => {
  it.each([['templates', 'templates'], ['lead-statuses', 'leadStatuses']] as const)('%s: the same roles as before', (page, key) => {
    const before = ROLES.filter(role => role.create.includes(page)).map(role => role.id)
    const now = ROLES.filter(role => role.id === 'admin' || DEFAULT_SECURITY.settingsRoles[key].includes(role.id)).map(role => role.id)
    expect(now).toEqual(before)
    expect(now).toEqual(key === 'templates' ? ['admin', 'manager'] : ['admin'])
  })
})
