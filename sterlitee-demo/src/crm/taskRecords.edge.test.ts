import { beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = { target: any; next: (snapshot: any) => void; fail: (error: unknown) => void; stopped: boolean }
const remote = vi.hoisted(() => ({ listeners: [] as any[], added: [] as any[], uploads: [] as any[], call: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
vi.mock('firebase/storage', () => ({ ref: (_storage: unknown, path: string) => path, uploadBytes: async (path: string, file: File) => { remote.uploads.push({ path, file }) }, listAll: async () => ({ items: [] }), getDownloadURL: async () => '' }))
vi.mock('firebase/firestore', async original => ({
  ...(await original<object>()),
  collection: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  query: (source: any, ...conditions: any[]) => ({ ...source, conditions }),
  where: (...condition: unknown[]) => condition,
  addDoc: async (source: any, data: any) => { remote.added.push({ path: source.path, data }) },
  onSnapshot: (target: any, _options: unknown, next: any, fail: any) => {
    const entry: Listener = { target, next, fail, stopped: false }
    remote.listeners.push(entry)
    return () => { entry.stopped = true }
  },
}))

const { planChanges, subscribeRecords } = await import('../data/crmCollections')
const { RECORD_STORES } = await import('../data/records')
const { buildScheduledRow, kindMinutes, taskChanges, taskKindLabel } = await import('./schedule')
const { DEFAULT_SCHEDULING } = await import('../../functions/src/crm/schedulingLib')
const { addTaskComment, closeTask, uploadTaskFile } = await import('./taskClient')
const { MAX_FILE_BYTES } = await import('./customFieldInputs')
const { myDayItems } = await import('../pages/myDay')
const { DEFAULT_STATUSES } = await import('./leadStatuses')
const { CRM_SETTINGS_SPEC, DEFAULT_CRM_SETTINGS } = await import('./crmSettings')
const { occurrences } = await import('../../functions/src/tasks/recurrenceLib')

type Row = Record<string, any>
const store = RECORD_STORES.tasks
const base = { id: 'T1', title: 'Call', kind: 'call', exec: 'Asha', execEmail: 'asha@example.com', start: '2026-12-22T05:00:00.000Z', status: 'Open' }
const read = (extra: Row = {}) => store.merge(store.fromRemote({ added: [{ ...base, ...extra }] }))[0] as unknown as Row
const updates = (stored: Row, changes: Row) => {
  const before = store.fromRemote({ added: [{ ...base, ...stored }] })
  return planChanges('tasks', before, store.patch(before, 'T1', changes), null).updates
}

beforeEach(() => { remote.listeners.length = 0; remote.added.length = 0; remote.uploads.length = 0; remote.call.mockReset() })

describe('R5.2 task records', () => {
  it('an old task without the new fields loads and gains none of them', () => {
    const row = read()
    for (const key of ['priority', 'departmentId', 'projectId', 'teamEmails', 'dependsOn', 'approvalRequired', 'archived', 'closePending']) expect(row).not.toHaveProperty(key)
    expect(updates({}, { title: 'Call again' })[0].fields).toEqual({ title: 'Call again' })
  })
  it('restoring writes archived false, and clearing the priority removes only that field', () => {
    expect(updates({ archived: true }, { archived: 0 })[0].fields).toEqual({ archived: false })
    expect(Object.keys(updates({ priority: 'high', departmentId: 'Sales' }, { priority: null })[0].fields)).toEqual(['priority'])
  })
  it('reads all 20 tasks a task may wait for', () => {
    const dependsOn = Array.from({ length: 20 }, (_, index) => `T-${index}`)
    expect(read({ dependsOn }).dependsOn).toEqual(dependsOn)
  })
  it('a task keeps the full notes a recurring task gave it', () => {
    const notes = 'n'.repeat(500)
    expect(read({ notes }).notes).toBe(notes)
  })
  it('an unknown status is never read as Done', () => expect(read({ status: 'gone' }).status).toBe('Open'))
})

describe('own and team task listeners', () => {
  const snapshot = (...rows: Row[]) => ({ docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) })
  const open = () => {
    const seen: Row[][] = []
    const errors: unknown[] = []
    const stop = subscribeRecords({ id: 'tasks', ownEmail: 'asha@example.com' }, doc => seen.push(doc.added), error => errors.push(error))
    const [own, team] = remote.listeners as Listener[]
    return { seen, errors, stop, own, team, last: () => seen[seen.length - 1].map(row => row.id).sort() }
  }
  it('shows a task that arrives through both only once', () => {
    const { own, team, last } = open()
    team.next(snapshot(base))
    own.next(snapshot(base, { ...base, id: 'T2' }))
    expect(last()).toEqual(['T1', 'T2'])
  })
  it('keeps a task that leaves one listener, and drops it when it leaves both', () => {
    const { own, team, last } = open()
    own.next(snapshot(base))
    team.next(snapshot(base))
    own.next(snapshot())
    expect(last()).toEqual(['T1'])
    team.next(snapshot())
    expect(last()).toEqual([])
  })
  it('a refused team listener leaves my own tasks and reports no error', () => {
    const { own, team, last, errors } = open()
    team.fail(new Error('denied'))
    own.next(snapshot(base))
    expect(last()).toEqual(['T1'])
    expect(errors).toEqual([])
  })
  it('stops both listeners', () => {
    const { own, team, stop } = open()
    stop()
    expect([own.stopped, team.stopped]).toEqual([true, true])
  })
  it('a role that sees everything opens one unfiltered listener', () => {
    subscribeRecords({ id: 'tasks', ownEmail: null }, () => {}, () => {})
    expect(remote.listeners).toHaveLength(1)
    expect(remote.listeners[0].target.conditions).toEqual([])
  })
})

describe('schedule', () => {
  const input = { kind: 'task' as const, leadId: '', leadName: '', project: '', start: '2026-12-31T18:45:00.000Z', minutes: 30, exec: 'Asha', notes: '', title: 'Close books' }
  it('checks both sides of each duration limit', () => {
    const { minMinutes, maxMinutes } = DEFAULT_SCHEDULING
    for (const minutes of [minMinutes, maxMinutes]) expect(buildScheduledRow({ ...input, minutes })).not.toHaveProperty('error')
    for (const minutes of [minMinutes - 1, maxMinutes + 1, Number.NaN]) expect(buildScheduledRow({ ...input, minutes })).toHaveProperty('error')
  })
  it('00:15 on 1 January in India stays that instant, also when edited', () => {
    expect(buildScheduledRow(input)).toMatchObject({ row: { start: '2026-12-31T18:45:00.000Z', end: '2026-12-31T19:15:00.000Z' } })
    expect(taskChanges(input)).toMatchObject({ changes: { start: '2026-12-31T18:45:00.000Z' } })
  })
  it('an edit never writes the assignee, the lead or the calendar state', () => {
    const result = taskChanges({ ...input, leadId: 'L1', leadName: 'Test Lead' }) as { changes: Row }
    for (const key of ['exec', 'execEmail', 'lead', 'leadId', 'calSync', 'id']) expect(result.changes).not.toHaveProperty(key)
  })
  it('a hidden or removed type keeps a readable name and a duration', () => {
    expect(taskKindLabel('call', DEFAULT_SCHEDULING, [{ id: 'call', label: 'Ring', active: false }])).toBe('Ring')
    expect(taskKindLabel('c-gone1', DEFAULT_SCHEDULING, [])).toBe('c-gone1')
    expect(kindMinutes('c-gone1' as never)).toBeGreaterThan(0)
  })
})

describe('My Day', () => {
  const day = (tasks: Row[]) => myDayItems({ leads: [], visits: [], tasks }, 'Asha', DEFAULT_STATUSES, '2026-12-22')
  it('an admin status is still to do; Done and Cancelled are not', () => {
    const items = day([{ ...base, id: 'A', status: 'c-parked' }, { ...base, id: 'B', status: 'Done' }, { ...base, id: 'C', status: 'Cancelled' }])
    expect(items.tasks.map(task => task.id)).toEqual(['A'])
  })
  it('a task at 00:30 in India belongs to that Indian day', () => {
    const items = day([{ ...base, start: '2026-12-21T19:00:00.000Z' }])
    expect({ today: items.tasks.length, late: items.overdueTasks.length }).toEqual({ today: 1, late: 0 })
  })
})

describe('recurrence dates', () => {
  const rule = { frequency: 'monthly' as const, interval: 1, startDate: '2027-01-31', endDate: '', time: '10:00' }
  it('month ends and 29 February do not drift', () => {
    expect(occurrences(rule, '2027-01-30', '2027-04-30')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'])
    expect(occurrences({ ...rule, frequency: 'yearly', startDate: '2028-02-29' }, '2028-02-28', '2032-02-29')).toEqual(['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'])
  })
})

describe('task client', () => {
  it.each([[1000, 1000], [1001, 1000]])('a comment of %i characters is sent as %i', async (typed, sent) => {
    await addTaskComment('T1', 'x'.repeat(typed), 'Asha@Example.com', 'Asha')
    expect(remote.added[0].path).toBe('crm_tasks/T1/comments')
    expect(remote.added[0].data.text).toHaveLength(sent)
    expect(remote.added[0].data.by).toBe('asha@example.com')
  })
  it('a file of exactly 10 MB is sent and one byte more is refused', async () => {
    const file = (size: number) => new File([new Uint8Array(size)], 'plan one.pdf', { type: 'application/pdf' })
    await uploadTaskFile('T1', file(MAX_FILE_BYTES))
    expect(remote.uploads[0].path).toMatch(/^custom\/tasks\/T1\/files\/\d+-plan_one\.pdf$/)
    await expect(uploadTaskFile('T1', file(MAX_FILE_BYTES + 1))).rejects.toThrow('10 MB')
    expect(remote.uploads).toHaveLength(1)
  })
  it('passes on the words of the server, and hides internal errors', async () => {
    remote.call.mockRejectedValueOnce({ code: 'functions/failed-precondition', message: 'Finish these first: Survey' })
    await expect(closeTask('T1')).rejects.toThrow('Finish these first: Survey')
    remote.call.mockRejectedValueOnce({ code: 'functions/internal', message: 'internal' })
    await expect(closeTask('T1')).rejects.toThrow('Request failed. Try again.')
  })
})

describe('task settings through the settings document', () => {
  it('old settings without tasks get the defaults', () => {
    const { tasks: _tasks, ...stored } = structuredClone(DEFAULT_CRM_SETTINGS) as Row
    expect((CRM_SETTINGS_SPEC.fromRemote(stored) as Row).tasks).toEqual(DEFAULT_CRM_SETTINGS.tasks)
  })
  it('an empty list of managing roles stays empty', () => {
    const stored = { ...structuredClone(DEFAULT_CRM_SETTINGS), tasks: { ...DEFAULT_CRM_SETTINGS.tasks, manageRoles: [] } }
    expect((CRM_SETTINGS_SPEC.toRemote(CRM_SETTINGS_SPEC.fromRemote(stored) as never) as Row).tasks.manageRoles).toEqual([])
  })
})
