import { DEFAULT_MARKETING } from '../../functions/src/marketing/mktLib'
import { DEFAULT_SECURITY } from '../../functions/src/security/securitySettingsLib'
import { DEFAULT_PARTNERS } from '../../functions/src/partners/partnerSettingsLib'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import { DEFAULT_SCHEDULING } from '../../functions/src/crm/schedulingLib'
import { DEFAULT_GOOGLE_ADS } from '../../functions/src/googleAdsLib'
import { DEFAULT_WEBSITE } from '../../functions/src/websiteLib'
import { DEFAULT_FINANCE } from '../../functions/src/crm/financeSettingsLib'
import { DEFAULT_PERMISSIONS } from '../auth/roles'
import { DEFAULT_CALL_OUTCOMES, DEFAULT_FOLLOW_UP_SHORTCUTS, CRM_SETTINGS_SPEC, DEFAULT_CRM_SETTINGS, DEFAULT_LEAD_VIEWS, DEFAULT_TELEPHONY, sanitizeCrmSettings, sanitizeTelephony, sanitizeLeadViews, sanitizeSiteMapPath, sanitizeSupport, sanitizeValidation } from './crmSettings'
import { DEFAULT_META } from '../../functions/src/metaLib'
import { DEFAULT_WHATSAPP } from '../../functions/src/waSettings'
import { DEFAULT_MAIL } from '../../functions/src/mailSettings'
import { DEFAULT_WA_BOT } from '../../functions/src/waBotLib'
import { DEFAULT_META_MANAGE } from '../../functions/src/metaManageDefaults'
import { DEFAULT_DASHBOARD } from './dashboardSettings'
import { DEFAULT_FIELD_DEFS } from '../../functions/src/crm/customFieldsLib'
import { DEFAULT_HISTORY } from '../../functions/src/crm/leadTriggersLib'
import { DEFAULT_ASSIGN } from '../../functions/src/crm/assignLib'
import { DEFAULT_ESCALATION } from '../../functions/src/crm/notifyLib'
import { DEFAULT_SCORING } from '../../functions/src/crm/scoringLib'
import { DEFAULT_APPROVALS } from '../../functions/src/crm/approvalsLib'
import { DEFAULT_INVENTORY_CONTROLS } from '../../functions/src/crm/unitControlsLib'
import { DEFAULT_VILLA_TYPES } from '../../functions/src/crm/villaTypesLib'
import { DEFAULT_GRE } from '../../functions/src/crm/greLib'
import { DEFAULT_ENTITY } from '../../functions/src/crm/entityLib'
import { DEFAULT_BOOKINGS } from '../../functions/src/crm/bookingSettingsLib'
import { DEFAULT_FORMS } from './formSettings'

const withoutTags = <TDef extends { id: string }>(defs: TDef[]): TDef[] => defs.filter(def => def.id !== 'tags') // built-in tag fields: tags.oa3.test.ts
const tagFields = <TDef extends { id: string }>(defs: TDef[]): TDef[] => defs.filter(def => def.id === 'tags')

const { DEFAULT_TASK_SETTINGS } = await import('../../functions/src/tasks/taskSettingsLib')

describe('CRM settings aggregator', () => {
  it('defaults are every section default', () => {
    expect(DEFAULT_CRM_SETTINGS).toEqual({
      lists: DEFAULT_LISTS, entities: [{ ...DEFAULT_ENTITY, numbering: {} }], projectMeta: {}, bookings: DEFAULT_BOOKINGS, scheduling: DEFAULT_SCHEDULING, googleAds: DEFAULT_GOOGLE_ADS, website: DEFAULT_WEBSITE, meta: DEFAULT_META, whatsapp: DEFAULT_WHATSAPP, waBot: DEFAULT_WA_BOT, mail: DEFAULT_MAIL, metaManage: DEFAULT_META_MANAGE, permissions: DEFAULT_PERMISSIONS, gre: DEFAULT_GRE,
      forms: DEFAULT_FORMS, fields: [...DEFAULT_FIELD_DEFS, ...tagFields(DEFAULT_CRM_SETTINGS.fields)], history: DEFAULT_HISTORY, dashboard: DEFAULT_DASHBOARD, system: { crmBaseUrl: 'https://regal-park-crm.web.app' },
      validation: { phoneLength: 10, countryCode: '91' }, leadViews: DEFAULT_LEAD_VIEWS, inventory: { siteMapPath: '', totalLabel: 'Total Villas' }, support: { email: '', phone: '' }, telephony: DEFAULT_TELEPHONY,
      scoring: DEFAULT_SCORING, escalation: DEFAULT_ESCALATION, assignment: DEFAULT_ASSIGN,
      approvals: DEFAULT_APPROVALS, inventoryControls: DEFAULT_INVENTORY_CONTROLS, villaTypes: DEFAULT_VILLA_TYPES,
      callOutcomes: DEFAULT_CALL_OUTCOMES, followUpShortcuts: DEFAULT_FOLLOW_UP_SHORTCUTS, finance: DEFAULT_FINANCE, commission: DEFAULT_CRM_SETTINGS.commission, security: DEFAULT_SECURITY, partners: DEFAULT_PARTNERS, marketing: DEFAULT_MARKETING, tasks: DEFAULT_TASK_SETTINGS,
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

  it('custom fields: absent or damaged gives the seeded defaults, a saved array (even empty) is the admin\'s own set', () => {
    expect(withoutTags(sanitizeCrmSettings({ fields: 'x' }).fields)).toEqual(DEFAULT_FIELD_DEFS)
    expect(withoutTags(sanitizeCrmSettings({ fields: [] }).fields)).toEqual([])
    const kept = withoutTags(sanitizeCrmSettings({ fields: [{ id: 'villaFacing', entity: 'units', label: 'Facing', type: 'text' }, { id: 'bad id' }] }).fields)
    expect(kept.map(def => def.id)).toEqual(['villaFacing'])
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

describe('C4 settings: validation, lead views, site map, support, permissions', () => {
  it('phone validation falls back to 10 digits and 91', () => {
    expect(sanitizeValidation(undefined)).toEqual({ phoneLength: 10, countryCode: '91' })
    expect(sanitizeValidation({ phoneLength: 12, countryCode: '+44' })).toEqual({ phoneLength: 12, countryCode: '44' })
    expect(sanitizeValidation({ phoneLength: 2, countryCode: 'abc' })).toEqual({ phoneLength: 10, countryCode: '91' })
  })

  it('lead views keep the built-ins, clip labels and default to visible', () => {
    expect(sanitizeLeadViews(undefined)).toEqual(DEFAULT_LEAD_VIEWS)
    const views = sanitizeLeadViews({ overdue: { label: 'x'.repeat(60), visible: false }, ghost: { label: 'no' } })
    expect(views.overdue).toEqual({ label: 'x'.repeat(40), visible: false })
    expect(Object.keys(views)).toEqual(['my-leads', 'new-today', 'overdue', 'visited-week', 'neglected', 'reactivation', 'data-issues', 'gre-desk'])
  })

  it('site map path must be a safe Storage path', () => {
    expect(sanitizeSiteMapPath('inventory/sitemap.png')).toBe('inventory/sitemap.png')
    expect(sanitizeSiteMapPath('../secret')).toBe('')
    expect(sanitizeSiteMapPath('/abs')).toBe('')
    expect(sanitizeSiteMapPath('a b')).toBe('')
  })

  it('support contact drops an invalid email or phone', () => {
    expect(sanitizeSupport({ email: 'help@x.com', phone: '+91 80 1234' })).toEqual({ email: 'help@x.com', phone: '+91 80 1234' })
    expect(sanitizeSupport({ email: 'nope', phone: 'call me' })).toEqual({ email: '', phone: '' })
  })

  it('the settings document carries the new sections and falls back when missing', () => {
    const settings = sanitizeCrmSettings({ validation: { phoneLength: 11 }, support: { email: 'a@b.co' } })
    expect(settings.validation.phoneLength).toBe(11)
    expect(settings.support.email).toBe('a@b.co')
    expect(settings.inventory.siteMapPath).toBe('')
    expect(settings.permissions.ownOnlyRoles).toEqual(['executive'])
    expect(settings.permissions.crmReadRoles).toEqual(['admin', 'manager', 'executive', 'accounts'])
  })

  it('admin always stays in crmReadRoles', () => {
    expect(sanitizeCrmSettings({ permissions: { crmReadRoles: ['manager'] } }).permissions.crmReadRoles).toEqual(['admin', 'manager'])
  })

  it('cities and budget ranges are seeded lists', () => {
    expect(DEFAULT_CRM_SETTINGS.lists.cities.map(item => item.id)).toEqual(['Electronic City', 'Bengaluru', 'Hosur', 'Sarjapur', 'Attibele', 'Chandapura', 'HSR Layout', 'Bommanahalli', 'Other'])
    expect(DEFAULT_CRM_SETTINGS.lists.budgetRanges.map(item => item.id)).toEqual(['Under ₹50L', '₹50L–1Cr', '₹1–1.5Cr', '₹1.5–2Cr', '₹2Cr+'])
    expect(sanitizeCrmSettings({}).lists.cities).toHaveLength(9)
  })
})

describe("sanitizeTelephony", () => {
  it.each([undefined, null, "x", [], {}])("%p gives the defaults", raw => expect(sanitizeTelephony(raw)).toEqual(DEFAULT_TELEPHONY))
  it("keeps valid 10-digit agents (normalising +91), lowercases emails, drops bad numbers", () => {
    const result = sanitizeTelephony({ enabled: true, agents: { "A@x.com": "9876543210", "b@x.com": "9876543210", "c@x.com": "12345", "d@x.com": 9876543211, "e@x.com": "9000000001" } })
    expect(result.enabled).toBe(true)
    expect(result.agents).toEqual({ "a@x.com": "9876543210", "b@x.com": "9876543210", "d@x.com": "9876543211", "e@x.com": "9000000001" })
  })
  it("clamps options and falls back on junk", () => {
    const result = sanitizeTelephony({ inbound: { createLeads: false, source: "  ", project: "P" }, missedCallTask: { enabled: false, dueInHours: 0 }, recordingsVisibleTo: "managers" })
    expect(result.inbound).toEqual({ createLeads: false, source: "IVR", project: "P", status: "pre-fresh" })
    expect(result.missedCallTask).toEqual({ enabled: false, dueInHours: 1 })
    expect(result.recordingsVisibleTo).toBe("managers")
    expect(sanitizeTelephony({ recordingsVisibleTo: "x" }).recordingsVisibleTo).toBe("team")
  })
})
