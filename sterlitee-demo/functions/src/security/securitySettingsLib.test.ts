import { describe, expect, it } from 'vitest'
import { DEFAULT_SECURITY, securitySettings } from './securitySettingsLib'

describe('securitySettings', () => {
  it('gives the defaults when nothing is stored', () => {
    for (const raw of [undefined, null, 'x', [], {}]) expect(securitySettings(raw)).toEqual(DEFAULT_SECURITY)
    expect(DEFAULT_SECURITY.maskedRoles).toEqual([])
  })

  it('keeps valid admin values', () => {
    const stored = { idleMinutes: 5, maxHours: 24, deskTimeout: true, exportRoles: { leads: ['manager'], deals: [] }, exportPerHour: 0, exportAlertRows: 10, maskedRoles: ['executive'], teamOnlyRoles: ['manager'], settingsRoles: { templates: [], leadStatuses: ['executive'] } }
    expect(securitySettings(stored)).toEqual(stored)
  })

  it('falls back on invalid values', () => {
    const result = securitySettings({ idleMinutes: 0, maxHours: '12', deskTimeout: 'yes', exportRoles: { leads: 'manager', 'bad id': ['manager'] }, exportPerHour: 2.5, exportAlertRows: -1, maskedRoles: 'executive', teamOnlyRoles: [1, 'a b', 'manager', 'manager'], settingsRoles: { templates: null } })
    expect(result).toEqual({ ...DEFAULT_SECURITY, teamOnlyRoles: ['manager'] })
  })
})
