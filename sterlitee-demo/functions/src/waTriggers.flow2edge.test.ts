import { beforeEach, describe, expect, it } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { type TemplateLite, type Trigger } from './waTriggerLib'
import { isCpLead, onCallMissed, onDealStageChanged, onLeadCreated, onLeadStatusChanged, onVisitCreated } from './waTriggers'

// Edge cases for B4 (missed-call trigger, CP rule, brand centre, consent), written from the plan's AC only.
type Data = Record<string, unknown>
const docs = new Map<string, Data>()
const snap = (path: string) => ({ id: path.split('/').pop(), exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
const db = {
  doc: (path: string) => ({
    get: async () => snap(path),
    create: async (data: Data) => {
      if (docs.has(path)) throw new Error('ALREADY_EXISTS')
      docs.set(path, structuredClone(data))
    },
  }),
} as unknown as Firestore

const NOW = Date.parse('2026-12-20T06:00:00Z')
const tpl = (id: string, category: 'Marketing' | 'Utility', triggers: Trigger[], extra: Partial<TemplateLite> = {}): TemplateLite => ({ id, name: id, channel: 'whatsapp', body: 'Hi {{first_name}}, welcome to {{project}} again', api: { enabled: true, name: `n_${id}`, language: 'en', category }, triggers, ...extra })
const mail = (id: string, triggers: Trigger[]): TemplateLite => ({ id, name: id, channel: 'email', subject: 'Hello', body: 'Dear {{name}}, welcome to {{project}} again', triggers })
const NEW: Trigger = { id: 'n', kind: 'new_lead', source: '' }
const CPREG: Trigger = { id: 'c', kind: 'cp_registration' }
const MISSED: Trigger = { id: 'm', kind: 'missed_call' }
const CP_LEAD = { name: 'Asha Rao', phone: '9876543210', project: 'Regal Park', source: 'Channel Partner' }
const DIRECT = { name: 'Ravi Kumar', phone: '9876500000', project: 'Regal Park', source: 'Meta' }
const setup = (templates: TemplateLite[], settings: Data = {}, leadSettings: Data = {}) => {
  docs.set('shared_documents/crm_settings', { doc: { whatsapp: { enabled: true }, mail: { enabled: true }, ...settings } })
  docs.set('shared_documents/templates', { doc: { templates } })
  docs.set('shared_documents/lead_settings', { doc: leadSettings })
}
const keys = (prefix: string) => [...docs.entries()].filter(([path]) => path.startsWith(prefix)).map(([, data]) => String(data.dedupeKey)).sort()
const wa = () => keys('wa_outbox/')
const mails = () => keys('mail_outbox/')

beforeEach(() => docs.clear())
const VISIT: Trigger = { id: 'v', kind: 'site_visit', onScheduled: true }
const item = (prefix: string) => [...docs.entries()].find(([path]) => path.startsWith(prefix))?.[1] as Data | undefined

describe('onCallMissed edges', () => {
  const call = { status: 'missed', direction: 'inbound', leadId: 'L1' }
  beforeEach(() => {
    docs.set('crm_leads/L1', DIRECT)
    setup([tpl('w', 'Utility', [MISSED]), mail('e', [MISSED])])
  })
  it.each([
    ['deleted doc (no after)', { status: 'ringing' }, undefined],
    ['missed -> missed with other fields changed', { ...call }, { ...call, durationSec: 0, recordingUrl: 'x' }],
    ['outbound missed', { status: 'ringing' }, { ...call, direction: 'outbound' }],
    ['direction missing', { status: 'ringing' }, { status: 'missed', leadId: 'L1' }],
    ['direction in another case', { status: 'ringing' }, { ...call, direction: 'Inbound' }],
    ['status in another case', { status: 'ringing' }, { ...call, status: 'Missed' }],
    ['no leadId', { status: 'ringing' }, { status: 'missed', direction: 'inbound' }],
    ['empty leadId', { status: 'ringing' }, { ...call, leadId: '' }],
    ['numeric leadId', { status: 'ringing' }, { ...call, leadId: 1 }],
    ['ringing (not yet ended)', undefined, { ...call, status: 'ringing' }],
  ])('%s does nothing', async (_label, before, after) => {
    expect(await onCallMissed(db, 'MC-1', before as Data | undefined, after as Data | undefined, NOW)).toBe(0)
    expect(wa()).toEqual([])
    expect(mails()).toEqual([])
  })
  it('a before doc without any status counts as a transition', async () => {
    expect(await onCallMissed(db, 'MC-1', {}, call, NOW)).toBe(2)
  })
  it('missed -> completed -> missed again on the same call is deduped by the call id', async () => {
    expect(await onCallMissed(db, 'MC-1', { status: 'ringing' }, call, NOW)).toBe(2)
    expect(await onCallMissed(db, 'MC-1', call, { ...call, status: 'completed' }, NOW + 1)).toBe(0)
    expect(await onCallMissed(db, 'MC-1', { ...call, status: 'completed' }, call, NOW + 2)).toBe(0)
    expect(wa()).toEqual(['missed_call:MC-1:w:missed'])
    expect(mails()).toEqual(['missed_call:MC-1:e:missed'])
  })
  it('two deliveries of the same event racing create one item per channel', async () => {
    const results = await Promise.all([onCallMissed(db, 'MC-1', { status: 'ringing' }, call, NOW), onCallMissed(db, 'MC-1', { status: 'ringing' }, call, NOW)])
    expect(results.reduce((sum, value) => sum + value, 0)).toBe(2)
    expect(wa()).toHaveLength(1)
    expect(mails()).toHaveLength(1)
  })
  it('the lead is read from the call leadId and its name fills the body', async () => {
    docs.set('crm_leads/L7', { ...DIRECT, name: 'Meera Iyer' })
    await onCallMissed(db, 'MC-7', undefined, { ...call, leadId: 'L7' }, NOW)
    expect(item('wa_outbox/')).toMatchObject({ leadId: 'L7', template: { params: ['Meera', 'Regal Park'] } })
  })
  it('no missed_call templates: nothing queued', async () => {
    setup([tpl('n', 'Marketing', [NEW])])
    expect(await onCallMissed(db, 'MC-1', undefined, call, NOW)).toBe(0)
  })
  it('a missed_call template with a location header uses the brand centre', async () => {
    setup([tpl('w', 'Utility', [MISSED], { header: { type: 'location' } })], { waBot: { brand: { centre: { name: 'SC', address: 'EC', latitude: '0', longitude: '0' } } } })
    await onCallMissed(db, 'MC-1', undefined, call, NOW)
    expect(item('wa_outbox/')).toMatchObject({ status: 'queued', template: { header: { type: 'location', latitude: 0, longitude: 0 } } })
  })
})

describe('CP rule matrix (rule x category x channel)', () => {
  // new_lead: WA marketing + WA utility (explicit), email defaults to marketing for new_lead; cp_registration on both channels.
  const templates = [tpl('mk', 'Marketing', [NEW]), tpl('ut', 'Utility', [NEW]), mail('em', [NEW]), tpl('reg', 'Marketing', [CPREG]), mail('emreg', [CPREG])]
  it.each([
    ['allow', ['cp_registration:L1:reg:created', 'new_lead:L1:mk:created', 'new_lead:L1:ut:created'], ['cp_registration:L1:emreg:created', 'new_lead:L1:em:created']],
    ['utility_only', ['cp_registration:L1:reg:created', 'new_lead:L1:ut:created'], ['cp_registration:L1:emreg:created']],
    ['block', ['cp_registration:L1:reg:created'], ['cp_registration:L1:emreg:created']],
  ])('%s', async (cpRule, waKeys, mailKeys) => {
    setup(templates, { whatsapp: { enabled: true, cpRule } })
    await onLeadCreated(db, 'L1', CP_LEAD, NOW)
    expect(wa()).toEqual(waKeys)
    expect(mails()).toEqual(mailKeys)
  })
  it('cp_registration is exempt even when its template is marketing, under utility_only and block', async () => {
    for (const cpRule of ['utility_only', 'block']) {
      docs.clear()
      setup([tpl('reg', 'Marketing', [CPREG])], { whatsapp: { enabled: true, cpRule } })
      expect(await onLeadCreated(db, 'L1', CP_LEAD, NOW)).toBe(1)
    }
  })
  it.each([['ALLOW'], ['Block'], [null], [42], ['']])('unknown cpRule %j falls back to utility_only', async cpRule => {
    setup(templates, { whatsapp: { enabled: true, cpRule } })
    await onLeadCreated(db, 'L1', CP_LEAD, NOW)
    expect(wa()).toEqual(['cp_registration:L1:reg:created', 'new_lead:L1:ut:created'])
    expect(mails()).toEqual(['cp_registration:L1:emreg:created'])
  })
  it('the rule still applies to email when WhatsApp is switched off', async () => {
    setup([mail('em', [NEW])], { whatsapp: { enabled: false, cpRule: 'block' } })
    expect(await onLeadCreated(db, 'L1', CP_LEAD, NOW)).toBe(0)
    setup([mail('em', [NEW])], { whatsapp: { enabled: false, cpRule: 'allow' } })
    expect(await onLeadCreated(db, 'L1', CP_LEAD, NOW)).toBe(1)
  })
  it('utility email (lead status) still goes to a CP lead under utility_only, not under block', async () => {
    setup([], { whatsapp: { enabled: true, cpRule: 'utility_only' } }, { statuses: [{ id: 'won', autoEmailTemplateId: 'em' }] })
    docs.set('shared_documents/templates', { doc: { templates: [mail('em', [])] } })
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...CP_LEAD, status: 'won' }, NOW)).toBe(1)
    docs.set('shared_documents/crm_settings', { doc: { whatsapp: { enabled: true, cpRule: 'block' }, mail: { enabled: true } } })
    expect(await onLeadStatusChanged(db, 'L9', { status: 'new' }, { ...CP_LEAD, status: 'won' }, NOW)).toBe(0)
    expect(await onLeadStatusChanged(db, 'L8', { status: 'new' }, { ...DIRECT, status: 'won' }, NOW)).toBe(1)
  })
  it('a deal-stage message reads the lead from the store and applies the rule', async () => {
    setup([], { whatsapp: { enabled: true, cpRule: 'block' } }, { dealStageRules: { Booked: { autoTemplateId: 'ut' } } })
    docs.set('shared_documents/templates', { doc: { templates: [tpl('ut', 'Utility', [])] } })
    docs.set('crm_leads/L1', CP_LEAD)
    docs.set('crm_leads/L2', DIRECT)
    expect(await onDealStageChanged(db, 'D1', { stage: 'Neg' }, { stage: 'Booked', leadId: 'L1', customer: 'Asha Rao' }, NOW)).toBe(0)
    expect(await onDealStageChanged(db, 'D2', { stage: 'Neg' }, { stage: 'Booked', leadId: 'L2', customer: 'Ravi Kumar' }, NOW)).toBe(1)
  })
  it('a site-visit (utility) message reaches a CP lead under utility_only and is blocked under block', async () => {
    setup([tpl('v', 'Utility', [VISIT])], { whatsapp: { enabled: true, cpRule: 'utility_only' } })
    docs.set('crm_leads/L1', CP_LEAD)
    expect(await onVisitCreated(db, 'V1', { status: 'Scheduled', leadId: 'L1', when: '2026-12-21T05:00:00Z' }, NOW)).toBe(1)
    setup([tpl('v', 'Utility', [VISIT])], { whatsapp: { enabled: true, cpRule: 'block' } })
    expect(await onVisitCreated(db, 'V2', { status: 'Scheduled', leadId: 'L1', when: '2026-12-21T05:00:00Z' }, NOW)).toBe(0)
  })
  it('a lead that no longer exists is not treated as CP', async () => {
    setup([], { whatsapp: { enabled: true, cpRule: 'block' } }, { dealStageRules: { Booked: { autoTemplateId: 'ut' } } })
    docs.set('shared_documents/templates', { doc: { templates: [tpl('ut', 'Utility', [])] } })
    expect(await onDealStageChanged(db, 'D1', { stage: 'Neg' }, { stage: 'Booked', leadId: 'GONE' }, NOW)).toBe(1)
  })
})

describe('isCpLead detection', () => {
  it.each([
    ['source Channel Partner', { source: 'Channel Partner' }, true],
    ['cp record object', { cp: { name: 'Mehta' } }, true],
    ['cp as a string', { cp: 'Mehta' }, true],
    ['cpName', { cpName: 'Mehta' }, true],
    ['partner', { partner: 'Mehta Realty' }, true],
    ['source in another case', { source: 'channel partner' }, false],
    ['empty cp object', { cp: {} }, false],
    ['blank cpName', { cpName: '   ' }, false],
    ['empty partner', { partner: '' }, false],
    ['null fields', { cp: null, cpName: null, partner: null }, false],
    ['plain lead', { source: 'Meta' }, false],
  ])('%s -> %s', (_label, lead, expected) => {
    expect(isCpLead(lead as Data)).toBe(expected)
  })
  it('undefined lead is not CP', () => {
    expect(isCpLead(undefined)).toBe(false)
  })
})

describe('consent does not gate email', () => {
  it.each([['waOptIn false', { waOptIn: false }], ['waOptIn missing', {}], ['waOptIn the string "true"', { waOptIn: 'true' }], ['opted out', { waOptIn: false, waOptOut: true }]])('%s: the email item is queued', async (_label, extra) => {
    setup([mail('em', [NEW])])
    await onLeadCreated(db, 'L2', { ...DIRECT, ...extra }, NOW)
    expect(mails()).toEqual(['new_lead:L2:em:created'])
    expect(item('mail_outbox/')).toMatchObject({ status: 'queued', leadId: 'L2' })
  })
  it('a missed call from a lead with no opt-in still queues the email', async () => {
    setup([mail('e', [MISSED])])
    docs.set('crm_leads/L1', { ...DIRECT, waOptIn: false })
    expect(await onCallMissed(db, 'MC-1', undefined, { status: 'missed', direction: 'inbound', leadId: 'L1' }, NOW)).toBe(1)
  })
})

describe('brand loading', () => {
  const location = tpl('loc', 'Utility', [NEW], { header: { type: 'location' } })
  it.each([['waBot missing', {}], ['waBot a string', { waBot: 'x' }], ['brand null', { waBot: { brand: null } }], ['brand an array', { waBot: { brand: [1] } }], ['centre null', { waBot: { brand: { centre: null } } }]])('%s holds a location message as no_centre without throwing', async (_label, settings) => {
    setup([location], settings)
    await onLeadCreated(db, 'L2', DIRECT, NOW)
    expect(item('wa_outbox/')).toMatchObject({ status: 'held', reason: 'no_centre' })
  })
  it('a non-location template is unaffected by a broken brand', async () => {
    setup([tpl('mk', 'Marketing', [NEW])], { waBot: { brand: 'broken' } })
    await onLeadCreated(db, 'L2', DIRECT, NOW)
    expect(item('wa_outbox/')).toMatchObject({ status: 'queued' })
  })
})
