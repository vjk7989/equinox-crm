import { beforeEach, describe, expect, it } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { BLANK_API, TEMPLATES_SPEC, upsertTemplate, type TemplateTrigger, type TemplatesDoc } from '../../src/crm/templates'
import { enqueueReminders } from './waReminders'
import { onLeadCreated, onVisitCreated } from './waTriggers'

// A template saved by the email editor (upsertTemplate, then the settings document round trip) must queue mail on the server.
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
const mails = () => [...docs.entries()].filter(([path]) => path.startsWith('mail_outbox/'))
const saveEmail = (triggers: TemplateTrigger[], id = 'tpl-e1') => {
  const empty: TemplatesDoc = { templates: [], whatsapp: { provider: 'meta', senderPhone: '' } }
  const saved = upsertTemplate(empty, id, { name: 'Welcome', channel: 'email', subject: 'Welcome {{first_name}}', body: 'Dear {{name}}, see {{project}}', api: BLANK_API, triggers }, 'admin@sterlitee.com')
  expect(saved.templates).toHaveLength(1)
  // What the settings page stores and the server later reads.
  const stored = TEMPLATES_SPEC.fromRemote(JSON.parse(JSON.stringify(TEMPLATES_SPEC.toRemote(saved))))
  docs.set('shared_documents/templates', { doc: { templates: stored.templates } })
}
const lead = { name: 'Asha Rao', phone: '9876543210', email: 'asha@example.com', project: 'Regal Park', source: 'Meta' }

beforeEach(() => {
  docs.clear()
  docs.set('shared_documents/crm_settings', { doc: { whatsapp: { enabled: false }, mail: { enabled: true } } })
  docs.set('shared_documents/lead_settings', { doc: {} })
})

describe('email templates saved by the editor reach mail_outbox', () => {
  it('new lead, with and without a source filter', async () => {
    saveEmail([{ id: 'a', kind: 'new_lead', source: '' }])
    expect(await onLeadCreated(db, 'L1', lead, 1)).toBe(1)
    expect(mails()[0][1]).toMatchObject({ leadId: 'L1', subject: 'Welcome {{first_name}}', status: 'queued' })
    docs.clear()
    docs.set('shared_documents/crm_settings', { doc: { mail: { enabled: true } } })
    saveEmail([{ id: 'a', kind: 'new_lead', source: 'Google Ads' }])
    expect(await onLeadCreated(db, 'L1', lead, 1)).toBe(0)
    expect(await onLeadCreated(db, 'L2', { ...lead, source: 'Google Ads' }, 1)).toBe(1)
  })
  it('channel partner registration', async () => {
    saveEmail([{ id: 'c', kind: 'cp_registration' }])
    expect(await onLeadCreated(db, 'L1', lead, 1)).toBe(0)
    expect(await onLeadCreated(db, 'L2', { ...lead, source: 'Channel Partner' }, 1)).toBe(1)
  })
  it('site visit on scheduling and as a reminder', async () => {
    saveEmail([{ id: 'v', kind: 'site_visit', onScheduled: true, reminderHours: 24 }])
    docs.set('crm_leads/L1', lead)
    expect(await onVisitCreated(db, 'V1', { leadId: 'L1', status: 'Scheduled', when: '2026-12-20T20:00:00.000Z' }, NOW)).toBe(1)
    docs.set('crm_visits/V1', { leadId: 'L1', when: '2026-12-20T20:00:00.000Z', status: 'Scheduled' })
    expect(await enqueueReminders(db, NOW)).toBe(1)
    expect(mails().map(([, data]) => data.dedupeKey).sort()).toEqual(['site_visit_reminder:V1:tpl-e1:2026-12-20T20:00:00.000Z:v', 'site_visit_scheduled:V1:tpl-e1:2026-12-20T20:00:00.000Z'])
  })
  it('payment due soon and overdue', async () => {
    saveEmail([{ id: 'p', kind: 'payment_due', daysBefore: 3, onOverdue: true }])
    docs.set('crm_leads/L1', { ...lead, name: 'Asha Rao' })
    docs.set('crm_payments/P1', { due: '2026-12-21', status: 'Due', customer: 'Asha Rao' })
    docs.set('crm_payments/P2', { due: '2026-12-10', status: 'Due', customer: 'Asha Rao' })
    expect(await enqueueReminders(db, NOW)).toBe(2)
    expect(mails().map(([, data]) => data.leadId)).toEqual(['L1', 'L1'])
  })
})
