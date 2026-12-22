import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Phase 2b: the 15-minute escalation job end to end over a minimal in-memory Firestore.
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
  const query = (name: string, filters: [string, string, unknown][] = []): any => ({
    where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]]),
    get: async () => {
      const found = [...docs.keys()].filter(path => path.startsWith(`${name}/`) && path.split('/').length === 2 && filters.every(([field, op, value]) => (op === 'not-in' ? !(value as unknown[]).includes(docs.get(path)![field]) : docs.get(path)![field] === value))).sort().map(snap)
      return { docs: found, empty: !found.length }
    },
  })
  const db = { doc: ref, collection: (name: string) => query(name), getAll: async (...refs: { path: string }[]) => refs.map(item => snap(item.path)) }
  return { docs, db, handlers: {} as Record<string, () => Promise<void>> }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: () => Promise<void>) => { fake.handlers.escalate = handler; return handler } }))

await import('./escalation')
const run = () => fake.handlers.escalate()
const NOW = new Date('2026-12-19T12:00:00.000Z')
const HOUR = 3_600_000
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR).toISOString()
const notes = () => [...fake.docs.keys()].filter(path => path.startsWith('notifications/')).sort()
const gates = () => [...fake.docs.keys()].filter(path => path.startsWith('lead_activities/esc-')).sort()
const ACCESS = { doc: { users: [
  { name: 'Ravi', email: 'ravi@x.com', roleId: 'executive', status: 'Active' },
  { name: 'Mona', email: 'mona@x.com', roleId: 'manager', status: 'Active' },
  { name: 'Mani', email: 'mani@x.com', roleId: 'manager', status: 'Active' },
  { name: 'Lead', email: 'lead@x.com', roleId: 'executive', status: 'Active' },
] } }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.docs.clear()
  fake.docs.set('shared_documents/access', structuredClone(ACCESS))
  fake.docs.set('crm_leads/L1', { name: 'Asha', execEmail: 'ravi@x.com' })
  fake.docs.set('crm_tasks/t1', { status: 'Open', leadId: 'L1', execEmail: 'ravi@x.com', exec: 'Ravi', title: 'Call back', start: at(6) })
})
afterEach(() => vi.useRealTimers())

describe('escalateOverdueFollowUps', () => {
  it('tells the HR team lead (by manager id) once, with a history entry', async () => {
    fake.docs.set('hr_employees/e1', { email: 'ravi@x.com', managerEmpId: 'e2', managerEmail: 'other@x.com' })
    fake.docs.set('hr_employees/e2', { email: 'lead@x.com' })
    await run()
    expect(notes()).toEqual(['notifications/t1-esc-lead@x.com'])
    expect(fake.docs.get('notifications/t1-esc-lead@x.com')).toMatchObject({ kind: 'followup_escalated', toEmail: 'lead@x.com', leadId: 'L1', read: false })
    expect(fake.docs.get('lead_activities/esc-t1')).toMatchObject({ lead_id: 'L1', kind: 'system', author_email: 'system:escalation', meta: { escalation: true, taskId: 't1', to: ['lead@x.com'] } })
  })
  it('falls back to the manager email when there is no manager id', async () => {
    fake.docs.set('hr_employees/e1', { email: 'ravi@x.com', managerEmail: 'Lead@x.com' })
    await run()
    expect(notes()).toEqual(['notifications/t1-esc-lead@x.com'])
  })
  it('an owner with no employee record goes to every active manager', async () => {
    await run()
    expect(notes()).toEqual(['notifications/t1-esc-mani@x.com', 'notifications/t1-esc-mona@x.com'])
  })
  it('the admin-set fallback role is used', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { escalation: { fallbackRole: 'executive' } } })
    await run()
    expect(notes()).toEqual(['notifications/t1-esc-lead@x.com'])
  })
  it('never notifies twice: a second run and a run after the notification was read add nothing', async () => {
    await run()
    const first = notes()
    for (const path of first) fake.docs.set(path, { ...fake.docs.get(path), read: true })
    fake.docs.delete(first[0])
    vi.setSystemTime(new Date(NOW.getTime() + 15 * 60_000))
    await run()
    expect(notes()).toEqual(first.slice(1))
    expect(gates()).toEqual(['lead_activities/esc-t1'])
  })
  it('an existing gate stops it', async () => {
    fake.docs.set('lead_activities/esc-t1', { lead_id: 'L1' })
    await run()
    expect(notes()).toEqual([])
  })
  it('a notification that already exists does not stop the others', async () => {
    fake.docs.set('notifications/t1-esc-mani@x.com', { toEmail: 'mani@x.com' })
    await run()
    expect(notes()).toEqual(['notifications/t1-esc-mani@x.com', 'notifications/t1-esc-mona@x.com'])
  })
  it('ignores archived leads (true and 1) and missing leads', async () => {
    fake.docs.set('crm_leads/L1', { archived: true })
    fake.docs.set('crm_leads/L2', { archived: 1 })
    fake.docs.set('crm_tasks/t2', { status: 'Open', leadId: 'L2', execEmail: 'ravi@x.com', start: at(6) })
    fake.docs.set('crm_tasks/t3', { status: 'Open', leadId: 'gone', execEmail: 'ravi@x.com', start: at(6) })
    await run()
    expect(notes()).toEqual([])
    expect(gates()).toEqual([])
  })
  it('ignores done tasks, tasks older than 14 days and tasks under the limit', async () => {
    fake.docs.set('crm_tasks/t1', { status: 'Done', leadId: 'L1', execEmail: 'ravi@x.com', start: at(6) })
    fake.docs.set('crm_tasks/t2', { status: 'Open', leadId: 'L1', execEmail: 'ravi@x.com', start: at(14 * 24 + 1) })
    fake.docs.set('crm_tasks/t3', { status: 'Open', leadId: 'L1', execEmail: 'ravi@x.com', start: at(3.9) })
    await run()
    expect(notes()).toEqual([])
  })
  it('does nothing when escalation is off', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { escalation: { enabled: false } } })
    await run()
    expect(notes()).toEqual([])
  })
  it('a custom limit of 8h holds back a 6h-late task', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { escalation: { afterHours: 8 } } })
    await run()
    expect(notes()).toEqual([])
  })
  // Edge: the team lead was deactivated (HR exited and access Inactive); someone live must still hear about it.
  it('a deactivated team lead is skipped in favour of the fallback managers', async () => {
    fake.docs.set('hr_employees/e1', { email: 'ravi@x.com', managerEmpId: 'e2' })
    fake.docs.set('hr_employees/e2', { email: 'lead@x.com', status: 'exited' })
    const access = structuredClone(ACCESS)
    access.doc.users[3].status = 'Inactive'
    fake.docs.set('shared_documents/access', access)
    await run()
    expect(notes()).toEqual(['notifications/t1-esc-mani@x.com', 'notifications/t1-esc-mona@x.com'])
  })
})
