// A WhatsApp message from a number that staff have since changed on the lead it first made: a new lead, and the original is left alone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
vi.mock('./options', () => ({}))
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

const { ingestInbound } = await import('./waInbound')
const { handleMcubeEvent } = await import('./mcubeEvent')
const { sanitizeTelephony } = await import('./mcubeLib')

const { docs, hooks, db } = fake
const NOW = new Date('2026-12-23T06:00:00.000Z')
const OLD = '9000000001'
const CHANGED = '9000000002'
const doc = (path: string) => docs.get(path) as any
const put = (path: string, data: Row) => void docs.set(path, data)
const under = (prefix: string) => [...docs].filter(([path]) => path.startsWith(prefix))
const send = (id: string, body = 'Hello', from = `91${OLD}`) => ingestInbound(db, { id, from, timestamp: String(NOW.getTime() / 1000), type: 'text', text: { body } }, 'Asha')
const leadOf = (id: string) => doc(`crm_leads/${doc(`wa_messages/${id}`).leadId}`)
const notes = (leadId: string) => under('lead_activities/').map(([, row]) => row).filter(row => row.lead_id === leadId && row.kind === 'note')
const settings = (whatsapp: Row = {}) => put('shared_documents/crm_settings', { doc: { whatsapp, googleAds: { assignees: ['Next'] } } })
let BASE = ''
const original = () => `crm_leads/${BASE}`
// What staff did after the first message.
const edit = (extra: Row = {}) => put(original(), { ...doc(original()), exec: 'Meera', execEmail: 'meera@x.com', phone: CHANGED, phoneKey: CHANGED, ...extra })
const other = (id: string, extra: Row = {}) => put(`crm_leads/${id}`, { id, name: 'Kept', phone: '9000000009', phoneKey: '9000000009', exec: 'Ravi', execEmail: 'ravi@x.com', ...extra })

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  docs.clear()
  Object.assign(hooks, { failOn: '', auto: 0, beforeCommit: undefined })
  put('shared_documents/access', { doc: { users: ['Meera', 'Ravi', 'Next', 'Old'].map(name => ({ name, email: `${name.toLowerCase()}@x.com`, status: name === 'Old' ? 'Deactivated' : 'Active' })) } })
  settings()
  await send('first')
  BASE = doc('wa_messages/first').leadId
})
afterEach(() => vi.useRealTimers())

// One message; returns the lead it made after checking what holds in every case.
const arrives = async (id = 'again', body?: string) => {
  const before = structuredClone(under('crm_leads/'))
  expect(await send(id, body)).toBe('created')
  const made = leadOf(id)
  expect(before.some(([path]) => path === `crm_leads/${made.id}`)).toBe(false)
  for (const [path, row] of before) expect(doc(path), path).toEqual(row)
  expect(made).toMatchObject({ phone: `+91${OLD}`, phoneKey: OLD, source: 'WhatsApp' })
  expect(under('lead_activities/').map(([, row]) => row).filter(row => row.lead_id === made.id && row.kind === 'whatsapp')).toHaveLength(1)
  expect(JSON.stringify(notes(made.id))).not.toMatch(/9000000\d{3}/)
  return made as Row
}

describe('who gets the new lead, and what its note says', () => {
  it('a live original: its salesperson, and one note naming it', async () => {
    edit()
    const made = await arrives()
    expect(made).toMatchObject({ id: `${BASE}-2`, exec: 'Meera', execEmail: 'meera@x.com' })
    expect(notes(made.id)).toHaveLength(1)
    expect(notes(made.id)[0].body).toContain(BASE)
  })
  it('the salesperson\'s address is matched in any letter case', async () => {
    edit({ execEmail: 'Meera@X.com' })
    expect(await arrives()).toMatchObject({ exec: 'Meera', execEmail: 'meera@x.com' })
  })
  it.each([['deactivated', 'Old', 'old@x.com'], ['not on the list', 'Gone', 'gone@x.com'], ['missing', '', '']])('a live original whose salesperson is %s: normal assignment, still a note', async (_name, exec, execEmail) => {
    edit({ exec, execEmail })
    const made = await arrives()
    expect(made).toMatchObject({ exec: 'Next', execEmail: 'next@x.com' })
    expect(notes(made.id)).toHaveLength(1)
  })
  it('merged: the surviving lead\'s salesperson and id', async () => {
    edit({ archived: true, mergedInto: 'k1' })
    other('k1')
    const one = await arrives('a1')
    expect(one).toMatchObject({ exec: 'Ravi', execEmail: 'ravi@x.com' })
    expect(notes(one.id)[0].body).toMatch(/\bk1\b/)
  })
  it('merged through three leads: the last one\'s salesperson and id', async () => {
    edit({ archived: true, mergedInto: 'k1' })
    other('k1', { archived: true, mergedInto: 'k2', execEmail: 'meera@x.com' }); other('k2', { archived: true, mergedInto: 'k3', execEmail: 'meera@x.com' }); other('k3')
    const two = await arrives('a2')
    expect(two).toMatchObject({ exec: 'Ravi', execEmail: 'ravi@x.com' })
    expect(notes(two.id)[0].body).toMatch(/\bk3\b/)
  })
  it.each<[string, () => void]>([
    ['erased', () => edit({ name: 'Erased', phone: '', phoneKey: '', erasedAt: '2026-12-01T00:00:00.000Z' })],
    ['archived', () => edit({ archived: true })],
    ['archived with the old mark 1', () => edit({ archived: 1 })],
    ['merged into an erased lead', () => { edit({ archived: true, mergedInto: 'k1' }); other('k1', { name: 'Erased', erasedAt: 'x' }) }],
    ['merged into an archived lead', () => { edit({ archived: true, mergedInto: 'k1' }); other('k1', { archived: true }) }],
    ['merged into a missing lead', () => edit({ archived: true, mergedInto: 'nowhere' })],
    ['merged into itself', () => edit({ archived: true, mergedInto: BASE })],
    ['merged in a loop', () => { edit({ archived: true, mergedInto: 'k1' }); other('k1', { archived: true, mergedInto: BASE }) }],
    ['merged with an unusable id', () => edit({ archived: true, mergedInto: 'a/b' })],
    ['merged with a value that is no id', () => edit({ archived: true, mergedInto: { id: 'k1' } })],
    ['merged through a very long chain', () => { edit({ archived: true, mergedInto: 'c0' }); for (let at = 0; at < 40; at += 1) other(`c${at}`, { archived: true, mergedInto: `c${at + 1}` }); other('c40') }],
  ])('%s: normal assignment and no note', async (_name, prepare) => {
    prepare()
    const made = await arrives()
    expect(made).toMatchObject({ exec: 'Next', execEmail: 'next@x.com' })
    expect(notes(made.id)).toEqual([])
  })
})

describe('when the original or another lead still holds the number', () => {
  it('another live lead with the old number gets the message', async () => {
    edit()
    other('k1', { phone: OLD, phoneKey: OLD })
    const before = structuredClone(doc(original()))
    await send('again')
    expect(leadOf('again').id).toBe('k1')
    expect(doc(original())).toEqual(before)
    expect(notes('k1')).toEqual([])
    expect(under('crm_leads/')).toHaveLength(2)
  })
  it('an archived original whose number still matches gets it and stays archived, as before', async () => {
    edit({ archived: true, phone: `+91${OLD}`, phoneKey: OLD })
    await send('again')
    expect(doc('wa_messages/again').leadId).toBe(BASE)
    expect(doc(original()).archived).toBe(true)
    expect(under('crm_leads/')).toHaveLength(1)
  })
  it('a message from the new number still goes to the original', async () => {
    edit()
    await send('again', 'Hello', `91${CHANGED}`)
    expect(doc('wa_messages/again').leadId).toBe(BASE)
  })
  it('with new leads switched off the message is kept without a lead', async () => {
    edit()
    settings({ inbound: { createLeadsFromUnknown: false } })
    expect(await send('again')).toBe('created')
    expect(doc('wa_messages/again').leadId).toBeNull()
    expect(under('crm_leads/')).toHaveLength(1)
  })
})

describe('more than one message', () => {
  it('delivered twice, two at once, and later ones: one new lead, one note', async () => {
    edit()
    expect((await Promise.all([send('a'), send('b'), send('a')])).sort()).toEqual(['created', 'created', 'skipped'])
    expect(await send('a')).toBe('skipped')
    await send('c')
    expect(['a', 'b', 'c'].map(id => doc(`wa_messages/${id}`).leadId)).toEqual([`${BASE}-2`, `${BASE}-2`, `${BASE}-2`])
    expect(under('crm_leads/')).toHaveLength(2)
    expect(notes(`${BASE}-2`)).toHaveLength(1)
  })
  it('staff change the number while the message is being saved', async () => {
    hooks.beforeCommit = () => edit()
    await send('again')
    expect(doc('wa_messages/again').leadId).toBe(`${BASE}-2`)
    expect(doc(original())).toMatchObject({ phone: CHANGED })
  })
  it('the second lead\'s number is changed too: a third lead, naming the second', async () => {
    edit()
    const two = await arrives('a')
    put(`crm_leads/${two.id}`, { ...two, exec: 'Ravi', execEmail: 'ravi@x.com', phone: '9000000008', phoneKey: '9000000008' })
    const three = await arrives('b')
    expect(three).toMatchObject({ id: `${BASE}-3`, execEmail: 'ravi@x.com' })
    expect(notes(three.id)[0].body).toContain(`${BASE}-2`)
  })
  it('normal assignment still takes turns', async () => {
    settings(); put('shared_documents/crm_settings', { doc: { googleAds: { assignees: ['Meera', 'Ravi'] } } })
    put('integrations/whatsapp', { nextIndex: 1 })
    edit({ archived: true })
    expect(await arrives()).toMatchObject({ exec: 'Ravi' })
    expect(doc('integrations/whatsapp').nextIndex).not.toBe(1)
  })
  it('keeping the salesperson does not use up a turn', async () => {
    put('integrations/whatsapp', { nextIndex: 1 })
    edit()
    await arrives()
    expect(doc('integrations/whatsapp').nextIndex).toBe(1)
  })
})

describe('opting out', () => {
  it('a number that had opted out starts the new lead opted out, and is not answered again', async () => {
    await send('stop', 'STOP')
    edit()
    expect((await arrives()).waOptOut).toBe(true)
    expect(under('wa_outbox/optout-')).toHaveLength(1)
    expect(doc(`wa_optouts/${OLD}`)).toBeDefined()
  })
  it('coming back with START clears it for the new lead only', async () => {
    await send('stop', 'STOP')
    edit()
    expect((await arrives('again', 'START')).waOptOut ?? false).toBe(false)
    expect(doc(`wa_optouts/${OLD}`)).toBeUndefined()
    expect(doc(original()).waOptOut).toBe(true)
  })
  it('the first message being STOP opts the new lead out, not the original', async () => {
    edit()
    expect((await arrives('again', 'STOP')).waOptOut).toBe(true)
    expect(doc(`wa_optouts/${OLD}`).leadId).toBe(`${BASE}-2`)
    expect(doc(original()).waOptOut).toBeUndefined()
  })
  it('a number that never opted out, and one whose original alone is marked, start without it', async () => {
    edit({ waOptOut: true })
    expect((await arrives()).waOptOut).toBeUndefined()
  })
})

it('calls are unchanged: a call from the old number still goes to the lead it made', async () => {
  const ring = (callid: string) => handleMcubeEvent(db, sanitizeTelephony({ enabled: true }), { callid, starttime: '2026-12-23 11:00:00', endtime: '2026-12-23 11:01:00', empPhone: '', did: '', customer: '9000000005', dialstatus: 'ANSWER', filename: '', direction: 'inbound', disconnectedby: '', answeredtime: '00:00:30', groupname: '', agentname: '', refid: '' }, NOW)
  await ring('c1')
  const id = doc('crm_calls/MC-c1').leadId
  put(`crm_leads/${id}`, { ...doc(`crm_leads/${id}`), phone: CHANGED, phoneKey: CHANGED })
  await ring('c2')
  expect(doc('crm_calls/MC-c2').leadId).toBe(id)
  expect(under('crm_leads/')).toHaveLength(2)
})
