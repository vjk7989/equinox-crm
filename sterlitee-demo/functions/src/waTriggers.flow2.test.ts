import { beforeEach, describe, expect, it } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { type TemplateLite, type Trigger } from './waTriggerLib'
import { onCallMissed, onLeadCreated, onLeadStatusChanged } from './waTriggers'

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

describe('onCallMissed', () => {
  const call = { status: 'missed', direction: 'inbound', leadId: 'L1' }
  beforeEach(() => {
    docs.set('crm_leads/L1', DIRECT)
    setup([tpl('w', 'Utility', [MISSED]), mail('e', [MISSED])])
  })
  it('queues WhatsApp and email once when the call becomes missed, utility by default', async () => {
    expect(await onCallMissed(db, 'MC-1', { status: 'ringing' }, call, NOW)).toBe(2)
    expect(wa()).toEqual(['missed_call:MC-1:w:missed'])
    expect(mails()).toEqual(['missed_call:MC-1:e:missed'])
    expect([...docs.entries()].find(([path]) => path.startsWith('wa_outbox/'))?.[1]).toMatchObject({ leadId: 'L1', category: 'utility', status: 'queued' })
    expect(await onCallMissed(db, 'MC-1', undefined, call, NOW + 5)).toBe(0)
    expect(wa()).toHaveLength(1)
  })
  it('fires when the doc is created already missed, and on a different call again', async () => {
    expect(await onCallMissed(db, 'MC-1', undefined, call, NOW)).toBe(2)
    expect(await onCallMissed(db, 'MC-2', { status: 'ringing' }, call, NOW)).toBe(2)
    expect(wa()).toHaveLength(2)
  })
  it.each([
    ['already missed before', { status: 'missed' }, call],
    ['completed call', { status: 'ringing' }, { ...call, status: 'completed' }],
    ['no-answer outbound', { status: 'initiated' }, { ...call, status: 'no-answer', direction: 'outbound' }],
    ['outbound marked missed', { status: 'ringing' }, { ...call, direction: 'outbound' }],
    ['no lead', { status: 'ringing' }, { ...call, leadId: '' }],
    ['lead id missing', { status: 'ringing' }, { status: 'missed', direction: 'inbound' }],
    ['call deleted', { status: 'missed' }, undefined],
  ])('does nothing for %s', async (_label, before, after) => {
    expect(await onCallMissed(db, 'MC-1', before, after as Data | undefined, NOW)).toBe(0)
    expect(wa()).toHaveLength(0)
  })
  it('does nothing when the lead is gone, or both channels are off', async () => {
    expect(await onCallMissed(db, 'MC-1', {}, { ...call, leadId: 'L9' }, NOW)).toBe(0)
    setup([tpl('w', 'Utility', [MISSED])], { whatsapp: { enabled: false }, mail: { enabled: false } })
    expect(await onCallMissed(db, 'MC-1', {}, call, NOW)).toBe(0)
  })
  it('only missed_call templates fire', async () => {
    setup([tpl('w', 'Utility', [NEW])])
    expect(await onCallMissed(db, 'MC-1', {}, call, NOW)).toBe(0)
  })
})

describe('CP rule', () => {
  const templates = [tpl('mk', 'Marketing', [NEW]), tpl('ut', 'Utility', [NEW]), tpl('reg', 'Utility', [CPREG]), mail('em', [NEW])]
  it('defaults to utility_only: a CP lead skips marketing on both channels but keeps utility and cp_registration', async () => {
    setup(templates)
    await onLeadCreated(db, 'L1', CP_LEAD, NOW)
    expect(wa()).toEqual(['cp_registration:L1:reg:created', 'new_lead:L1:ut:created'])
    expect(mails()).toEqual([])
  })
  it('a lead without the CP source is not affected', async () => {
    setup(templates)
    await onLeadCreated(db, 'L2', DIRECT, NOW)
    expect(wa()).toEqual(['new_lead:L2:mk:created', 'new_lead:L2:ut:created'])
    expect(mails()).toEqual(['new_lead:L2:em:created'])
  })
  it('allow sends everything', async () => {
    setup(templates, { whatsapp: { enabled: true, cpRule: 'allow' } })
    await onLeadCreated(db, 'L1', CP_LEAD, NOW)
    expect(wa()).toEqual(['cp_registration:L1:reg:created', 'new_lead:L1:mk:created', 'new_lead:L1:ut:created'])
    expect(mails()).toEqual(['new_lead:L1:em:created'])
  })
  it('block sends only cp_registration', async () => {
    setup(templates, { whatsapp: { enabled: true, cpRule: 'block' } })
    await onLeadCreated(db, 'L1', CP_LEAD, NOW)
    expect(wa()).toEqual(['cp_registration:L1:reg:created'])
    expect(mails()).toEqual([])
  })
  it('an unknown rule value falls back to utility_only', async () => {
    setup(templates, { whatsapp: { enabled: true, cpRule: 'everything' } })
    await onLeadCreated(db, 'L1', CP_LEAD, NOW)
    expect(wa()).toHaveLength(2)
  })
  it.each([
    ['cp details from the GRE desk', { cp: { name: 'Mehta', mobile: '9' } }],
    ['cpName', { cpName: 'Mehta' }],
    ['partner company', { partner: 'Mehta Realty' }],
    ['cpCompany', { cpCompany: 'Mehta Realty' }],
    ['cpMobile', { cpMobile: '9876500000' }],
  ])('a lead with %s counts as CP even from another source', async (_label, extra) => {
    setup([tpl('mk', 'Marketing', [{ id: 's', kind: 'new_lead', source: '' }])])
    docs.set('crm_leads/L3', { ...DIRECT, ...extra })
    expect(await onLeadCreated(db, 'L3', { ...DIRECT, ...extra }, NOW)).toBe(0)
    docs.set('crm_leads/L4', { ...DIRECT, cp: {}, cpName: '  ', partner: '' })
    expect(await onLeadCreated(db, 'L4', { ...DIRECT, cp: {}, cpName: '  ', partner: '' }, NOW)).toBe(1)
  })
  it('applies to a status-change message for a CP lead', async () => {
    setup([], {}, { statuses: [{ id: 'won', autoTemplateId: 'mk' }] })
    docs.set('shared_documents/templates', { doc: { templates: [tpl('mk', 'Marketing', [])] } })
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...CP_LEAD, status: 'won' }, NOW)).toBe(0)
    expect(await onLeadStatusChanged(db, 'L2', { status: 'new' }, { ...DIRECT, status: 'won' }, NOW)).toBe(1)
  })
  it('a missed call from a CP lead still gets the utility message', async () => {
    setup([tpl('w', 'Utility', [MISSED]), tpl('mk', 'Marketing', [MISSED])])
    docs.set('crm_leads/L1', CP_LEAD)
    expect(await onCallMissed(db, 'MC-1', {}, { status: 'missed', direction: 'inbound', leadId: 'L1' }, NOW)).toBe(1)
    expect(wa()).toEqual(['missed_call:MC-1:w:missed'])
  })
})

describe('brand centre', () => {
  const location = tpl('loc', 'Utility', [NEW], { header: { type: 'location' } })
  const item = () => [...docs.entries()].find(([path]) => path.startsWith('wa_outbox/'))?.[1] as Data
  it('loads waBot.brand.centre from the settings and passes it to the location header', async () => {
    setup([location], { waBot: { brand: { footer: 'K-RERA', centre: { name: 'Sales Centre', address: 'Electronic City', latitude: 12.84, longitude: 77.66 } } } })
    await onLeadCreated(db, 'L2', DIRECT, NOW)
    expect(item()).toMatchObject({ status: 'queued', template: { header: { type: 'location', latitude: 12.84, longitude: 77.66, name: 'Sales Centre', address: 'Electronic City' } } })
  })
  it('holds the message as no_centre when the centre is not set', async () => {
    setup([location], { waBot: { brand: { footer: '', centre: { name: '', address: '', latitude: '', longitude: '' } } } })
    await onLeadCreated(db, 'L2', DIRECT, NOW)
    expect(item()).toMatchObject({ status: 'held', reason: 'no_centre' })
    docs.clear()
    setup([location])
    await onLeadCreated(db, 'L3', DIRECT, NOW)
    expect(item()).toMatchObject({ status: 'held', reason: 'no_centre' })
  })
})

describe('consent', () => {
  it('a lead without waOptIn still gets the email item (and the WhatsApp item is queued for the sender to hold)', async () => {
    setup([mail('em', [NEW]), tpl('mk', 'Marketing', [NEW])])
    const lead = { ...DIRECT, waOptIn: false }
    expect(lead.waOptIn).not.toBe(true)
    await onLeadCreated(db, 'L2', lead, NOW)
    expect(mails()).toEqual(['new_lead:L2:em:created'])
    expect(wa()).toEqual(['new_lead:L2:mk:created'])
  })
  it('a lead with no waOptIn field at all gets the email too', async () => {
    setup([mail('em', [NEW])], { whatsapp: { enabled: false } })
    await onLeadCreated(db, 'L2', DIRECT, NOW)
    expect(mails()).toEqual(['new_lead:L2:em:created'])
  })
})
