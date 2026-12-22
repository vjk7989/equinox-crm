import { beforeEach, describe, expect, it, vi } from 'vitest'

// AC5: an archived lead gets no new follow-up task; a live or restored one still does. Minimal in-memory Firestore.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const snap = (path: string) => ({ id: path.split('/').pop()!, exists: docs.has(path), ref: ref(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  function ref(path: string) {
    return {
      path,
      get: async () => snap(path),
      create: async (data: Data) => {
        if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
        docs.set(path, structuredClone(data))
      },
      update: async (data: Data) => { docs.set(path, { ...docs.get(path), ...data }) },
    }
  }
  const query = (name: string, filters: [string, unknown][] = []): any => ({
    where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]]),
    get: async () => ({ docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`) && filters.every(([field, value]) => docs.get(path)![field] === value)).sort().map(snap) }),
  })
  const db = {
    // Writes land together after the work, as a commit does.
    runTransaction: async (run: (tx: unknown) => Promise<unknown>) => {
      const later: (() => Promise<void>)[] = []
      const out = await run({
        get: (target: { get: () => Promise<unknown> }) => target.get(),
        update: (target: { update: (data: Data) => Promise<void> }, data: Data) => { later.push(() => target.update(data)) },
        create: (target: { create: (data: Data) => Promise<void> }, data: Data) => { later.push(() => target.create(data)) },
      })
      for (const write of later) await write()
      return out
    },
    doc: ref,
    collection: (name: string) => query(name),
    batch: () => {
      const pending: (() => void)[] = []
      return { update: (target: { path: string }, data: Data) => { pending.push(() => { docs.set(target.path, { ...docs.get(target.path), ...data }) }) }, commit: async () => pending.forEach(run => run()) }
    },
  }
  return { docs, db, handlers: {} as Record<string, (event: unknown) => Promise<void>> }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }))
vi.mock('firebase-functions/v2/firestore', () => ({
  onDocumentWritten: (path: string, handler: (event: unknown) => Promise<void>) => { fake.handlers[path] = handler; return handler },
}))

await import('./leadTriggers')
const RULES = { doc: { statuses: [{ id: 'pre-fresh' }, { id: 'pre-rnr', followUp: { kind: 'call', dueInHours: 24 } }, { id: 'sm-lost', isFinal: true }] } }
const AT = '2026-12-18T18:45:00.000Z'
const leadEvent = (before: unknown, after: unknown, leadId = 'L1') => fake.handlers['crm_leads/{leadId}']({
  time: AT, params: { leadId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined, ref: fake.db.doc(`crm_leads/${leadId}`) } },
})
const tasks = () => [...fake.docs.keys()].filter(path => path.startsWith('crm_tasks/'))
const base = { name: 'Asha', exec: 'Ravi', execEmail: 'ravi@x.com' }

beforeEach(() => {
  fake.docs.clear()
  fake.docs.set('shared_documents/lead_settings', structuredClone(RULES))
})

describe('follow-up task for archived leads', () => {
  it('live lead moving to a follow-up status gets a task (control)', async () => {
    await leadEvent({ ...base, status: 'pre-fresh' }, { ...base, status: 'pre-rnr' })
    expect(tasks()).toHaveLength(1)
  })
  it('archived (true) lead moving to a follow-up status gets no task', async () => {
    await leadEvent({ ...base, status: 'pre-fresh', archived: true }, { ...base, status: 'pre-rnr', archived: true })
    expect(tasks()).toEqual([])
  })
  it('a lead archived in the same write as the status change gets no task', async () => {
    await leadEvent({ ...base, status: 'pre-fresh' }, { ...base, status: 'pre-rnr', archived: true })
    expect(tasks()).toEqual([])
  })
  it('an archived lead created directly in a follow-up status gets no task', async () => {
    await leadEvent(null, { ...base, status: 'pre-rnr', archived: true })
    expect(tasks()).toEqual([])
  })
  it('a lead restored in the same write as the status change does get a task', async () => {
    await leadEvent({ ...base, status: 'pre-fresh', archived: true }, { ...base, status: 'pre-rnr', archived: false })
    expect(tasks()).toHaveLength(1)
  })
  it('archived: false and missing archived both get a task', async () => {
    await leadEvent({ ...base, status: 'pre-fresh' }, { ...base, status: 'pre-rnr', archived: false }, 'A')
    await leadEvent({ ...base, status: 'pre-fresh' }, { ...base, status: 'pre-rnr' }, 'B')
    expect(tasks()).toHaveLength(2)
  })
  it('archived: 1 (number, as the app would see it) gets no task', async () => {
    await leadEvent({ ...base, status: 'pre-fresh', archived: 1 }, { ...base, status: 'pre-rnr', archived: 1 })
    expect(tasks()).toEqual([])
  })
  it('archiving alone (no status change) creates no task and cancels nothing', async () => {
    fake.docs.set('crm_tasks/open1', { leadId: 'L1', status: 'Open' })
    await leadEvent({ ...base, status: 'pre-rnr' }, { ...base, status: 'pre-rnr', archived: true, archivedAt: AT, archivedBy: 'boss@x.com' })
    expect(tasks()).toEqual(['crm_tasks/open1'])
  })
  it('reassigning an archived lead creates no task', async () => {
    await leadEvent({ ...base, status: 'pre-rnr', archived: true }, { ...base, exec: 'Sita', execEmail: 'sita@x.com', status: 'pre-rnr', archived: true })
    expect(tasks()).toEqual([])
  })
  it('final status on an archived lead still cancels its open work', async () => {
    fake.docs.set('crm_tasks/open1', { leadId: 'L1', status: 'Open' })
    await leadEvent({ ...base, status: 'pre-rnr', archived: true }, { ...base, status: 'sm-lost', archived: true })
    expect(fake.docs.get('crm_tasks/open1')?.status).toBe('Cancelled')
  })
})
