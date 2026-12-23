// R7 wiring: merging around an erase, what a late trigger may still do, and new enquiries from someone who was erased.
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
const { privacyRetentionDue } = await import('./person')
const { mergeLeads, runMerge } = await import('../mergeLeads')
const { crmApprovalDecide } = await import('../crmApprovals')
const { leadStatusTriggers } = await import('../leadTriggers')
const { onLeadWritten } = await import('../partners/verified')
const { websiteLead } = await import('../websiteLead')
const { googleAdsLead } = await import('../googleAdsLead')
const { ingestMetaLead } = await import('../metaProcess')
const { sanitizeMeta } = await import('../metaSettings')
const { ingestInbound } = await import('../waInbound')
const { handleMcubeEvent } = await import('../mcubeEvent')
const { sanitizeTelephony } = await import('../mcubeLib')
const { forPartner, registerCustomer } = await import('../partners/registrations')

const { docs, hooks, db } = fake
const ASHA = '9000000001'
const RAVI = '9000000002'
const ADMIN = 'adm@x.com'
const SECOND = 'two@x.com'
const NOW = new Date('2026-12-23T06:00:00.000Z')
const doc = (path: string) => docs.get(path) as any
const lead = (id: string) => doc(`crm_leads/${id}`)
const put = (path: string, data: Row) => void docs.set(path, data)
const under = (prefix: string) => [...docs].filter(([path]) => path.startsWith(prefix))
const holding = (value: string, prefix = '') => [...docs].filter(([path, row]) => path.startsWith(prefix) && JSON.stringify(row).includes(value)).map(([path]) => path)
const call = (fn: unknown, email: string, data: unknown = {}) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email), data })
const merge = (primaryId: string, otherId: string) => call(mergeLeads, ADMIN, { primaryId, otherId })
const refused = async (work: Promise<unknown>) => work.then(() => '', (error: { code: string }) => error.code)
const ask = (extra: Row = {}) => call(erase.privacyEraseRequest, ADMIN, { phone: ASHA, reason: 'asked by the person', ...extra })
// What the approval card sends: the version of the list it showed.
const seen = (approvalId: string) => doc(`privacy_requests/${doc(`approvals/${approvalId}`)?.subjectId}`)?.digest
const decide = (approvalId: string, decision = 'approve', email = SECOND) => call(crmApprovalDecide, email, { id: approvalId, decision, note: 'ok', listSeen: seen(approvalId) })
const run = (id: string) => call(erase.privacyEraseRun, ADMIN, { id })
const eraseAsha = async (extra: Row = {}) => {
  const { id, approvalId } = await ask(extra)
  await decide(approvalId)
  return { id: id as string, out: await run(id) }
}
// Fires both lead triggers for one write, then again for what they wrote themselves, as Firestore would.
const fire = async (id: string, before: Row, after: Row = lead(id)) => {
  for (let turn = 0; turn < 5; turn += 1) {
    const stood = structuredClone(lead(id))
    await (leadStatusTriggers as unknown as (event: unknown) => Promise<void>)({ data: { before: { data: () => before }, after: { data: () => structuredClone(after), ref: db.doc(`crm_leads/${id}`) } }, params: { leadId: id }, time: new Date(NOW.getTime() + turn).toISOString() })
    await onLeadWritten(db, id, before, structuredClone(after))
    if (JSON.stringify(stood) === JSON.stringify(lead(id))) return
    before = stood
    after = structuredClone(lead(id))
  }
}
const asha = (extra: Row = {}) => ({ name: 'Asha Rao', phone: ASHA, phoneKey: ASHA, email: 'asha.rao@example.com', status: 'pre-fresh', exec: 'Exec', execEmail: 'e@x.com', created: '2026-10-01T00:00:00.000Z', ...extra })
const ravi = (extra: Row = {}) => ({ name: 'Ravi Kumar', phone: RAVI, phoneKey: RAVI, email: 'ravi.kumar@example.com', status: 'pre-fresh', exec: 'Exec', execEmail: 'e@x.com', created: '2026-09-01T00:00:00.000Z', ...extra })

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

describe('an ordinary merge is as it was, plus its two notes', () => {
  const seed = () => {
    put('crm_leads/a', ravi({ email: '', city: 'Mysuru' }))
    put('crm_leads/b', asha({ city: 'Bengaluru', source: 'Meta' }))
    put('crm_visits/v', { leadId: 'b', status: 'Scheduled' })
    put('crm_tasks/t', { leadId: 'b' })
    put('crm_deals/d', { leadId: 'b', customer: 'Asha Rao' })
    put('lead_activities/n', { lead_id: 'b', body: 'hello' })
  }
  it('two people with different names: every document afterwards', async () => {
    seed()
    expect(await merge('a', 'b')).toEqual({ merged: true, moved: { crm_visits: 1, crm_tasks: 1, crm_deals: 1, lead_activities: 1 } })
    expect(lead('a')).toEqual({ ...ravi({ city: 'Mysuru' }), email: 'asha.rao@example.com', source: 'Meta', registrations: [{ mergedFrom: 'b', source: 'Meta', at: '2026-10-01T00:00:00.000Z' }], updatedBy: ADMIN })
    const { filledInto, movedRecords, ...rest } = lead('b')
    expect(rest).toEqual({ ...asha({ city: 'Bengaluru', source: 'Meta' }), archived: true, mergedInto: 'a', mergedAt: NOW.toISOString(), updatedBy: ADMIN })
    expect([...filledInto].sort()).toEqual(['email', 'source'])
    expect([...movedRecords].sort()).toEqual(['crm_deals/d', 'crm_tasks/t', 'crm_visits/v', 'lead_activities/n'])
    expect(doc('crm_deals/d')).toEqual({ leadId: 'a', customer: 'Asha Rao' })
    expect(under('lead_activities/')).toHaveLength(3)
  })
  it('nothing to fill and nothing to move leaves two empty notes', async () => {
    put('crm_leads/a', ravi())
    put('crm_leads/b', asha())
    await merge('a', 'b')
    expect(lead('b')).toMatchObject({ filledInto: [], movedRecords: [] })
  })
  it('a record moves only together with its note, and the retry notes what is left without losing the first part', async () => {
    seed()
    for (let index = 0; index < 401; index += 1) put(`crm_visits/w${String(index).padStart(3, '0')}`, { leadId: 'b' })
    hooks.failOn = 'crm_tasks/t'
    await expect(merge('a', 'b')).rejects.toThrow('write failed')
    expect(doc('crm_tasks/t').leadId).toBe('b')
    const first = [...lead('b').movedRecords]
    expect(first).toHaveLength(402)
    hooks.failOn = ''
    expect(await merge('a', 'b')).toMatchObject({ merged: false, moved: { crm_visits: 0, crm_tasks: 1, crm_deals: 1, lead_activities: 1 } })
    expect(lead('b').movedRecords).toEqual([...first, 'crm_tasks/t', 'crm_deals/d', 'lead_activities/n'])
    const settled = structuredClone([...docs])
    await merge('a', 'b')
    expect([...docs]).toEqual(settled)
  })
  it('two merges at once note each record once', async () => {
    seed()
    const both = await Promise.all([merge('a', 'b'), merge('a', 'b')])
    expect(both.map(({ merged }) => merged).sort()).toEqual([false, true])
    expect([...lead('b').movedRecords].sort()).toEqual(['crm_deals/d', 'crm_tasks/t', 'crm_visits/v', 'lead_activities/n'])
    expect(lead('a').registrations).toHaveLength(1)
  })
})

describe('merging when one side is erased', () => {
  const erased = async () => {
    put('crm_leads/b', asha({ archived: false }))
    await eraseAsha()
    expect(lead('b')).toMatchObject({ name: 'Erased', phone: '', erasedAt: expect.any(String) })
  }
  // Refusing the merge is as good as merging without the marks.
  it('an erased lead merged into a live one does not mark the live one as erased', async () => {
    await erased()
    put('crm_leads/a', ravi({ created: '2020-01-01T00:00:00.000Z' }))
    await refused(merge('a', 'b'))
    expect(lead('a')).toMatchObject({ name: 'Ravi Kumar', phone: RAVI, email: 'ravi.kumar@example.com' })
    expect(Object.keys(lead('a')).filter(field => ['erasedAt', 'eraseMark'].includes(field))).toEqual([])
  })
  it('the live lead is still found by the retention report afterwards', async () => {
    await erased()
    put('crm_leads/a', ravi({ created: '2020-01-01T00:00:00.000Z' }))
    put('privacy_settings/main', { retention: [{ id: 'old', label: 'Old', statuses: [], months: 12, enabled: true }] })
    await refused(merge('a', 'b'))
    expect((await call(privacyRetentionDue, ADMIN)).rules[0].leads.map((row: Row) => row.id)).toContain('a')
  })
  it('a live lead merged into an erased one does not fill it with details again', async () => {
    await erased()
    put('crm_leads/a', ravi({ city: 'Mysuru' }))
    await refused(merge('b', 'a'))
    expect(holding(RAVI, 'crm_leads/b')).toEqual([])
    expect(holding('ravi.kumar', 'crm_leads/b')).toEqual([])
    expect(holding('Mysuru', 'crm_leads/b')).toEqual([])
  })
  it('running the merge again after the person merged away was erased puts nothing back', async () => {
    put('crm_leads/a', ravi({ email: '' }))
    put('crm_leads/b', asha())
    await merge('a', 'b')
    const { out } = await eraseAsha()
    expect(out.status).toBe('done')
    expect(lead('a')).toMatchObject({ name: 'Ravi Kumar', phone: RAVI, email: '' })
    const settled = structuredClone([...docs])
    expect(await merge('a', 'b')).toMatchObject({ merged: false })
    expect([...docs]).toEqual(settled)
  })
})

describe('merging while an erase is waiting', () => {
  beforeEach(() => {
    put('crm_leads/a', ravi({ email: '' }))
    put('crm_leads/b', asha())
    put('lead_activities/hers', { lead_id: 'b', body: 'Wants a corner villa' })
    put('lead_activities/his', { lead_id: 'a', body: 'Wants a loan' })
  })
  const onlyAshaGone = () => {
    expect(holding(ASHA, 'crm_leads/')).toEqual([])
    expect(holding('asha.rao', 'crm_leads/')).toEqual([])
    expect(doc('lead_activities/hers').body).toBe('')
    expect(doc('lead_activities/his').body).toBe('Wants a loan')
  }
  it.each([['merged into another', 'a', 'b'], ['kept, with another merged into it', 'b', 'a']])('asked, then %s: the approval is refused and a new request erases only that person', async (_name, primary, other) => {
    if (primary === 'b') put('crm_leads/b', asha({ email: '' }))
    const { approvalId } = await ask()
    await merge(primary, other)
    const merged = structuredClone([lead('a'), lead('b')])
    expect(await refused(decide(approvalId))).toBe('failed-precondition')
    expect([lead('a'), lead('b')]).toEqual(merged)
    await decide(approvalId, 'reject')
    const { id } = await eraseAsha()
    onlyAshaGone()
    // Ravi stays wherever he is; what Asha's own lead took from him is hers to lose or is listed.
    expect(lead('a')).toMatchObject({ name: 'Ravi Kumar', phone: RAVI })
    if (primary === 'b') expect(doc(`privacy_requests/${id}`).status).toBe('incomplete')
  })
  it('approved, then merged: the run stops and nothing is erased', async () => {
    const { id, approvalId } = await ask()
    await decide(approvalId)
    await merge('a', 'b')
    const merged = structuredClone([lead('a'), lead('b')])
    expect(await refused(run(id))).toBe('failed-precondition')
    expect(doc(`privacy_requests/${id}`).status).toBe('stale')
    expect([lead('a'), lead('b')]).toEqual(merged)
  })
  it('merged halfway through a run: the rest goes for approval, then nothing of hers is left', async () => {
    for (let index = 0; index < 900; index += 1) put(`lead_activities/x${String(index).padStart(3, '0')}`, { lead_id: 'b', body: 'Asha Rao called' })
    const { id, approvalId } = await ask()
    await decide(approvalId)
    hooks.failOn = 'lead_activities/x899'
    await expect(run(id)).rejects.toThrow('write failed')
    hooks.failOn = ''
    await refused(merge('a', 'b'))
    let out = await run(id)
    for (let turn = 0; out.status === 'pending' && turn < 3; turn += 1) { await decide(out.approvalId); out = await run(id) }
    expect(out.status).toBe('done')
    onlyAshaGone()
    expect(holding('Asha')).toEqual([])
    expect(lead('a')).toMatchObject({ name: 'Ravi Kumar', phone: RAVI })
  })
  it('someone else merged into hers, whose email the merge copied onto her lead, is listed and not erased', async () => {
    put('crm_leads/a', ravi())
    put('crm_leads/b', asha({ email: '' }))
    await merge('b', 'a')
    expect(lead('b').email).toBe('ravi.kumar@example.com')
    const { id, out } = await eraseAsha()
    expect(lead('b').name).toBe('Erased')
    expect(lead('a')).toMatchObject({ name: 'Ravi Kumar', phone: RAVI, email: 'ravi.kumar@example.com' })
    expect(doc('lead_activities/his').body).toBe('Wants a loan')
    expect(out.status).toBe('incomplete')
    expect(doc(`privacy_requests/${id}`).unresolved).toHaveProperty('crm_leads/a')
  })
  it('a merge that lands inside the approval transaction is noticed', async () => {
    const { approvalId } = await ask()
    hooks.beforeCommit = async () => { await runMerge(db, 'a', 'b', ADMIN, NOW) }
    const code = await refused(decide(approvalId))
    const { id } = doc(`approvals/${approvalId}`).status === 'approved' ? { id: doc(`approvals/${approvalId}`).subjectId } : { id: '' }
    // Either the approval sees it, or the run does; never an erase of the old list.
    if (id) expect(await refused(run(id))).toBe('failed-precondition')
    else expect(code).toBe('failed-precondition')
    expect(lead('b').name).toBe('Asha Rao')
  })
})

describe('three leads', () => {
  const MEERA = '9000000003'
  const meera = (extra: Row = {}) => ({ ...ravi(), name: 'Meera Iyer', phone: MEERA, phoneKey: MEERA, email: 'meera.iyer@example.com', ...extra })
  const note = (id: string, on: string, body: string) => put(`lead_activities/${id}`, { lead_id: on, body })
  it('Asha into Ravi into Meera: her email is followed to the last lead, his and hers stay', async () => {
    put('crm_leads/b', asha())
    put('crm_leads/a', ravi({ email: '' }))
    put('crm_leads/c', meera({ email: '' }))
    note('n1', 'b', 'about a corner villa'); note('n2', 'a', 'about a loan'); note('n3', 'c', 'about parking')
    await merge('a', 'b')
    await merge('c', 'a')
    expect(lead('c').email).toBe('asha.rao@example.com')
    expect((await eraseAsha()).out.status).toBe('done')
    expect(holding('asha.rao', 'crm_leads/')).toEqual([])
    expect(lead('a')).toMatchObject({ name: 'Ravi Kumar', phone: RAVI })
    expect(lead('c')).toMatchObject({ name: 'Meera Iyer', phone: MEERA, email: '' })
    expect([1, 2, 3].map(at => doc(`lead_activities/n${at}`).body)).toEqual(['', 'about a loan', 'about parking'])
  })
  it('the middle person is erased: neither end loses anything', async () => {
    put('crm_leads/b', ravi())
    put('crm_leads/a', asha())
    put('crm_leads/c', meera({ email: '' }))
    note('n1', 'b', 'about a loan'); note('n2', 'a', 'about a corner villa'); note('n3', 'c', 'about parking')
    await merge('a', 'b')
    await merge('c', 'a')
    await eraseAsha()
    expect(lead('b')).toMatchObject({ name: 'Ravi Kumar', phone: RAVI, email: 'ravi.kumar@example.com' })
    expect(lead('c')).toMatchObject({ name: 'Meera Iyer', phone: MEERA, email: '' })
    expect(lead('a').name).toBe('Erased')
    expect(doc('lead_activities/n1').body).toBe('about a loan')
    expect(doc('lead_activities/n3').body).toBe('about parking')
    expect(doc('lead_activities/n2').body).toBe('')
  })
  it('two people merged into one lead: erasing one leaves the other', async () => {
    put('crm_leads/a', meera({ email: '', city: '' }))
    put('crm_leads/b', asha())
    put('crm_leads/c', ravi({ city: 'Mysuru' }))
    note('n1', 'b', 'about a corner villa'); note('n2', 'c', 'about a loan')
    await merge('a', 'b')
    await merge('a', 'c')
    await eraseAsha()
    expect(lead('a')).toMatchObject({ name: 'Meera Iyer', email: '', city: 'Mysuru' })
    expect(lead('c')).toMatchObject({ name: 'Ravi Kumar', phone: RAVI })
    expect(doc('lead_activities/n1').body).toBe('')
    expect(doc('lead_activities/n2').body).toBe('about a loan')
  })
  it('a merged lead is refused as a second merge on either side', async () => {
    put('crm_leads/a', ravi()); put('crm_leads/b', asha()); put('crm_leads/c', meera())
    await merge('a', 'b')
    expect(await refused(merge('c', 'b'))).toBe('failed-precondition')
    expect(await refused(merge('b', 'c'))).toBe('failed-precondition')
    expect(lead('b').movedRecords).toEqual([])
  })
})

describe('a merge begun before the release and finished after it', () => {
  it('does not claim the earlier records are the other person\'s', async () => {
    // The old code moved n1 and noted nothing, then stopped before n2.
    put('crm_leads/a', ravi())
    put('crm_leads/b', asha({ archived: true, mergedInto: 'a', mergedAt: '2026-12-20T00:00:00.000Z' }))
    put('lead_activities/n1', { lead_id: 'a', at: '2026-12-01T00:00:00.000Z', body: 'Her mother is unwell, call later' })
    put('lead_activities/n2', { lead_id: 'b', at: '2026-12-02T00:00:00.000Z', body: 'Wants a corner villa' })
    await merge('a', 'b')
    const { id, out } = await eraseAsha()
    expect(doc('lead_activities/n2').body).toBe('')
    // n1 may be hers: it must be erased, or listed for a check and the request not called done.
    if (doc('lead_activities/n1').body) {
      expect(out.status).toBe('incomplete')
      expect(doc(`privacy_requests/${id}`).unresolved).toHaveProperty('lead_activities/n1')
    }
  })
})

describe('a lead trigger that runs late, after the erase', () => {
  // The write happened before the erase; its trigger is delivered (or retried) afterwards with the old values.
  it('undoing a forbidden custom edit does not put the old value back on the erased lead', async () => {
    put('crm_leads/b', asha({ custom: { spouse: 'Kiran Rao' } }))
    const before = structuredClone(lead('b'))
    put('allowlist/e@x.com', { role: 'executive' })
    put('shared_documents/crm_settings', { doc: { fields: [{ key: 'spouse', label: 'Spouse', type: 'text', entity: 'lead', editRoles: ['admin'] }] } })
    const after = { ...before, custom: { spouse: 'Someone' }, updatedBy: 'e@x.com' }
    put('crm_leads/b', after)
    await eraseAsha()
    await fire('b', before, after)
    expect(holding('Kiran', 'crm_leads/')).toEqual([])
    expect(holding('Someone', 'crm_leads/')).toEqual([])
  })
  it('a retried trigger does not leave the lookup key on the erased lead', async () => {
    const before = asha({ phone: '' , phoneKey: '' })
    const after = asha({ phoneKey: '' })
    put('crm_leads/b', after)
    await eraseAsha()
    await fire('b', before, after)
    expect(lead('b').phoneKey ?? '').toBe('')
  })
  it('a late change is not written into the history with the erased number', async () => {
    put('shared_documents/crm_settings', { doc: { history: { trackedFields: ['phone', 'email', 'city'] } } })
    const before = asha({ city: 'Bengaluru' })
    const after = asha({ city: 'Mangaluru' })
    put('crm_leads/b', after)
    await eraseAsha()
    await fire('b', before, after)
    expect(holding('Mangaluru', 'lead_activities/')).toEqual([])
  })
  it('an ordinary edit is still logged, and still undone when forbidden', async () => {
    put('allowlist/e@x.com', { role: 'executive' })
    put('shared_documents/crm_settings', { doc: { history: { trackedFields: ['city'] }, fields: [{ key: 'spouse', label: 'Spouse', type: 'text', entity: 'lead', editRoles: ['admin'] }] } })
    const before = asha({ city: 'Bengaluru', custom: { spouse: 'Kiran' } })
    const after = { ...before, city: 'Mangaluru', custom: { spouse: 'Someone' }, updatedBy: 'e@x.com' }
    put('crm_leads/b', after)
    await fire('b', before, after)
    expect(lead('b').custom).toEqual({ spouse: 'Kiran' })
    expect(holding('Mangaluru', 'lead_activities/')).toHaveLength(1)
  })
  it('an edit of an erased lead that carries the old mark is logged like any other', async () => {
    put('shared_documents/crm_settings', { doc: { history: { trackedFields: ['city'] } } })
    put('crm_leads/b', asha())
    await eraseAsha()
    const before = structuredClone(lead('b'))
    put('crm_leads/b', { ...before, city: 'Mangaluru' })
    await fire('b', before)
    expect(holding('Mangaluru', 'lead_activities/')).toHaveLength(1)
  })
})

describe('someone who was erased gets in touch again', () => {
  // A new enquiry is a new lead. The erased lead stays exactly as the erase left it, with no new history.
  const untouched = async (id: string, work: () => Promise<unknown>) => {
    const before = structuredClone(lead(id))
    const history = under('lead_activities/').length
    const out = await work()
    expect(lead(id)).toEqual(before)
    expect(under('lead_activities/').filter(([, row]) => row.lead_id === id)).toHaveLength(history)
    return out
  }
  const freshLead = (id: string) => under('crm_leads/').filter(([path, row]) => path !== `crm_leads/${id}` && JSON.stringify(row).includes(ASHA)).map(([, row]) => row)
  const web = async (body: Row | null, query: Row = {}) => {
    put('integrations/website', { ...doc('integrations/website'), key: 'secret' })
    const out = { status: 0, body: undefined as any }
    const res: any = { set: () => res, status: (code: number) => { out.status = code; return res }, json: (value: unknown) => { out.body = value; return res } }
    await (websiteLead as any)({ method: body ? 'POST' : 'GET', get: () => 'secret', query, body }, res)
    return out
  }
  const TOKEN = 'a'.repeat(22)
  const seed = async (id = 'b', extra: Row = {}) => { put(`crm_leads/${id}`, asha(extra)); await eraseAsha() }

  it('by the website, with the same number and email', async () => {
    put('shared_documents/crm_settings', { doc: { website: { matchEmail: true } } })
    await seed('b', { emailKey: 'asha.rao@example.com' })
    const out = await untouched('b', () => web({ name: 'Asha Rao', mobile: ASHA, email: 'asha.rao@example.com' })) as Row
    expect(out).toMatchObject({ status: 200 })
    expect(freshLead('b')).toHaveLength(1)
  })
  it('by the website, from an old WhatsApp booking link', async () => {
    await seed('b', { bookingToken: TOKEN })
    const out = await untouched('b', () => web({ name: 'Asha Rao', mobile: ASHA, lt: TOKEN })) as Row
    expect(out).toMatchObject({ status: 200 })
    expect(freshLead('b')).toHaveLength(1)
  })
  it('an old booking link does not fill the form with "Erased"', async () => {
    await seed('b', { bookingToken: TOKEN })
    expect(JSON.stringify((await web(null, { lt: TOKEN })).body)).not.toContain('Erased')
  })
  it('by a Meta form', async () => {
    await seed()
    const fields = [{ name: 'full_name', values: ['Asha Rao'] }, { name: 'phone_number', values: [`+91${ASHA}`] }]
    const out = await untouched('b', () => ingestMetaLead(db, { meta: sanitizeMeta({ enabled: true }) }, { id: '777', form_id: '5', field_data: fields } as never, { formId: '5' } as never))
    expect(out).toBe('created')
    expect(freshLead('b')).toHaveLength(1)
  })
  it('the same Meta form delivered again after the erase adds nothing', async () => {
    const fields = [{ name: 'full_name', values: ['Asha Rao'] }, { name: 'phone_number', values: [`+91${ASHA}`] }]
    const send = () => ingestMetaLead(db, { meta: sanitizeMeta({ enabled: true }) }, { id: '777', form_id: '5', field_data: fields } as never, { formId: '5' } as never)
    expect(await send()).toBe('created')
    await eraseAsha()
    const settled = structuredClone([...docs])
    expect(await send()).toBe('skipped')
    expect([...docs]).toEqual(settled)
  })
  it('by a Google Ads form', async () => {
    await seed()
    put('integrations/googleAds', { key: 'secret' })
    const res: any = { status: (code: number) => { res.code = code; return res }, json: () => res }
    await untouched('b', () => (googleAdsLead as any)({ method: 'POST', body: { lead_id: 'g1', google_key: 'secret', form_id: 1, campaign_id: 2, user_column_data: [{ column_id: 'FULL_NAME', string_value: 'Asha Rao' }, { column_id: 'PHONE_NUMBER', string_value: `+91${ASHA}` }] } }, res))
    expect(res.code).toBe(200)
    expect(freshLead('b')).toHaveLength(1)
  })
  const ring = (callid: string, extra: Row = {}) => handleMcubeEvent(db, sanitizeTelephony({ enabled: true }), {
    callid, starttime: '2026-12-23 11:00:00', endtime: '2026-12-23 11:01:00', empPhone: '', did: '', customer: ASHA, dialstatus: 'ANSWER', filename: '', direction: 'inbound', disconnectedby: '', answeredtime: '00:00:30', groupname: '', agentname: '', refid: '', ...extra,
  }, NOW)
  it('by phone', async () => {
    await seed()
    await untouched('b', () => ring('c1'))
    expect(freshLead('b')).toHaveLength(1)
  })
  it('by phone, when the erased lead was itself made from a call', async () => {
    await ring('c1')
    const [[path]] = under('crm_leads/')
    const id = path.split('/')[1]
    await eraseAsha()
    await untouched(id, () => ring('c2'))
    expect(freshLead(id)).toHaveLength(1)
  })
  it('a hidden number is never matched to an erased lead\'s empty one', async () => {
    await seed()
    await untouched('b', () => ring('c1', { customer: 'anonymous' }))
    expect(doc('crm_calls/MC-c1').leadId).toBe('')
  })
  const whatsapp = (id: string) => ingestInbound(db, { id, from: `91${ASHA}`, timestamp: String(NOW.getTime() / 1000), type: 'text', text: { body: 'Hello' } }, 'Asha')
  it('by WhatsApp', async () => {
    await seed()
    expect(await untouched('b', () => whatsapp('w1'))).toBe('created')
    expect(freshLead('b')).toHaveLength(1)
  })
  it('by WhatsApp, when the erased lead was itself made from a message', async () => {
    await whatsapp('w1')
    const [[path]] = under('crm_leads/')
    const id = path.split('/')[1]
    await eraseAsha()
    // Whatever lead it lands on, the message must be stored: a failure here makes Meta send it again for days.
    expect(await untouched(id, () => whatsapp('w2'))).toBe('created')
    expect(freshLead(id)).toHaveLength(1)
  })
  const partner = (id: string) => put(`crm_partners/${id}`, { kind: 'cp', name: `${id} Realty`, status: 'active', archived: false, listItemId: id, version: 1 })
  const register = (id: string, now = NOW) => registerCustomer(db, id, { name: 'Asha Rao', phone: ASHA }, 'acc@x.com', now)
  it('through a partner', async () => {
    partner('p1')
    await seed()
    const out = await untouched('b', () => register('p1')) as Row
    expect(out).toMatchObject({ status: 'registered' })
    expect(out.leadId).not.toBe('b')
    expect(freshLead('b')).toHaveLength(1)
  })
  it('through another partner once the first one\'s protection has ended', async () => {
    partner('p1'); partner('p2')
    const { leadId } = await register('p1')
    await eraseAsha()
    const out = await untouched(leadId, () => register('p2', new Date('2030-01-01T00:00:00.000Z'))) as Row
    expect(out).toMatchObject({ status: 'registered', heldBy: 'p2' })
    expect(freshLead(leadId)).toHaveLength(1)
  })
  // While the first registration is still protected. An erased customer's old registration no longer counts, so this is a first registration.
  const LATER = new Date('2026-12-28T06:00:00.000Z')
  it.each([['the same partner', 'p1'], ['a different partner', 'p2']])('through %s while the old protection runs: a new registration with a real lead', async (_name, id) => {
    partner('p1'); partner('p2')
    const first = await register('p1')
    await eraseAsha()
    const out = await untouched(first.leadId, () => register(id, LATER)) as Row
    expect(out).toMatchObject({ status: 'registered', heldBy: id, registeredOn: '2026-12-28' })
    expect(out.registrationId).not.toBe(first.registrationId)
    expect(freshLead(first.leadId)).toEqual([expect.objectContaining({ id: out.leadId, name: 'Asha Rao', phone: ASHA })])
    expect(doc(`partner_keys/phone-${ASHA}`)).toMatchObject({ partnerId: id, registrationId: out.registrationId, protectedUntil: out.protectedUntil })
    // From here the usual rules hold: the holder hears the same again, the other is told it is taken.
    expect(await register(id, LATER)).toEqual(out)
    expect(await register(id === 'p1' ? 'p2' : 'p1', LATER)).toMatchObject({ status: 'duplicate', heldBy: id })
    expect(freshLead(first.leadId)).toHaveLength(1)
  })
  it.each(['p1', 'p2'])('%s is told exactly what a customer never seen before gives, with no sign of an erase', async id => {
    partner('p1'); partner('p2')
    await register('p1')
    await eraseAsha()
    const again = forPartner(await register(id, LATER)) as Row
    const never = forPartner(await registerCustomer(db, id, { name: 'Meera Iyer', phone: '9000000003' }, 'acc@x.com', LATER)) as Row
    expect({ ...again, registrationId: '' }).toEqual({ ...never, registrationId: '' })
    expect(JSON.stringify(again)).not.toMatch(/eras/i)
  })
  it('a customer who was not erased keeps the first registration, for either partner', async () => {
    partner('p1'); partner('p2')
    const first = await register('p1')
    expect(await register('p1', LATER)).toEqual(first)
    expect(await register('p2', LATER)).toMatchObject({ status: 'duplicate', heldBy: 'p1', registeredOn: '2026-12-23' })
    expect(under('crm_leads/')).toHaveLength(1)
  })
})

describe('deciding an erase', () => {
  beforeEach(() => put('crm_leads/b', asha()))
  it.each([['approve', 'approve'], ['approve', 'reject'], ['reject', 'approve'], ['reject', 'reject']])('%s, then %s: the second is refused and changes nothing', async (first, second) => {
    const { approvalId } = await ask()
    await decide(approvalId, first)
    const settled = structuredClone([...docs])
    expect(await refused(decide(approvalId, second))).toBe('failed-precondition')
    expect([...docs]).toEqual(settled)
  })
  it('two admins at once, one approving and one rejecting: one decision, and the request agrees with it', async () => {
    put('allowlist/three@x.com', { role: 'admin' })
    const { id, approvalId } = await ask()
    const both = await Promise.allSettled([decide(approvalId), decide(approvalId, 'reject', 'three@x.com')])
    expect(both.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(doc(`approvals/${approvalId}`).status).toBe(doc(`privacy_requests/${id}`).status)
    expect(doc(`approvals/${approvalId}`).log).toHaveLength(2)
  })
  it('an approver may not lower it, and the requester may not approve it but may withdraw it', async () => {
    const { id, approvalId } = await ask()
    await expect(call(crmApprovalDecide, SECOND, { id: approvalId, decision: 'reduce', amount: 1 })).rejects.toThrow()
    expect(await refused(decide(approvalId, 'approve', ADMIN))).toBe('permission-denied')
    expect(doc(`privacy_requests/${id}`).status).toBe('pending')
    await decide(approvalId, 'reject', ADMIN)
    expect(doc(`privacy_requests/${id}`)).toMatchObject({ status: 'rejected', phone: '' })
  })
  it('a manager and a person outside the list can neither read nor decide it', async () => {
    put('allowlist/mgr@x.com', { role: 'manager' })
    const { id, approvalId } = await ask()
    for (const email of ['mgr@x.com', 'out@x.com']) {
      expect(await refused(decide(approvalId, 'approve', email))).not.toBe('')
      expect(await refused(call(erase.privacyRequestGet, email, { id }))).toBe('permission-denied')
    }
    expect(doc(`privacy_requests/${id}`).status).toBe('pending')
  })
  it('a role an admin put in the chain reads the exact list and approves; the approval itself holds no number', async () => {
    put('allowlist/dpo@x.com', { role: 'privacy' })
    put('shared_documents/crm_settings', { doc: { approvals: { chains: { 'privacy-erase': [{ upTo: null, steps: [{ kind: 'role', role: 'privacy' }] }] } } } })
    const { id, approvalId } = await ask()
    expect(doc(`approvals/${approvalId}`)).toMatchObject({ approverRoles: ['privacy'], status: 'pending' })
    expect(JSON.stringify(doc(`approvals/${approvalId}`))).not.toMatch(new RegExp(`${ASHA}|asha\\.rao|Asha`))
    expect((await call(erase.privacyRequestGet, 'dpo@x.com', { id })).records).toEqual([expect.objectContaining({ id: 'b', name: 'Asha Rao' })])
    await decide(approvalId, 'approve', 'dpo@x.com')
    expect(doc(`privacy_requests/${id}`)).toMatchObject({ status: 'approved', decidedBy: 'dpo@x.com' })
    expect(lead('b').name).toBe('Asha Rao')
  })
})

describe('approving with an old list, or over a merge from before the release', () => {
  const approve = (approvalId: string, extra: Row, email = SECOND) => call(crmApprovalDecide, email, { id: approvalId, decision: 'approve', ...extra })
  const HISTORY = { listSeen: '', historyAccepted: true }
  beforeEach(() => {
    put('crm_leads/b', asha())
    put('crm_leads/old', ravi({ archived: true, mergedInto: 'b', mergedAt: '2026-03-03T00:00:00.000Z' }))
  })
  it('names the merged lead, and needs both the list shown and the acceptance', async () => {
    const { id, approvalId } = await ask()
    const list = await call(erase.privacyRequestGet, SECOND, { id })
    expect(list.mergedBefore).toEqual([{ id: 'old', name: 'Ravi Kumar', on: '2026-03-03T00:00:00.000Z' }])
    const settled = structuredClone([...docs])
    for (const extra of [{}, { listSeen: list.version }, { historyAccepted: true }, { ...HISTORY }, { listSeen: list.version, historyAccepted: 1 }]) expect(await refused(approve(approvalId, extra))).toBe('failed-precondition')
    expect([...docs]).toEqual(settled)
    await approve(approvalId, { listSeen: list.version, historyAccepted: true })
    expect(doc(`privacy_requests/${id}`).status).toBe('approved')
  })
  it('rejecting needs neither', async () => {
    const { id, approvalId } = await ask()
    await call(crmApprovalDecide, SECOND, { id: approvalId, decision: 'reject', note: 'no' })
    expect(doc(`privacy_requests/${id}`).status).toBe('rejected')
  })
  it('with two approvers in the chain each has to accept, not only the last', async () => {
    put('allowlist/dpo@x.com', { role: 'privacy' })
    put('shared_documents/crm_settings', { doc: { approvals: { chains: { 'privacy-erase': [{ upTo: null, steps: [{ kind: 'role', role: 'privacy' }, { kind: 'role', role: 'admin' }] }] } } } })
    const { id, approvalId } = await ask()
    const { version } = await call(erase.privacyRequestGet, 'dpo@x.com', { id })
    expect(await refused(approve(approvalId, { listSeen: version }, 'dpo@x.com'))).toBe('failed-precondition')
    await approve(approvalId, { listSeen: version, historyAccepted: true }, 'dpo@x.com')
    expect(await refused(approve(approvalId, { listSeen: version }))).toBe('failed-precondition')
    await approve(approvalId, { listSeen: version, historyAccepted: true })
    expect(doc(`privacy_requests/${id}`).status).toBe('approved')
  })
  it('a merge after the list was read: that approval is refused, and nothing changes', async () => {
    put('crm_leads/c', ravi({ name: 'Meera Iyer', phone: '9000000003', phoneKey: '9000000003', email: '' }))
    const { id, approvalId } = await ask()
    const { version } = await call(erase.privacyRequestGet, SECOND, { id })
    await merge('b', 'c')
    expect(await refused(approve(approvalId, { listSeen: version, historyAccepted: true }))).toBe('failed-precondition')
    expect(lead('b').name).toBe('Asha Rao')
    expect(doc(`privacy_requests/${id}`).status).toBe('pending')
  })
  it('merges made since the release need no acceptance', async () => {
    docs.delete('crm_leads/old')
    put('crm_leads/c', ravi({ email: '' }))
    await merge('b', 'c')
    const { id, approvalId } = await ask()
    const { version, mergedBefore } = await call(erase.privacyRequestGet, SECOND, { id })
    expect(mergedBefore).toEqual([])
    await approve(approvalId, { listSeen: version })
    expect(doc(`privacy_requests/${id}`).status).toBe('approved')
  })
})
