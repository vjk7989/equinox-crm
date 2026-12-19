import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const writes: { op: string; path: string; data: Data }[] = []
  let auto = 0
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop(), data: () => docs.get(path) })
  const query = (name: string, filters: [string, unknown][], max = Infinity) => ({
    __query: true,
    where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]], max),
    limit: (n: number) => query(name, filters, n),
    run: () => {
      const rows = [...docs.entries()].filter(([path, data]) => path.startsWith(name + '/') && filters.every(([f, v]) => data[f] === v)).slice(0, max)
      return { empty: rows.length === 0, docs: rows.map(([path]) => snap(path)) }
    },
    get: async () => query(name, filters, max).run(),
  })
  const doc = (path: string) => ({ path, get: async () => snap(path), update: async (data: Data) => { writes.push({ op: 'update', path, data }) } })
  const tx = {
    get: async (target: any) => (target.__query ? target.run() : snap(target.path)),
    create: (ref: any, data: Data) => { if (docs.has(ref.path)) throw new Error('exists ' + ref.path); writes.push({ op: 'create', path: ref.path, data }); docs.set(ref.path, data) },
    set: (ref: any, data: Data) => { writes.push({ op: 'set', path: ref.path, data }); docs.set(ref.path, data) },
    update: (ref: any, data: Data) => { writes.push({ op: 'update', path: ref.path, data }); docs.set(ref.path, { ...docs.get(ref.path), ...data }) },
  }
  const db = {
    doc,
    collection: (name: string) => ({ ...query(name, []), doc: () => ({ path: `${name}/auto${++auto}` }) }),
    runTransaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  }
  return { docs, writes, db }
})

vi.mock('./options', () => ({}))
vi.mock('./greDesk', () => ({ loadDeskContext: async () => ({}), requireDesk: async () => ({}) }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete', arrayUnion: (...items: unknown[]) => ({ __union: items }) } }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({}) }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (h: unknown) => h }
})

const { runCheckin } = await import('./greSubmit')
const { DEFAULT_GRE } = await import('./crm/greLib')
const { sanitizeLists } = await import('./crm/listsLib')

const ctx = {
  gre: DEFAULT_GRE,
  lists: sanitizeLists({ sources: [], channelPartners: [{ id: 'c-acme', label: 'Acme Realty', active: true }] }),
  villaTypes: [{ label: 'Riora' }],
  hosts: [{ email: 'sudeep@x.com', name: 'Sudeep' }, { email: 'arnab@x.com', name: 'Arnab' }],
  phoneLength: 10,
  defaultProject: 'Sterlitee Regal Park',
}
const actor = { email: 'gre1@desk.x.com' }
const now = new Date('2026-12-19T10:00:00Z')
const saves: string[] = []
const deps = (fail = false) => ({ db: fake.db as never, now, save: async (path: string) => { if (fail) throw new Error('boom'); saves.push(path) } })
const direct = { name: 'Asha Rao', mobile: '9876543210', location: 'HSR', residenceStatus: 'Rented', purpose: 'Investment', possession: 'Flexible', loan: 'No', villaType: 'Riora', plotSize: '30 × 50', managedBy: 'sudeep@x.com', consent: true }
const JPEG = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64')
const body = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ clientRef: 'ref-00000001', category: 'direct', fields: { ...direct, ...over }, photo: { declined: true }, ...extra })
const budgetOk = (c = ctx) => ({ ...c, gre: { ...c.gre, fields: { ...c.gre.fields, budget: { ...c.gre.fields.budget, required: false } } } })
const paths = (op?: string) => fake.writes.filter(item => !op || item.op === op).map(item => item.path)

beforeEach(() => {
  fake.docs.clear()
  fake.writes.length = 0
  saves.length = 0
})

describe('greSubmit new walk-in', () => {
  it('creates lead, visit, note, check-in, counter and request; owner is the host', async () => {
    const result = await runCheckin(deps(), actor, budgetOk(), body({ refreshment: 'Coffee' }))
    expect(result).toEqual({ entryId: 'SRP-D-261219-153000', slNo: 1, categoryLabel: 'Direct Walk-in', hostName: 'Sudeep', refreshment: 'Coffee', leadOutcome: 'created' })
    const lead = [...fake.docs.entries()].find(([path]) => path.startsWith('crm_leads/L-GRE-'))![1]
    expect(lead).toMatchObject({ name: 'Asha Rao', status: 'sm-fresh-visit-done', exec: 'Sudeep', execEmail: 'sudeep@x.com', project: 'Sterlitee Regal Park' })
    const visit = [...fake.docs.entries()].find(([path]) => path.startsWith('crm_visits/V-GRE-'))![1]
    expect(visit).toMatchObject({ leadId: lead.id, status: 'Completed', execEmail: 'sudeep@x.com', checkInBy: actor.email })
    const checkin = fake.docs.get('gre_checkins/SRP-D-261219-153000')!
    expect(checkin).toMatchObject({ slNo: 1, visitType: 'Fresh Visit', leadId: lead.id, leadOutcome: 'created', execEmail: 'sudeep@x.com', consent: { given: true }, photo: { status: 'declined' } })
    expect(fake.docs.get('gre_counters/direct')).toEqual({ next: 2 })
    expect(fake.docs.get('gre_requests/ref-00000001')).toMatchObject({ entryId: 'SRP-D-261219-153000' })
    expect(paths('create').filter(path => path.startsWith('lead_activities/'))).toHaveLength(1)
    expect(paths().filter(path => path.startsWith('notifications/'))).toEqual([])
  })

  it('is idempotent per clientRef', async () => {
    const first = await runCheckin(deps(), actor, budgetOk(), body())
    const count = fake.writes.length
    const again = await runCheckin(deps(), actor, budgetOk(), body())
    expect(again).toEqual(first)
    expect(fake.writes.length).toBe(count)
    await expect(runCheckin(deps(), { email: 'other@x.com' }, budgetOk(), body())).rejects.toMatchObject({ code: 'already-exists' })
  })

  it('rejects a bad reference and invalid input', async () => {
    await expect(runCheckin(deps(), actor, budgetOk(), { ...body(), clientRef: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(runCheckin(deps(), actor, budgetOk(), body({ consent: false }))).rejects.toThrow('consent')
    expect(fake.writes).toEqual([])
  })

  it('refuses when no done visit status exists', async () => {
    const lists = { ...ctx.lists, visitStatuses: ctx.lists.visitStatuses.map(item => ({ ...item, state: 'open' as const })) }
    await expect(runCheckin(deps(), actor, budgetOk({ ...ctx, lists }), body())).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('adds a suffix on an entry id collision and counts per category', async () => {
    fake.docs.set('gre_checkins/SRP-D-261219-153000', { mobile: '1111111111' })
    fake.docs.set('gre_counters/direct', { next: 7 })
    const result = await runCheckin(deps(), actor, budgetOk(), body())
    expect(result).toMatchObject({ entryId: 'SRP-D-261219-153000-2', slNo: 7 })
  })
})

describe('greSubmit existing lead', () => {
  const seed = (over: Record<string, unknown> = {}) => fake.docs.set('crm_leads/L-1', { id: 'L-1', name: 'Asha R', phoneKey: '9876543210', exec: 'Neha', execEmail: 'neha@x.com', status: 'sm-new', budgetRange: '₹5 Cr', ...over })

  it('keeps the owner, adds a registration, notifies owner and host, visit belongs to host', async () => {
    seed()
    const result = await runCheckin(deps(), actor, budgetOk(), body({ altMobile: '9000000009' }))
    expect(result.leadOutcome).toBe('existing')
    const update = fake.writes.find(item => item.op === 'update' && item.path === 'crm_leads/L-1')!.data
    expect(update.altPhone).toBe('9000000009')
    expect(update).not.toHaveProperty('exec')
    expect(update).not.toHaveProperty('execEmail')
    expect(update.registrations.__union[0]).toMatchObject({ source: 'GRE desk', button: 'direct' })
    expect(paths().filter(path => path.startsWith('notifications/')).sort()).toEqual([`notifications/gre-${result.entryId}-neha@x.com`, `notifications/gre-${result.entryId}-sudeep@x.com`])
    expect(fake.docs.get(`notifications/gre-${result.entryId}-neha@x.com`)).toMatchObject({ kind: 'gre_checkin', leadId: 'L-1', toEmail: 'neha@x.com' })
    const visit = [...fake.docs.entries()].find(([path]) => path.startsWith('crm_visits/'))![1]
    expect(visit).toMatchObject({ leadId: 'L-1', exec: 'Sudeep', execEmail: 'sudeep@x.com' })
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ execEmail: 'neha@x.com', leadId: 'L-1' })
  })

  it('computes Revisit from earlier done visits and stamps revisitDate', async () => {
    seed()
    fake.docs.set('crm_visits/V-0', { leadId: 'L-1', status: 'Completed' })
    const result = await runCheckin(deps(), actor, budgetOk(), body())
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ visitType: 'Revisit' })
    expect(fake.writes.find(item => item.path === 'crm_leads/L-1')!.data.revisitDate).toBe('2026-12-19')
  })

  it('ignores the client visitType and an archived-only match creates a new lead', async () => {
    seed({ archived: true })
    const result = await runCheckin(deps(), actor, budgetOk(), body({ visitType: 'Revisit' }))
    expect(result.leadOutcome).toBe('created')
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ visitType: 'Fresh Visit', deskVisitType: 'Revisit' })
    expect(fake.writes.some(item => item.path === 'crm_leads/L-1')).toBe(false)
  })
})

describe('greSubmit channel partners', () => {
  const cp = { category: 'cp', fields: { name: 'Ravi', mobile: '9000000001', company: 'acme realty', cpCategory: 'Firm', empanelment: 'Exploring', managedBy: 'arnab@x.com', location: 'Indiranagar', consent: true } }

  it('records the partner only: no lead, no visit', async () => {
    const result = await runCheckin(deps(), actor, budgetOk(), { clientRef: 'cp-00000001', photo: { declined: true }, ...cp })
    expect(result).toMatchObject({ leadOutcome: 'none', hostName: 'Arnab' })
    expect(paths().some(path => path.startsWith('crm_leads/') || path.startsWith('crm_visits/'))).toBe(false)
    expect(fake.docs.get('crm_channel_partners/9000000001')).toMatchObject({ visitCount: 1, inCpList: true, officeLocation: 'Indiranagar', lastHost: 'Arnab' })
    expect(fake.docs.get(`notifications/gre-${result.entryId}-arnab@x.com`)).toMatchObject({ kind: 'gre_checkin' })
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ partnerId: '9000000001', location: 'Indiranagar' })
  })

  it('a second partner visit is a Revisit and increments the count', async () => {
    await runCheckin(deps(), actor, budgetOk(), { clientRef: 'cp-00000001', photo: { declined: true }, ...cp })
    const later = { ...deps(), now: new Date('2026-12-20T10:00:00Z') }
    const second = await runCheckin(later, actor, budgetOk(), { clientRef: 'cp-00000002', photo: { declined: true }, ...cp })
    expect(fake.docs.get(`gre_checkins/${second.entryId}`)).toMatchObject({ visitType: 'Revisit', slNo: 2 })
    expect(fake.docs.get('crm_channel_partners/9000000001')).toMatchObject({ visitCount: 2 })
  })

  it('a CP customer fills the partner from its registered lead and counts a client check-in', async () => {
    fake.docs.set('crm_leads/L-9', { id: 'L-9', name: 'Asha', phoneKey: '9876543210', execEmail: 'sudeep@x.com', cpName: 'Ravi', cpPhone: '9000000001', partner: 'Acme Realty' })
    const result = await runCheckin(deps(), actor, budgetOk(), body({ cpName: 'Ravi', cpCompany: 'Acme Realty' }, { category: 'cpCustomer', clientRef: 'cc-00000001' }))
    expect(result.leadOutcome).toBe('existing')
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ cp: { name: 'Ravi', company: 'Acme Realty', mobile: '9000000001' } })
    expect(fake.docs.get('crm_channel_partners/9000000001')).toMatchObject({ clientCheckins: 1, visitCount: 0 })
  })
})

describe('greSubmit portrait', () => {
  it('uploads after the commit', async () => {
    const result = await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: JPEG } }))
    expect(saves).toEqual([`gre-portraits/${result.entryId}/portrait.jpg`])
    expect(fake.docs.get(`gre_checkins/${result.entryId}`)).toMatchObject({ photo: { status: 'taken', path: `gre-portraits/${result.entryId}/portrait.jpg` } })
  })

  it('still saves when the upload fails and records upload-failed', async () => {
    const result = await runCheckin(deps(true), actor, budgetOk(), body({}, { photo: { data: JPEG } }))
    expect(result.leadOutcome).toBe('created')
    const update = fake.writes.find(item => item.op === 'update' && item.path === `gre_checkins/${result.entryId}`)!
    expect(update.data).toEqual({ 'photo.status': 'upload-failed', 'photo.path': '__delete' })
  })

  it('treats non-JPEG bytes as a failed upload and does not re-upload on replay', async () => {
    const png = 'data:image/jpeg;base64,' + Buffer.from('notajpeg').toString('base64')
    const result = await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: png } }))
    expect(saves).toEqual([])
    expect(fake.writes.some(item => item.op === 'update' && item.path === `gre_checkins/${result.entryId}`)).toBe(true)
    await runCheckin(deps(), actor, budgetOk(), body({}, { photo: { data: JPEG } }))
    expect(saves).toEqual([])
  })
})

describe('greSubmit WhatsApp opt-in', () => {
  const leadWrite = () => fake.writes.find(item => item.path.startsWith('crm_leads/'))!.data
  it('stamps the opt-in on a created lead when ticked', async () => {
    await runCheckin(deps(), actor, budgetOk(), body({ waOptIn: true }))
    expect(leadWrite()).toMatchObject({ waOptIn: true, waOptInAt: now.toISOString(), waOptInSource: 'gre_desk' })
  })
  it('leaves it off when not ticked', async () => {
    await runCheckin(deps(), actor, budgetOk(), body())
    expect(leadWrite()).not.toHaveProperty('waOptIn')
  })
  it('sets it on an existing lead, and an unticked box never clears it', async () => {
    fake.docs.set('crm_leads/L-1', { id: 'L-1', name: 'Asha R', phoneKey: '9876543210', exec: 'Neha', execEmail: 'neha@x.com', status: 'sm-new' })
    await runCheckin(deps(), actor, budgetOk(), body({ waOptIn: true }))
    expect(leadWrite()).toMatchObject({ waOptIn: true, waOptInSource: 'gre_desk' })
    fake.writes.length = 0
    fake.docs.set('crm_leads/L-1', { id: 'L-1', name: 'Asha R', phoneKey: '9876543210', exec: 'Neha', execEmail: 'neha@x.com', status: 'sm-new', waOptIn: true, waOptInAt: 'earlier' })
    await runCheckin(deps(), actor, budgetOk(), body({ waOptIn: false }, { clientRef: 'ref-00000002' }))
    expect(leadWrite()).not.toHaveProperty('waOptIn')
    expect(leadWrite()).not.toHaveProperty('waOptInAt')
  })
})

describe('greSubmit WhatsApp opt-in setting', () => {
  it('ignores a ticked opt-in when the admin hid the box', async () => {
    const hidden = { ...budgetOk(), gre: { ...budgetOk().gre, waOptIn: { show: false, label: 'x' } } }
    await runCheckin(deps(), actor, hidden, body({ waOptIn: true }))
    expect(fake.writes.find(item => item.path.startsWith('crm_leads/'))!.data).not.toHaveProperty('waOptIn')
  })
})
