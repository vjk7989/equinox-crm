import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import { DEFAULT_SCHEDULING } from '../../functions/src/crm/schedulingLib'
import { DEFAULT_GOOGLE_ADS } from '../../functions/src/googleAdsLib'
import { DEFAULT_WEBSITE } from '../../functions/src/websiteLib'
import { DEFAULT_PERMISSIONS } from '../auth/roles'
import { CRM_SETTINGS_SPEC, DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'
import { DEFAULT_DASHBOARD } from './dashboardSettings'
import { DEFAULT_FORMS } from './formSettings'

describe('CRM settings aggregator', () => {
  it('defaults are every section default', () => {
    expect(DEFAULT_CRM_SETTINGS).toEqual({
      lists: DEFAULT_LISTS, scheduling: DEFAULT_SCHEDULING, googleAds: DEFAULT_GOOGLE_ADS, website: DEFAULT_WEBSITE, permissions: DEFAULT_PERMISSIONS,
      forms: DEFAULT_FORMS, dashboard: DEFAULT_DASHBOARD, system: { crmBaseUrl: 'https://regal-park-crm.web.app' },
    })
  })

  it.each([undefined, null, 'x', [], {}])('fromRemote(%p) equals the defaults (no document = today\'s CRM)', raw => {
    expect(CRM_SETTINGS_SPEC.fromRemote(raw)).toEqual(DEFAULT_CRM_SETTINGS)
  })

  it('a damaged section falls back alone; the others keep their values', () => {
    const result = sanitizeCrmSettings({
      lists: 'broken',
      permissions: { bookingRoles: ['manager', 'executive'] },
      dashboard: { targets: { bookings: 10 } },
      forms: 42,
      scheduling: { kinds: { call: { label: 'Phone' } } },
    })
    expect(result.lists).toEqual(DEFAULT_LISTS)
    expect(result.forms).toEqual(DEFAULT_FORMS)
    expect(result.permissions.bookingRoles).toEqual(['manager', 'executive'])
    expect(result.dashboard.targets.bookings).toBe(10)
    expect(result.scheduling.kinds.call.label).toBe('Phone')
    expect(result.googleAds).toEqual(DEFAULT_GOOGLE_ADS)
  })

  it('crmBaseUrl edited under System is copied into scheduling (the server reads it there)', () => {
    const result = sanitizeCrmSettings({ system: { crmBaseUrl: 'https://crm.sterlitee.com/' }, scheduling: { crmBaseUrl: 'https://old.example.com' } })
    expect(result.system.crmBaseUrl).toBe('https://crm.sterlitee.com')
    expect(result.scheduling.crmBaseUrl).toBe('https://crm.sterlitee.com')
  })

  it('with no System value, scheduling\'s URL is used for both', () => {
    const result = sanitizeCrmSettings({ scheduling: { crmBaseUrl: 'https://crm.sterlitee.com' } })
    expect([result.system.crmBaseUrl, result.scheduling.crmBaseUrl]).toEqual(['https://crm.sterlitee.com', 'https://crm.sterlitee.com'])
  })

  it('an invalid System URL falls back to the default in both places', () => {
    const result = sanitizeCrmSettings({ system: { crmBaseUrl: 'http://insecure.example.com' }, scheduling: { crmBaseUrl: 'https://crm.sterlitee.com' } })
    expect([result.system.crmBaseUrl, result.scheduling.crmBaseUrl]).toEqual(['https://regal-park-crm.web.app', 'https://regal-park-crm.web.app'])
  })

  it('round-trips through the spec with version 1', () => {
    const edited = sanitizeCrmSettings({ lists: { sources: [{ id: 'c-paper', label: 'Newspaper' }] }, permissions: { releaseRoles: ['manager'] }, system: { crmBaseUrl: 'https://crm.sterlitee.com' } })
    const remote = CRM_SETTINGS_SPEC.toRemote(edited) as Record<string, unknown>
    expect(remote.version).toBe(1)
    expect(CRM_SETTINGS_SPEC.fromRemote(remote)).toEqual(edited)
  })

  it('the Google Ads key never lives in this document', () => {
    const result = sanitizeCrmSettings({ googleAds: { key: 'secret-key', nextIndex: 3 } }) as unknown as { googleAds: Record<string, unknown> }
    expect(result.googleAds).not.toHaveProperty('key')
    expect(result.googleAds).not.toHaveProperty('nextIndex')
  })
})
