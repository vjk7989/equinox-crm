import { createElement, type ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))

import { ROLES } from '../auth/roles'
import { CrmContext, type CrmValue } from '../crm/context'
import { CrmSettingsContext, DEFAULT_CRM_SETTINGS } from '../crm/crmSettings'
import { DEFAULT_STATUSES } from '../crm/leadStatuses'
import { DEFAULT_WHATSAPP_CONFIG } from '../crm/templates'
import { LeadStatuses } from './LeadStatuses'
import { Templates } from './Templates'

const none = () => undefined
const html = (screen: ReactElement, roleId: string, settingsRoles = DEFAULT_CRM_SETTINGS.security.settingsRoles) => {
  const role = ROLES.find(item => item.id === roleId) ?? { ...ROLES[1], id: roleId, create: [] }
  const crm = { statuses: DEFAULT_STATUSES, groups: [], dealStageRules: {}, templates: [], whatsappConfig: DEFAULT_WHATSAPP_CONFIG, role, user: { email: 'a@x.com', name: 'A' }, visits: [], staffNames: [], notify: none, isAdmin: roleId === 'admin' } as unknown as CrmValue
  const settings = { ...DEFAULT_CRM_SETTINGS, security: { ...DEFAULT_CRM_SETTINGS.security, settingsRoles } }
  return renderToStaticMarkup(createElement(CrmSettingsContext.Provider, { value: settings }, createElement(CrmContext.Provider, { value: crm }, screen)))
}
const statusesOpen = (role: string, roles?: { templates: string[]; leadStatuses: string[] }) => !html(createElement(LeadStatuses, { leads: [], onChange: none, onReassign: none }), role, roles).includes('You can view the lead statuses')
const templatesOpen = (role: string, roles?: { templates: string[]; leadStatuses: string[] }) => /<span class="ds-btn-label">New<\/span>/.test(html(createElement(Templates, { onChange: none, onSettingsChange: none }), role, roles))

describe('who may edit, with default settings', () => {
  it.each([['admin', true, true], ['manager', true, false], ['executive', false, false], ['accounts', false, false], ['custom-role', false, false]])('%s: templates %s, lead statuses %s', (role, templates, statuses) => {
    expect(templatesOpen(role)).toBe(templates)
    expect(statusesOpen(role)).toBe(statuses)
  })
})
describe('who may edit, after the admin changes it', () => {
  it('admin is never locked out, and each list opens its own screen only', () => {
    expect([templatesOpen('admin', { templates: [], leadStatuses: [] }), statusesOpen('admin', { templates: [], leadStatuses: [] })]).toEqual([true, true])
    expect(templatesOpen('manager', { templates: [], leadStatuses: ['manager'] })).toBe(false)
    expect(statusesOpen('manager', { templates: [], leadStatuses: ['manager'] })).toBe(true)
    expect(statusesOpen('manager', { templates: ['manager'], leadStatuses: [] })).toBe(false)
  })
})
