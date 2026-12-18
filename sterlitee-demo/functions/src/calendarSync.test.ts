import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type Ref = { path: string }

// In-memory Firestore: transactions buffer writes and commit them only when the callback resolves.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const writes: Array<{ op: 'set' | 'create' | 'update'; path: string; data: Data }> = []
  const reads: string[] = []
  let autoId = 0
  const snapshot = (path: string) => ({ exists: docs.has(path), ref: { path }, data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const db = {
    doc: (path: string) => ({ path, get: async () => { reads.push(path); return snapshot(path) } }),
    collection: (name: string) => ({
      doc: (id?: string) => ({ path: `${name}/${id ?? `auto-${++autoId}`}` }),
      get: async () => { reads.push(name); return { docs: [...docs.entries()].filter(([path]) => path.startsWith(`${name}/`)).map(([path, data]) => ({ id: path.slice(name.length + 1), data: () => structuredClone(data) })) } },
    }),
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const pending: Array<() => void> = []
      const tx = {
        get: async (ref: Ref) => snapshot(ref.path),
        set: (ref: Ref, data: Data) => pending.push(() => { docs.set(ref.path, structuredClone(data)); writes.push({ op: 'set', path: ref.path, data }) }),
        update: (ref: Ref, data: Data) => pending.push(() => { docs.set(ref.path, { ...docs.get(ref.path), ...structuredClone(data) }); writes.push({ op: 'update', path: ref.path, data }) }),
        create: (ref: Ref, data: Data) => pending.push(() => {
          if (docs.has(ref.path)) throw new Error('ALREADY_EXISTS')
          docs.set(ref.path, data)
          writes.push({ op: 'create', path: ref.path, data })
        }),
      }
      const result = await work(tx)
      pending.forEach(apply => apply())
      return result
    },
  }
  const api = { listChanged: vi.fn(), upsertEvent: vi.fn(), deleteEvent: vi.fn() }
  return { docs, writes, reads, db, api, reset: () => { docs.clear(); writes.length = 0; reads.length = 0; autoId = 0 } }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('./calendarApi', async importOriginal => ({
  ...(await importOriginal<typeof import('./calendarApi')>()),
  listChanged: fake.api.listChanged,
  upsertEvent: fake.api.upsertEvent,
  deleteEvent: fake.api.deleteEvent,
}))

import { CalendarError } from './calendarApi'
import { eventIdFor, syncHash, normaliseItems } from './calendarLib'
import { calendarSync } from './calendarSync'

const run = () => (calendarSync as unknown as () => Promise<void>)()

const NOW = Date.parse('2026-12-17T06:30:00.000Z')
const EARLIER = NOW - 60_000
const RAVI = 'ravi@example.com'
const PRIYA = 'priya@example.com'
const STATE = 'calendar_sync/state'
const TASKS = 'crm_tasks'
const VISITS = 'crm_visits'
const LEADS = 'crm_leads/L-1'

type Row = Data & { id: string }
const task = (id: string, extra: Data = {}): Row => ({ id, kind: 'call', title: 'Call: Test Lead', lead: 'Test Lead', leadId: 'L-1', exec: 'Ravi', start: '2026-12-17T15:00', end: '2026-12-17T15:30', status: 'Open', ...extra })
const setRows = (collection: string, rows: Row[]) => {
  for (const path of [...fake.docs.keys()]) if (path.startsWith(`${collection}/`)) fake.docs.delete(path)
  for (const { id, ...rest } of rows) fake.docs.set(`${collection}/${id}`, rest)
}
const setTasks = (rows: Row[]) => setRows(TASKS, rows)
const tasksRows = (): Row[] => [...fake.docs.entries()].filter(([path]) => path.startsWith(`${TASKS}/`)).map(([path, data]) => ({ ...data, id: path.slice(TASKS.length + 1) }))
const rowOf = (id: string) => tasksRows().find(row => row.id === id)!
const state = () => fake.docs.get(STATE) as { lastPulledAt: number; links: Record<string, Data> }
const itemOf = (row: Row) => normaliseItems({ tasks: { doc: { added: [row] } } })[0]
const linkOf = (row: Row, extra: Data = {}) => ({ calendarId: RAVI, eventId: eventIdFor(`tasks:${row.id}`), hash: syncHash(itemOf(row)), etag: '"e1"', ...extra })
const writesTo = (collection: string) => fake.writes.filter(write => write.path.startsWith(`${collection}/`))
const notes = () => fake.writes.filter(write => write.path.startsWith('lead_activities/')).map(write => write.data)
const transient = () => new CalendarError('Creating the event: backend error', false, 503)
const permanent = () => new CalendarError('Calendar access denied for x: not delegated', true, 401)

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.api.listChanged.mockReset().mockResolvedValue([])
  fake.api.upsertEvent.mockReset().mockImplementation(async () => ({ etag: '"new"' }))
  fake.api.deleteEvent.mockReset().mockResolvedValue(undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fake.docs.set('shared_documents/access', { doc: { users: [{ name: 'Ravi', email: RAVI, status: 'Active' }, { name: 'Priya', email: PRIYA, status: 'Active' }] } })
  fake.docs.set(LEADS, { phone: '9876500001' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('calendarSync push', () => {
  it('inserts a new task, records link + calSync synced, writes only that row, reads that lead for the phone', async () => {
    const row = task('T-1')
    setTasks([row])
    await run()
    expect(fake.api.upsertEvent).toHaveBeenCalledTimes(1)
    const [calendarId, eventId, event] = fake.api.upsertEvent.mock.calls[0]
    expect([calendarId, eventId]).toEqual([RAVI, eventIdFor('tasks:T-1')])
    expect(event.description).toContain('Phone: 9876500001')
    expect(state().links['tasks:T-1']).toEqual({ calendarId: RAVI, eventId: eventIdFor('tasks:T-1'), hash: syncHash(itemOf(row)), etag: '"new"' })
    expect(rowOf('T-1').calSync).toBe('synced')
    expect(writesTo(TASKS).map(write => write.path)).toEqual(['crm_tasks/T-1'])
    expect(fake.reads).toContain(LEADS)
  })

  it('nothing changed → no API writes, leads not read, tasks doc not rewritten, state still saved with new lastPulledAt', async () => {
    const row = task('T-1', { calSync: 'synced' })
    setTasks([row])
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'tasks:T-1': linkOf(row) } })
    await run()
    expect(fake.api.upsertEvent).not.toHaveBeenCalled()
    expect(fake.api.deleteEvent).not.toHaveBeenCalled()
    expect(fake.reads).not.toContain(LEADS)
    expect(writesTo(TASKS)).toEqual([])
    expect(state().lastPulledAt).toBe(NOW)
    expect(notes()).toEqual([])
  })

  it('unknown assignee → calSync error, no API calls, leads not read', async () => {
    setTasks([task('T-1', { exec: 'Nobody' })])
    await run()
    expect(fake.api.upsertEvent).not.toHaveBeenCalled()
    expect(fake.reads).not.toContain(LEADS)
    expect(rowOf('T-1').calSync).toBe('error')
  })

  it('transient push failure → no link, row untouched, retried next run', async () => {
    setTasks([task('T-1')])
    fake.api.upsertEvent.mockRejectedValueOnce(transient())
    await run()
    expect(state().links).toEqual({})
    expect(rowOf('T-1').calSync).toBeUndefined()
    expect(writesTo(TASKS)).toEqual([])
    await run()
    expect(fake.api.upsertEvent).toHaveBeenCalledTimes(2)
    expect(rowOf('T-1').calSync).toBe('synced')
  })

  it('non-CalendarError push failure is treated as transient', async () => {
    setTasks([task('T-1')])
    fake.api.upsertEvent.mockRejectedValueOnce(new Error('boom'))
    await run()
    expect(state().links).toEqual({})
  })

  it('permanent push failure → link stored with hash + error, calSync error, not retried until the row is edited', async () => {
    const row = task('T-1')
    setTasks([row])
    fake.api.upsertEvent.mockRejectedValueOnce(permanent())
    await run()
    expect(state().links['tasks:T-1']).toEqual({ calendarId: RAVI, eventId: eventIdFor('tasks:T-1'), hash: syncHash(itemOf(row)), etag: '', error: permanent().message })
    expect(rowOf('T-1').calSync).toBe('error')

    await run()
    expect(fake.api.upsertEvent).toHaveBeenCalledTimes(1)

    setTasks([{ ...rowOf('T-1'), notes: 'edited' }])
    await run()
    expect(fake.api.upsertEvent).toHaveBeenCalledTimes(2)
    expect(rowOf('T-1').calSync).toBe('synced')
    expect(state().links['tasks:T-1']).not.toHaveProperty('error')
  })

  it('caps work at 100 actions per run; the rest follow next run', async () => {
    setTasks(Array.from({ length: 150 }, (_, index) => task(`T-${index}`)))
    await run()
    expect(fake.api.upsertEvent).toHaveBeenCalledTimes(100)
    await run()
    expect(fake.api.upsertEvent).toHaveBeenCalledTimes(150)
    expect(Object.keys(state().links)).toHaveLength(150)
  })

  it('cancelled row with link → event deleted, link dropped, calSync synced', async () => {
    const row = task('T-1')
    setTasks([{ ...row, status: 'Cancelled' }])
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'tasks:T-1': linkOf(row) } })
    await run()
    expect(fake.api.deleteEvent).toHaveBeenCalledWith(RAVI, eventIdFor('tasks:T-1'))
    expect(state().links).toEqual({})
    expect(rowOf('T-1').calSync).toBe('synced')
  })

  it('removed row with link → event deleted; transient delete failure keeps the link, permanent drops it', async () => {
    const row = task('T-1')
    setTasks([])
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'tasks:T-1': linkOf(row) } })
    fake.api.deleteEvent.mockRejectedValueOnce(transient())
    await run()
    expect(state().links['tasks:T-1']).toBeDefined()
    fake.api.deleteEvent.mockRejectedValueOnce(permanent())
    await run()
    expect(state().links).toEqual({})
  })

  it('assignee change → upsert in the new calendar, old event deleted', async () => {
    const row = task('T-1')
    setTasks([{ ...row, exec: 'Priya' }])
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'tasks:T-1': linkOf(row) } })
    await run()
    expect(fake.api.upsertEvent.mock.calls[0][0]).toBe(PRIYA)
    expect(fake.api.deleteEvent).toHaveBeenCalledWith(RAVI, eventIdFor('tasks:T-1'))
    expect(state().links['tasks:T-1']).toMatchObject({ calendarId: PRIYA })
  })

  it('missing tasks/visits docs → nothing written for them', async () => {
    await run()
    expect(writesTo(TASKS)).toEqual([])
    expect(writesTo(VISITS)).toEqual([])
    expect(state()).toEqual({ lastPulledAt: NOW, links: {} })
  })
})

describe('calendarSync pull', () => {
  const linked = () => {
    const row = task('T-1')
    setTasks([row])
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'tasks:T-1': linkOf(row) } })
    return row
  }
  const pulled = (extra: Data = {}) => ({ id: eventIdFor('tasks:T-1'), etag: '"e2"', status: 'confirmed', extendedProperties: { private: { crmApp: 'sterlitee', crmRef: 'tasks:T-1' } }, start: { dateTime: '2026-12-18T04:30:00Z' }, end: { dateTime: '2026-12-18T05:00:00Z' }, ...extra })

  it('asks each linked calendar for changes since lastPulledAt - 2 min', async () => {
    linked()
    await run()
    expect(fake.api.listChanged).toHaveBeenCalledWith(RAVI, new Date(EARLIER - 120_000).toISOString())
  })

  it('no links → no calendar is listed', async () => {
    setTasks([])
    await run()
    expect(fake.api.listChanged).not.toHaveBeenCalled()
  })

  it('applies an etag-changed event matched by crmRef: row moved, note written, etag stored', async () => {
    linked()
    fake.api.listChanged.mockResolvedValue([pulled()])
    await run()
    expect(rowOf('T-1')).toMatchObject({ start: '2026-12-18T04:30:00.000Z', end: '2026-12-18T05:00:00.000Z' })
    expect(notes()).toEqual([expect.objectContaining({ lead_id: 'L-1', body: 'Rescheduled in Google Calendar', author_email: 'calendar@sterlitee.com', kind: 'system' })])
    expect(writesTo(TASKS).map(write => write.path)).toEqual(['crm_tasks/T-1'])
  })

  it('cancelled in Google → row Cancelled, note, then the link is cleaned up', async () => {
    linked()
    fake.api.listChanged.mockResolvedValue([pulled({ status: 'cancelled' })])
    await run()
    expect(rowOf('T-1').status).toBe('Cancelled')
    expect(notes().map(note => note.body)).toEqual(['Cancelled in Google Calendar'])
    expect(state().links).toEqual({})
  })

  it.each([
    ['same etag', { etag: '"e1"' }],
    ['unknown crmRef', { extendedProperties: { private: { crmApp: 'sterlitee', crmRef: 'tasks:T-404' } } }],
    ['no crmRef', { extendedProperties: {} }],
    ['different event id', { id: 'crmother' }],
    ['malformed crmRef', { extendedProperties: { private: { crmRef: 'leads' } } }],
  ])('ignores events with %s', async (_label, extra) => {
    const row = linked()
    fake.api.listChanged.mockResolvedValue([pulled(extra)])
    await run()
    expect(rowOf('T-1').start).toBe(row.start)
    expect(notes()).toEqual([])
    expect(writesTo(TASKS)).toEqual([])
  })

  it('an event that matches the row but changes nothing only stores the new etag', async () => {
    linked()
    fake.api.listChanged.mockResolvedValue([pulled({ start: { dateTime: '2026-12-17T09:30:00Z' }, end: { dateTime: '2026-12-17T10:00:00Z' } })])
    await run()
    expect(notes()).toEqual([])
    expect(writesTo(TASKS)).toEqual([])
    expect(state().links['tasks:T-1'].etag).toBe('"e2"')
  })

  it('row without an end: a Google-side edit that does not move the event writes no note and no end', async () => {
    const row = task('T-1', { end: '' })
    setTasks([row])
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'tasks:T-1': linkOf(row) } })
    // Same times the push created (default 30 min end); only the etag moved, e.g. a description edit.
    fake.api.listChanged.mockResolvedValue([pulled({ start: { dateTime: '2026-12-17T09:30:00Z' }, end: { dateTime: '2026-12-17T10:00:00Z' } })])
    await run()
    expect(notes()).toEqual([])
    expect(rowOf('T-1').end).toBe('')
  })

  it('permanent error on one calendar is skipped; others still apply; window advances', async () => {
    const ravi = task('T-1')
    const priya = task('T-2', { exec: 'Priya' })
    setTasks([ravi, priya])
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'tasks:T-1': linkOf(ravi), 'tasks:T-2': linkOf(priya, { calendarId: PRIYA }) } })
    fake.api.listChanged.mockImplementation(async (calendarId: string) => {
      if (calendarId === RAVI) throw permanent()
      return [pulled({ id: eventIdFor('tasks:T-2'), extendedProperties: { private: { crmRef: 'tasks:T-2' } } })]
    })
    await run()
    expect(rowOf('T-2').start).toBe('2026-12-18T04:30:00.000Z')
    expect(state().lastPulledAt).toBe(NOW)
  })

  it('transient pull error keeps lastPulledAt so the window is re-read next run', async () => {
    linked()
    fake.api.listChanged.mockRejectedValue(new CalendarError('Listing changed events: backend error', false, 500))
    await run()
    expect(state().lastPulledAt).toBe(EARLIER)
  })

  it('truncated listing: events are applied but lastPulledAt does not advance', async () => {
    linked()
    fake.api.listChanged.mockResolvedValue(Object.assign([pulled()], { truncated: true }))
    await run()
    expect(rowOf('T-1').start).toBe('2026-12-18T04:30:00.000Z')
    expect(notes().map(note => note.body)).toEqual(['Rescheduled in Google Calendar'])
    expect(state().lastPulledAt).toBe(EARLIER)
  })

  it('one truncated calendar holds the cursor even when another completes', async () => {
    const ravi = task('T-1')
    const priya = task('T-2', { exec: 'Priya' })
    setTasks([ravi, priya])
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'tasks:T-1': linkOf(ravi), 'tasks:T-2': linkOf(priya, { calendarId: PRIYA }) } })
    fake.api.listChanged.mockImplementation(async (calendarId: string) => (calendarId === RAVI ? Object.assign([], { truncated: true }) : []))
    await run()
    expect(state().lastPulledAt).toBe(EARLIER)
  })

  it('plain (non-truncated) array advances lastPulledAt', async () => {
    linked()
    fake.api.listChanged.mockResolvedValue([pulled()])
    await run()
    expect(state().lastPulledAt).toBe(NOW)
  })

  it('first run without state uses now as lastPulledAt', async () => {
    setTasks([])
    await run()
    expect(state().lastPulledAt).toBe(NOW)
  })
})

describe('calendarSync uses CRM settings', () => {
  const SETTINGS = 'shared_documents/crm_settings'

  it('reads crm_settings every run', async () => {
    setTasks([])
    await run()
    expect(fake.reads).toContain(SETTINGS)
  })

  it('missing settings → built-in reminders, length and link', async () => {
    setTasks([task('T-1', { end: '' })])
    await run()
    const event = fake.api.upsertEvent.mock.calls[0][2]
    expect(event.reminders.overrides).toEqual([{ method: 'popup', minutes: 10 }])
    expect(event.end.dateTime).toBe('2026-12-17T10:00:00.000Z')
    expect(event.description).toContain('https://regal-park-crm.web.app/#/leads/L-1')
  })

  it('malformed settings fall back to defaults', async () => {
    fake.docs.set(SETTINGS, { doc: { scheduling: 'nope', lists: 42 } })
    setTasks([task('T-1')])
    await run()
    expect(fake.api.upsertEvent.mock.calls[0][2].reminders.overrides).toEqual([{ method: 'popup', minutes: 10 }])
  })

  it('custom scheduling is pushed: reminders, fallback length, link base and label', async () => {
    fake.docs.set(SETTINGS, { doc: { scheduling: { crmBaseUrl: 'https://crm.example.com', kinds: { call: { label: 'Phone', reminders: [20], fallbackMinutes: 50 } } } } })
    setTasks([task('T-1', { end: '' })])
    await run()
    const event = fake.api.upsertEvent.mock.calls[0][2]
    expect(event.summary).toBe('Phone: Test Lead')
    expect(event.reminders.overrides).toEqual([{ method: 'popup', minutes: 20 }])
    expect(event.end.dateTime).toBe('2026-12-17T10:20:00.000Z')
    expect(event.description).toContain('https://crm.example.com/#/leads/L-1')
  })

  it('changing reminders re-pushes an already linked, unchanged row once', async () => {
    const row = task('T-1', { calSync: 'synced' })
    setTasks([row])
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'tasks:T-1': linkOf(row) } })
    fake.docs.set(SETTINGS, { doc: { scheduling: { kinds: { call: { reminders: [25] } } } } })
    await run()
    expect(fake.api.upsertEvent).toHaveBeenCalledTimes(1)
    await run()
    expect(fake.api.upsertEvent).toHaveBeenCalledTimes(1)
  })

  it('a custom visit status marked cancelled + removeEvent deletes the linked event', async () => {
    fake.docs.set(SETTINGS, { doc: { lists: { visitStatuses: [{ id: 'c-dropped1', label: 'Dropped', active: true, state: 'cancelled', removeEvent: true }] } } })
    setRows(VISITS, [{ id: 'V-1', when: '2026-12-17T15:00', status: 'c-dropped1', exec: 'Ravi', lead: 'Test Lead', leadId: 'L-1', project: 'P' }])
    setTasks([])
    const link = { calendarId: RAVI, eventId: eventIdFor('visits:V-1'), hash: 'old', etag: '"e1"' }
    fake.docs.set(STATE, { lastPulledAt: EARLIER, links: { 'visits:V-1': link } })
    await run()
    expect(fake.api.deleteEvent).toHaveBeenCalledWith(RAVI, eventIdFor('visits:V-1'))
    expect(state().links).toEqual({})
  })
})
