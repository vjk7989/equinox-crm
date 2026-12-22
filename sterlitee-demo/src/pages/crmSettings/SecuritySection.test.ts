import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SECURITY } from '../../../functions/src/security/securitySettingsLib'
import { DEFAULT_CRM_SETTINGS } from '../../crm/crmSettings'
import { groupSections } from './navGroups'
import { SecuritySection, securityErrors, setExportRole } from './SecuritySection'
import { SECTIONS } from '../CrmSettings'

vi.mock('../../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))

const roles = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }, { id: 'site-head', label: 'Site head' }, { id: 'gre-desk', label: 'Desk' }]
const html = (isAdmin: boolean) => renderToStaticMarkup(createElement(SecuritySection, { settings: DEFAULT_CRM_SETTINGS, save: () => undefined, notify: () => undefined, roles, isAdmin }))

describe('security section', () => {
  it('is registered once under Access and forms', () => {
    expect(SECTIONS.filter(section => section.id === 'security')).toHaveLength(1)
    expect(groupSections(SECTIONS, '').find(group => group.heading === 'Access and forms')?.items.map(item => item.id)).toContain('security')
  })

  it('is for admins only', () => {
    expect(html(false)).not.toContain('input')
  })

  it('lists live custom roles, never admin, and hides no phone numbers by default', () => {
    const out = html(true)
    expect(out).toContain('Site head')
    expect(out).not.toContain('>Admin<')
    // The desk can be offered phone hiding only; every other list leaves it out.
    expect(out.split('aria-label="Hide phone numbers"')[0]).not.toContain('>Desk<')
    expect(out.split('aria-label="Hide phone numbers"')[1].split('</div>')[0]).toContain('>Desk<')
    expect(out.split('aria-label="Hide phone numbers"')[1].split('</div>').slice(1).join('</div>')).not.toContain('>Desk<')
    expect(out).toContain('value="30"')
    expect(out).toContain('value="12"')
    expect(out).toContain('not a data block')
    const masked = out.split('aria-label="Hide phone numbers"')[1].split('</div>')[0]
    expect(masked).not.toContain('checked')
  })

  // A static render runs no effects, so this is the state while the marker is loading or unreadable.
  it('keeps team-only roles disabled until the records are prepared, and no other list', () => {
    const out = html(true)
    const group = (label: string) => out.split(`aria-label="${label}"`)[1].split('</div>')[0]
    expect(group('Team-only records')).toContain('disabled=""')
    expect(group('Hide phone numbers')).not.toContain('disabled')
    expect(out).toContain('Existing records need to be prepared first.')
  })

  it('keeps an export entry only while a role is unticked', () => {
    const all = ['manager', 'site-head']
    const limited = setExportRole({ 'call-logs': [] }, 'leads', 'manager', false, all)
    expect(limited).toEqual({ 'call-logs': [], leads: ['site-head'] })
    expect(setExportRole(limited, 'leads', 'manager', true, all)).toEqual({ 'call-logs': [] })
  })

  it('refuses to save an empty or out of range number', () => {
    expect(securityErrors(DEFAULT_SECURITY)).toEqual([])
    expect(securityErrors({ ...DEFAULT_SECURITY, idleMinutes: NaN, maxHours: 500 })).toHaveLength(2)
  })
})
