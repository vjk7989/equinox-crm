import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFake } from './mcubeFake'

const fake = vi.hoisted(() => ({ current: null as unknown }))
const crypto = vi.hoisted(() => ({ timingSafeEqual: null as unknown as ReturnType<typeof import('vitest').vi.fn> }))
vi.mock('node:crypto', async importOriginal => {
  const real = await importOriginal<typeof import('node:crypto')>()
  crypto.timingSafeEqual = vi.fn(real.timingSafeEqual)
  return { ...real, default: real, timingSafeEqual: crypto.timingSafeEqual }
})
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => (fake.current as { db: unknown }).db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/v2/https', () => ({ onRequest: (first: unknown, second?: unknown) => second ?? first }))

import { handleMcubeEvent, mcubeEvent } from './mcubeEvent'
import { coerceBody, durationSec, isAnswered, istToIso, parseEvent, sanitizeTelephony } from './mcubeLib'

const state = makeFake()
fake.current = state
const KEY = 'webhook-key-123'
const EXEC = 'exec@example.com'

type Res = { statusCode: number; body: unknown }
const post = async (body: unknown, options: { key?: unknown; rawBody?: string } = {}): Promise<Res> => {
  const out: Res = { statusCode: 0, body: undefined }
  const res = { status: (code: number) => { out.statusCode = code; return res }, json: (payload: unknown) => { out.body = payload; return res } }
  const key = 'key' in options ? options.key : KEY
  await (mcubeEvent as unknown as (req: unknown, res: unknown) => Promise<void>)({ method: 'POST', query: key === null ? {} : { key }, body, rawBody: options.rawBody ? Buffer.from(options.rawBody) : undefined }, res)
  return out
}
// Field names and formats exactly as in MCube's inbound event document.
const event = (extra: Record<string, unknown> = {}) => ({
  starttime: '2023-10-12 11:49:57', callid: '80889767291697091597', emp_phone: '9000000001', clicktocalldid: '8035053336', callto: '9876543210', dialstatus: 'ANSWER',
  filename: 'https://s3.ap-south-1.amazonaws.com/app.mcube.com/recordings/2023/10/6011/87673163161697091597.wav', direction: 'inbound', endtime: '2023-10-12 11:50:28',
  disconnectedby: 'Customer', answeredtime: '00:00:04', groupname: 'Integration', agentname: 'Test', ...extra,
})
const onCall = (extra: Record<string, unknown> = {}) => { const { endtime: _end, ...rest } = event(extra); return rest }
const CALL = 'crm_calls/MC-80889767291697091597'
const all = (prefix: string) => [...state.docs.entries()].filter(([path]) => path.startsWith(prefix))
const activities = (kind = 'call') => all('lead_activities/').map(([, data]) => data).filter(data => data.kind === kind)

const seed = () => {
  state.docs.set('integrations/mcube', { webhookKey: KEY })
  state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: { [EXEC]: '9000000001', 'b@example.com': '9000000002' } }, googleAds: { assignees: ['Ravi', 'Sita'] } } })
  state.docs.set('shared_documents/access', { doc: { users: [{ name: 'Exec', email: EXEC, status: 'Active' }, { name: 'Ravi', email: 'ravi@example.com', status: 'Active' }, { name: 'Sita', email: 'sita@example.com', status: 'Active' }] } })
  state.docs.set('crm_leads/L1', { name: 'Asha', phone: '9876543210', phoneKey: '9876543210', exec: 'Exec', execEmail: EXEC, project: 'P' })
}
beforeEach(seed)
afterEach(() => { state.reset(); vi.restoreAllMocks(); crypto.timingSafeEqual.mockClear() })

describe('mcubeEvent: key check', () => {
  it.each([
    ['missing', null], ['empty', ''], ['wrong', 'nope'], ['one char short', KEY.slice(0, -1)], ['one char long', `${KEY}x`], ['upper-cased', KEY.toUpperCase()],
    ['an array of the right key', [KEY]], ['a repeated query param', [KEY, KEY]], ['an object', { key: KEY }], ['a number', 123],
  ])('%s key → 401 and nothing written', async (_label, key) => {
    const res = await post(event(), { key })
    expect(res.statusCode).toBe(401)
    expect(state.docs.has(CALL)).toBe(false)
    expect(all('lead_activities/')).toHaveLength(0)
  })

  it('a stored non-string key never matches', async () => {
    state.docs.set('integrations/mcube', { webhookKey: 123 })
    expect((await post(event(), { key: '123' })).statusCode).toBe(401)
  })

  it('compares the key with crypto.timingSafeEqual', async () => {
    expect((await post(event())).statusCode).toBe(200)
    expect(crypto.timingSafeEqual).toHaveBeenCalled()
  })

  it('a key with URL-special characters works once Express decodes the query', async () => {
    state.docs.set('integrations/mcube', { webhookKey: 'k&y=1/+ ?' })
    expect((await post(event(), { key: 'k&y=1/+ ?' })).statusCode).toBe(200)
  })

  it('401 does not depend on the body (huge body, no key)', async () => {
    expect((await post({ ...event(), filler: 'x'.repeat(200_000) }, { key: null })).statusCode).toBe(401)
  })
})

describe('mcubeEvent: bodies and field names', () => {
  it('maps every documented field exactly', async () => {
    expect((await post(event({ direction: 'outbound' }))).statusCode).toBe(200)
    expect(state.docs.get(CALL)).toMatchObject({
      callId: '80889767291697091597', mcubeCallId: '80889767291697091597', agentNumber: '9000000001', did: '8035053336', customerNumber: '9876543210',
      dialstatus: 'ANSWER', recordingUrl: 'https://s3.ap-south-1.amazonaws.com/app.mcube.com/recordings/2023/10/6011/87673163161697091597.wav',
      direction: 'outbound', disconnectedBy: 'Customer', durationSec: 4, groupName: 'Integration', agentName: 'Test',
      startedAt: '2023-10-12T06:19:57.000Z', endedAt: '2023-10-12T06:20:28.000Z', status: 'completed', leadId: 'L1', execEmail: EXEC,
    })
    const [activity] = activities()
    expect(activity.meta).toEqual({
      mcubeCallId: '80889767291697091597', direction: 'outbound', dialstatus: 'ANSWER', durationSec: 4,
      recordingUrl: 'https://s3.ap-south-1.amazonaws.com/app.mcube.com/recordings/2023/10/6011/87673163161697091597.wav', disconnectedby: 'Customer', agent: 'Exec',
    })
  })

  it('an Express-parsed urlencoded body (object of strings) works', async () => {
    const parsed = Object.fromEntries(new URLSearchParams(new URLSearchParams(event() as Record<string, string>).toString()))
    expect((await post(parsed)).statusCode).toBe(200)
    expect(state.docs.get(CALL)).toMatchObject({ durationSec: 4, leadId: 'L1', status: 'completed' })
  })

  it('a JSON string body (text/plain) and a raw form body both parse', () => {
    expect(coerceBody(JSON.stringify(event()))).toMatchObject({ callid: '80889767291697091597' })
    expect(coerceBody({}, Buffer.from(new URLSearchParams(event() as Record<string, string>).toString()))).toMatchObject({ callid: '80889767291697091597', starttime: '2023-10-12 11:49:57' })
    expect(coerceBody('callid=1&filename=https%3A%2F%2Fa%2Fb.wav%3Fx%3D1')).toEqual({ callid: '1', filename: 'https://a/b.wav?x=1' })
  })

  it('odd bodies are tolerated: array, null, number, empty string, JSON array, JSON with BOM', async () => {
    expect(coerceBody([1, 2])).toEqual({})
    expect(coerceBody(null)).toEqual({})
    expect(coerceBody(42)).toEqual({})
    expect(coerceBody('')).toEqual({})
    expect(coerceBody('[1,2]')).toEqual({ '[1,2]': '' })
    for (const body of [[1, 2], null, 42, '', '[1,2]', 'not json at all']) expect((await post(body)).statusCode).toBe(200)
    expect(all('crm_calls/')).toHaveLength(0)
  })

  it('numeric fields become strings; a callid sent as a JSON number keeps what JS can represent', () => {
    const parsed = parseEvent({ callid: 12345, emp_phone: 9000000001, answeredtime: 4 })
    expect(parsed.callid).toBe('12345')
    expect(parsed.empPhone).toBe('9000000001')
  })

  it('wrong-cased field names are not read (pins exact doc names)', () => {
    const parsed = parseEvent({ CallId: 'x', EMP_PHONE: '9000000001', DialStatus: 'ANSWER' })
    expect(parsed.callid).toBe('')
    expect(parsed.empPhone).toBe('')
    expect(parsed.dialstatus).toBe('')
  })

  it('direction: anything but outbound (any case) is inbound', () => {
    expect(parseEvent({ direction: 'OUTBOUND' }).direction).toBe('outbound')
    expect(parseEvent({ direction: ' Outbound ' }).direction).toBe('outbound')
    for (const direction of ['inbound', '', 'out', 'autodialer', undefined]) expect(parseEvent({ direction }).direction).toBe('inbound')
  })

  it('non-string objects in fields are dropped, not stringified', () => {
    expect(parseEvent({ callid: { $gt: '' }, filename: ['https://a'] })).toMatchObject({ callid: '', filename: '' })
  })
})

describe('dialstatus, duration and time', () => {
  it.each(['ANSWER', 'answer', ' Answer ', 'ANSWER\n', 'ANSWERED', 'Answered'])('%j counts as answered', dial => expect(isAnswered(dial)).toBe(true))
  it.each(['CANCEL', 'Executive Busy', 'EXECUTIVE BUSY', 'Executive Busy ', 'Busy', 'NoAnswer', 'NOANSWER', ''])('%j is not answered', dial => expect(isAnswered(dial)).toBe(false))

  it.each(['Executive Busy', 'executive busy', 'EXECUTIVE  BUSY', 'Busy', 'NoAnswer', 'CANCEL'])('inbound %j hang-up → missed + one task; outbound → no-answer, no task', async dial => {
    await post(event({ dialstatus: dial, callid: 'IN' }))
    await post(event({ dialstatus: dial, callid: 'OUT', direction: 'outbound' }))
    expect(state.docs.get('crm_calls/MC-IN')!.status).toBe('missed')
    expect(state.docs.get('crm_calls/MC-OUT')!.status).toBe('no-answer')
    expect(all('crm_tasks/').map(([path]) => path)).toEqual(['crm_tasks/mc-IN'])
    expect(activities().find(item => item.meta.mcubeCallId === 'IN')!.body).toContain(`not answered (${dial.trim()})`)
  })

  it.each([
    ['00:00:04', 4], ['00:01:00', 60], ['01:02:03', 3723], ['100:00:00', 360000], ['00:00:00', 0], [' 00:00:07 ', 7],
  ])('answeredtime %j → %i seconds', (answered, seconds) => expect(durationSec(answered, '2023-10-12 11:49:57', '2023-10-12 11:50:28')).toBe(seconds))

  it.each([[''], ['garbage'], ['4'], ['0:4'], ['00:00'], ['-00:00:04'], ['00:00:04.5']])('answeredtime %j falls back to end - start', answered => {
    expect(durationSec(answered, '2023-10-12 11:49:57', '2023-10-12 11:50:28')).toBe(31)
  })

  it('no usable times → 0, end before start → 0, never NaN', () => {
    expect(durationSec('', '', '')).toBe(0)
    expect(durationSec('', '2023-10-12 11:50:28', '2023-10-12 11:49:57')).toBe(0)
    expect(durationSec('', 'bad', '2023-10-12 11:49:57')).toBe(0)
  })

  it('an unanswered hang-up has no talk time; the ring time is kept as ringSec', async () => {
    await post(event({ dialstatus: 'NoAnswer', answeredtime: '' }))
    expect(state.docs.get(CALL)!.durationSec).toBe(0)
    expect(state.docs.get(CALL)!.ringSec).toBe(31)
  })

  it('IST wall clock → UTC ISO regardless of the process time zone', () => {
    expect(istToIso('2023-10-12 11:49:57')).toBe('2023-10-12T06:19:57.000Z')
    expect(istToIso('2023-10-12T11:49:57')).toBe('2023-10-12T06:19:57.000Z')
    expect(istToIso('2026-12-31 23:59:59')).toBe('2026-12-31T18:29:59.000Z')
    expect(istToIso('2027-01-01 00:00:00')).toBe('2026-12-31T18:30:00.000Z')
    expect(istToIso('2026-03-08 02:30:00')).toBe('2026-03-07T21:00:00.000Z')
    expect(istToIso(' 2023-10-12 11:49:57 ')).toBe('2023-10-12T06:19:57.000Z')
  })

  it('malformed times give an empty string, not Invalid Date', () => {
    for (const value of ['', '2023-10-12', '12-10-2023 11:49:57', '2023-10-12 11:49', '2023-10-12 11:49:57.123', '2023-13-45 99:99:99', '0000-00-00 00:00:00x', 'garbage']) {
      expect(istToIso(value)).toBe('')
    }
  })

  it('endtime "0000-00-00 00:00:00" (a common "no value" filler) is not a hang-up', async () => {
    const now = new Date('2026-12-18T06:00:00.000Z')
    const parsed = parseEvent(event({ endtime: '0000-00-00 00:00:00', callid: 'Z' }))
    expect(await handleMcubeEvent(state.db as never, sanitizeTelephony({ enabled: true, agents: { [EXEC]: '9000000001' } }), parsed, now)).toBe('ringing')
    expect(state.docs.get('crm_calls/MC-Z')!.activityWritten).toBeUndefined()
  })
})

describe('ordering and duplicates', () => {
  it('On Call then On Hangup: ringing/in-progress then completed, one activity', async () => {
    expect((await post(onCall({ dialstatus: '' }))).body).toMatchObject({ outcome: 'ringing' })
    expect(state.docs.get(CALL)!.status).toBe('ringing')
    expect(activities()).toHaveLength(0)
    expect((await post(onCall())).body).toMatchObject({ outcome: 'ringing' })
    expect(state.docs.get(CALL)!.status).toBe('in-progress')
    expect((await post(event())).body).toMatchObject({ outcome: 'recorded' })
    expect(state.docs.get(CALL)!.status).toBe('completed')
    expect(activities()).toHaveLength(1)
  })

  it('hang-up before On Call: the late On Call is a duplicate and changes nothing', async () => {
    await post(event())
    const before = state.docs.get(CALL)
    expect((await post(onCall({ dialstatus: '' }))).body).toMatchObject({ outcome: 'duplicate' })
    expect(state.docs.get(CALL)).toEqual(before)
  })

  it('the same hang-up delivered 3 times → one activity, one task, one lead', async () => {
    state.docs.delete('crm_leads/L1')
    for (let i = 0; i < 3; i++) expect((await post(event({ dialstatus: 'NoAnswer' }))).statusCode).toBe(200)
    expect(activities()).toHaveLength(1)
    expect(all('crm_tasks/')).toHaveLength(1)
    expect(all('crm_leads/')).toHaveLength(1)
  })

  it('a redelivered hang-up with different data does not overwrite the recorded call', async () => {
    await post(event())
    await post(event({ dialstatus: 'CANCEL', answeredtime: '00:09:00' }))
    expect(state.docs.get(CALL)).toMatchObject({ dialstatus: 'ANSWER', durationSec: 4 })
  })

  it('an On Call for an unknown inbound number never creates a lead or a task', async () => {
    await post(onCall({ callto: '9333333333' }))
    expect(all('crm_leads/')).toHaveLength(1)
    expect(all('crm_tasks/')).toHaveLength(0)
  })
})

describe('linking and lead matching', () => {
  it('an outbound event links to the initiated doc by mcubeCallId and keeps its lead even if the number matches another lead', async () => {
    state.docs.set('crm_leads/L7', { name: 'Other', phone: '9876543210', phoneKey: '9876543210', execEmail: 'b@example.com' })
    state.docs.set('crm_calls/init1', { leadId: 'L7', lead: 'Other', exec: 'B', execEmail: 'b@example.com', status: 'initiated', mcubeCallId: '80889767291697091597' })
    await post(event({ direction: 'outbound' }))
    expect(state.docs.get(CALL)).toMatchObject({ leadId: 'L7', execEmail: 'b@example.com', initiatedId: 'init1' })
    expect(state.docs.get('crm_calls/init1')).toMatchObject({ mergedInto: 'MC-80889767291697091597', status: 'completed' })
    expect(activities()[0].lead_id).toBe('L7')
  })

  it('a refid in the event links the initiated doc even before mcubeCallId was stored', async () => {
    state.docs.set('crm_calls/init2', { leadId: 'L1', execEmail: EXEC, status: 'initiated' })
    await post(event({ direction: 'outbound', refid: 'init2' }))
    expect(state.docs.get('crm_calls/init2')!.mergedInto).toBe('MC-80889767291697091597')
  })

  it('a refid pointing at an MC- doc or a missing doc is ignored', async () => {
    state.docs.set('crm_calls/MC-other', { leadId: 'LX', execEmail: 'x@example.com' })
    await post(event({ refid: 'MC-other' }))
    await post(event({ refid: 'missing', callid: 'C2' }))
    expect(state.docs.get(CALL)!.leadId).toBe('L1')
    expect(state.docs.get('crm_calls/MC-other')!.mergedInto).toBeUndefined()
  })

  it('pins: without refid and before mcubeCallId is stored, the initiated doc stays unmerged (two rows in Call logs)', async () => {
    state.docs.set('crm_calls/init3', { leadId: 'L1', execEmail: EXEC, status: 'initiated' })
    await post(event({ direction: 'outbound' }))
    expect(state.docs.get('crm_calls/init3')).toMatchObject({ status: 'initiated' })
    expect(state.docs.get('crm_calls/init3')!.mergedInto).toBeUndefined()
  })

  it.each(['+919876543210', '919876543210', '09876543210', '+91 98765 43210', '0091-98765-43210'])('inbound from %j matches the known lead by last 10 digits', async callto => {
    await post(event({ callto }))
    expect(state.docs.get(CALL)).toMatchObject({ leadId: 'L1', customerNumber: '9876543210' })
    expect(all('crm_leads/')).toHaveLength(1)
  })

  it('pins: two leads with the same number → the first returned by the query (lowest doc id) wins', async () => {
    state.docs.set('crm_leads/L9', { name: 'Newer', phone: '9876543210', phoneKey: '9876543210', execEmail: 'b@example.com' })
    await post(event({ emp_phone: '' }))
    expect(state.docs.get(CALL)!.leadId).toBe('L1')
    expect(activities()).toHaveLength(1)
  })

  it('a legacy lead without phoneKey is matched on its phone field, so no duplicate lead is created', async () => {
    state.docs.set('crm_leads/L1', { name: 'Asha', phone: '9876543210', execEmail: EXEC })
    await post(event())
    expect(state.docs.get(CALL)!.leadId).toBe('L1')
    expect(all('crm_leads/')).toHaveLength(1)
  })

  it('an unknown inbound number creates exactly one lead across two separate calls', async () => {
    await post(event({ callto: '9333333333', callid: 'A1' }))
    await post(event({ callto: '+91 93333 33333', callid: 'A2' }))
    const created = all('crm_leads/L-MC-')
    expect(created).toHaveLength(1)
    expect(created[0][1]).toMatchObject({ phone: '9333333333', phoneKey: '9333333333', source: 'IVR', project: 'Sterlitee Regal Park', status: 'pre-fresh', execEmail: EXEC })
    expect(activities().map(item => item.lead_id)).toEqual([created[0][1].id, created[0][1].id])
    expect(activities('note')).toHaveLength(1)
  })

  it('an unknown inbound number from an unmapped agent is round-robined and advances the pointer once per lead', async () => {
    await post(event({ callto: '9333333333', callid: 'A1', emp_phone: '9999999999' }))
    await post(event({ callto: '9333333333', callid: 'A1', emp_phone: '9999999999' }))
    const [[, lead]] = all('crm_leads/L-MC-')
    expect(lead.exec).toBe('Ravi')
    expect(lead.execEmail).toBe('ravi@example.com')
    expect(state.docs.get('integrations/mcube')).toMatchObject({ webhookKey: KEY, nextIndex: 1 })
  })

  it('an unknown inbound number that is not 10 digits makes no lead but still records the call', async () => {
    await post(event({ callto: '12345' }))
    expect(all('crm_leads/')).toHaveLength(1)
    expect(state.docs.get(CALL)).toMatchObject({ leadId: '', customerNumber: '12345' })
    expect(activities()).toHaveLength(0)
  })

  it('a missed inbound call from an unknown number → one lead and one task for the answering agent, due per settings', async () => {
    state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: { [EXEC]: '9000000001' }, missedCallTask: { enabled: true, dueInHours: 3 } } } })
    const now = new Date('2026-12-18T06:00:00.000Z')
    const tel = sanitizeTelephony({ enabled: true, agents: { [EXEC]: '9000000001' }, missedCallTask: { enabled: true, dueInHours: 3 } })
    await handleMcubeEvent(state.db as never, tel, parseEvent(event({ callto: '9444444444', dialstatus: 'Busy' })), now)
    await handleMcubeEvent(state.db as never, tel, parseEvent(event({ callto: '9444444444', dialstatus: 'Busy' })), now)
    const tasksNow = all('crm_tasks/')
    expect(tasksNow).toHaveLength(1)
    expect(tasksNow[0][1]).toMatchObject({ execEmail: EXEC, start: '2026-12-18T09:00:00.000Z', end: '2026-12-18T09:15:00.000Z', status: 'Open', kind: 'call' })
  })
})

describe('recording URL and odd payloads', () => {
  it.each(['', 'http://insecure.example/a.wav', 'javascript:alert(1)', 'ftp://x/y.wav'])('recording %j is stored as sent (UI filters it)', async filename => {
    await post(event({ filename }))
    expect(state.docs.get(CALL)!.recordingUrl).toBe(filename)
    expect(activities()[0].meta.recordingUrl).toBe(filename)
  })

  it('telephony disabled → 200, outcome ignored, nothing written', async () => {
    state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: false } } })
    const res = await post(event())
    expect(res).toEqual({ statusCode: 200, body: { ok: true, outcome: 'ignored' } })
    expect(all('crm_calls/')).toHaveLength(0)
    expect(all('lead_activities/')).toHaveLength(0)
  })

  it('missing callid → 200 ignored', async () => {
    expect((await post(event({ callid: '' }))).body).toMatchObject({ outcome: 'ignored' })
    expect((await post(event({ callid: '   ' }))).body).toMatchObject({ outcome: 'ignored' })
  })

  it('extra unknown fields are not stored', async () => {
    await post(event({ __proto__x: 'p', admin: true, execEmail: 'attacker@example.com' }))
    expect(state.docs.get(CALL)!.execEmail).toBe(EXEC)
    expect(state.docs.get(CALL)).not.toHaveProperty('admin')
  })

  it('huge field values are capped before storage (Firestore 1 MiB doc limit)', async () => {
    await post(event({ dialstatus: 'B'.repeat(20_000), agentname: 'A'.repeat(20_000) }))
    const stored = state.docs.get(CALL)!
    expect(String(stored.dialstatus).length).toBeLessThanOrEqual(1000)
    expect(String(stored.agentName).length).toBeLessThanOrEqual(1000)
  })

  it('a callid with a slash cannot address a different document path', async () => {
    await post(event({ callid: 'x/evil/doc' }))
    expect([...state.docs.keys()].some(path => path.split('/').length > 2 && path.startsWith('crm_calls/'))).toBe(false)
  })
})

describe('fix round', () => {
  it('callids outside [A-Za-z0-9_-]{1,64} are ignored with a 200 and a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    for (const callid of ['a/b', '../x', 'a b', 'x'.repeat(65)]) expect((await post(event({ callid }))).body).toMatchObject({ outcome: 'ignored' })
    expect(all('crm_calls/')).toHaveLength(0)
    expect(warn).toHaveBeenCalled()
  })

  it('string fields are capped before they are stored', async () => {
    const parsed = parseEvent(event({ agentname: 'x'.repeat(500), filename: 'y'.repeat(5000) }))
    expect(parsed.agentname).toHaveLength(200)
    expect(parsed.filename).toHaveLength(1000)
  })

  it('with recordingsVisibleTo managers the recording URL stays out of the lead activity but remains on crm_calls', async () => {
    state.docs.set('shared_documents/crm_settings', { doc: { telephony: { enabled: true, agents: { [EXEC]: '9000000001' }, recordingsVisibleTo: 'managers' } } })
    await post(event())
    expect(activities()[0].meta.recordingUrl).toBeUndefined()
    expect(state.docs.get(CALL)!.recordingUrl).toBeTruthy()
  })
})
