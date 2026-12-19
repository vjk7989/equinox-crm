import { beforeEach, describe, expect, it, vi } from 'vitest'

// Same fake shape as greSubmit.test.ts, plus Firestore-style optimistic transactions:
// reads are versioned, writes are buffered and a stale read retries the whole callback.
const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const versions = new Map<string, number>()
  const collectionVersions = new Map<string, number>()
  const writes: { op: string; path: string; data: Data }[] = []
  const storageSaves: { path: string; options: unknown }[] = []
  const state = { auto: 0, failUpdate: false, txRuns: 0 }
  const desk: { require: (request: unknown) => Promise<{ email: string }>; ctx: unknown } = { require: async () => ({ email: 'gre1@desk.x.com' }), ctx: {} }
  const bump = (path: string) => {
    versions.set(path, (versions.get(path) ?? 0) + 1)
    const name = path.split('/')[0]
    collectionVersions.set(name, (collectionVersions.get(name) ?? 0) + 1)
  }
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop(), data: () => docs.get(path) })
  const query = (name: string, filters: [string, unknown][], max = Infinity): any => ({
    __query: true,
    name,
    where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]], max),
    limit: (n: number) => query(name, filters, n),
    run: () => {
      const rows = [...docs.entries()].filter(([path, data]) => path.startsWith(name + '/') && filters.every(([f, v]) => data[f] === v)).slice(0, max)
      return { empty: rows.length === 0, docs: rows.map(([path]) => snap(path)) }
    },
    get: async () => query(name, filters, max).run(),
  })
  const applyUpdate = (path: string, data: Data) => {
    const current: Data = structuredClone(docs.get(path) ?? {})
    for (const [key, value] of Object.entries(data)) {
      const parts = key.split('.')
      let target = current
      for (const part of parts.slice(0, -1)) target = target[part] ??= {}
      const last = parts[parts.length - 1]
      if (value === '__delete') delete target[last]
      else if (value && typeof value === 'object' && '__union' in value) target[last] = [...(Array.isArray(target[last]) ? target[last] : []), ...value.__union]
      else target[last] = value
    }
    docs.set(path, current)
  }
  const doc = (path: string) => ({
    path,
    get: async () => snap(path),
    update: async (data: Data) => {
      if (state.failUpdate) throw new Error('update down')
      if (!docs.has(path)) throw new Error('not found ' + path)
      writes.push({ op: 'update', path, data })
      applyUpdate(path, data)
      bump(path)
    },
  })
  const runTransaction = async (fn: (tx: unknown) => Promise<unknown>) => {
    for (let attempt = 0; attempt < 10; attempt++) {
      state.txRuns++
      const reads = new Map<string, number>()
      const queryReads = new Map<string, number>()
      const buffered: { op: string; path: string; data: Data }[] = []
      let wrote = false
      const tx = {
        get: async (target: any) => {
          if (wrote) throw new Error('read after write')
          await Promise.resolve()
          if (target.__query) {
            queryReads.set(target.name, collectionVersions.get(target.name) ?? 0)
            return target.run()
          }
          reads.set(target.path, versions.get(target.path) ?? 0)
          return snap(target.path)
        },
        create: (ref: any, data: Data) => { wrote = true; buffered.push({ op: 'create', path: ref.path, data }) },
        set: (ref: any, data: Data, options?: { merge?: boolean }) => { wrote = true; buffered.push({ op: options?.merge ? 'set-merge' : 'set', path: ref.path, data }) },
        update: (ref: any, data: Data) => { wrote = true; buffered.push({ op: 'update', path: ref.path, data }) },
      }
      const out = await fn(tx)
      await Promise.resolve()
      const stale = [...reads].some(([path, v]) => (versions.get(path) ?? 0) !== v) || [...queryReads].some(([name, v]) => (collectionVersions.get(name) ?? 0) !== v)
      if (stale) continue
      for (const item of buffered) {
        if (item.op === 'create' && docs.has(item.path)) throw new Error('exists ' + item.path)
        if (item.op === 'update' && !docs.has(item.path)) throw new Error('not found ' + item.path)
      }
      for (const item of buffered) {
        writes.push(item)
        if (item.op === 'update') applyUpdate(item.path, item.data)
        else if (item.op === 'set-merge') docs.set(item.path, { ...(docs.get(item.path) ?? {}), ...item.data })
        else docs.set(item.path, item.data)
        bump(item.path)
      }
      return out
    }
    throw new Error('ABORTED: contention')
  }
  const db = {
    doc,
    collection: (name: string) => ({ ...query(name, []), doc: () => ({ path: `${name}/auto${++state.auto}` }) }),
    runTransaction,
  }
  const reset = () => {
    docs.clear(); versions.clear(); collectionVersions.clear(); writes.length = 0; storageSaves.length = 0
    state.auto = 0; state.failUpdate = false; state.txRuns = 0
  }
  return { docs, writes, storageSaves, state, desk, db, reset }
})

vi.mock('./options', () => ({}))
vi.mock('./greDesk', () => ({ loadDeskContext: async () => fake.desk.ctx, requireDesk: async (_db: unknown, request: unknown) => fake.desk.require(request) }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete', arrayUnion: (...items: unknown[]) => ({ __union: items }) } }))
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ file: (path: string) => ({ save: async (_bytes: Buffer, options: unknown) => { fake.storageSaves.push({ path, options }) } }) }) }),
}))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (h: unknown) => h }
})

const { runCheckin, greSubmit } = await import('./greSubmit')
const { HttpsError } = await import('firebase-functions/v2/https')
const { DEFAULT_GRE, resolveGreOptions } = await import('./crm/greLib')
const { sanitizeLists } = await import('./crm/listsLib')
const { MAX_PHOTO_CHARS } = await import('./crm/greCheckinLib')

const ctx = {
  gre: DEFAULT_GRE,
  lists: sanitizeLists({ sources: [], channelPartners: [{ id: 'c-acme', label: 'Acme Realty', active: true }] }),
  villaTypes: [{ label: 'Riora' }],
  hosts: [{ email: 'sudeep@x.com', name: 'Sudeep' }, { email: 'arnab@x.com', name: 'Arnab' }],
  phoneLength: 10,
  defaultProject: 'Sterlitee Regal Park',
}
type Ctx = typeof ctx
const actor = { email: 'gre1@desk.x.com' }
const now = new Date('2026-12-19T10:00:00Z')
const saves: string[] = []
const deps = (fail = false) => ({ db: fake.db as never, now, save: async (path: string) => { if (fail) throw new Error('boom'); saves.push(path) } })
const direct = { name: 'Asha Rao', mobile: '9876543210', location: 'HSR', residenceStatus: 'Rented', purpose: 'Investment', possession: 'Flexible', loan: 'No', villaType: 'Riora', plotSize: '30 × 50', managedBy: 'sudeep@x.com', consent: true }
const jpegUrl = (bytes: Buffer) => 'data:image/jpeg;base64,' + bytes.toString('base64')
const JPEG = jpegUrl(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]))
const body = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ clientRef: 'ref-00000001', category: 'direct', fields: { ...direct, ...over }, photo: { declined: true }, ...extra })
const budgetOk = (c: Ctx = ctx) => ({ ...c, gre: { ...c.gre, fields: { ...c.gre.fields, budget: { ...c.gre.fields.budget, required: false } } } })
const withGre = (patch: (gre: Ctx['gre']) => Ctx['gre']) => budgetOk({ ...ctx, gre: patch(ctx.gre) })
const paths = (op?: string) => fake.writes.filter(item => !op || item.op === op).map(item => item.path)
const docsUnder = (prefix: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(prefix))
const cpFields = { name: 'Ravi', mobile: '9000000001', company: 'acme realty', cpCategory: 'Firm', empanelment: 'Exploring', managedBy: 'arnab@x.com', location: 'Indiranagar', consent: true }
const cpBody = (ref: string, over: Record<string, unknown> = {}) => ({ clientRef: ref, category: 'cp', fields: { ...cpFields, ...over }, photo: { declined: true } })
const seedLead = (id: string, over: Record<string, unknown> = {}) =>
  fake.docs.set(`crm_leads/${id}`, { id, name: 'Asha R', phoneKey: '9876543210', exec: 'Neha', execEmail: 'neha@x.com', status: 'sm-new', budgetRange: '₹5 Cr', ...over })
const expectNoWrites = () => { expect(fake.writes).toEqual([]); expect(fake.docs.size).toBe(0) }

beforeEach(() => {
  fake.reset()
  saves.length = 0
  fake.desk.require = async () => actor
  fake.desk.ctx = budgetOk()
})

describe('G1.1 clientRef (gre_requests replay)', () => {
  it('a retry from the same desk with a changed payload returns the stored result and writes nothing', async () => {
    const first = await runCheckin(deps(), actor, budgetOk(), body())
    const count = fake.writes.length
    const again = await runCheckin(deps(), actor, budgetOk(), body({ name: 'Someone Else', mobile: '9111111111' }))
    expect(again).toEqual(first)
    expect(fake.writes.length).toBe(count)
    expect(docsUnder('gre_checkins/')).toHaveLength(1)
    expect(docsUnder('crm_leads/')).toHaveLength(1)
    expect(fake.docs.get('gre_counters/direct')).toEqual({ next: 2 })
  })

  it('a retry from another desk gets already-exists and writes nothing', async () => {
    await runCheckin(deps(), actor, budgetOk(), body())
    const count = fake.writes.length
    await expect(runCheckin(deps(), { email: 'gre2@desk.x.com' }, budgetOk(), body())).rejects.toMatchObject({ code: 'already-exists' })
    expect(fake.writes.length).toBe(count)
  })

  it('surrounding whitespace is trimmed so the retry maps to the same request', async () => {
    const first = await runCheckin(deps(), actor, budgetOk(), body())
    const again = await runCheckin(deps(), actor, budgetOk(), { ...body(), clientRef: '  ref-00000001  ' })
    expect(again).toEqual(first)
    expect(docsUnder('gre_checkins/')).toHaveLength(1)
  })

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['7 chars (one under the limit)', 'abcdefg'],
    ['101 chars (one over the limit)', 'a'.repeat(101)],
    ['a path separator', 'ref/../../x1'],
    ['an inner space', 'ref 00000001'],
    ['a dot', 'ref.00000001'],
    ['a number', 12345678],
    ['an object', { id: 'ref-00000001' }],
  ])('rejects a clientRef with %s before any write', async (_label, clientRef) => {
    await expect(runCheckin(deps(), actor, budgetOk(), { ...body(), clientRef })).rejects.toMatchObject({ code: 'invalid-argument' })
    expectNoWrites()
  })

  it.each([['8 chars', 'abcd-efg'], ['100 chars', 'A_'.repeat(50)]])('accepts a clientRef of %s (inside both limits)', async (_label, clientRef) => {
    await runCheckin(deps(), actor, budgetOk(), { ...body(), clientRef })
    expect(fake.docs.get(`gre_requests/${clientRef}`)).toBeDefined()
  })

  it('rejects a non-object payload', async () => {
    for (const raw of [null, undefined, 'x', 42, []]) await expect(runCheckin(deps(), actor, budgetOk(), raw)).rejects.toMatchObject({ code: 'invalid-argument' })
    expectNoWrites()
  })

  it('two concurrent submits with the same clientRef from the same desk give one check-in and equal results', async () => {
    const [a, b] = await Promise.all([runCheckin(deps(), actor, budgetOk(), body()), runCheckin(deps(), actor, budgetOk(), body())])
    expect(a).toEqual(b)
    expect(docsUnder('gre_checkins/')).toHaveLength(1)
    expect(docsUnder('crm_leads/')).toHaveLength(1)
    expect(docsUnder('crm_visits/')).toHaveLength(1)
    expect(docsUnder('lead_activities/')).toHaveLength(1)
    expect(fake.docs.get('gre_counters/direct')).toEqual({ next: 2 })
  })
})

describe('G1.1 concurrency (slNo from gre_counters, entryId suffix)', () => {
  it('two check-ins in the same second get distinct slNo and suffixed entry ids', async () => {
    const [a, b] = await Promise.all([
      runCheckin(deps(), actor, budgetOk(), body()),
      runCheckin(deps(), { email: 'gre2@desk.x.com' }, budgetOk(), body({ mobile: '9111111111', name: 'Bina' }, { clientRef: 'ref-00000002' })),
    ])
    expect(new Set([a.slNo, b.slNo])).toEqual(new Set([1, 2]))
    expect(new Set([a.entryId, b.entryId])).toEqual(new Set(['SRP-D-261219-153000', 'SRP-D-261219-153000-2']))
    expect(fake.docs.get('gre_counters/direct')).toEqual({ next: 3 })
    expect(fake.state.txRuns).toBeGreaterThan(2) // the loser was retried, not double-written
  })

  it('five parallel check-ins keep the counter consistent', async () => {
    const runs = [1, 2, 3, 4, 5].map(n => runCheckin(deps(), actor, budgetOk(), body({ mobile: `900000000${n}`, name: `V${n}` }, { clientRef: `par-0000000${n}` })))
    const results = await Promise.all(runs)
    expect(results.map(item => item.slNo).sort()).toEqual([1, 2, 3, 4, 5])
    expect(new Set(results.map(item => item.entryId)).size).toBe(5)
    expect(fake.docs.get('gre_counters/direct')).toEqual({ next: 6 })
    expect(docsUnder('gre_checkins/')).toHaveLength(5)
  })

  it('counters are per category: a cp check-in does not move the direct counter', async () => {
    await runCheckin(deps(), actor, budgetOk(), body())
    const cp = await runCheckin(deps(), actor, budgetOk(), cpBody('cp-00000001'))
    expect(cp.slNo).toBe(1)
    expect(fake.docs.get('gre_counters/direct')).toEqual({ next: 2 })
    expect(fake.docs.get('gre_counters/cp')).toEqual({ next: 2 })
  })

  it('a junk counter value restarts at 1 instead of writing NaN', async () => {
    fake.docs.set('gre_counters/direct', { next: 'abc' })
    const result = await runCheckin(deps(), actor, budgetOk(), body())
    expect(result.slNo).toBe(1)
    expect(fake.docs.get('gre_counters/direct')).toEqual({ next: 2 })
  })

  it('when all suffixes are taken the check-in is aborted with no partial writes and the counter unchanged', async () => {
    fake.docs.set('gre_checkins/SRP-D-261219-153000', { mobile: '1' })
    for (const n of [2, 3, 4, 5]) fake.docs.set(`gre_checkins/SRP-D-261219-153000-${n}`, { mobile: '1' })
    fake.docs.set('gre_counters/direct', { next: 9 })
    await expect(runCheckin(deps(), actor, budgetOk(), body())).rejects.toMatchObject({ code: 'aborted' })
    expect(fake.writes).toEqual([])
    expect(fake.docs.get('gre_counters/direct')).toEqual({ next: 9 })
    expect(fake.docs.has('gre_requests/ref-00000001')).toBe(false)
  })
})

describe('G1.1 lead matching by phoneKey', () => {
  it.each([['+91 98765 43210'], ['+919876543210'], ['098765-43210'], ['(98765) 43210']])('matches an existing lead when the mobile is typed as %s', async mobile => {
    seedLead('L-1')
    const result = await runCheckin(deps(), actor, budgetOk(), body({ mobile }))
    expect(result.leadOutcome).toBe('existing')
    expect(docsUnder('crm_leads/')).toHaveLength(1)
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ mobile: '9876543210', leadId: 'L-1' })
  })

  it('an archived lead plus a live lead with the same phone: the live lead is updated, the archived one untouched', async () => {
    seedLead('L-A', { archived: true, execEmail: 'old@x.com' })
    seedLead('L-B', { execEmail: 'neha@x.com' })
    const result = await runCheckin(deps(), actor, budgetOk(), body())
    expect(result.leadOutcome).toBe('existing')
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ leadId: 'L-B', execEmail: 'neha@x.com' })
    expect(paths().includes('crm_leads/L-A')).toBe(false)
  })

  it('archived: 1 also counts as archived and a new lead owned by the host is created', async () => {
    seedLead('L-A', { archived: 1 })
    const result = await runCheckin(deps(), actor, budgetOk(), body())
    expect(result.leadOutcome).toBe('created')
    const [, lead] = docsUnder('crm_leads/L-GRE-')[0]
    expect(lead).toMatchObject({ exec: 'Sudeep', execEmail: 'sudeep@x.com', phoneKey: '9876543210' })
    expect(paths().filter(path => path.startsWith('notifications/'))).toEqual([])
  })

  it('two live leads share the phone: exactly one is updated and no lead is created', async () => {
    seedLead('L-1', { execEmail: 'neha@x.com' })
    seedLead('L-2', { execEmail: 'arnab@x.com' })
    const result = await runCheckin(deps(), actor, budgetOk(), body())
    expect(result.leadOutcome).toBe('existing')
    const updated = paths('update').filter(path => path.startsWith('crm_leads/'))
    expect(updated).toHaveLength(1)
    expect(docsUnder('crm_leads/')).toHaveLength(2)
    // The first lead in query order wins (Firestore returns document-id order).
    expect(updated[0]).toBe('crm_leads/L-1')
  })

  it('a lead missing owner and name still links; the visit keeps the walk-in name and only the host is notified', async () => {
    fake.docs.set('crm_leads/L-X', { phoneKey: '9876543210' })
    const result = await runCheckin(deps(), actor, budgetOk(), body())
    expect(result.leadOutcome).toBe('existing')
    const [, visit] = docsUnder('crm_visits/')[0]
    expect(visit).toMatchObject({ leadId: 'L-X', execEmail: 'sudeep@x.com' })
    expect(paths().filter(path => path.startsWith('notifications/'))).toEqual([`notifications/gre-${result.entryId}-sudeep@x.com`])
    expect(fake.docs.get(`crm_leads/L-X`)).not.toHaveProperty('exec')
  })
})

describe('G1.1 existing-lead updates are blank-fill only', () => {
  it('never overwrites exec, execEmail, name, status, budget, email, city or source; registrations grow by one', async () => {
    const options = resolveGreOptions(ctx.gre, ctx.lists as never, ctx.villaTypes)
    const budget = options.budget[0]
    seedLead('L-1', { email: 'asha@old.com', emailKey: 'asha@old.com', city: 'Whitefield', source: 'Meta Ads', budget: 42000000, registrations: [{ source: 'Meta', at: '2026-01-01' }] })
    const over: Record<string, unknown> = { name: 'Totally Different', email: 'new@x.com', location: 'Koramangala', remarks: 'r' }
    if (budget) over.budget = budget
    const result = await runCheckin(deps(), actor, budgetOk(), body(over))
    const update = fake.writes.filter(item => item.op === 'update' && item.path === 'crm_leads/L-1')
    expect(update).toHaveLength(1)
    for (const key of ['name', 'exec', 'execEmail', 'status', 'budget', 'budgetRange', 'email', 'emailKey', 'city', 'source', 'phone', 'phoneKey', 'project']) expect(update[0].data).not.toHaveProperty(key)
    const lead = fake.docs.get('crm_leads/L-1')!
    expect(lead).toMatchObject({ name: 'Asha R', exec: 'Neha', execEmail: 'neha@x.com', status: 'sm-new', budgetRange: '₹5 Cr', budget: 42000000, email: 'asha@old.com', city: 'Whitefield', source: 'Meta Ads' })
    expect(lead.registrations).toHaveLength(2)
    expect(lead.registrations[1]).toMatchObject({ source: 'GRE desk', button: 'direct' })
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ name: 'Totally Different', leadId: 'L-1' })
    const [, visit] = docsUnder('crm_visits/')[0]
    expect(visit).toMatchObject({ exec: 'Sudeep', execEmail: 'sudeep@x.com' })
  })

  it('a replay does not add a second registration', async () => {
    seedLead('L-1')
    await runCheckin(deps(), actor, budgetOk(), body())
    await runCheckin(deps(), actor, budgetOk(), body())
    expect(fake.docs.get('crm_leads/L-1')!.registrations).toHaveLength(1)
  })

  it('blank fields on the lead are filled from the desk', async () => {
    seedLead('L-1', { city: '', email: null })
    await runCheckin(deps(), actor, budgetOk(), body({ email: 'asha@new.com', location: 'HSR' }))
    expect(fake.docs.get('crm_leads/L-1')).toMatchObject({ city: 'HSR', email: 'asha@new.com', emailKey: 'asha@new.com', exec: 'Neha' })
  })
})

describe('G1.1 visitType is computed by the server', () => {
  it('junk history is Fresh Visit: non-done visits, another lead\'s done visit, another mobile\'s check-in', async () => {
    seedLead('L-1')
    fake.docs.set('crm_visits/V-1', { leadId: 'L-1', status: 'Cancelled' })
    fake.docs.set('crm_visits/V-2', { leadId: 'L-1' })
    fake.docs.set('crm_visits/V-3', { leadId: 'L-OTHER', status: 'Completed' })
    fake.docs.set('gre_checkins/OLD-1', { mobile: '9111111111' })
    const result = await runCheckin(deps(), actor, budgetOk(), body({ visitType: 'Revisit' }))
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ visitType: 'Fresh Visit', deskVisitType: 'Revisit' })
    expect(fake.docs.get('crm_leads/L-1')).not.toHaveProperty('revisitDate')
  })

  it('an earlier check-in for the same mobile is a Revisit even when the desk says Fresh and no lead exists', async () => {
    fake.docs.set('gre_checkins/OLD-1', { mobile: '9876543210' })
    const result = await runCheckin(deps(), actor, budgetOk(), body({ visitType: 'Fresh Visit' }))
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ visitType: 'Revisit', deskVisitType: 'Fresh Visit' })
    const [, lead] = docsUnder('crm_leads/L-GRE-')[0]
    expect(lead.revisitDate).toBe('2026-12-19')
  })

  it('a junk desk visitType is not stored', async () => {
    const result = await runCheckin(deps(), actor, budgetOk(), body({ visitType: '<b>Revisit</b>' }))
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ visitType: 'Fresh Visit', deskVisitType: '' })
  })

  it('a partner with a junk visitCount is a Fresh Visit and the count restarts at 1', async () => {
    fake.docs.set('crm_channel_partners/9000000001', { visitCount: 'lots', clientCheckins: null })
    const result = await runCheckin(deps(), actor, budgetOk(), cpBody('cp-00000001'))
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ visitType: 'Fresh Visit' })
    expect(fake.docs.get('crm_channel_partners/9000000001')).toMatchObject({ visitCount: 1, clientCheckins: 0 })
  })
})

describe('G1.1 done status precondition', () => {
  const noDone = (lists: Ctx['lists']) => budgetOk({ ...ctx, lists })

  it('no done status: failed-precondition and nothing written', async () => {
    const lists = { ...ctx.lists, visitStatuses: ctx.lists.visitStatuses.map(item => ({ ...item, state: 'open' as const })) }
    await expect(runCheckin(deps(), actor, noDone(lists), body())).rejects.toMatchObject({ code: 'failed-precondition' })
    expectNoWrites()
  })

  it('a done status that is inactive does not count', async () => {
    const lists = { ...ctx.lists, visitStatuses: ctx.lists.visitStatuses.map(item => ({ ...item, active: false })) }
    await expect(runCheckin(deps(), actor, noDone(lists), body())).rejects.toMatchObject({ code: 'failed-precondition' })
    expectNoWrites()
  })

  it('junk visitStatuses (not a list) is failed-precondition for a cpCustomer too', async () => {
    const lists = { ...ctx.lists, visitStatuses: 'junk' as never }
    await expect(runCheckin(deps(), actor, noDone(lists), body({ cpName: 'Ravi', cpCompany: 'Acme Realty', cpMobile: '9000000001' }, { category: 'cpCustomer' }))).rejects.toMatchObject({ code: 'failed-precondition' })
    expectNoWrites()
  })

  it('a cp check-in needs no visit status and still saves', async () => {
    const lists = { ...ctx.lists, visitStatuses: [] as never }
    const result = await runCheckin(deps(), actor, noDone(lists), cpBody('cp-00000001'))
    expect(result.leadOutcome).toBe('none')
  })
})

describe('G1.1 channel partners', () => {
  it('cp upsert merges by phone: profile kept when not resent, counts carried, typed +91 maps to the same doc', async () => {
    fake.docs.set('crm_channel_partners/9000000001', { name: 'Ravi K', company: 'Acme Realty', phone: '9000000001', phoneKey: '9000000001', rera: 'PRM/KA/1', email: 'ravi@acme.com', visitCount: 3, clientCheckins: 2, firstVisitAt: '2026-01-01T00:00:00.000Z' })
    const result = await runCheckin(deps(), actor, budgetOk(), cpBody('cp-00000001', { mobile: '+91 90000 00001' }))
    expect(docsUnder('crm_channel_partners/')).toHaveLength(1)
    expect(fake.docs.get('crm_channel_partners/9000000001')).toMatchObject({ rera: 'PRM/KA/1', email: 'ravi@acme.com', visitCount: 4, clientCheckins: 2, firstVisitAt: '2026-01-01T00:00:00.000Z', lastHost: 'Arnab', lastCheckinId: result.entryId })
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ visitType: 'Revisit', partnerId: '9000000001' })
  })

  it('cp upsert keeps fields the desk does not know about (admin notes on the partner)', async () => {
    fake.docs.set('crm_channel_partners/9000000001', { name: 'Ravi', phoneKey: '9000000001', notes: 'VIP broker', assignedTo: 'neha@x.com', visitCount: 1 })
    await runCheckin(deps(), actor, budgetOk(), cpBody('cp-00000001'))
    expect(fake.docs.get('crm_channel_partners/9000000001')).toMatchObject({ notes: 'VIP broker', assignedTo: 'neha@x.com', visitCount: 2 })
  })

  it('cp never touches crm_leads even when a lead has the partner\'s phone', async () => {
    seedLead('L-1', { phoneKey: '9000000001' })
    const result = await runCheckin(deps(), actor, budgetOk(), cpBody('cp-00000001'))
    expect(result.leadOutcome).toBe('none')
    expect(paths().some(path => path.startsWith('crm_leads/') || path.startsWith('crm_visits/') || path.startsWith('lead_activities/'))).toBe(false)
  })

  it('cpCustomer without a registered lead: new lead owned by the host, partner keyed by the typed CP mobile', async () => {
    const result = await runCheckin(deps(), actor, budgetOk(), body({ cpName: 'Ravi', cpCompany: 'Acme Realty', cpMobile: '+91 90000 00002' }, { category: 'cpCustomer', clientRef: 'cc-00000001' }))
    expect(result.leadOutcome).toBe('created')
    const [, lead] = docsUnder('crm_leads/L-GRE-')[0]
    expect(lead).toMatchObject({ execEmail: 'sudeep@x.com', source: 'Channel Partner', cpPhone: '9000000002', partner: 'Acme Realty' })
    expect(fake.docs.get('crm_channel_partners/9000000002')).toMatchObject({ clientCheckins: 1, visitCount: 0, inCpList: true })
  })

  it('cpCustomer without a registered lead and without a CP mobile is refused with nothing written', async () => {
    await expect(runCheckin(deps(), actor, budgetOk(), body({ cpName: 'Ravi', cpCompany: 'Acme Realty' }, { category: 'cpCustomer', clientRef: 'cc-00000001' }))).rejects.toMatchObject({ code: 'invalid-argument' })
    expectNoWrites()
  })

  it('cpCustomer whose only registered lead is archived does not borrow its CP mobile', async () => {
    fake.docs.set('crm_leads/L-9', { id: 'L-9', phoneKey: '9876543210', archived: true, cpPhone: '9000000001' })
    await expect(runCheckin(deps(), actor, budgetOk(), body({ cpName: 'Ravi', cpCompany: 'Acme Realty' }, { category: 'cpCustomer', clientRef: 'cc-00000001' }))).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fake.writes).toEqual([])
  })

  it('cpCustomer with a registered lead typed with +91 takes the lead\'s CP mobile (digits only) and keeps its owner', async () => {
    fake.docs.set('crm_leads/L-9', { id: 'L-9', name: 'Asha', phoneKey: '9876543210', exec: 'Neha', execEmail: 'neha@x.com', cpName: 'Ravi', cpPhone: '+91 90000 00001', partner: 'Acme Realty' })
    const result = await runCheckin(deps(), actor, budgetOk(), body({ mobile: '+91 98765 43210', cpName: 'Ravi', cpCompany: 'Acme Realty' }, { category: 'cpCustomer', clientRef: 'cc-00000001' }))
    expect(result.leadOutcome).toBe('existing')
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ cp: { mobile: '9000000001' }, execEmail: 'neha@x.com' })
    expect(fake.docs.get('crm_leads/L-9')).toMatchObject({ exec: 'Neha', execEmail: 'neha@x.com', cpPhone: '+91 90000 00001' })
    expect(fake.docs.get('crm_channel_partners/9000000001')).toMatchObject({ clientCheckins: 1 })
  })
})

describe('G1.1 notifications', () => {
  const notes = () => fake.writes.filter(item => item.path.startsWith('notifications/'))

  it('host == owner: one notification, one write', async () => {
    seedLead('L-1', { exec: 'Sudeep', execEmail: 'sudeep@x.com' })
    const result = await runCheckin(deps(), actor, budgetOk(), body())
    expect(notes().map(item => item.path)).toEqual([`notifications/gre-${result.entryId}-sudeep@x.com`])
  })

  it('owner email in another case is still the host: one notification, stored owner lowercased', async () => {
    seedLead('L-1', { exec: 'Sudeep', execEmail: 'Sudeep@X.COM' })
    const result = await runCheckin(deps(), actor, budgetOk(), body())
    expect(notes()).toHaveLength(1)
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ execEmail: 'sudeep@x.com' })
  })

  it('a new lead raises no notification; a replay raises no second one', async () => {
    seedLead('L-1')
    await runCheckin(deps(), actor, budgetOk(), body())
    const count = notes().length
    expect(count).toBe(2)
    await runCheckin(deps(), actor, budgetOk(), body())
    expect(notes()).toHaveLength(count)
  })
})

describe('G1.1 portrait after the commit', () => {
  it('non-JPEG data URL header is refused before any write', async () => {
    const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')
    await expect(runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: png } }))).rejects.toMatchObject({ code: 'invalid-argument' })
    expectNoWrites()
  })

  it('JPEG header with PNG magic bytes saves the check-in with upload-failed and no path', async () => {
    const fakeJpeg = jpegUrl(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))
    const result = await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: fakeJpeg } }))
    expect(saves).toEqual([])
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)!.photo).toEqual({ status: 'upload-failed' })
  })

  it('an empty JPEG body is a failed upload, not a crash', async () => {
    const result = await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: 'data:image/jpeg;base64,' } }))
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)!.photo).toEqual({ status: 'upload-failed' })
  })

  it('a photo of exactly 1.5 MB is accepted and uploaded', async () => {
    const bytes = Buffer.alloc(1_572_864, 7)
    bytes[0] = 0xff; bytes[1] = 0xd8; bytes[2] = 0xff
    const data = jpegUrl(bytes)
    expect(data.length).toBe(MAX_PHOTO_CHARS)
    const result = await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data } }))
    expect(saves).toEqual([`gre-portraits/${result.entryId}/portrait.jpg`])
  })

  it('a photo one character over the limit is refused with nothing written', async () => {
    const bytes = Buffer.alloc(1_572_864, 7)
    bytes[0] = 0xff; bytes[1] = 0xd8; bytes[2] = 0xff
    await expect(runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: jpegUrl(bytes) + 'A' } }))).rejects.toMatchObject({ code: 'invalid-argument' })
    expectNoWrites()
  })

  it('upload throwing: check-in, lead, visit and request stay saved; status upload-failed, path removed', async () => {
    const result = await runCheckin(deps(true), actor, budgetOk(), body({}, { photo: { data: JPEG } }))
    const checkin = fake.docs.get(`gre_checkins/${result.entryId}`)!
    expect(checkin.photo).toEqual({ status: 'upload-failed' })
    expect(docsUnder('crm_leads/')).toHaveLength(1)
    expect(docsUnder('crm_visits/')).toHaveLength(1)
    expect(fake.docs.get('gre_requests/ref-00000001')).toMatchObject({ entryId: result.entryId })
  })

  it('upload throwing and the status update also failing still returns the result', async () => {
    fake.state.failUpdate = true
    const result = await runCheckin(deps(true), actor, budgetOk(), body({}, { photo: { data: JPEG } }))
    expect(result.leadOutcome).toBe('created')
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toBeDefined()
  })

  it('replay after a successful upload or a failed upload does not upload again', async () => {
    await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: JPEG } }))
    await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: JPEG } }))
    expect(saves).toHaveLength(1)
    await runCheckin(deps(true), actor, budgetOk(), body({}, { photo: { data: JPEG }, clientRef: 'ref-00000002' }))
    const failed = fake.writes.length
    await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: JPEG }, clientRef: 'ref-00000002' }))
    expect(saves).toHaveLength(1)
    expect(fake.writes.length).toBe(failed)
  })

  it('photo data plus declined counts as taken', async () => {
    const result = await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: JPEG, declined: true } }))
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)!.photo).toMatchObject({ status: 'taken' })
  })
})

describe('G1.1 refusals and permissions', () => {
  it('checkIn off: runCheckin refuses with nothing written', async () => {
    const off = withGre(gre => ({ ...gre, permissions: { ...gre.permissions, checkIn: false } }))
    await expect(runCheckin(deps(), actor, off, body())).rejects.toMatchObject({ code: 'invalid-argument' })
    expectNoWrites()
  })

  it('category disabled: refused with nothing written', async () => {
    const off = withGre(gre => ({ ...gre, categories: { ...gre.categories, direct: { ...gre.categories.direct, enabled: false } } }))
    await expect(runCheckin(deps(), actor, off, body())).rejects.toThrow('disabled')
    expectNoWrites()
  })

  it('photos off: photo data is refused, nothing written', async () => {
    const off = withGre(gre => ({ ...gre, permissions: { ...gre.permissions, photos: false } }))
    await expect(runCheckin(deps(), actor, off, body({}, { photo: { data: JPEG } }))).rejects.toThrow('Photos are turned off')
    expectNoWrites()
  })

  it('photos off and no photo: saved as not-permitted, nothing uploaded', async () => {
    const off = withGre(gre => ({ ...gre, permissions: { ...gre.permissions, photos: false } }))
    const result = await runCheckin(deps(), actor, off, body({}, { photo: {} }))
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)!.photo).toEqual({ status: 'not-permitted' })
    expect(saves).toEqual([])
  })

  it('photos on, no photo and not declined: refused', async () => {
    await expect(runCheckin(deps(), actor, budgetOk(), body({}, { photo: {} }))).rejects.toMatchObject({ code: 'invalid-argument' })
    expectNoWrites()
  })

  it('a host not on the host list is refused', async () => {
    await expect(runCheckin(deps(), actor, budgetOk(), body({ managedBy: 'intruder@x.com' }))).rejects.toMatchObject({ code: 'invalid-argument' })
    expectNoWrites()
  })
})

describe('G1.1 greSubmit callable', () => {
  const call = (data: unknown) => (greSubmit as unknown as (request: unknown) => Promise<unknown>)({ data, auth: { uid: 'u1' } })

  it('a non-desk caller is refused before anything is read or written', async () => {
    fake.desk.require = async () => { throw new HttpsError('permission-denied' as never, 'GRE desk only') }
    await expect(call(body())).rejects.toMatchObject({ code: 'permission-denied' })
    expectNoWrites()
  })

  it('checkIn off: permission-denied, nothing written', async () => {
    fake.desk.ctx = withGre(gre => ({ ...gre, permissions: { ...gre.permissions, checkIn: false } }))
    await expect(call(body())).rejects.toMatchObject({ code: 'permission-denied' })
    expectNoWrites()
  })

  it('a desk caller saves as the actor from requireDesk and uploads image/jpeg', async () => {
    const result = (await call(body({}, { photo: { data: JPEG } }))) as { entryId: string }
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ deskEmail: actor.email, photo: { status: 'taken' } })
    expect(fake.storageSaves).toEqual([{ path: `gre-portraits/${result.entryId}/portrait.jpg`, options: { contentType: 'image/jpeg' } }])
  })
})

describe('G1.1 injection text is stored as text', () => {
  it('HTML and spreadsheet formulas are stored verbatim on the check-in and the new lead', async () => {
    const name = '=HYPERLINK("http://evil.x","<img src=x onerror=alert(1)>")'
    const remarks = '<script>alert(1)</script>\n+cmd|\' /C calc\'!A0\n@SUM(1+1)'
    const result = await runCheckin(deps(), actor, budgetOk(), body({ name, remarks }))
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ name, remarks })
    const [, lead] = docsUnder('crm_leads/L-GRE-')[0]
    expect(lead.name).toBe(name)
  })

  it('a field sent as an object or array is not stored as structure', async () => {
    const result = await runCheckin(deps(), actor, budgetOk(), body({ remarks: { $gt: '' }, organisation: ['a', 'b'] }))
    const checkin = fake.docs.get(`gre_checkins/${result.entryId}`)!
    expect(checkin.remarks).toBe('')
    expect(checkin.organisation).toBe('')
  })
})
