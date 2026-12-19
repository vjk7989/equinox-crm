import { beforeEach, describe, expect, it } from 'vitest'
import { Timestamp, type Firestore } from 'firebase-admin/firestore'
import { blankContext, buildOutbox, categoryOf, dedupeKeyOf, outboxId, reminderCandidates, renderBody, templateParams, type Context, type TemplateLite } from './waTriggerLib'
import { enqueueReminders } from './waReminders'
import { enqueue, onDealStageChanged, onLeadCreated, onLeadStatusChanged, onVisitCreated } from './waTriggers'

// W1.3 edge cases. Same in-memory Firestore fake as waTriggers.test.ts, plus a real limit(), range-field ordering and create() fault injection.
type Data = Record<string, unknown>
const docs = new Map<string, Data>()
const queries: Array<{ name: string; filters: Array<[string, string, unknown]>; limit: number }> = []
let createHook: ((path: string) => void) | null = null
const snap = (path: string) => ({ id: path.split('/').pop(), exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
const compare = (actual: unknown, op: string, value: unknown) => {
  if (op === '==') return actual === value
  if (typeof actual !== typeof value) return false
  const a = actual as string
  const v = value as string
  return op === '>' ? a > v : op === '>=' ? a >= v : op === '<' ? a < v : a <= v
}
const db = {
  doc: (path: string) => ({
    get: async () => snap(path),
    create: async (data: Data) => {
      createHook?.(path)
      if (docs.has(path)) throw Object.assign(new Error('6 ALREADY_EXISTS: Document already exists'), { code: 6 })
      docs.set(path, structuredClone(data))
    },
  }),
  collection: (name: string) => {
    const record = { name, filters: [] as Array<[string, string, unknown]>, limit: Infinity, after: '' }
    queries.push(record)
    const query = {
      where: (field: string, op: string, value: unknown) => { record.filters.push([field, op, value]); return query },
      limit: (n: number) => { record.limit = n; return query },
      startAfter: (last: { id: string }) => { record.after = last.id; return query },
      get: async () => {
        const range = record.filters.find(([, op]) => op !== '==')?.[0]
        const paths = [...docs.keys()].filter(path => path.startsWith(`${name}/`) && path.split('/').length === 2 && record.filters.every(([field, op, value]) => compare(docs.get(path)?.[field], op, value)))
        if (range) paths.sort((x, y) => String(docs.get(x)?.[range]).localeCompare(String(docs.get(y)?.[range])))
        const from = record.after ? paths.findIndex(path => path.endsWith(`/${record.after}`)) + 1 : 0
        return { docs: paths.slice(from, from + record.limit).map(path => snap(path)) }
      },
    }
    return query
  },
} as unknown as Firestore

const HOUR = 3_600_000
const DAY = 86_400_000
const NOW = Date.parse('2026-12-20T06:00:00Z') // 11:30 IST, 20 Dec
const api = (extra: Partial<NonNullable<TemplateLite['api']>> = {}) => ({ enabled: true, name: 'meta_name', language: 'en', ...extra })
const tpl = (id: string, extra: Partial<TemplateLite> = {}): TemplateLite => ({ id, name: id, channel: 'whatsapp', body: 'Hi {{first_name}}, {{project}}', api: api({ name: `n_${id}` }), triggers: [], ...extra })
const setup = (templates: unknown, whatsapp: unknown = { enabled: true }, leadSettings: Data = {}) => {
  docs.set('shared_documents/crm_settings', { doc: { whatsapp } })
  docs.set('shared_documents/templates', { doc: { templates } })
  docs.set('shared_documents/lead_settings', { doc: leadSettings })
}
const outbox = () => [...docs.entries()].filter(([path]) => path.startsWith('wa_outbox/')).map(([path, data]) => ({ id: path.split('/')[1], ...data }) as Data & { id: string })
const lead = { name: 'Asha Rao', phone: '9876543210', project: 'Regal Park', source: 'Meta', exec: 'Sam' }
const newLeadTpl = (id = 'nl', source?: string) => tpl(id, { triggers: [{ id: 't1', kind: 'new_lead', ...(source ? { source } : {}) }] })
const ctx = (overrides: Partial<Context> = {}) => blankContext({ name: 'Asha Rao', project: 'Regal Park', ...overrides })

beforeEach(() => {
  docs.clear()
  queries.length = 0
  createHook = null
})

describe('outbox contract and dedupe', () => {
  it('every field of the contract is present and the id is sha1(dedupeKey)', async () => {
    setup([newLeadTpl()])
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(1)
    const [item] = outbox()
    const key = 'new_lead:L1:nl:created'
    expect(item.id).toBe(outboxId(key))
    expect(item.id).toMatch(/^[0-9a-f]{40}$/)
    expect(item).toMatchObject({ status: 'queued', sendAfter: 0, leadId: 'L1', dedupeKey: key, category: 'marketing', body: 'Hi Asha, Regal Park', template: { name: 'n_nl', language: 'en', params: ['Asha', 'Regal Park'] } })
  })

  it('a double trigger (sequential retry) creates one doc', async () => {
    setup([newLeadTpl()])
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(1)
    expect(await onLeadCreated(db, 'L1', lead, NOW + 5000)).toBe(0)
    expect(outbox()).toHaveLength(1)
  })

  it('two concurrent deliveries of the same event create one doc', async () => {
    setup([newLeadTpl()])
    const results = await Promise.all([onLeadCreated(db, 'L1', lead, NOW), onLeadCreated(db, 'L1', lead, NOW)])
    expect(results.sort()).toEqual([0, 1])
    expect(outbox()).toHaveLength(1)
  })

  it('a retry after a partial failure only creates what is missing', async () => {
    setup([newLeadTpl('a'), newLeadTpl('b')])
    const bId = outboxId('new_lead:L1:b:created')
    createHook = path => { if (path.endsWith(bId)) throw Object.assign(new Error('14 UNAVAILABLE'), { code: 14 }) }
    await expect(onLeadCreated(db, 'L1', lead, NOW)).rejects.toThrow('UNAVAILABLE')
    expect(outbox()).toHaveLength(1)
    createHook = null
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(1)
    expect(outbox().map(item => item.dedupeKey).sort()).toEqual(['new_lead:L1:a:created', 'new_lead:L1:b:created'])
  })

  it('ALREADY_EXISTS is swallowed by code alone and by message alone', async () => {
    const candidate = { dedupeKey: 'k', template: tpl('t'), event: 'new_lead' as const, leadId: 'L1', context: ctx() }
    createHook = () => { throw Object.assign(new Error('conflict'), { code: 6 }) }
    expect(await enqueue(db, [candidate], NOW)).toBe(0)
    createHook = () => { throw new Error('ALREADY_EXISTS: doc') }
    expect(await enqueue(db, [candidate], NOW)).toBe(0)
  })

  it('other create errors propagate so the function retries', async () => {
    createHook = () => { throw Object.assign(new Error('permission denied'), { code: 7 }) }
    await expect(enqueue(db, [{ dedupeKey: 'k', template: tpl('t'), event: 'new_lead', leadId: 'L1', context: ctx() }], NOW)).rejects.toThrow('permission denied')
  })

  it('an empty candidate list writes nothing', async () => {
    expect(await enqueue(db, [], NOW)).toBe(0)
    expect(outbox()).toHaveLength(0)
  })
})

describe('whatsapp.enabled gate', () => {
  const fireAll = async () => {
    docs.set('crm_leads/L1', lead)
    return [
      await onLeadCreated(db, 'L1', lead, NOW),
      await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'visit' }, NOW),
      await onDealStageChanged(db, 'D1', { stage: 'Enquiry' }, { stage: 'Booked', leadId: 'L1', customer: 'Asha Rao' }, NOW),
      await onVisitCreated(db, 'V1', { status: 'Scheduled', leadId: 'L1', when: '2026-12-21T05:00:00.000Z' }, NOW),
    ]
  }
  const all = tpl('x', { triggers: [{ id: 't1', kind: 'new_lead' }, { id: 't2', kind: 'site_visit', onScheduled: true }] })
  const leadSettings = { statuses: [{ id: 'visit', autoTemplateId: 'x' }], dealStageRules: { Booked: { autoTemplateId: 'x' } } }

  it('sanity: with enabled true every trigger enqueues', async () => {
    setup([all], { enabled: true }, leadSettings)
    expect(await fireAll()).toEqual([1, 1, 1, 1])
  })

  it.each([
    ['enabled false', { enabled: false }],
    ['enabled as string "true"', { enabled: 'true' }],
    ['whatsapp block missing', 'MISSING'],
    ['whatsapp null', null],
  ])('%s: nothing is enqueued', async (_label, whatsapp) => {
    setup([all], whatsapp, leadSettings)
    if (whatsapp === 'MISSING') docs.set('shared_documents/crm_settings', { doc: {} })
    expect(await fireAll()).toEqual([0, 0, 0, 0])
    expect(outbox()).toHaveLength(0)
  })

  it('crm_settings doc missing entirely: nothing is enqueued, including reminders', async () => {
    setup([all], { enabled: true }, leadSettings)
    docs.delete('shared_documents/crm_settings')
    expect(await fireAll()).toEqual([0, 0, 0, 0])
    expect(await enqueueReminders(db, NOW)).toBe(0)
  })

  it('no shared docs at all does not crash', async () => {
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(0)
    expect(await enqueueReminders(db, NOW)).toBe(0)
  })
})

describe('only live templates count (api.enabled, api.name, channel)', () => {
  const variants: Array<[string, Partial<TemplateLite>]> = [
    ['api.enabled false', { api: api({ enabled: false }) }],
    ['api.enabled string "true"', { api: { enabled: 'true' as unknown as boolean, name: 'x' } }],
    ['api.name missing', { api: { enabled: true } }],
    ['api.name empty', { api: api({ name: '' }) }],
    ['api block missing', { api: undefined }],
    ['channel email', { channel: 'email' }],
    ['channel WhatsApp (wrong case)', { channel: 'WhatsApp' }],
  ]

  it.each(variants)('new_lead ignores a template with %s', async (_label, extra) => {
    setup([{ ...newLeadTpl(), ...extra }])
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(0)
  })

  it.each(variants)('lead_status ignores a mapped template with %s', async (_label, extra) => {
    setup([{ ...tpl('s'), ...extra }], { enabled: true }, { statuses: [{ id: 'visit', autoTemplateId: 's' }] })
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'visit' }, NOW)).toBe(0)
  })

  it.each(variants)('reminders ignore a template with %s', (_label, extra) => {
    const template = { ...tpl('r', { triggers: [{ id: 'r1', kind: 'site_visit', reminderHours: 24 }] }), ...extra }
    expect(reminderCandidates({ templates: [template], now: NOW, payments: [], visits: [{ visit: { id: 'V1', when: new Date(NOW + HOUR).toISOString(), status: 'Scheduled' }, lead: { id: 'L1' } }] })).toEqual([])
  })

  it('an email template sharing the trigger does not block the live whatsapp one', async () => {
    setup([{ ...newLeadTpl('mail'), channel: 'email' }, newLeadTpl('wa')])
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(1)
    expect(outbox()[0].dedupeKey).toBe('new_lead:L1:wa:created')
  })
})

describe('new_lead and cp_registration', () => {
  it('source filter: match, mismatch, missing source, case difference', async () => {
    setup([newLeadTpl('meta', 'Meta')])
    expect(await onLeadCreated(db, 'L1', { ...lead, source: 'Meta' }, NOW)).toBe(1)
    expect(await onLeadCreated(db, 'L2', { ...lead, source: 'Google Ads' }, NOW)).toBe(0)
    expect(await onLeadCreated(db, 'L3', { ...lead, source: undefined }, NOW)).toBe(0)
    expect(await onLeadCreated(db, 'L4', { ...lead, source: 'meta' }, NOW)).toBe(0)
  })

  it('an unfiltered new_lead trigger fires for every source, including none', async () => {
    setup([newLeadTpl()])
    expect(await onLeadCreated(db, 'L1', { name: 'X' }, NOW)).toBe(1)
  })

  it('cp_registration fires only for Channel Partner leads with its own dedupeKey', async () => {
    setup([tpl('cp', { triggers: [{ id: 'c1', kind: 'cp_registration' }] })])
    expect(await onLeadCreated(db, 'L1', { ...lead, source: 'Meta' }, NOW)).toBe(0)
    expect(await onLeadCreated(db, 'L2', { ...lead, source: 'Channel Partner' }, NOW)).toBe(1)
    expect(outbox()[0].dedupeKey).toBe('cp_registration:L2:cp:created')
  })

  it('a lead with no phone is enqueued (the send-time hold belongs to waSend), phone param becomes "-"', async () => {
    setup([tpl('p', { body: 'Call {{phone}}', triggers: [{ id: 't', kind: 'new_lead' }] })])
    expect(await onLeadCreated(db, 'L1', { name: 'No Phone' }, NOW)).toBe(1)
    expect(outbox()[0]).toMatchObject({ leadId: 'L1', template: { params: ['-'] }, body: 'Call' })
  })

  it('category defaults: new_lead and cp_registration are marketing unless the template says otherwise', async () => {
    setup([newLeadTpl('a'), { ...newLeadTpl('b'), api: api({ name: 'b', category: 'UTILITY' }) }])
    await onLeadCreated(db, 'L1', lead, NOW)
    const byKey = Object.fromEntries(outbox().map(item => [item.dedupeKey, item.category]))
    expect(byKey).toEqual({ 'new_lead:L1:a:created': 'marketing', 'new_lead:L1:b:created': 'utility' })
  })
})

describe('lead_status', () => {
  const settings = { statuses: [{ id: 'visit', autoTemplateId: 's' }, { id: 'gone', autoTemplateId: 'deleted-template' }] }

  it('an update that leaves status unchanged does nothing (and does not even read config)', async () => {
    setup([tpl('s')], { enabled: true }, settings)
    queries.length = 0
    expect(await onLeadStatusChanged(db, 'L1', { ...lead, status: 'visit', phone: '1' }, { ...lead, status: 'visit', phone: '2' }, NOW)).toBe(0)
    expect(outbox()).toHaveLength(0)
  })

  it('a mapping to an unknown or deleted template does nothing', async () => {
    setup([tpl('s')], { enabled: true }, settings)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'gone' }, NOW)).toBe(0)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'unmapped' }, NOW)).toBe(0)
  })

  it('a status removed to null or set to a non-string does nothing', async () => {
    setup([tpl('s')], { enabled: true }, settings)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: null }, NOW)).toBe(0)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 7 }, NOW)).toBe(0)
  })

  it('a first status (before has none) fires, keyed on the to-status', async () => {
    setup([tpl('s')], { enabled: true }, settings)
    expect(await onLeadStatusChanged(db, 'L1', {}, { ...lead, status: 'visit' }, NOW)).toBe(1)
    expect(outbox()[0]).toMatchObject({ dedupeKey: 'lead_status:L1:s:visit', category: 'utility' })
  })

  it('flipping back to a status already messaged does not resend (once per dedupeKey)', async () => {
    setup([tpl('s')], { enabled: true }, settings)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'visit' }, NOW)).toBe(1)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'visit' }, { ...lead, status: 'new' }, NOW)).toBe(0)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'visit' }, NOW)).toBe(0)
  })

  it('explicit api.category Marketing wins over the utility default', async () => {
    setup([{ ...tpl('s'), api: api({ name: 's', category: 'Marketing' }) }], { enabled: true }, settings)
    await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'visit' }, NOW)
    expect(outbox()[0].category).toBe('marketing')
  })
})

describe('deal_stage', () => {
  const settings = { dealStageRules: { Booked: { autoTemplateId: 'd' } } }

  it('unchanged stage does nothing', async () => {
    setup([tpl('d')], { enabled: true }, settings)
    expect(await onDealStageChanged(db, 'D1', { stage: 'Booked' }, { stage: 'Booked', leadId: 'L1' }, NOW)).toBe(0)
  })

  it('uses deal.leadId and keys on the to-stage', async () => {
    setup([tpl('d')], { enabled: true }, settings)
    expect(await onDealStageChanged(db, 'D1', { stage: 'Enquiry' }, { stage: 'Booked', leadId: 'L9', customer: 'Asha Rao', project: 'Regal Park' }, NOW)).toBe(1)
    expect(outbox()[0]).toMatchObject({ leadId: 'L9', dedupeKey: 'deal_stage:D1:d:Booked', category: 'utility' })
  })

  it('no leadId: falls back to an exact (trimmed) customer-name match', async () => {
    setup([tpl('d')], { enabled: true }, settings)
    docs.set('crm_leads/L1', lead)
    expect(await onDealStageChanged(db, 'D1', { stage: 'Enquiry' }, { stage: 'Booked', customer: '  Asha Rao  ' }, NOW)).toBe(1)
    expect(outbox()[0].leadId).toBe('L1')
  })

  it('no leadId and two leads with the same name: ambiguous, nothing is sent', async () => {
    setup([tpl('d')], { enabled: true }, settings)
    docs.set('crm_leads/L1', lead)
    docs.set('crm_leads/L2', { ...lead, phone: '9000000000' })
    expect(await onDealStageChanged(db, 'D1', { stage: 'Enquiry' }, { stage: 'Booked', customer: ' asha RAO ' }, NOW)).toBe(0)
    expect(outbox()).toHaveLength(0)
  })

  it('no leadId and no name match enqueues nothing; a different case or padding matches the one lead', async () => {
    setup([tpl('d')], { enabled: true }, settings)
    docs.set('crm_leads/L1', lead)
    expect(await onDealStageChanged(db, 'D1', { stage: 'Enquiry' }, { stage: 'Booked', customer: 'Nobody' }, NOW)).toBe(0)
    expect(await onDealStageChanged(db, 'D2', { stage: 'Enquiry' }, { stage: 'Booked', customer: ' asha rao ' }, NOW)).toBe(1)
    expect(await onDealStageChanged(db, 'D3', { stage: 'Enquiry' }, { stage: 'Booked', customer: '' }, NOW)).toBe(0)
    expect(await onDealStageChanged(db, 'D4', { stage: 'Enquiry' }, { stage: 'Booked', leadId: '', customer: null }, NOW)).toBe(0)
  })

  it('prototype-ish stage names do not crash or match', async () => {
    setup([tpl('d')], { enabled: true }, settings)
    for (const stage of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) expect(await onDealStageChanged(db, 'D1', { stage: 'Enquiry' }, { stage, leadId: 'L1' }, NOW)).toBe(0)
  })
})

describe('site_visit_scheduled', () => {
  const visitTpl = tpl('v', { body: 'See you {{site_visit_date}} at {{project}}', triggers: [{ id: 's1', kind: 'site_visit', onScheduled: true }] })

  it('keys on the visit when and uses the visit project over the lead project', async () => {
    setup([visitTpl])
    docs.set('crm_leads/L1', lead)
    expect(await onVisitCreated(db, 'V1', { status: 'Scheduled', leadId: 'L1', when: '2026-12-21T05:00:00.000Z', project: 'Orchid' }, NOW)).toBe(1)
    expect(outbox()[0]).toMatchObject({ dedupeKey: 'site_visit_scheduled:V1:v:2026-12-21T05:00:00.000Z', category: 'utility', template: { params: [expect.stringContaining('2026'), 'Orchid'] } })
  })

  it('a deleted lead, a visit without leadId, or a non-Scheduled status enqueue nothing', async () => {
    setup([visitTpl])
    expect(await onVisitCreated(db, 'V1', { status: 'Scheduled', leadId: 'GONE', when: '2026-12-21T05:00:00.000Z' }, NOW)).toBe(0)
    docs.set('crm_leads/L1', lead)
    expect(await onVisitCreated(db, 'V2', { status: 'Scheduled', lead: 'Asha Rao', when: '2026-12-21T05:00:00.000Z' }, NOW)).toBe(0)
    expect(await onVisitCreated(db, 'V3', { status: 'Rescheduled', leadId: 'L1', when: '2026-12-21T05:00:00.000Z' }, NOW)).toBe(0)
  })

  it('onScheduled false (reminder-only trigger) does not fire on creation', async () => {
    setup([tpl('r', { triggers: [{ id: 'r1', kind: 'site_visit', onScheduled: false, reminderHours: 24 }] })])
    docs.set('crm_leads/L1', lead)
    expect(await onVisitCreated(db, 'V1', { status: 'Scheduled', leadId: 'L1', when: '2026-12-21T05:00:00.000Z' }, NOW)).toBe(0)
  })

  it('a visit with a null or garbage when still enqueues with "-" for the date, and does not crash', async () => {
    setup([visitTpl])
    docs.set('crm_leads/L1', lead)
    expect(await onVisitCreated(db, 'V1', { status: 'Scheduled', leadId: 'L1', when: null }, NOW)).toBe(1)
    expect(await onVisitCreated(db, 'V2', { status: 'Scheduled', leadId: 'L1', when: 'not a date' }, NOW)).toBe(1)
    expect(outbox().every(item => (item.template as { params: string[] }).params[0] === '-')).toBe(true)
  })
})

describe('placeholders', () => {
  it('empty values become "-" in params and are dropped from the body', () => {
    const context = blankContext({ name: 'Asha' })
    expect(templateParams('{{name}} {{project}} {{budget}} {{value}} {{villa_area}}', context)).toEqual(['Asha', '-', '-', '-', '-'])
    expect(renderBody('Hi {{name}} , your {{project}} visit.', context)).toBe('Hi Asha, your visit.')
  })

  it('the same placeholder repeated reuses one param number; spacing inside braces is tolerated', () => {
    expect(templateParams('{{ name }} {{project}} {{name}} {{  project  }} {{name}}', ctx())).toEqual(['Asha Rao', 'Regal Park'])
  })

  it('unknown placeholders are left in the body and get no param', () => {
    const context = ctx()
    expect(templateParams('{{foo}} {{name}}', context)).toEqual(['Asha Rao'])
    expect(renderBody('{{foo}} {{name}}', context)).toBe('{{foo}} Asha Rao')
  })

  it('unicode and emoji names survive intact, first_name splits on whitespace', () => {
    const context = ctx({ name: 'Ánanyā 😀 राव' })
    expect(templateParams('{{first_name}}|{{name}}', context)).toEqual(['Ánanyā', 'Ánanyā 😀 राव'])
    expect(renderBody('Hi {{first_name}}', ctx({ name: '😀' }))).toBe('Hi 😀')
  })

  // Meta rejects blank parameters; a whitespace-only value is truthy so it slips past the '-' substitution.
  it('a whitespace-only name gives "-" for first_name and name', () => {
    expect(templateParams('{{first_name}} {{name}}', ctx({ name: '   ' }))).toEqual(['-', '-'])
  })

  it('very long values are passed through untruncated without crashing', () => {
    const long = 'A'.repeat(5000)
    const [param] = templateParams('{{name}}', ctx({ name: long }))
    expect(param).toHaveLength(5000)
    expect(renderBody('{{name}}', ctx({ name: long }))).toHaveLength(5000)
  })

  // Meta rejects body params containing newline/tab or more than 4 consecutive spaces (error 132018).
  it('params never carry newline, tab or 5+ spaces (Meta rejects them)', () => {
    const params = templateParams('{{name}} {{project}}', ctx({ name: 'Asha\nRao', project: 'Regal\tPark      Phase 2' }))
    for (const param of params) expect(param).not.toMatch(/[\n\t]| {5,}/)
  })

  it('placeholder values from a lead with null / "undefined" / "null" strings become "-"', async () => {
    setup([tpl('n', { body: '{{name}} {{city}} {{project}}', triggers: [{ id: 't', kind: 'new_lead' }] })])
    await onLeadCreated(db, 'L1', { name: 'undefined', city: null, project: 'null' }, NOW)
    expect((outbox()[0].template as { params: string[] }).params).toEqual(['-', '-', '-'])
  })
})

describe('category', () => {
  it('explicit category wins in any case; unknown categories fall back to the trigger default', () => {
    const withCategory = (category?: string) => tpl('c', { api: api({ category }) })
    expect(categoryOf(withCategory('MARKETING'), 'payment_due')).toBe('marketing')
    expect(categoryOf(withCategory('utility'), 'new_lead')).toBe('utility')
    expect(categoryOf(withCategory('AUTHENTICATION'), 'payment_overdue')).toBe('utility')
    expect(categoryOf(withCategory('AUTHENTICATION'), 'new_lead')).toBe('marketing')
    expect(categoryOf(withCategory(''), 'site_visit_reminder')).toBe('utility')
    expect(categoryOf(withCategory(undefined), 'cp_registration')).toBe('marketing')
  })

  it('a missing api.language defaults to en', () => {
    const item = buildOutbox({ dedupeKey: 'k', template: tpl('t', { api: { enabled: true, name: 'x' } }), event: 'new_lead', leadId: 'L1', context: ctx() }, NOW)
    expect(item.data.template).toMatchObject({ name: 'x', language: 'en' })
  })
})

describe('reminders: site visit timing (pure)', () => {
  const visitReminder = (hours: number) => tpl('r', { triggers: [{ id: 'r1', kind: 'site_visit', reminderHours: hours }] })
  const run = (at: number, status = 'Scheduled', hours = 24, leadRow: Data | null = { id: 'L1', name: 'A' }) =>
    reminderCandidates({ templates: [visitReminder(hours)], now: NOW, payments: [], visits: [{ visit: { id: 'V1', when: new Date(at).toISOString(), status }, lead: leadRow }] })

  it('exactly reminderHours before is included; one ms earlier is not', () => {
    expect(run(NOW + 24 * HOUR)).toHaveLength(1)
    expect(run(NOW + 24 * HOUR + 1)).toHaveLength(0)
  })

  it('a visit at now or in the past is never reminded', () => {
    expect(run(NOW)).toHaveLength(0)
    expect(run(NOW - HOUR)).toHaveLength(0)
    expect(run(NOW + 1)).toHaveLength(1)
  })

  it('Rescheduled counts, other statuses and a missing lead do not', () => {
    expect(run(NOW + HOUR, 'Rescheduled')).toHaveLength(1)
    expect(run(NOW + HOUR, 'Completed')).toHaveLength(0)
    expect(run(NOW + HOUR, 'No-show')).toHaveLength(0)
    expect(run(NOW + HOUR, 'Scheduled', 24, null)).toHaveLength(0)
  })

  it('a reminder-less site_visit trigger (reminderHours null) produces nothing', () => {
    const template = tpl('r', { triggers: [{ id: 'r1', kind: 'site_visit', onScheduled: true, reminderHours: null }] })
    expect(reminderCandidates({ templates: [template], now: NOW, payments: [], visits: [{ visit: { id: 'V1', when: new Date(NOW + HOUR).toISOString(), status: 'Scheduled' }, lead: { id: 'L1' } }] })).toHaveLength(0)
  })

  it('dedupeKey carries when and trigger id, so a reschedule gets a new key', () => {
    const [first] = run(NOW + 2 * HOUR)
    const [second] = run(NOW + 3 * HOUR, 'Rescheduled')
    expect(first.dedupeKey).toBe(dedupeKeyOf('site_visit_reminder', 'V1', 'r', `${new Date(NOW + 2 * HOUR).toISOString()}:r1`))
    expect(second.dedupeKey).not.toBe(first.dedupeKey)
    expect(first.event).toBe('site_visit_reminder')
  })
})

describe('reminders: payment timing (pure)', () => {
  const payTpl = (daysBefore: number | null, onOverdue: boolean) => tpl('p', { triggers: [{ id: 'p1', kind: 'payment_due', daysBefore, onOverdue }] })
  const run = (due: unknown, now: number, daysBefore: number | null = 3, onOverdue = true, status = 'Due') =>
    reminderCandidates({ templates: [payTpl(daysBefore, onOverdue)], now, visits: [], payments: [{ payment: { id: 'P1', due, status }, payer: { leadId: 'L1', context: ctx() } }] })
  const events = (found: ReturnType<typeof reminderCandidates>) => found.map(item => item.event)

  it('IST midnight: due-today flips at 18:30Z the day before, not at UTC midnight', () => {
    expect(events(run('2026-12-22', Date.parse('2026-12-21T18:29:59.999Z'), 0, false))).toEqual([])
    expect(events(run('2026-12-22', Date.parse('2026-12-21T18:30:00.000Z'), 0, false))).toEqual(['payment_due'])
    expect(events(run('2026-12-22', Date.parse('2026-12-22T18:29:59.999Z'), 0, false))).toEqual(['payment_due'])
    expect(events(run('2026-12-22', Date.parse('2026-12-22T18:30:00.000Z'), 0, false))).toEqual([])
  })

  it('daysBefore boundary: exactly N days is due, N+1 is not', () => {
    expect(events(run('2026-12-23', NOW))).toEqual(['payment_due'])
    expect(events(run('2026-12-24', NOW))).toEqual([])
  })

  it('due today with onOverdue is payment_due, not overdue', () => {
    expect(events(run('2026-12-20', NOW))).toEqual(['payment_due'])
  })

  it('overdue window: 1 and 30 days late fire, 31 days late does not; onOverdue false never fires', () => {
    expect(events(run('2026-12-19', NOW))).toEqual(['payment_overdue'])
    expect(events(run('2026-11-20', NOW))).toEqual(['payment_overdue'])
    expect(events(run('2026-11-19', NOW))).toEqual([])
    expect(events(run('2026-12-19', NOW, 3, false))).toEqual([])
  })

  it('overdue window edge moves at IST midnight', () => {
    expect(events(run('2026-11-20', Date.parse('2026-12-20T18:29:59.999Z')))).toEqual(['payment_overdue'])
    expect(events(run('2026-11-20', Date.parse('2026-12-20T18:30:00.000Z')))).toEqual([])
  })

  it('Paid is skipped; Overdue / missing status are still reminded', () => {
    expect(events(run('2026-12-21', NOW, 3, true, 'Paid'))).toEqual([])
    expect(events(run('2026-12-19', NOW, 3, true, 'Overdue'))).toEqual(['payment_overdue'])
    expect(events(run('2026-12-21', NOW, 3, true, undefined as unknown as string))).toEqual(['payment_due'])
  })

  it('daysBefore null with onOverdue only fires when late', () => {
    expect(events(run('2026-12-21', NOW, null, true))).toEqual([])
    expect(events(run('2026-12-19', NOW, null, true))).toEqual(['payment_overdue'])
  })

  it('a Firestore Timestamp, null or garbage due is skipped without crashing (the CRM writes strings)', () => {
    expect(run(Timestamp.fromDate(new Date('2026-12-21T00:00:00Z')), NOW)).toEqual([])
    expect(run(null, NOW)).toEqual([])
    expect(run(20261221, NOW)).toEqual([])
    expect(run('soon', NOW)).toEqual([])
  })

  // The UI's due-date editor stores fromInput('2026-12-22') = an ISO instant (IST midnight = '2026-12-21T18:30:00.000Z'); the client port parsed that fine.
  it('a full ISO due string (as written by the payment editor) is reminded', () => {
    expect(events(run('2026-12-21T18:30:00.000Z', NOW))).toEqual(['payment_due'])
  })

  it('dedupeKey is <event>:<paymentId>:<templateId>:<due>:<triggerId>', () => {
    expect(run('2026-12-22', NOW)[0].dedupeKey).toBe('payment_due:P1:p:2026-12-22:p1')
  })

  it('payer null (unresolved) is skipped', () => {
    expect(reminderCandidates({ templates: [payTpl(3, true)], now: NOW, visits: [], payments: [{ payment: { id: 'P1', due: '2026-12-21', status: 'Due' }, payer: null }] })).toEqual([])
  })
})

describe('reminders: scheduled run (enqueueReminders)', () => {
  const both = (hours = 72) => tpl('r', { triggers: [{ id: 'r1', kind: 'site_visit', reminderHours: hours }, { id: 'p1', kind: 'payment_due', daysBefore: 3, onOverdue: true }] })

  it('queries are capped at 500 and bounded to the 72h / ±30-day windows', async () => {
    setup([both()])
    await enqueueReminders(db, NOW)
    const visits = queries.find(query => query.name === 'crm_visits')
    const payments = queries.find(query => query.name === 'crm_payments')
    expect(visits).toMatchObject({ limit: 500, filters: [['when', '>', new Date(NOW).toISOString()], ['when', '<=', new Date(NOW + 72 * HOUR).toISOString()]] })
    expect(payments).toMatchObject({ limit: 500, filters: [['due', '>=', '2026-11-19'], ['due', '<=', '2027-01-19\uf8ff']] })
  })

  it('72-hour window edges: a visit at exactly +72h is reminded, +72h+1s is not', async () => {
    setup([both(72)])
    docs.set('crm_leads/L1', lead)
    docs.set('crm_visits/V1', { leadId: 'L1', status: 'Scheduled', when: new Date(NOW + 72 * HOUR).toISOString() })
    docs.set('crm_visits/V2', { leadId: 'L1', status: 'Scheduled', when: new Date(NOW + 72 * HOUR + 1000).toISOString() })
    expect(await enqueueReminders(db, NOW)).toBe(1)
    expect(outbox()[0].dedupeKey).toContain('site_visit_reminder:V1:')
  })

  it('a rescheduled visit gets a new reminder; an unchanged one is not resent', async () => {
    setup([tpl('r', { triggers: [{ id: 'r1', kind: 'site_visit', reminderHours: 24 }] })])
    docs.set('crm_leads/L1', lead)
    docs.set('crm_visits/V1', { leadId: 'L1', status: 'Scheduled', when: new Date(NOW + 5 * HOUR).toISOString() })
    expect(await enqueueReminders(db, NOW)).toBe(1)
    expect(await enqueueReminders(db, NOW + 15 * 60_000)).toBe(0)
    docs.set('crm_visits/V1', { leadId: 'L1', status: 'Rescheduled', when: new Date(NOW + 8 * HOUR).toISOString() })
    expect(await enqueueReminders(db, NOW + 30 * 60_000)).toBe(1)
    expect(await enqueueReminders(db, NOW + 45 * 60_000)).toBe(0)
    expect(outbox()).toHaveLength(2)
  })

  it('a visit whose lead was deleted, or with no leadId, is skipped', async () => {
    setup([both()])
    docs.set('crm_visits/V1', { leadId: 'GONE', status: 'Scheduled', when: new Date(NOW + HOUR).toISOString() })
    docs.set('crm_visits/V2', { status: 'Scheduled', when: new Date(NOW + HOUR).toISOString() })
    docs.set('crm_visits/V3', { leadId: 42, status: 'Scheduled', when: new Date(NOW + HOUR).toISOString() })
    expect(await enqueueReminders(db, NOW)).toBe(0)
  })

  it('payments: due window edges at ±30 days and Paid are respected end to end', async () => {
    setup([both()])
    docs.set('crm_deals/D1', { customer: 'Asha Rao', leadId: 'L1' })
    docs.set('crm_payments/P30', { dealId: 'D1', due: '2026-11-20', status: 'Overdue' })
    docs.set('crm_payments/P31', { dealId: 'D1', due: '2026-11-19', status: 'Overdue' })
    docs.set('crm_payments/PAID', { dealId: 'D1', due: '2026-12-21', status: 'Paid' })
    expect(await enqueueReminders(db, NOW)).toBe(1)
    expect(outbox()[0]).toMatchObject({ dedupeKey: 'payment_overdue:P30:r:2026-11-20:p1', leadId: 'L1', category: 'utility' })
  })

  it('payment deal without leadId falls back to customer-name lead match', async () => {
    setup([both()])
    docs.set('crm_leads/L7', lead)
    docs.set('crm_deals/D1', { customer: 'Asha Rao' })
    docs.set('crm_payments/P1', { dealId: 'D1', due: '2026-12-21', status: 'Due' })
    expect(await enqueueReminders(db, NOW)).toBe(1)
    expect(outbox()[0].leadId).toBe('L7')
  })

  it('a payment pointing at a missing deal is skipped', async () => {
    setup([both()])
    docs.set('crm_payments/P1', { dealId: 'NOPE', due: '2026-12-21', status: 'Due' })
    expect(await enqueueReminders(db, NOW)).toBe(0)
  })

  // Client-side resolvePayer matched payment.customer to a lead/deal by name; UI-created payments carry customer + booking but no dealId.
  it('a payment without dealId is resolved by customer name, as the client port did', async () => {
    setup([both()])
    docs.set('crm_leads/L1', lead)
    docs.set('crm_payments/P1', { booking: 'A-101', customer: 'Asha Rao', due: '2026-12-21', status: 'Due' })
    expect(await enqueueReminders(db, NOW)).toBe(1)
  })

  it('a payment whose due was edited in the UI (ISO instant) is reminded end to end', async () => {
    setup([both()])
    docs.set('crm_deals/D1', { customer: 'Asha Rao', leadId: 'L1' })
    docs.set('crm_payments/P1', { dealId: 'D1', due: '2026-12-21T18:30:00.000Z', status: 'Due' })
    expect(await enqueueReminders(db, NOW)).toBe(1)
  })

  it('the 500 cap: 501 due visits enqueue at most 500', async () => {
    setup([tpl('r', { triggers: [{ id: 'r1', kind: 'site_visit', reminderHours: 72 }] })])
    docs.set('crm_leads/L1', lead)
    for (let index = 0; index < 501; index += 1) docs.set(`crm_visits/V${index}`, { leadId: 'L1', status: 'Scheduled', when: new Date(NOW + HOUR + index * 1000).toISOString() })
    expect(await enqueueReminders(db, NOW)).toBe(500)
    expect(outbox().some(item => String(item.dedupeKey).startsWith('site_visit_reminder:V500:'))).toBe(false)
  })

  // Paid rows are filtered after the limit, so a backlog of 500 Paid payments in the ±30-day window (sorted first by due) starves unpaid ones.
  it('Paid payments do not consume the 500 cap ahead of unpaid ones', async () => {
    setup([both()])
    docs.set('crm_deals/D1', { customer: 'Asha Rao', leadId: 'L1' })
    for (let index = 0; index < 500; index += 1) docs.set(`crm_payments/PAID${index}`, { dealId: 'D1', due: '2026-11-25', status: 'Paid' })
    docs.set('crm_payments/DUE', { dealId: 'D1', due: '2026-12-21', status: 'Due' })
    expect(await enqueueReminders(db, NOW)).toBe(1)
  })

  it('malformed visit/payment docs do not crash the run', async () => {
    setup([both()])
    docs.set('crm_leads/L1', lead)
    docs.set('crm_visits/V1', { leadId: null, status: null, when: new Date(NOW + HOUR).toISOString() })
    docs.set('crm_visits/V2', { leadId: 'L1', when: 12345 })
    docs.set('crm_payments/P1', { dealId: 99, due: '2026-12-21', status: 'Due' })
    docs.set('crm_payments/P2', { dealId: null, due: '2026-12-21' })
    await expect(enqueueReminders(db, NOW)).resolves.toBe(0)
  })
})

describe('malformed config and docs', () => {
  it('templates doc not an array, lead_settings garbage: nothing enqueued, no crash', async () => {
    setup({ not: 'array' }, { enabled: true }, { statuses: 'x', dealStageRules: ['Booked'] })
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(0)
    expect(await onLeadStatusChanged(db, 'L1', { status: 'a' }, { status: 'b' }, NOW)).toBe(0)
    expect(await onDealStageChanged(db, 'D1', { stage: 'a' }, { stage: 'Booked', leadId: 'L1' }, NOW)).toBe(0)
    expect(await enqueueReminders(db, NOW)).toBe(0)
  })

  it('a lead with wrong-typed fields still enqueues with safe params', async () => {
    setup([tpl('n', { body: '{{name}} {{budget}} {{city}}', triggers: [{ id: 't', kind: 'new_lead' }] })])
    expect(await onLeadCreated(db, 'L1', { name: 12345, budget: 'lots', city: ['x'], source: { a: 1 } }, NOW)).toBe(1)
    expect((outbox()[0].template as { params: string[] }).params).toEqual(['12345', '-', 'x'])
  })

  it('a null entry in the templates list is ignored by new_lead matching', async () => {
    setup([null, newLeadTpl()])
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(1)
  })

  it('a null entry in the templates list does not crash lead_status', async () => {
    setup([null, tpl('s')], { enabled: true }, { statuses: [{ id: 'visit', autoTemplateId: 's' }] })
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'visit' }, NOW)).toBe(1)
  })

  it('a null entry in lead_settings.statuses does not crash lead_status', async () => {
    setup([tpl('s')], { enabled: true }, { statuses: [null, { id: 'visit', autoTemplateId: 's' }] })
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { ...lead, status: 'visit' }, NOW)).toBe(1)
  })

  it('a null trigger or a non-array triggers field on a live template does not crash new_lead', async () => {
    setup([{ ...tpl('bad'), triggers: [null] }, { ...tpl('obj'), triggers: { kind: 'new_lead' } }, newLeadTpl()])
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(1)
  })

  it('a non-array triggers field does not crash the reminder run', async () => {
    setup([{ ...tpl('obj'), triggers: { kind: 'site_visit', reminderHours: 24 } }])
    await expect(enqueueReminders(db, NOW)).resolves.toBe(0)
  })
})
