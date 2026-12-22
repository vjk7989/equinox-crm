import { describe, expect, it } from 'vitest'
import { DEFAULT_SECURITY, securitySettings } from '../../functions/src/security/securitySettingsLib'
import { CRM_SETTINGS_SPEC, DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'
import { notificationHash, notificationLabel, parseNotification } from './notifications'

const good = { idleMinutes: 5, maxHours: 24, deskTimeout: true, exportRoles: { leads: ['manager'], 'meta-ads': [] }, exportPerHour: 3, exportAlertRows: 9, maskedRoles: ['executive'], teamOnlyRoles: ['manager'], settingsRoles: { templates: [], leadStatuses: ['executive'] } }
const junk = { idleMinutes: -1, maxHours: '12', deskTimeout: 1, exportRoles: { leads: 'x', 'a b': [] }, exportPerHour: 1.5, maskedRoles: {}, teamOnlyRoles: [null, 'manager'], settingsRoles: 7 }

describe('security settings on the client', () => {
  it('matches the server sanitizer on good, missing and junk input', () => {
    for (const security of [good, undefined, null, 'x', [], {}, junk]) expect(sanitizeCrmSettings({ security }).security).toEqual(securitySettings(security))
    expect(sanitizeCrmSettings(undefined).security).toEqual(DEFAULT_SECURITY)
    expect(DEFAULT_CRM_SETTINGS.security).toEqual(DEFAULT_SECURITY)
  })

  it('survives a save of another section', () => {
    const loaded = sanitizeCrmSettings({ security: good })
    const saved = CRM_SETTINGS_SPEC.toRemote({ ...loaded, support: { email: 'a@x.com', phone: '' } })
    expect(sanitizeCrmSettings(saved).security).toEqual(good)
  })

  it('opens the security settings from an export alert', () => {
    const item = parseNotification('n', { kind: 'export_alert', leadId: '' })
    expect(notificationHash(item)).toBe('#/settings/crm/security')
    expect(notificationLabel(item)).toBe('Large export')
  })
})
