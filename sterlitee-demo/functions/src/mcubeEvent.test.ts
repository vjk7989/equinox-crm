import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFake } from './mcubeFake'

const fake = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => (fake.current as { db: unknown }).db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/v2/https', () => ({ onRequest: (first: unknown, second?: unknown) => second ?? first }))

import { mcubeEvent } from './mcubeEvent'

const state = makeFake()
fake.current = state
const KEY = 'webhook-key-123'
const EXEC = 'exec@example.com'

type Res = { statusCode: number; body: unknown }
const post = async (body: unknown, options: { key?: string | null; rawBody?: string } = {}): Promise<Res> => {
  const out: Res = { statusCode: 0, body: undefined }
  const res = { status: (code: number) => { out.statusCode = code; return res }, json: (payload: unknown) => { out.body = payload; return res } }
  const key = options.key === undefined ? KEY : options.key
  await (mcubeEvent as unknown as (req: unknown, res: unknown) => Promise<void>)({ method: 'POST', query: key === null ? {} : { key }, body, rawBody: options.rawBody ? Buffer.from(options.rawBody) : undefined }, res)
  return out
}

const hangup = (extra: Record<string, string> = {}) => ({
  starttime: '2026-12-18 11:49:57', callid: 'C1', emp_phone: '9000000001', clicktocalldid: '8035053336', callto: '9876543210', dialstatus: 'ANSWER',
  filename: 'https://rec.example/a.wav', direction: 'outbound', endtime: '2026-12-18 11:50:57', disconnectedby: 'Customer', answeredtime: '00:00:41', groupname: 'Integration', agentname: 'Exec', ...extra,
})
const activities = () => [...state.docs.entries()].filter(([path]) => path.startsWith('lead_activities/')).map(([, data]) => data)
const leads = () => [...state.docs.entries()].filter(([path]) => path.startsWith('crm_leads/'))
const tasks = () => [...state.docs.entries()].filter(([path]) => path.startsWith('crm_tasks/'))

beforeEach(() => {
  state.docs.set('integrations/mcube', { webhookKey: KEY })
  state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: { [EXEC]: '9000000001', 'b@example.com': '9000000002' } }, googleAds: { assignees: ['Ravi', 'Sita'] } } })
  state.docs.set('shared_documents/access', { doc: { users: [{ name: 'Exec', email: EXEC, status: 'Active' }, { name: 'Ravi', email: 'ravi@example.com', status: 'Active' }, { name: 'Sita', email: 'sita@example.com', status: 'Active' }] } })
  state.docs.set('crm_leads/L1', { name: 'Asha', phone: '9876543210', phoneKey: '9876543210', exec: 'Exec', execEmail: EXEC, project: 'P' })
})
afterEach(() => { state.reset(); vi.restoreAllMocks() })

describe('auth and bodies', () => {
  it('returns 401 for a missing, wrong or non-string key and never touches data', async () => {
    for (const key of [null, 'nope', ''] as const) expect((await post(hangup(), { key })).statusCode).toBe(401)
    expect(state.docs.has('crm_calls/MC-C1')).toBe(false)
  })

  it('returns 401 when no key is configured', async () => {
    state.docs.delete('integrations/mcube')
    expect((await post(hangup())).statusCode).toBe(401)
  })

  it('accepts a JSON body and a form body (raw fallback) the same way', async () => {
    expect((await post(hangup())).statusCode).toBe(200)
    expect(state.docs.get('crm_calls/MC-C1')).toMatchObject({ durationSec: 41, leadId: 'L1' })
    state.reset(); beforeEachSeed()
    const form = new URLSearchParams(hangup({ callid: 'C2' })).toString()
    expect((await post({}, { rawBody: form })).statusCode).toBe(200)
    expect(state.docs.get('crm_calls/MC-C2')).toMatchObject({ durationSec: 41, leadId: 'L1' })
  })

  it('tolerates missing fields with a 200', async () => {
    expect((await post({})).statusCode).toBe(200)
    expect((await post({ callid: 'C9' })).statusCode).toBe(200)
  })

  it('answers 500 only when Firestore fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    state.db.fail = new Error('boom')
    expect((await post(hangup())).statusCode).toBe(500)
  })

  it('ignores events while telephony is switched off', async () => {
    state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: false } } })
    expect((await post(hangup())).statusCode).toBe(200)
    expect(state.docs.has('crm_calls/MC-C1')).toBe(false)
  })
})

function beforeEachSeed() {
  state.docs.set('integrations/mcube', { webhookKey: KEY })
  state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: { [EXEC]: '9000000001' } } } })
  state.docs.set('crm_leads/L1', { name: 'Asha', phone: '9876543210', phoneKey: '9876543210', exec: 'Exec', execEmail: EXEC })
}

describe('outbound', () => {
  it('writes the hang-up activity once and ignores a duplicate delivery', async () => {
    await post(hangup())
    await post(hangup())
    expect(activities()).toHaveLength(1)
    expect(activities()[0]).toMatchObject({
      lead_id: 'L1', kind: 'call', author_email: 'mcube@sterlitee.com',
      meta: { mcubeCallId: 'C1', direction: 'outbound', dialstatus: 'ANSWER', durationSec: 41, recordingUrl: 'https://rec.example/a.wav', disconnectedby: 'Customer', agent: 'Exec' },
    })
    expect(state.docs.get('crm_calls/MC-C1')).toMatchObject({ status: 'completed', activityWritten: true, startedAt: '2026-12-18T06:19:57.000Z', endedAt: '2026-12-18T06:20:57.000Z', execEmail: EXEC })
  })

  it('derives the duration from start and end when answeredtime is missing', async () => {
    await post(hangup({ answeredtime: '' }))
    expect(state.docs.get('crm_calls/MC-C1')!.durationSec).toBe(60)
  })

  it('links the initiated call doc and keeps its lead and executive', async () => {
    state.docs.set('crm_calls/abc', { leadId: 'L1', lead: 'Asha', exec: 'Exec', execEmail: EXEC, direction: 'outbound', status: 'initiated', mcubeCallId: 'C1' })
    await post(hangup({ emp_phone: '' }))
    expect(state.docs.get('crm_calls/MC-C1')).toMatchObject({ initiatedId: 'abc', execEmail: EXEC, leadId: 'L1' })
    expect(state.docs.get('crm_calls/abc')).toMatchObject({ mergedInto: 'MC-C1', status: 'completed' })
  })

  it('an On Call event only upserts ringing/in-progress, and a late one cannot undo a hang-up', async () => {
    await post(hangup({ endtime: '', answeredtime: '', dialstatus: '', filename: '' }))
    expect(state.docs.get('crm_calls/MC-C1')).toMatchObject({ status: 'ringing' })
    expect(activities()).toHaveLength(0)
    await post(hangup({ endtime: '', answeredtime: '', dialstatus: 'ANSWER' }))
    expect(state.docs.get('crm_calls/MC-C1')!.status).toBe('in-progress')
    await post(hangup())
    await post(hangup({ endtime: '', dialstatus: '' }))
    expect(state.docs.get('crm_calls/MC-C1')!.status).toBe('completed')
    expect(activities()).toHaveLength(1)
  })

  it('an unknown outbound number records the call but makes no lead', async () => {
    await post(hangup({ callto: '9111111111' }))
    expect(leads()).toHaveLength(1)
    expect(activities()).toHaveLength(0)
  })
})

describe('inbound', () => {
  const inbound = (extra: Record<string, string> = {}) => hangup({ direction: 'inbound', ...extra })

  it('a known number gets the activity on the existing lead', async () => {
    await post(inbound())
    expect(activities()).toHaveLength(1)
    expect(activities()[0]).toMatchObject({ lead_id: 'L1', meta: { direction: 'inbound' } })
    expect(leads()).toHaveLength(1)
    expect(tasks()).toHaveLength(0)
  })

  it('matches a known number given with a +91 prefix', async () => {
    await post(inbound({ callto: '+91 98765 43210' }))
    expect(leads()).toHaveLength(1)
    expect(activities()[0].lead_id).toBe('L1')
  })

  it('an unknown number creates a lead assigned to the mapped answering agent', async () => {
    await post(inbound({ callto: '9123456780' }))
    const [created] = leads().filter(([path]) => path !== 'crm_leads/L1')
    expect(created[1]).toMatchObject({ phone: '9123456780', phoneKey: '9123456780', source: 'IVR', project: 'Sterlitee Regal Park', status: 'pre-fresh', exec: 'Exec', execEmail: EXEC })
    expect(state.docs.get('integrations/mcube')!.nextIndex).toBeUndefined()
    expect(activities().map(item => item.lead_id)).toEqual([created[0].slice(10), created[0].slice(10)])
    await post(inbound({ callto: '9123456780' }))
    expect(leads()).toHaveLength(2)
  })

  it('an unknown number with an unmapped agent is assigned round-robin', async () => {
    await post(inbound({ callto: '9123456780', callid: 'R1', emp_phone: '9555555555' }))
    await post(inbound({ callto: '9123456781', callid: 'R2', emp_phone: '9555555555' }))
    const owners = leads().filter(([path]) => path !== 'crm_leads/L1').map(([, data]) => [data.phone, data.exec, data.execEmail])
    expect(owners).toEqual([['9123456780', 'Ravi', 'ravi@example.com'], ['9123456781', 'Sita', 'sita@example.com']])
  })

  it('does not create a lead when inbound lead creation is off', async () => {
    state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: {}, inbound: { createLeads: false } } } })
    await post(inbound({ callto: '9123456780' }))
    expect(leads()).toHaveLength(1)
    expect(state.docs.get('crm_calls/MC-C1')).toBeDefined()
  })

  it('a missed inbound call creates one follow-up task for the executive', async () => {
    const missed = inbound({ dialstatus: 'NoAnswer', answeredtime: '' })
    await post(missed)
    await post(missed)
    expect(tasks()).toHaveLength(1)
    expect(tasks()[0][0]).toBe('crm_tasks/mc-C1')
    expect(tasks()[0][1]).toMatchObject({ kind: 'call', leadId: 'L1', exec: 'Exec', execEmail: EXEC, status: 'Open', title: 'Call back: Asha' })
    expect(state.docs.get('crm_calls/MC-C1')!.status).toBe('missed')
    expect(activities()).toHaveLength(1)
  })

  it('a missed outbound call or a disabled missed-call task makes no task', async () => {
    await post(hangup({ dialstatus: 'NoAnswer', answeredtime: '' }))
    expect(tasks()).toHaveLength(0)
    expect(state.docs.get('crm_calls/MC-C1')!.status).toBe('no-answer')
    state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: {}, missedCallTask: { enabled: false } } } })
    await post(inbound({ callid: 'C5', dialstatus: 'NoAnswer' }))
    expect(tasks()).toHaveLength(0)
  })
})

describe('secrets', () => {
  it('never logs the webhook key', async () => {
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')].map(spy => spy.mockImplementation(() => undefined))
    await post(hangup())
    await post(hangup(), { key: 'wrong' })
    state.db.fail = new Error('boom')
    await post(hangup({ callid: 'C7' }))
    expect(JSON.stringify(spies.map(spy => spy.mock.calls))).not.toContain(KEY)
  })
})
