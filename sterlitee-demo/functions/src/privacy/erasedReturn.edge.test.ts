// R7 fixes in live code: an erased number that returns twice at once or a third time, and the lead trigger's transactions.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authed } from '../phase4/testKit'

type Row = Record<string, any>
// In-memory Firestore: buffered optimistic transactions, atomic batches, field deletes, arrayUnion and dotted updates.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Record<string, any>>()
  const hooks = { failOn: '', auto: 0, beforeCommit: undefined as undefined | (() => Promise<unknown> | void) }
  const DELETE = '__delete'
  const isMap = (value: any) => !!value && typeof value === 'object' && !Array.isArray(value) && !value.__union && !(value instanceof Date)
  const settle = (old: any, value: any): any => (value?.__union
    ? [...(Array.isArray(old) ? old : []), ...value.__union.filter((item: any) => !(old ?? []).some((other: any) => JSON.stringify(other) === JSON.stringify(item)))] : structuredClone(value))
  const put = (into: any, patch: any, deep: boolean): any => {
    const next = { ...into }
    for (const [key, value] of Object.entries<any>(patch)) {
      if (value === DELETE) delete next[key]
      else next[key] = deep && isMap(value) ? put(isMap(next[key]) ? next[key] : {}, value, true) : settle(next[key], value)
    }
    return next
  }
  const check = (path: string) => { if (hooks.failOn && path === hooks.failOn) throw new Error('write failed') }
  const write = {
    set: (path: string, data: any, options?: any) => { check(path); docs.set(path, put(options?.merge ? docs.get(path) ?? {} : {}, data, !!options?.merge)) },
    update: (path: string, patch: any) => {
      check(path)
      if (!docs.has(path)) throw Object.assign(new Error(`no document ${path}`), { code: 5 })
      let next = docs.get(path)!
      for (const [key, value] of Object.entries<any>(patch)) {
        const [first, rest] = key.split('.')
        next = put(next, { [first]: rest ? put(next[first] ?? {}, { [rest]: value }, false) : value }, false)
      }
      docs.set(path, next)
    },
    create: (path: string, data: any) => {
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      write.set(path, data)
    },
    delete: (path: string) => { check(path); docs.delete(path) },
  }
  const snap = (path: string): any => ({ id: path.split('/').pop(), ref: ref(path), exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string): any => ({
    path, id: path.split('/').pop(), state: () => JSON.stringify(docs.get(path)), get: async () => snap(path),
    set: async (data: any, options?: any) => write.set(path, data, options), update: async (patch: any) => write.update(path, patch),
    create: async (data: any) => write.create(path, data), delete: async () => write.delete(path),
  })
  const TESTS: Record<string, (a: any, b: any) => boolean> = {
    '==': (a, b) => a === b, '!=': (a, b) => a !== undefined && a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
    in: (a, b) => b.includes(a), 'array-contains': (a, b) => Array.isArray(a) && a.includes(b),
  }
  const query = (name: string, filters: [string, string, any][] = [], max = Infinity): any => {
    const found = () => [...docs.keys()].filter(path => path.startsWith(`${name}/`) && !path.slice(name.length + 1).includes('/')
      && filters.every(([field, op, value]) => { const at = field.split('.').reduce((row: any, key) => row?.[key], docs.get(path)); return at !== undefined && TESTS[op](at, value) })).sort().slice(0, max)
    return {
      where: (field: string, op: string, value: any) => query(name, [...filters, [field, op, value]], max),
      orderBy: () => query(name, filters, max), select: () => query(name, filters, max), limit: (count: number) => query(name, filters, count),
      get: async () => { const rows = found().map(snap); return { docs: rows, size: rows.length, empty: !rows.length } },
      state: () => JSON.stringify(found().map(path => [path, docs.get(path)])),
    }
  }
  // All or nothing, as a commit is.
  const commit = (writes: (() => void)[]) => {
    const saved = new Map(docs)
    try { writes.forEach(run => run()) } catch (error) { docs.clear(); saved.forEach((row, path) => docs.set(path, row)); throw error }
  }
  const writer = (writes: (() => void)[]) => ({
    set: (target: any, data: any, options?: any) => void writes.push(() => write.set(target.path, data, options)),
    update: (target: any, patch: any) => void writes.push(() => write.update(target.path, patch)),
    create: (target: any, data: any) => void writes.push(() => write.create(target.path, data)),
    delete: (target: any) => void writes.push(() => write.delete(target.path)),
  })
  const db: any = {
    doc: ref,
    collection: (name: string) => ({ ...query(name), doc: (id?: string) => ref(`${name}/${id ?? `auto${++hooks.auto}`}`) }),
    collectionGroup: (name: string) => ({ select() { return this }, orderBy: () => ({ limit: () => ({ get: async () => ({ docs: [...docs.keys()].filter(path => path.split('/').slice(-2)[0] === name).map(snap) }) }) }) }),
    batch: () => { const writes: (() => void)[] = []; return { ...writer(writes), commit: async () => commit(writes) } },
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const reads: { target: any; state: string }[] = []
        const writes: (() => void)[] = []
        const out = await work({ ...writer(writes), get: async (target: any) => { if (writes.length) throw new Error('read after write'); reads.push({ target, state: target.state() }); return target.get() } })
        const rival = hooks.beforeCommit
        hooks.beforeCommit = undefined
        await rival?.()
        if (reads.every(read => read.target.state() === read.state)) { commit(writes); return out }
      }
      throw Object.assign(new Error('contention'), { code: 10 })
    },
  }
  return { docs, hooks, db, DELETE }
})
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({
  ...(await original<object>()), getFirestore: () => fake.db,
  FieldValue: { delete: () => fake.DELETE, serverTimestamp: () => '2026-12-23T06:00:00.000Z', arrayUnion: (...items: unknown[]) => ({ __union: items }) },
}))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  const last = (first: unknown, second?: unknown) => second ?? first
  return { HttpsError, onCall: last, onRequest: last }
})
vi.mock('firebase-functions/v2/firestore', () => {
  const last = (...args: unknown[]) => args[args.length - 1]
  return { onDocumentWritten: last, onDocumentUpdated: last, onDocumentCreated: last }
})
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))

const erase = await import('./erase')
const { privacySettingsSave } = await import('./person')
const { isErasedLead, unerasedLeadId } = await import('../archived')
const { crmApprovalDecide } = await import('../crmApprovals')
const { leadStatusTriggers } = await import('../leadTriggers')
const { ingestInbound } = await import('../waInbound')
const { handleMcubeEvent } = await import('../mcubeEvent')
const { sanitizeTelephony } = await import('../mcubeLib')
const { registerCustomer } = await import('../partners/registrations')

const { docs, hooks, db } = fake
const ASHA = '9000000001'
const ADMIN = 'adm@x.com'
const SECOND = 'two@x.com'
const NOW = new Date('2026-12-23T06:00:00.000Z')
const doc = (path: string) => docs.get(path) as any
const put = (path: string, data: Row) => void docs.set(path, data)
const under = (prefix: string) => [...docs].filter(([path]) => path.startsWith(prefix))
const leads = () => under('crm_leads/').map(([path, row]) => ({ ...row, key: path.split('/')[1] }) as Row)
const live = () => leads().filter(row => !row.erasedAt)
const call = (fn: unknown, email: string, data: unknown = {}) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email), data })
const eraseAsha = async () => {
  const { id, approvalId } = await call(erase.privacyEraseRequest, ADMIN, { phone: ASHA, reason: 'asked by the person' })
  await call(crmApprovalDecide, SECOND, { id: approvalId, decision: 'approve', note: 'ok', listSeen: doc(`privacy_requests/${doc(`approvals/${approvalId}`).subjectId}`).digest })
  expect((await call(erase.privacyEraseRun, ADMIN, { id })).status).toBe('done')
}
const whatsapp = (id: string, body = 'Hello') => ingestInbound(db, { id, from: `91${ASHA}`, timestamp: String(NOW.getTime() / 1000), type: 'text', text: { body } }, 'Asha')
const ring = (callid: string, extra: Row = {}) => handleMcubeEvent(db, sanitizeTelephony({ enabled: true }), {
  callid, starttime: '2026-12-23 11:00:00', endtime: '2026-12-23 11:01:00', empPhone: '', did: '', customer: ASHA, dialstatus: 'ANSWER', filename: '', direction: 'inbound', disconnectedby: '', answeredtime: '00:00:30', groupname: '', agentname: '', refid: '', ...extra,
}, NOW)
const asha = (extra: Row = {}) => ({ name: 'Asha Rao', phone: ASHA, phoneKey: ASHA, email: 'asha.rao@example.com', status: 'pre-fresh', exec: 'Exec', execEmail: 'e@x.com', created: '2026-10-01T00:00:00.000Z', ...extra })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  docs.clear()
  Object.assign(hooks, { failOn: '', auto: 0, beforeCommit: undefined })
  put(`allowlist/${ADMIN}`, { role: 'admin' })
  put(`allowlist/${SECOND}`, { role: 'admin' })
  put('shared_documents/access', { doc: { users: [ADMIN, SECOND].map(email => ({ email, name: email, roleId: 'admin', status: 'Active' })) } })
  put('shared_documents/crm_settings', { doc: {} })
})
afterEach(() => vi.useRealTimers())

describe('isErasedLead and unerasedLeadId', () => {
  it('only a set erasedAt counts; a merge mark, an empty value or nothing does not', () => {
    expect(isErasedLead({ erasedAt: '2026-12-01T00:00:00.000Z' })).toBe(true)
    for (const row of [undefined, null, {}, { erasedAt: '' }, { erasedAt: null }, { eraseMark: 'x' }, { name: 'Erased' }]) expect(isErasedLead(row)).toBe(false)
  })
  it.each<[string, Record<string, Row>, string]>([
    ['nothing there', {}, 'L'], ['a live lead there', { L: { name: 'A' } }, 'L'], ['an erased one', { L: { erasedAt: 'x' } }, 'L-2'],
    ['two erased', { L: { erasedAt: 'x' }, 'L-2': { erasedAt: 'x' } }, 'L-3'], ['erased, then live', { L: { erasedAt: 'x' }, 'L-2': {} }, 'L-2'],
  ])('%s', async (_name, rows, expected) => {
    const read = vi.fn(async (id: string) => rows[id])
    expect(await unerasedLeadId(read, 'L')).toBe(expected)
    expect(read.mock.calls.length).toBeLessThanOrEqual(3)
  })
})

describe('an erased number gets in touch again, twice at once or twice delivered', () => {
  const erasedBy = async (first: () => Promise<unknown>) => { await first(); await eraseAsha() }
  it('the same WhatsApp message delivered twice, in turn and at once', async () => {
    await erasedBy(() => whatsapp('w1'))
    expect(await whatsapp('w2')).toBe('created')
    expect(await whatsapp('w2')).toBe('skipped')
    expect((await Promise.all([whatsapp('w3'), whatsapp('w3')])).sort()).toEqual(['created', 'skipped'])
    expect(live()).toHaveLength(1)
    expect(under('lead_activities/').filter(([, row]) => row.lead_id === live()[0].key)).toHaveLength(2)
  })
  it('two different WhatsApp messages at once make one lead', async () => {
    await erasedBy(() => whatsapp('w1'))
    expect(await Promise.all([whatsapp('w2'), whatsapp('w3')])).toEqual(['created', 'created'])
    expect(live()).toHaveLength(1)
    expect([doc('wa_messages/w2').leadId, doc('wa_messages/w3').leadId]).toEqual([live()[0].key, live()[0].key])
  })
  it('a message from before the erase, delivered again after it, brings nothing back', async () => {
    await erasedBy(() => whatsapp('w1'))
    const settled = structuredClone([...docs])
    expect(await whatsapp('w1')).toBe('skipped')
    expect([...docs]).toEqual(settled)
  })
  it('STOP from an erased number is recorded and answered once', async () => {
    await erasedBy(() => whatsapp('w1'))
    await whatsapp('w2', 'STOP')
    await whatsapp('w2', 'STOP')
    expect(doc(`wa_optouts/${ASHA}`)).toMatchObject({ leadId: live()[0].key })
    expect(under('wa_outbox/optout-')).toHaveLength(1)
    expect(live()[0]).toMatchObject({ waOptOut: true })
  })
  it('the same call hung up twice, in turn and at once', async () => {
    await erasedBy(() => ring('c1'))
    expect(await ring('c2')).toBe('recorded')
    expect(await ring('c2')).toBe('duplicate')
    expect((await Promise.all([ring('c3'), ring('c3')])).sort()).toEqual(['duplicate', 'recorded'])
    expect(live()).toHaveLength(1)
  })
  it('two calls at once make one lead', async () => {
    await erasedBy(() => ring('c1'))
    await Promise.all([ring('c2'), ring('c3')])
    expect(live()).toHaveLength(1)
    expect([doc('crm_calls/MC-c2').leadId, doc('crm_calls/MC-c3').leadId]).toEqual([live()[0].key, live()[0].key])
  })
  it('a call that rang before the erase and is hung up after it lands on a new lead', async () => {
    put('crm_leads/b', asha())
    await ring('c1', { endtime: '' })
    await eraseAsha()
    const before = structuredClone(doc('crm_leads/b'))
    await ring('c1')
    expect(doc('crm_leads/b')).toEqual(before)
    expect(doc('crm_calls/MC-c1').leadId).toBe(live()[0].key)
  })
  it('a call the app started before the erase leaves the erased lead alone and drops its name', async () => {
    put('crm_leads/b', asha())
    put('crm_calls/r1', { leadId: 'b', lead: 'Asha Rao', exec: 'Exec', execEmail: 'e@x.com', customerNumber: ASHA })
    await eraseAsha()
    await ring('c1', { direction: 'outbound', refid: 'r1' })
    expect(under('lead_activities/').filter(([, row]) => row.lead_id === 'b')).toEqual([])
    expect(JSON.stringify(doc('crm_calls/MC-c1'))).not.toContain('Asha')
    expect(doc('crm_calls/MC-c1').leadId).toBe('')
  })
  it('an erase that lands while the call is being saved: nothing is added to the erased lead', async () => {
    put('crm_leads/b', asha())
    // The lead is looked up before the transaction; the erase finishes in between.
    hooks.beforeCommit = eraseAsha
    await ring('c1')
    expect(doc('crm_leads/b').name).toBe('Erased')
    expect(under('lead_activities/').filter(([, row]) => row.lead_id === 'b')).toEqual([])
    expect(JSON.stringify(doc('crm_calls/MC-c1'))).not.toContain('Asha')
  })
  it('an erase that lands while a message is being saved: the message starts a new lead', async () => {
    put('crm_leads/b', asha())
    hooks.beforeCommit = eraseAsha
    expect(await whatsapp('w1')).toBe('created')
    expect(under('lead_activities/').filter(([, row]) => row.lead_id === 'b')).toEqual([])
    expect(live()).toHaveLength(1)
  })
  it.each<[string, (turn: number) => Promise<unknown>]>([['WhatsApp', turn => whatsapp(`w${turn}`)], ['a call', turn => ring(`c${turn}`)]])('a third and fourth return through %s, each after another erase', async (_name, contact) => {
    for (let turn = 1; turn <= 4; turn += 1) {
      const before = structuredClone(leads())
      await contact(turn)
      expect(live()).toHaveLength(1)
      expect(leads().filter(row => row.erasedAt)).toEqual(before)
      expect(doc(`crm_leads/${live()[0].key}`)).toMatchObject({ id: live()[0].key, phoneKey: ASHA })
      await eraseAsha()
    }
    expect(leads()).toHaveLength(4)
    expect(under('').filter(([path, row]) => !path.startsWith('partner_keys/') && JSON.stringify(row).includes(ASHA) && path.startsWith('crm_leads/'))).toEqual([])
  })
  it('erased and live lead on one number: the live one is used whichever comes first', async () => {
    put('crm_leads/a', { ...asha(), name: 'Erased', erasedAt: 'x' })
    put('crm_leads/z', asha())
    await whatsapp('w1'); await ring('c1')
    expect([doc('wa_messages/w1').leadId, doc('crm_calls/MC-c1').leadId]).toEqual(['z', 'z'])
    expect(leads()).toHaveLength(2)
  })
})

describe('partners and an erased customer', () => {
  const partner = (id: string) => put(`crm_partners/${id}`, { kind: 'cp', name: `${id} Realty`, status: 'active', archived: false, listItemId: id, version: 1 })
  const register = (id: string) => registerCustomer(db, id, { name: 'Asha Rao', phone: ASHA }, 'acc@x.com', NOW)
  beforeEach(() => { partner('p1'); partner('p2') })
  it('two partners at once: one registered, one duplicate, one new lead', async () => {
    await register('p1'); await eraseAsha()
    const both = await Promise.all([register('p1'), register('p2')])
    expect(both.map(({ status }) => status).sort()).toEqual(['duplicate', 'registered'])
    expect(live()).toHaveLength(1)
  })
  it('the same partner twice at once: one registration, one lead', async () => {
    await register('p1'); await eraseAsha()
    const [one, two] = await Promise.all([register('p1'), register('p1')])
    expect(one).toEqual(two)
    expect(live()).toHaveLength(1)
  })
  it('a third return after a second erase', async () => {
    await register('p1'); await eraseAsha()
    await register('p2'); await eraseAsha()
    expect(await register('p1')).toMatchObject({ status: 'registered', heldBy: 'p1' })
    expect(live()).toHaveLength(1)
    expect(leads()).toHaveLength(3)
  })
  it('a protection whose registration or lead cannot be found still holds', async () => {
    const until = '2027-03-01T00:00:00.000Z'
    put(`partner_keys/phone-${ASHA}`, { partnerId: 'p1', registrationId: 'gone', at: NOW.toISOString(), protectedUntil: until })
    expect(await register('p2')).toMatchObject({ status: 'duplicate', heldBy: 'p1' })
    put('partner_registrations/gone', { partnerId: 'p1', leadId: 'missing' })
    expect(await register('p2')).toMatchObject({ status: 'duplicate', heldBy: 'p1' })
  })
})

describe('the lead trigger, now writing in transactions', () => {
  const STATUSES = { doc: { statuses: [{ id: 'pre-fresh' }, { id: 'hot', followUp: { kind: 'call', dueInHours: 2 } }] } }
  const fire = (before: Row | null, after: Row, time = NOW.toISOString()) => (leadStatusTriggers as unknown as (event: unknown) => Promise<void>)({ data: { before: { data: () => before ?? undefined }, after: { data: () => structuredClone(after), ref: db.doc('crm_leads/b') } }, params: { leadId: 'b' }, time })
  const rows = (prefix: string) => under(`lead_activities/${prefix}-`)
  const before: Row = asha({ city: 'Bengaluru', custom: { spouse: 'Kiran' }, firstSource: 'Meta' })
  const after = { ...before, city: 'Mangaluru', status: 'hot', custom: { spouse: 'Someone' }, updatedBy: 'e@x.com' }
  beforeEach(() => {
    put('allowlist/e@x.com', { role: 'executive' })
    put('shared_documents/lead_settings', STATUSES)
    put('shared_documents/crm_settings', { doc: { history: { trackedFields: ['city'] }, fields: [{ key: 'spouse', label: 'Spouse', type: 'text', entity: 'lead', editRoles: ['admin'] }] } })
    put('crm_leads/b', after)
  })
  it('delivered twice, in turn and at once: one history row, one undo, one task', async () => {
    await fire(before, after); await fire(before, after)
    await Promise.all([fire(before, after), fire(before, after)])
    expect([rows('hc'), rows('cr'), under('crm_tasks/')].map(found => found.length)).toEqual([1, 1, 1])
    expect(doc('crm_leads/b').custom).toEqual({ spouse: 'Kiran' })
  })
  it('another write to the lead at each step is kept, and nothing is written twice', async () => {
    let bumps = 0
    const bump = () => { bumps += 1; put('crm_leads/b', { ...doc('crm_leads/b'), remarks: `r${bumps}` }); if (bumps < 12) hooks.beforeCommit = bump }
    hooks.beforeCommit = bump
    await fire(before, after)
    expect(bumps).toBeGreaterThan(3)
    expect([rows('hc'), rows('cr'), under('crm_tasks/')].map(found => found.length)).toEqual([1, 1, 1])
    expect(doc('crm_leads/b')).toMatchObject({ remarks: `r${bumps}`, custom: { spouse: 'Kiran' }, city: 'Mangaluru' })
  })
  it('a lead too busy to be read in a transaction still gets its follow-up task', async () => {
    // The history is secondary. Before the change it was a plain create that no other write could hold up.
    const real = db.runTransaction
    db.runTransaction = async () => { throw Object.assign(new Error('Too much contention on these documents'), { code: 10 }) }
    try { await fire(before, after).catch(() => undefined) } finally { db.runTransaction = real }
    expect(under('crm_tasks/')).toHaveLength(1)
  })
  it('an erase landing between two of its writes stops the rest', async () => {
    hooks.beforeCommit = () => put('crm_leads/b', { ...doc('crm_leads/b'), name: 'Erased', city: '', custom: {}, updatedBy: 'system:erase', erasedAt: 'x', eraseMark: 'x' })
    await fire(before, after)
    expect(doc('crm_leads/b')).toMatchObject({ custom: {}, city: '' })
    expect([...rows('hc'), ...rows('cr')]).toEqual([])
  })
  it('an edit made between two erases is not restored after the second; one made after it is handled as usual', async () => {
    const erased = { ...before, custom: {}, city: '', erasedAt: '1', eraseMark: '1' }
    put('crm_leads/b', { ...erased, eraseMark: '2' })
    await fire(erased, { ...erased, city: 'Mangaluru', updatedBy: 'e@x.com' })
    expect(rows('hc')).toEqual([])
    const again = { ...erased, eraseMark: '2' }
    put('crm_leads/b', { ...again, city: 'Mysuru', updatedBy: 'e@x.com' })
    await fire(again, doc('crm_leads/b'))
    expect(rows('hc')).toHaveLength(1)
  })
  it('a lead deleted meanwhile: the history stays, and the lead does not come back', async () => {
    docs.delete('crm_leads/b')
    await fire(before, { ...after, custom: before.custom })
    expect(doc('crm_leads/b')).toBeUndefined()
    expect(rows('hc')).toHaveLength(1)
  })
})

describe('the list of privacy roles in the CRM settings', () => {
  it('saving it moves updatedAt, so a tab that read the settings just before cannot save the old list over it', async () => {
    // src/auth/sharedStore.ts saveDocument replaces the whole document when updatedAt is still what the tab read.
    put('shared_documents/crm_settings', { updatedAt: '2026-12-01T00:00:00.000Z', doc: { permissions: { bookingRoles: ['manager'] }, lists: { a: 1 } } })
    const version = doc('privacy_settings/main')?.version ?? 0
    await call(privacySettingsSave, ADMIN, { version, roles: ['manager'] })
    const saved = doc('shared_documents/crm_settings')
    expect(saved.doc).toEqual({ permissions: { bookingRoles: ['manager'], privacyRoles: ['manager'] }, lists: { a: 1 } })
    expect(saved.updatedAt).not.toBe('2026-12-01T00:00:00.000Z')
  })
  it('emptying the list replaces it', async () => {
    await call(privacySettingsSave, ADMIN, { version: 0, roles: ['manager', 'hr'] })
    await call(privacySettingsSave, ADMIN, { version: 1, roles: ['hr'] })
    expect(doc('shared_documents/crm_settings').doc.permissions.privacyRoles).toEqual(['hr'])
    await call(privacySettingsSave, ADMIN, { version: 2, roles: [] })
    expect(doc('shared_documents/crm_settings').doc.permissions.privacyRoles).toEqual([])
  })
})
