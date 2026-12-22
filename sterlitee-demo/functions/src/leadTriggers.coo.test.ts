import { beforeEach, describe, expect, it, vi } from 'vitest'

// B4: follow-up tasks on status change, final-status cleanup, visit-done lead status. Minimal in-memory Firestore.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const writes: { op: string; path: string; data?: Data }[] = []
  const snap = (path: string) => ({ id: path.split('/').pop()!, exists: docs.has(path), ref: ref(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  function ref(path: string) {
    return {
      path,
      get: async () => snap(path),
      create: async (data: Data) => {
        if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
        docs.set(path, structuredClone(data)); writes.push({ op: 'create', path, data })
      },
      update: async (data: Data) => { docs.set(path, { ...docs.get(path), ...data }); writes.push({ op: 'update', path, data }) },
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
      return { update: (target: { path: string }, data: Data) => { pending.push(() => { docs.set(target.path, { ...docs.get(target.path), ...data }); writes.push({ op: 'update', path: target.path, data }) }) }, commit: async () => pending.forEach(run => run()) }
    },
  }
  return { docs, writes, db, handlers: {} as Record<string, (event: unknown) => Promise<void>> }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/firestore', () => ({
  onDocumentWritten: (path: string, handler: (event: unknown) => Promise<void>) => { fake.handlers[path] = handler; return handler },
}))

await import('./leadTriggers')
const RULES = { doc: { statuses: [
  { id: 'pre-fresh' }, { id: 'pre-rnr', followUp: { kind: 'call', dueInHours: 24 } }, { id: 'pre-task', followUp: { kind: 'task', dueInHours: 2 } },
  { id: 'sm-fresh-visit-done' }, { id: 'sm-revisit-done' }, { id: 'sm-negotiation' }, { id: 'sm-lost', isFinal: true }, { id: 'sm-sold', isFinal: true },
] } }
const AT = '2026-12-18T18:45:00.000Z'
const leadEvent = (before: unknown, after: unknown, leadId = 'L1', time = AT) => fake.handlers['crm_leads/{leadId}']({
  time, params: { leadId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } },
})
const visitEvent = (before: unknown, after: unknown, visitId = 'V1') => fake.handlers['crm_visits/{visitId}']({
  time: AT, params: { visitId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } },
})
const tasks = () => [...fake.docs.keys()].filter(path => path.startsWith('crm_tasks/'))
const leadWrites = () => fake.writes.filter(write => write.path.startsWith('crm_leads/'))

beforeEach(() => {
  fake.docs.clear()
  fake.writes.length = 0
  fake.docs.set('shared_documents/lead_settings', structuredClone(RULES))
})

describe('B4 follow-up task on status change', () => {
  it('creates exactly one task fu-{lead}-{status}-{yyyymmddhh UTC}', async () => {
    await leadEvent({ status: 'pre-fresh', name: 'Asha' }, { status: 'pre-rnr', name: 'Asha', exec: 'Ravi', execEmail: 'ravi@x.com' })
    expect(tasks()).toEqual(['crm_tasks/fu-L1-pre-rnr-2026121818'])
    const task = fake.docs.get(tasks()[0])!
    expect(task).toMatchObject({ kind: 'call', leadId: 'L1', exec: 'Ravi', execEmail: 'ravi@x.com', status: 'Open', start: '2026-12-21T11:50:00.000Z' })
  })

  it('replaying the same event creates nothing more and does not throw', async () => {
    const before = { status: 'pre-fresh' }, after = { status: 'pre-rnr' }
    await leadEvent(before, after)
    await expect(leadEvent(before, after)).resolves.toBeUndefined()
    expect(tasks()).toHaveLength(1)
    expect(fake.writes.filter(write => write.op === 'create')).toHaveLength(1)
  })

  it('a replay later in the same UTC hour maps to the same id', async () => {
    await leadEvent({ status: 'pre-fresh' }, { status: 'pre-rnr' }, 'L1', '2026-12-18T18:00:00.000Z')
    await leadEvent({ status: 'pre-fresh' }, { status: 'pre-rnr' }, 'L1', '2026-12-18T18:59:59.999Z')
    expect(tasks()).toEqual(['crm_tasks/fu-L1-pre-rnr-2026121818'])
  })

  it('the hour stamp is UTC, not IST (00:15 IST on the 19th is 18h UTC on the 18th)', async () => {
    await leadEvent(null, { status: 'pre-task' }, 'L1', '2026-12-18T18:45:00.000Z')
    expect(tasks()[0]).toMatch(/-2026121818$/)
  })

  it('a status without followUp creates no task', async () => {
    await leadEvent({ status: 'pre-rnr' }, { status: 'pre-fresh' })
    expect(tasks()).toEqual([])
  })

  it('re-saving the same followUp status creates no task', async () => {
    await leadEvent({ status: 'pre-rnr', name: 'A' }, { status: 'pre-rnr', name: 'B' })
    expect(tasks()).toEqual([])
  })

  it('unknown status, deleted lead, non-string status, missing lead_settings: no task', async () => {
    await leadEvent({ status: 'pre-fresh' }, { status: 'ghost' })
    await leadEvent({ status: 'pre-rnr' }, null)
    await leadEvent({ status: 'pre-fresh' }, { status: 5 })
    fake.docs.delete('shared_documents/lead_settings')
    await leadEvent({ status: 'pre-fresh' }, { status: 'pre-rnr' })
    expect(tasks()).toEqual([])
  })

  it('an invalid followUp in lead_settings (0h / 721h / bad kind) creates no task', async () => {
    fake.docs.set('shared_documents/lead_settings', { doc: { statuses: [{ id: 'a', followUp: { kind: 'call', dueInHours: 0 } }, { id: 'b', followUp: { kind: 'call', dueInHours: 721 } }, { id: 'c', followUp: { kind: 'email', dueInHours: 5 } }] } })
    for (const status of ['a', 'b', 'c']) await leadEvent({ status: 'x' }, { status })
    expect(tasks()).toEqual([])
  })

  it('different leads get different task ids', async () => {
    await leadEvent(null, { status: 'pre-rnr' }, 'L1')
    await leadEvent(null, { status: 'pre-rnr' }, 'L2')
    expect(tasks()).toHaveLength(2)
  })
})

describe('B4 final status cancels open work', () => {
  beforeEach(() => {
    fake.docs.set('crm_tasks/T-open', { leadId: 'L1', status: 'Open' })
    fake.docs.set('crm_tasks/T-none', { leadId: 'L1' })
    fake.docs.set('crm_tasks/T-done', { leadId: 'L1', status: 'Done' })
    fake.docs.set('crm_tasks/T-other', { leadId: 'L2', status: 'Open' })
    fake.docs.set('crm_visits/V-sched', { leadId: 'L1', status: 'Scheduled' })
    fake.docs.set('crm_visits/V-resched', { leadId: 'L1', status: 'Rescheduled' })
    fake.docs.set('crm_visits/V-done', { leadId: 'L1', status: 'Completed' })
    fake.docs.set('crm_visits/V-noshow', { leadId: 'L1', status: 'No-show' })
  })
  const status = (path: string) => fake.docs.get(path)!.status

  it('cancels only open tasks and open visits of that lead', async () => {
    await leadEvent({ status: 'pre-fresh' }, { status: 'sm-lost' })
    expect([status('crm_tasks/T-open'), status('crm_tasks/T-none'), status('crm_tasks/T-done'), status('crm_tasks/T-other')]).toEqual(['Cancelled', 'Cancelled', 'Done', 'Open'])
    expect([status('crm_visits/V-sched'), status('crm_visits/V-resched'), status('crm_visits/V-done'), status('crm_visits/V-noshow')]).toEqual(['Cancelled', 'Cancelled', 'Completed', 'No-show'])
  })

  it('a final status creates no follow-up task', async () => {
    await leadEvent({ status: 'pre-fresh' }, { status: 'sm-sold' })
    expect(tasks().filter(path => path.includes('/fu-'))).toEqual([])
  })

  it('re-saving a final lead does not touch work again', async () => {
    await leadEvent({ status: 'sm-lost' }, { status: 'sm-lost' })
    expect(status('crm_tasks/T-open')).toBe('Open')
    expect(fake.writes).toEqual([])
  })

  it('final -> another final (Lost -> Sold) still cancels any new open work', async () => {
    await leadEvent({ status: 'sm-lost' }, { status: 'sm-sold' })
    expect(status('crm_tasks/T-open')).toBe('Cancelled')
  })
})

describe('B4 visit done updates the lead', () => {
  beforeEach(() => { fake.docs.set('crm_leads/L1', { status: 'pre-fresh' }) })
  const lead = () => fake.docs.get('crm_leads/L1')!.status

  it('first done visit -> sm-fresh-visit-done', async () => {
    fake.docs.set('crm_visits/V1', { leadId: 'L1', status: 'Completed' })
    await visitEvent({ leadId: 'L1', status: 'Scheduled' }, { leadId: 'L1', status: 'Completed' })
    expect(lead()).toBe('sm-fresh-visit-done')
  })

  it('a later done visit -> sm-revisit-done', async () => {
    fake.docs.set('crm_leads/L1', { status: 'sm-fresh-visit-done' })
    fake.docs.set('crm_visits/V0', { leadId: 'L1', status: 'Completed' })
    fake.docs.set('crm_visits/V1', { leadId: 'L1', status: 'Completed' })
    await visitEvent({ leadId: 'L1', status: 'Scheduled' }, { leadId: 'L1', status: 'Completed' })
    expect(lead()).toBe('sm-revisit-done')
  })

  it('the visit itself is not counted as an earlier done visit', async () => {
    fake.docs.set('crm_visits/V1', { leadId: 'L1', status: 'Completed' })
    await visitEvent(null, { leadId: 'L1', status: 'Completed' })
    expect(lead()).toBe('sm-fresh-visit-done')
  })

  it('done -> done re-save writes nothing', async () => {
    await visitEvent({ leadId: 'L1', status: 'Completed' }, { leadId: 'L1', status: 'Completed', notes: 'edited' })
    expect(leadWrites()).toEqual([])
  })

  it.each(['sm-lost', 'sm-sold'])('lead in final status %s is not changed', async final => {
    fake.docs.set('crm_leads/L1', { status: final })
    await visitEvent({ leadId: 'L1', status: 'Scheduled' }, { leadId: 'L1', status: 'Completed' })
    expect(leadWrites()).toEqual([])
  })

  it('lead already at the target status: no write', async () => {
    fake.docs.set('crm_leads/L1', { status: 'sm-fresh-visit-done' })
    await visitEvent({ leadId: 'L1', status: 'Scheduled' }, { leadId: 'L1', status: 'Completed' })
    expect(leadWrites()).toEqual([])
  })

  it('cancelled / no-show / missing leadId / missing lead doc / deleted visit: no write', async () => {
    await visitEvent({ leadId: 'L1', status: 'Scheduled' }, { leadId: 'L1', status: 'No-show' })
    await visitEvent({ leadId: 'L1', status: 'Scheduled' }, { leadId: 'L1', status: 'Cancelled' })
    await visitEvent({ status: 'Scheduled' }, { status: 'Completed' })
    await visitEvent({ leadId: 'GONE', status: 'Scheduled' }, { leadId: 'GONE', status: 'Completed' })
    await visitEvent({ leadId: 'L1', status: 'Completed' }, null)
    expect(leadWrites()).toEqual([])
  })

  it('a lead further along (Negotiation) is not pulled back to a visit status', async () => {
    fake.docs.set('crm_leads/L1', { status: 'sm-negotiation' })
    await visitEvent({ leadId: 'L1', status: 'Scheduled' }, { leadId: 'L1', status: 'Completed' })
    expect(lead()).toBe('sm-negotiation')
  })
})
