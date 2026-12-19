import { beforeEach, describe, expect, it } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { buildOutbox, categoryOf, dedupeKeyOf, outboxId, reminderCandidates, templateParams, type TemplateLite } from './waTriggerLib'
import { enqueueReminders } from './waReminders'
import { onDealStageChanged, onLeadCreated, onLeadStatusChanged, onVisitCreated } from './waTriggers'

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
  collection: (name: string) => {
    const filters: Array<[string, string, unknown]> = []
    const query = {
      where: (field: string, op: string, value: unknown) => { filters.push([field, op, value]); return query },
      limit: () => query,
      get: async () => ({
        docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`) && filters.every(([field, op, value]) => {
          const actual = docs.get(path)?.[field] as string
          return op === '==' ? actual === value : op === '>' ? actual > (value as string) : op === '>=' ? actual >= (value as string) : actual <= (value as string)
        })).map(path => snap(path)),
      }),
    }
    return query
  },
} as unknown as Firestore

const NOW = Date.parse('2026-12-20T06:00:00Z')
const tpl = (id: string, extra: Partial<TemplateLite> = {}): TemplateLite => ({ id, name: id, channel: 'whatsapp', body: 'Hi {{first_name}}, {{project}} on {{site_visit_date}} {{city}}', api: { enabled: true, name: `n_${id}`, language: 'en', category: 'Utility' }, triggers: [], ...extra })
const setup = (templates: TemplateLite[], whatsapp: unknown = { enabled: true }, leadSettings: Data = {}) => {
  docs.set('shared_documents/crm_settings', { doc: { whatsapp } })
  docs.set('shared_documents/templates', { doc: { templates } })
  docs.set('shared_documents/lead_settings', { doc: leadSettings })
}
const outbox = () => [...docs.entries()].filter(([path]) => path.startsWith('wa_outbox/'))
const lead = { name: 'Asha Rao', phone: '9876543210', project: 'Regal Park', source: 'Meta', exec: 'Sam' }

beforeEach(() => docs.clear())

describe('waTriggerLib', () => {
  it('params follow first appearance and never empty', () => {
    expect(templateParams('{{project}} {{first_name}} {{project}} {{city}}', { name: 'A B', phone: '', project: 'P', config: '', budget: 0, exec: '', city: '', siteVisitDate: '', unit: '', value: 0 })).toEqual(['P', 'A', '-'])
  })
  it('category: explicit field wins, else trigger default', () => {
    expect(categoryOf(tpl('a', { api: { enabled: true, name: 'x', category: 'Marketing' } }), 'payment_due')).toBe('marketing')
    expect(categoryOf(tpl('a', { api: { enabled: true, name: 'x' } }), 'payment_due')).toBe('utility')
    expect(categoryOf(tpl('a', { api: { enabled: true, name: 'x' } }), 'new_lead')).toBe('marketing')
  })
  it('outbox item carries sendAfter 0 and sha1 id', () => {
    const key = dedupeKeyOf('new_lead', 'L1', 't', 'created')
    const item = buildOutbox({ dedupeKey: key, template: tpl('t'), event: 'new_lead', leadId: 'L1', context: { name: 'Asha', phone: '', project: 'P', config: '', budget: 0, exec: '', city: '', siteVisitDate: '', unit: '', value: 0 } }, 5)
    expect(item.id).toBe(outboxId(key))
    expect(item.data).toMatchObject({ leadId: 'L1', status: 'queued', sendAfter: 0, dedupeKey: key, category: 'utility', template: { name: 'n_t', language: 'en', params: ['Asha', 'P', '-', '-'] } })
  })
})

describe('firestore triggers', () => {
  it('new_lead honours the source filter and enqueues once', async () => {
    setup([tpl('any', { triggers: [{ id: 'g', kind: 'new_lead', source: '' }] }), tpl('google', { triggers: [{ id: 'g2', kind: 'new_lead', source: 'Google Ads' }] }), tpl('off', { api: { enabled: false, name: 'x' }, triggers: [{ id: 'g3', kind: 'new_lead', source: '' }] })])
    expect(await onLeadCreated(db, 'L1', lead, 1)).toBe(1)
    expect(await onLeadCreated(db, 'L1', lead, 2)).toBe(0)
    expect(outbox()).toHaveLength(1)
    expect(outbox()[0][1].dedupeKey).toBe('new_lead:L1:any:created')
  })
  it('does nothing when whatsapp is disabled', async () => {
    setup([tpl('any', { triggers: [{ id: 'g', kind: 'new_lead', source: '' }] })], { enabled: false })
    expect(await onLeadCreated(db, 'L1', lead)).toBe(0)
    expect(outbox()).toHaveLength(0)
  })
  it('cp_registration fires for Channel Partner leads', async () => {
    setup([tpl('cp', { triggers: [{ id: 'c', kind: 'cp_registration' }] })])
    expect(await onLeadCreated(db, 'L1', lead)).toBe(0)
    expect(await onLeadCreated(db, 'L2', { ...lead, source: 'Channel Partner' })).toBe(1)
  })
  it('lead_status uses the to-status mapping', async () => {
    setup([tpl('s1')], { enabled: true }, { statuses: [{ id: 'visit', autoTemplateId: 's1' }, { id: 'lost' }] })
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'lost' })).toBe(0)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'visit' }, { ...lead, status: 'visit' })).toBe(0)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'visit' })).toBe(1)
    expect(outbox()[0][1].dedupeKey).toBe('lead_status:L1:s1:visit')
  })
  it('deal_stage resolves the lead by customer name', async () => {
    setup([tpl('d1')], { enabled: true }, { dealStageRules: { Booked: { autoTemplateId: 'd1' } } })
    docs.set('crm_leads/L9', lead)
    expect(await onDealStageChanged(db, 'D1', { stage: 'Negotiation' }, { stage: 'Booked', customer: 'Asha Rao', phone: '1' })).toBe(1)
    expect(outbox()[0][1]).toMatchObject({ leadId: 'L9', dedupeKey: 'deal_stage:D1:d1:Booked' })
  })
  it('site_visit_scheduled needs a Scheduled visit with a lead', async () => {
    setup([tpl('v', { triggers: [{ id: 'v1', kind: 'site_visit', onScheduled: true, reminderHours: null }] })])
    docs.set('crm_leads/L1', lead)
    expect(await onVisitCreated(db, 'V1', { status: 'Done', leadId: 'L1', when: '2026-12-21T05:00:00Z' })).toBe(0)
    expect(await onVisitCreated(db, 'V1', { status: 'Scheduled', leadId: 'L1', when: '2026-12-21T05:00:00Z' })).toBe(1)
    expect(String(outbox()[0][1].body)).toContain('Regal Park')
  })
})

describe('reminders', () => {
  const reminderTemplate = tpl('r', { triggers: [{ id: 'r1', kind: 'site_visit', reminderHours: 24 }, { id: 'p1', kind: 'payment_due', daysBefore: 3, onOverdue: true }] })

  it('pure: visit within window and due/overdue payments', () => {
    const context = { name: 'A', phone: '', project: '', config: '', budget: 0, exec: '', city: '', siteVisitDate: '', unit: '', value: 0 }
    const found = reminderCandidates({
      templates: [reminderTemplate], now: NOW,
      visits: [{ visit: { id: 'V1', when: '2026-12-20T20:00:00Z', status: 'Scheduled' }, lead: { id: 'L1', name: 'A' } }, { visit: { id: 'V2', when: '2026-12-25T20:00:00Z', status: 'Scheduled' }, lead: { id: 'L1' } }],
      payments: [{ payment: { id: 'P1', due: '2026-12-22', status: 'Due' }, payer: { leadId: 'L1', context } }, { payment: { id: 'P2', due: '2026-12-10', status: 'Due' }, payer: { leadId: 'L1', context } }, { payment: { id: 'P3', due: '2026-12-21', status: 'Paid' }, payer: { leadId: 'L1', context } }, { payment: { id: 'P4', due: '2026-12-30', status: 'Due' }, payer: { leadId: 'L1', context } }],
    })
    expect(found.map(item => `${item.event}:${item.dedupeKey.split(':')[1]}`)).toEqual(['site_visit_reminder:V1', 'payment_due:P1', 'payment_overdue:P2'])
  })

  it('enqueues once across repeated runs', async () => {
    setup([reminderTemplate])
    docs.set('crm_leads/L1', lead)
    docs.set('crm_visits/V1', { leadId: 'L1', when: '2026-12-20T20:00:00.000Z', status: 'Scheduled' })
    docs.set('crm_deals/D1', { customer: 'Asha Rao', phone: '9876543210', leadId: 'L1' })
    docs.set('crm_payments/P1', { dealId: 'D1', due: '2026-12-22', status: 'Due' })
    expect(await enqueueReminders(db, NOW)).toBe(2)
    expect(await enqueueReminders(db, NOW + 900_000)).toBe(0)
    expect(outbox().map(([, data]) => data.sendAfter)).toEqual([0, 0])
  })

  it('is silent when whatsapp is disabled', async () => {
    setup([reminderTemplate], { enabled: false })
    docs.set('crm_visits/V1', { leadId: 'L1', when: '2026-12-20T20:00:00.000Z', status: 'Scheduled' })
    expect(await enqueueReminders(db, NOW)).toBe(0)
  })
})
