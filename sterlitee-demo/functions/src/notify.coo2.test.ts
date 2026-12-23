import { beforeEach, describe, expect, it, vi } from 'vitest'

// B9 edge cases: assignment notifications and task-due notifications.
const fake = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  sets: [] as string[],
  creates: [] as string[],
  tasks: [] as Array<{ id: string; data: Record<string, unknown> }>,
  whereArgs: [] as unknown[][],
  handlers: {} as Record<string, (event?: unknown) => Promise<void>>,
}))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    doc: (path: string) => ({
      get: async () => ({ data: () => fake.docs.get(path) }),
      set: async (data: Record<string, unknown>) => { fake.docs.set(path, data); fake.sets.push(path) },
      create: async (data: Record<string, unknown>) => {
        if (fake.docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
        fake.docs.set(path, data); fake.creates.push(path)
      },
    }),
    collection: () => ({ where: (...args: unknown[]) => { fake.whereArgs.push(args); return { get: async () => ({ docs: fake.tasks.map(task => ({ id: task.id, data: () => task.data })) }) } } }),
  }),
}))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (path: string, handler: (event?: unknown) => Promise<void>) => { fake.handlers[path] = handler; return handler } }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: (event?: unknown) => Promise<void>) => { fake.handlers.schedule = handler; return handler } }))

await import('./notify')
const { DUE_WINDOW_MS, planAssignment, planDueTasks, startMs } = await import('./crm/notifyLib')

const AT = new Date('2026-12-18T10:00:00.000Z')
const fireLead = (before: unknown, after: unknown, leadId = 'L1', time = AT.toISOString()) =>
  fake.handlers['crm_leads/{leadId}']({ time, params: { leadId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } } })

beforeEach(() => { fake.docs.clear(); fake.sets.length = 0; fake.creates.length = 0; fake.tasks = []; fake.whereArgs.length = 0 })

describe('planAssignment edges', () => {
  it('create with an owner notifies; create without one does not', () => {
    expect(planAssignment(null, { execEmail: 'a@x.com', name: 'Asha' }, 'L1', AT)?.data).toMatchObject({ toEmail: 'a@x.com', kind: 'lead_assigned', leadId: 'L1', title: 'New lead assigned: Asha', read: false })
    expect(planAssignment(null, { execEmail: '' }, 'L1', AT)).toBeNull()
    expect(planAssignment(null, {}, 'L1', AT)).toBeNull()
  })
  it('other field edits do not notify', () => {
    expect(planAssignment({ execEmail: 'a@x.com', status: 'New' }, { execEmail: 'a@x.com', status: 'Hot' }, 'L1', AT)).toBeNull()
  })
  it('cleared to empty or whitespace does not notify', () => {
    expect(planAssignment({ execEmail: 'a@x.com' }, { execEmail: '' }, 'L1', AT)).toBeNull()
    expect(planAssignment({ execEmail: 'a@x.com' }, { execEmail: '   ' }, 'L1', AT)).toBeNull()
  })
  it('a case-only or whitespace-only change of the same owner does not notify', () => {
    expect(planAssignment({ execEmail: 'a@x.com' }, { execEmail: ' A@X.com ' }, 'L1', AT)).toBeNull()
  })
  it('re-assign from empty to an owner notifies the owner lower-cased', () => {
    expect(planAssignment({ execEmail: '' }, { execEmail: 'B@X.com' }, 'L1', AT)?.data.toEmail).toBe('b@x.com')
  })
  it('a non-string execEmail is treated as no owner', () => {
    expect(planAssignment(null, { execEmail: 42 }, 'L1', AT)).toBeNull()
  })
  it('id is deterministic for the same event and differs per lead and per owner', () => {
    const a = planAssignment(null, { execEmail: 'a@x.com' }, 'L1', AT)!.id
    expect(planAssignment(null, { execEmail: 'a@x.com' }, 'L1', new Date(AT)).id).toBe(a)
    expect(planAssignment(null, { execEmail: 'a@x.com' }, 'L2', AT)!.id).not.toBe(a)
    expect(planAssignment(null, { execEmail: 'b@x.com' }, 'L1', AT)!.id).not.toBe(a)
  })
  it('a nameless lead gets the generic title', () => {
    expect(planAssignment(null, { execEmail: 'a@x.com', name: '  ' }, 'L1', AT)?.data.title).toBe('New lead assigned')
  })
  it('a deleted lead does not notify', () => {
    expect(planAssignment({ execEmail: 'a@x.com' }, null, 'L1', AT)).toBeNull()
  })
})

describe('notifyLeadAssigned trigger', () => {
  it('a replay of the same event overwrites the same notification (one doc)', async () => {
    await fireLead(null, { execEmail: 'a@x.com' })
    await fireLead(null, { execEmail: 'a@x.com' })
    expect(new Set(fake.sets).size).toBe(1)
    expect([...fake.docs.keys()][0]).toMatch(/^notifications\/L1-assign-a@x\.com-/)
  })
  it('an edit that does not change the owner writes nothing', async () => {
    await fireLead({ execEmail: 'a@x.com', status: 'New' }, { execEmail: 'a@x.com', status: 'Hot' })
    expect(fake.sets).toEqual([])
  })
})

describe('startMs', () => {
  it('no zone is India time; Z and offsets are honoured', () => {
    expect(startMs('2026-12-18T15:30')).toBe(Date.parse('2026-12-18T10:00:00Z'))
    expect(startMs('2026-12-18T15:30:00')).toBe(Date.parse('2026-12-18T10:00:00Z'))
    expect(startMs('2026-12-18T10:00:00Z')).toBe(Date.parse('2026-12-18T10:00:00Z'))
    expect(startMs('2026-12-18T15:30:00+05:30')).toBe(Date.parse('2026-12-18T10:00:00Z'))
    expect(startMs('2026-12-18T10:00:00.000z')).toBe(Date.parse('2026-12-18T10:00:00Z'))
  })
  it('empty, junk and non-strings are NaN', () => {
    for (const value of ['', 'soon', undefined, null, 12345]) expect(Number.isNaN(startMs(value))).toBe(true)
  })
})

describe('planDueTasks edges', () => {
  const task = (id: string, start: string, extra: Record<string, unknown> = {}) => ({ id, data: { start, status: 'Open', execEmail: 'a@x.com', title: 'Call', ...extra } })
  const now = new Date('2026-12-18T10:00:00.000Z')
  it('window is [now, now + 15 min): start == now included, start == now+15m excluded, 1 ms before now excluded', () => {
    const plan = planDueTasks([
      task('at-now', '2026-12-18T10:00:00.000Z'),
      task('almost', new Date(now.getTime() + DUE_WINDOW_MS - 1).toISOString()),
      task('edge', new Date(now.getTime() + DUE_WINDOW_MS).toISOString()),
      task('past', '2026-12-18T09:59:59.999Z'),
    ], now)
    expect(plan.map(item => item.id)).toEqual(['at-now-due', 'almost-due'])
  })
  it('a zone-less start is read as IST (15:35 IST = 10:05Z is due; 10:05 local-as-UTC would not be)', () => {
    expect(planDueTasks([task('t', '2026-12-18T15:35')], now).map(item => item.id)).toEqual(['t-due'])
    expect(planDueTasks([task('u', '2026-12-18T10:05')], now)).toEqual([])
  })
  it('done/cancelled tasks, unowned tasks and unparseable starts are skipped', () => {
    expect(planDueTasks([
      task('done', '2026-12-18T10:05:00Z', { status: 'Done' }),
      task('nobody', '2026-12-18T10:05:00Z', { execEmail: '' }),
      task('bad', 'tomorrow'),
    ], now)).toEqual([])
  })
  it('id is per task, so a second run in the same window plans the same id', () => {
    const list = [task('t1', '2026-12-18T10:10:00Z')]
    expect(planDueTasks(list, now)[0].id).toBe(planDueTasks(list, new Date(now.getTime() + 5 * 60_000))[0].id)
  })
  it('empty title falls back; owner lower-cased', () => {
    expect(planDueTasks([task('t', '2026-12-18T10:05:00Z', { title: '', execEmail: 'A@X.COM' })], now)[0].data).toMatchObject({ title: 'Task due soon', toEmail: 'a@x.com', kind: 'task_due' })
  })
})

describe('notifyTasksDue schedule', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-18T10:00:00.000Z')) })
  it('queries open tasks and notifies each due task only once across runs', async () => {
    fake.tasks = [{ id: 't1', data: { start: '2026-12-18T15:35', status: 'Open', execEmail: 'a@x.com', title: 'Call' } }]
    await fake.handlers.schedule()
    vi.setSystemTime(new Date('2026-12-18T10:04:00.000Z'))
    await fake.handlers.schedule()
    expect(fake.whereArgs[0]).toEqual(['status', 'not-in', ['Done', 'Cancelled']])
    expect(fake.creates).toEqual(['notifications/t1-due'])
  })
  it('a zone-less IST start that is due is not dropped by the day-wide prefilter', async () => {
    fake.tasks = [{ id: 't2', data: { start: '2026-12-18T15:40', status: 'Open', execEmail: 'a@x.com' } }]
    await fake.handlers.schedule()
    expect(fake.creates).toEqual(['notifications/t2-due'])
  })
})
