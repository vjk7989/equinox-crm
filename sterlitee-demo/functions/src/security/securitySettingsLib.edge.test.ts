import { describe, expect, it } from 'vitest'
import { DEFAULT_SECURITY, securitySettings } from './securitySettingsLib'

describe('securitySettings edges', () => {
  it.each([undefined, null, 'x', 5, [], [{ idleMinutes: 5 }], {}])('gives the defaults for %j', raw => {
    expect(securitySettings(raw)).toEqual(DEFAULT_SECURITY)
    expect(securitySettings(raw)).toMatchObject({ idleMinutes: 30, maxHours: 12, exportPerHour: 20, exportAlertRows: 500, maskedRoles: [] })
  })

  it.each([
    ['idleMinutes', 1, 1440], ['maxHours', 1, 168], ['exportPerHour', 0, 1000], ['exportAlertRows', 0, 1_000_000],
  ] as const)('%s keeps %i to %i and drops anything outside', (key, min, max) => {
    for (const good of [min, max]) expect(securitySettings({ [key]: good })[key]).toBe(good)
    for (const bad of [min - 1, max + 1, min + 0.5, NaN, Infinity, String(min), null, true]) expect(securitySettings({ [key]: bad })[key]).toBe(DEFAULT_SECURITY[key])
  })

  it('one bad value does not reset the others', () => {
    expect(securitySettings({ idleMinutes: -1, maxHours: 8, exportRoles: { leads: [], deals: 'x' } })).toEqual({ ...DEFAULT_SECURITY, maxHours: 8, exportRoles: { leads: [] } })
  })

  it('cleans role lists and keeps an empty list empty', () => {
    expect(securitySettings({ maskedRoles: ['hr', 'hr', 1, null, 'a/b', ''], settingsRoles: { templates: [] } })).toMatchObject({ maskedRoles: ['hr'], settingsRoles: { templates: [], leadStatuses: [] } })
  })

  it('callers cannot change the defaults', () => {
    securitySettings({}).maskedRoles.push('hr')
    securitySettings({}).settingsRoles.templates.push('hr')
    securitySettings({}).exportRoles.leads = []
    expect(securitySettings({})).toMatchObject({ maskedRoles: [], exportRoles: {}, settingsRoles: { templates: ['manager'] } })
  })
})
