import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULING, sanitizeScheduling } from './crm/schedulingLib'
import { sanitizeLists } from './crm/listsLib'
import { applyPulled, CRM_APP, CRM_BASE_URL, eventIdFor, normaliseItems, patchRows, planSync, staffEmails, syncHash, TIME_ZONE, toEvent, type CalItem, type CalLink } from './calendarLib'

const OWNER = 'info@sterlitee.com'
const RAVI = 'ravi@example.com'
const PRIYA = 'priya@example.com'
const NOW = Date.parse('2026-12-17T06:30:00.000Z') // 12:00 IST

const item = (overrides: Partial<CalItem> = {}): CalItem => ({
  ref: 'tasks:T-1', doc: 'tasks', rowId: 'T-1', kind: 'call', title: 'Call: Test Lead', leadId: 'L-1', leadName: 'Test Lead', project: 'Test Project',
  exec: 'Ravi', start: '2026-12-17T15:00', end: '', notes: '', status: 'open', calSync: '', ...overrides,
})
const staff = { ravi: RAVI, priya: PRIYA, twin: null } as Record<string, string | null>
const linkFor = (target: CalItem, overrides: Partial<CalLink> = {}): CalLink => ({ calendarId: RAVI, eventId: eventIdFor(target.ref), hash: syncHash(target), etag: '"e1"', ...overrides })

describe('normaliseItems', () => {
  const stored = {
    tasks: { doc: { added: [
      { id: 'T-1', kind: 'call', title: 'Call: A', start: '2026-12-17T15:00', exec: 'Ravi', status: 'Open', lead: 'A', leadId: 'L-1' },
      { id: 'T-2', kind: 'meeting', start: '2026-12-18', status: 'Done' },
      { id: 'T-3', kind: 'task', start: 'not a date', status: 'Open' },
      { id: 'T-4', kind: 'task', start: '', status: 'Open' },
      { id: 'T-5', kind: 'call', start: '2026-12-17T15:00', status: 'Cancelled' },
      { id: 'T-6', kind: 'site_visit', start: '2026-12-17T15:00' },
      { id: 'T-7', kind: 'call', start: '2026-12-17T15:00' },
      { kind: 'call', start: '2026-12-17T15:00' },
    ], removed: ['T-7'] } },
    visits: { doc: { added: [
      { id: 'V-1', when: '2026-12-17T11:00', status: 'Scheduled', feedback: 'bring brochure', project: 'P' },
      { id: 'V-2', when: '2026-12-17T11:00', status: 'Rescheduled' },
      { id: 'V-3', when: '2026-12-17T11:00', status: 'Completed' },
      { id: 'V-4', when: '2026-12-17T11:00', status: 'No-show' },
      { id: 'V-5', when: '2026-12-17T11:00', status: 'Cancelled' },
      { id: 'V-6', when: '13/12/2026 ??', status: 'Scheduled' },
      { id: 'V-7', when: '2026-12-17T11:00', status: 'Scheduled' },
    ], removed: ['V-7'] } },
  }
  const items = normaliseItems(stored)
  const byRef = Object.fromEntries(items.map(entry => [entry.ref, entry]))

  it('drops removed rows, rows without id, unparseable or empty starts and unknown task kinds', () => {
    expect(items.map(entry => entry.ref)).toEqual(['tasks:T-1', 'tasks:T-2', 'tasks:T-5', 'visits:V-1', 'visits:V-2', 'visits:V-3', 'visits:V-4', 'visits:V-5'])
  })

  it('task status: Open → open, Done → done, Cancelled → cancelled', () => {
    expect([byRef['tasks:T-1'].status, byRef['tasks:T-2'].status, byRef['tasks:T-5'].status]).toEqual(['open', 'done', 'cancelled'])
  })

  it('visit status: Scheduled/Rescheduled open, Completed/No-show done, Cancelled cancelled', () => {
    expect(['V-1', 'V-2', 'V-3', 'V-4', 'V-5'].map(id => byRef[`visits:${id}`].status)).toEqual(['open', 'open', 'done', 'done', 'cancelled'])
  })

  it('visits map when → start, feedback → notes, kind site_visit', () => {
    expect(byRef['visits:V-1']).toMatchObject({ doc: 'visits', rowId: 'V-1', kind: 'site_visit', start: '2026-12-17T11:00', notes: 'bring brochure', project: 'P', title: '' })
  })

  it('tasks carry lead name, lead id and exec', () => {
    expect(byRef['tasks:T-1']).toMatchObject({ leadName: 'A', leadId: 'L-1', exec: 'Ravi', kind: 'call' })
  })

  it.each([{}, { tasks: null, visits: undefined }, { tasks: { doc: {} } }, { tasks: { doc: { added: 'x' } } }])('malformed stored docs %j → []', stored => {
    expect(normaliseItems(stored)).toEqual([])
  })
})

describe('staffEmails', () => {
  const access = (users: unknown[], extra: Record<string, unknown> = {}) => ({ doc: { users, ...extra } })

  it('includes the built-in Admin and active users only, keyed by lower-cased name', () => {
    const result = staffEmails(access([
      { name: 'Ravi', email: 'Ravi@Example.com', status: 'Active' },
      { name: 'Priya', email: PRIYA, status: 'Inactive' },
    ]))
    expect(result).toEqual({ admin: OWNER, ravi: RAVI })
  })

  it('overrides change status by email; removals drop the user', () => {
    const result = staffEmails(access(
      [{ name: 'Ravi', email: RAVI, status: 'Active' }, { name: 'Priya', email: PRIYA, status: 'Inactive' }, { name: 'Gone', email: 'gone@example.com', status: 'Active' }],
      { overrides: { [RAVI]: { status: 'Inactive' }, [PRIYA]: { status: 'Active' } }, removed: ['gone@example.com'] },
    ))
    expect(result).toEqual({ admin: OWNER, priya: PRIYA })
  })

  it('built-in Admin can be deactivated by override or removed', () => {
    expect(staffEmails(access([], { overrides: { [OWNER]: { status: 'Inactive' } } }))).toEqual({})
    expect(staffEmails(access([], { removed: [OWNER] }))).toEqual({})
  })

  it('duplicate active name (case-insensitive) → null', () => {
    const result = staffEmails(access([
      { name: 'Ravi', email: RAVI, status: 'Active' },
      { name: 'RAVI ', email: 'ravi2@example.com', status: 'Active' },
    ]))
    expect(result.ravi).toBeNull()
  })

  it('a third person with the duplicate name keeps it null', () => {
    const result = staffEmails(access([
      { name: 'Ravi', email: RAVI, status: 'Active' },
      { name: 'Ravi', email: 'ravi2@example.com', status: 'Active' },
      { name: 'Ravi', email: 'ravi3@example.com', status: 'Active' },
    ]))
    expect(result.ravi).toBeNull()
  })

  it('an inactive namesake does not make the name ambiguous', () => {
    const result = staffEmails(access([
      { name: 'Ravi', email: RAVI, status: 'Active' },
      { name: 'Ravi', email: 'ravi2@example.com', status: 'Inactive' },
    ]))
    expect(result.ravi).toBe(RAVI)
  })

  it('the same person listed twice is not a duplicate', () => {
    expect(staffEmails(access([{ name: 'Ravi', email: RAVI, status: 'Active' }, { name: 'ravi', email: 'RAVI@example.com', status: 'Active' }])).ravi).toBe(RAVI)
  })

  it('users without name or email are skipped', () => {
    expect(staffEmails(access([{ name: '', email: RAVI, status: 'Active' }, { name: 'X', email: '', status: 'Active' }, null, 'bad']))).toEqual({ admin: OWNER })
  })

  it.each([null, undefined, {}, { doc: null }])('missing access doc %j → only built-in Admin', stored => {
    expect(staffEmails(stored)).toEqual({ admin: OWNER })
  })
})

describe('eventIdFor', () => {
  it("is 'crm' + sha1 hex of the ref, deterministic", () => {
    expect(eventIdFor('tasks:T-1')).toBe(eventIdFor('tasks:T-1'))
    expect(eventIdFor('tasks:T-1')).toMatch(/^crm[0-9a-f]{40}$/)
    expect(eventIdFor('tasks:T-1')).not.toBe(eventIdFor('visits:T-1'))
  })

  it('uses only Google base32hex characters [a-v0-9], length 5-1024', () => {
    for (const ref of ['tasks:T-1', 'visits:V-1700000000000', 'tasks:with spaces & ünïcode']) {
      const id = eventIdFor(ref)
      expect(id).toMatch(/^[a-v0-9]+$/)
      expect(id.length).toBeGreaterThanOrEqual(5)
      expect(id.length).toBeLessThanOrEqual(1024)
    }
  })
})

describe('syncHash', () => {
  it('ignores the phone (not an input) and calSync/status', () => {
    expect(syncHash(item({ calSync: 'error', status: 'done' }))).toBe(syncHash(item()))
  })

  it('toEvent with a different phone gives a different description but the same hash', () => {
    expect(toEvent(item(), '9876500001').description).not.toBe(toEvent(item(), '9876500002').description)
  })

  it.each([
    ['start', { start: '2026-12-17T16:00' }],
    ['end', { end: '2026-12-17T16:00' }],
    ['exec', { exec: 'Priya' }],
    ['notes', { notes: 'new' }],
    ['project', { project: 'Other' }],
    ['leadId', { leadId: 'L-2' }],
    ['kind', { kind: 'meeting' as const }],
    ['lead name (summary)', { leadName: 'Other Lead' }],
  ])('changes when %s changes', (_label, overrides) => {
    expect(syncHash(item(overrides))).not.toBe(syncHash(item()))
  })

  it('exec case does not matter', () => {
    expect(syncHash(item({ exec: 'RAVI' }))).toBe(syncHash(item()))
  })
})

describe('toEvent', () => {
  it.each([
    [{ kind: 'call' as const }, 'Call: Test Lead'],
    [{ kind: 'meeting' as const }, 'Meeting: Test Lead'],
    [{ kind: 'site_visit' as const, doc: 'visits' as const, title: '' }, 'Site visit: Test Lead'],
    [{ kind: 'task' as const, title: 'Send docs' }, 'Task: Send docs'],
    [{ kind: 'task' as const, title: '' }, 'Task: Test Lead'],
    [{ kind: 'call' as const, leadName: '', title: 'Call: walk-in' }, 'Call: Call: walk-in'],
  ])('summary for %j', (overrides, summary) => {
    expect(toEvent(item(overrides), '').summary).toBe(summary)
  })

  it('description has lead, phone, notes and CRM link', () => {
    expect(toEvent(item({ notes: 'bring docs' }), '9876500001').description).toBe(
      ['Lead: Test Lead', 'Phone: 9876500001', 'Notes: bring docs', `CRM: ${CRM_BASE_URL}/#/leads/L-1`].join('\n'),
    )
  })

  it('description skips empty parts', () => {
    expect(toEvent(item({ leadName: '', leadId: '', notes: '' }), '').description).toBe('')
  })

  it('location is the project for visits only', () => {
    expect(toEvent(item({ kind: 'site_visit' }), '').location).toBe('Test Project')
    expect(toEvent(item({ kind: 'site_visit', project: '' }), '')).not.toHaveProperty('location')
    expect(toEvent(item({ kind: 'call' }), '')).not.toHaveProperty('location')
  })

  it('naive date-time is read as IST; time zone is Asia/Kolkata', () => {
    const event = toEvent(item({ start: '2026-12-17T15:00' }), '')
    expect(event.start).toEqual({ dateTime: '2026-12-17T09:30:00.000Z', timeZone: TIME_ZONE })
    expect(TIME_ZONE).toBe('Asia/Kolkata')
  })

  it('explicit offset or Z is respected', () => {
    expect(toEvent(item({ start: '2026-12-17T15:00:00Z' }), '').start).toEqual({ dateTime: '2026-12-17T15:00:00.000Z', timeZone: TIME_ZONE })
    expect(toEvent(item({ start: '2026-12-17T15:00+01:00' }), '').start).toEqual({ dateTime: '2026-12-17T14:00:00.000Z', timeZone: TIME_ZONE })
  })

  it('date-only start → all-day event ending the next day (exclusive), also across month/year end', () => {
    expect(toEvent(item({ start: '2026-12-17' }), '')).toMatchObject({ start: { date: '2026-12-17' }, end: { date: '2026-12-18' } })
    expect(toEvent(item({ start: '2026-12-31' }), '').end).toEqual({ date: '2027-01-01' })
  })

  it('default end: 60 min for site visits, 30 min otherwise', () => {
    expect(toEvent(item({ kind: 'site_visit' }), '').end).toEqual({ dateTime: '2026-12-17T10:30:00.000Z', timeZone: TIME_ZONE })
    expect(toEvent(item({ kind: 'call' }), '').end).toEqual({ dateTime: '2026-12-17T10:00:00.000Z', timeZone: TIME_ZONE })
  })

  it('given end is used when after start, ignored when equal or before', () => {
    expect(toEvent(item({ end: '2026-12-17T17:00' }), '').end).toEqual({ dateTime: '2026-12-17T11:30:00.000Z', timeZone: TIME_ZONE })
    expect(toEvent(item({ end: '2026-12-17T15:00' }), '').end).toEqual({ dateTime: '2026-12-17T10:00:00.000Z', timeZone: TIME_ZONE })
    expect(toEvent(item({ end: '2026-12-17T14:00' }), '').end).toEqual({ dateTime: '2026-12-17T10:00:00.000Z', timeZone: TIME_ZONE })
  })

  it('reminders: 60 + 15 for site visits, 10 otherwise; never the calendar default', () => {
    expect(toEvent(item({ kind: 'site_visit' }), '').reminders).toEqual({ useDefault: false, overrides: [{ method: 'popup', minutes: 60 }, { method: 'popup', minutes: 15 }] })
    for (const kind of ['call', 'meeting', 'task'] as const) expect(toEvent(item({ kind }), '').reminders).toEqual({ useDefault: false, overrides: [{ method: 'popup', minutes: 10 }] })
  })

  it('extendedProperties carry crmApp and crmRef; no attendees', () => {
    const event = toEvent(item(), '')
    expect(event.extendedProperties).toEqual({ private: { crmApp: CRM_APP, crmRef: 'tasks:T-1' } })
    expect(CRM_APP).toBe('sterlitee')
    expect(event).not.toHaveProperty('attendees')
  })
})

describe('planSync', () => {
  it('inserts a new open item into the assignee calendar with the deterministic id', () => {
    const target = item()
    expect(planSync([target], {}, staff, NOW)).toEqual([{ type: 'insert', item: target, calendarId: RAVI, eventId: eventIdFor(target.ref), hash: syncHash(target) }])
  })

  it('assignee lookup is case-insensitive', () => {
    expect(planSync([item({ exec: ' RAVI ' })], {}, staff, NOW)[0]).toMatchObject({ type: 'insert', calendarId: RAVI })
  })

  it('skips done items and cancelled items that have no link', () => {
    expect(planSync([item({ status: 'done' }), item({ ref: 'tasks:T-2', status: 'cancelled' })], {}, staff, NOW)).toEqual([])
  })

  it('stale boundary: unlinked item started exactly 24h ago is inserted, 24h + 1ms is skipped', () => {
    const start = new Date(NOW - 24 * 3600 * 1000).toISOString()
    expect(planSync([item({ start })], {}, staff, NOW)).toHaveLength(1)
    expect(planSync([item({ start })], {}, staff, NOW + 1)).toEqual([])
  })

  it('an old item that already has a link is still updated', () => {
    const old = item({ start: '2026-12-01T10:00' })
    const link = linkFor(old)
    const edited = { ...old, notes: 'late edit' }
    expect(planSync([edited], { [old.ref]: link }, staff, NOW)).toEqual([{ type: 'update', item: edited, calendarId: RAVI, eventId: link.eventId, hash: syncHash(edited) }])
  })

  it('update on hash change, nothing when unchanged', () => {
    const target = item()
    expect(planSync([target], { [target.ref]: linkFor(target) }, staff, NOW)).toEqual([])
    expect(planSync([{ ...target, start: '2026-12-17T16:00' }], { [target.ref]: linkFor(target) }, staff, NOW)[0].type).toBe('update')
  })

  it('done item with link and unchanged hash → nothing', () => {
    const target = item()
    expect(planSync([{ ...target, status: 'done' }], { [target.ref]: linkFor(target) }, staff, NOW)).toEqual([])
  })

  it('deletes cancelled items with a link and links whose row was removed', () => {
    const cancelled = item()
    const removedLink = linkFor(item({ ref: 'visits:V-9' }), { calendarId: PRIYA })
    const actions = planSync([{ ...cancelled, status: 'cancelled' }], { [cancelled.ref]: linkFor(cancelled), 'visits:V-9': removedLink }, staff, NOW)
    expect(actions).toEqual(expect.arrayContaining([
      { type: 'delete', ref: 'visits:V-9', calendarId: PRIYA, eventId: removedLink.eventId },
      { type: 'delete', ref: cancelled.ref, calendarId: RAVI, eventId: eventIdFor(cancelled.ref) },
    ]))
    expect(actions).toHaveLength(2)
  })

  it('moves the event when the assignee changes', () => {
    const target = item()
    const moved = { ...target, exec: 'Priya' }
    expect(planSync([moved], { [target.ref]: linkFor(target) }, staff, NOW)).toEqual([
      { type: 'move', item: moved, from: { calendarId: RAVI, eventId: eventIdFor(target.ref) }, calendarId: PRIYA, eventId: eventIdFor(target.ref), hash: syncHash(moved) },
    ])
  })

  it('error for an unknown, empty or duplicate assignee', () => {
    const actions = planSync([item({ exec: 'Nobody' }), item({ ref: 'tasks:T-2', exec: '' }), item({ ref: 'tasks:T-3', exec: 'Twin' })], {}, staff, NOW)
    expect(actions).toEqual([
      { type: 'error', ref: 'tasks:T-1', message: 'No active staff account for Nobody' },
      { type: 'error', ref: 'tasks:T-2', message: 'No active staff account for an empty assignee' },
      { type: 'error', ref: 'tasks:T-3', message: 'More than one active user is named Twin' },
    ])
  })

  it('linked item whose assignee became unknown → error once (not repeated when already calSync error)', () => {
    const target = item()
    const gone = { ...target, exec: 'Nobody' }
    expect(planSync([gone], { [target.ref]: linkFor(target) }, staff, NOW)).toEqual([{ type: 'error', ref: target.ref, message: 'No active staff account for Nobody' }])
    expect(planSync([{ ...gone, calSync: 'error' }], { [target.ref]: linkFor(target) }, staff, NOW)).toEqual([])
  })

  it('empty inputs → no actions', () => {
    expect(planSync([], {}, {}, NOW)).toEqual([])
  })
})

describe('applyPulled', () => {
  const task = { id: 'T-1', start: '2026-12-17T15:00', end: '', status: 'Open' }
  const visit = { id: 'V-1', when: '2026-12-17T15:00', status: 'Scheduled' }

  it('cancelled event → status Cancelled; already cancelled → null', () => {
    expect(applyPulled(task, { status: 'cancelled' })).toEqual({ status: 'Cancelled' })
    expect(applyPulled(visit, { status: 'cancelled' })).toEqual({ status: 'Cancelled' })
    expect(applyPulled({ ...task, status: 'Cancelled' }, { status: 'cancelled' })).toBeNull()
  })

  it('moved event → task start/end patched', () => {
    expect(applyPulled(task, { start: { dateTime: '2026-12-18T04:30:00Z' }, end: { dateTime: '2026-12-18T05:30:00Z' } })).toEqual({ start: '2026-12-18T04:30:00.000Z', end: '2026-12-18T05:30:00.000Z' })
  })

  it('moved event → visit when/end patched', () => {
    expect(applyPulled(visit, { start: { dateTime: '2026-12-18T04:30:00Z' } })).toEqual({ when: '2026-12-18T04:30:00.000Z' })
  })

  it('agreeing start/end (naive IST row vs UTC event) → null', () => {
    expect(applyPulled({ ...task, end: '2026-12-17T16:00' }, { start: { dateTime: '2026-12-17T09:30:00Z' }, end: { dateTime: '2026-12-17T10:30:00Z' } })).toBeNull()
  })

  it('agreeing event created with the default end (row has no end) → null', () => {
    expect(applyPulled(task, { start: { dateTime: '2026-12-17T09:30:00Z' }, end: { dateTime: '2026-12-17T10:00:00Z' } })).toBeNull()
  })

  it('agreeing all-day event (row date-only, no end) → null', () => {
    expect(applyPulled({ ...task, start: '2026-12-17' }, { start: { date: '2026-12-17' }, end: { date: '2026-12-18' } })).toBeNull()
  })

  it('all-day event moved to another day → date patched', () => {
    expect(applyPulled({ ...task, start: '2026-12-17' }, { start: { date: '2026-12-19' } })).toEqual({ start: '2026-12-19' })
  })

  it('event without a usable start → null', () => {
    expect(applyPulled(task, {})).toBeNull()
    expect(applyPulled(task, { start: { dateTime: 'garbage' } })).toBeNull()
  })
})

describe('patchRows', () => {
  const stored = { doc: { added: [{ id: 'T-1', status: 'Open', calSync: '' }, { id: 'T-2', status: 'Open' }], removed: ['T-9'] }, updatedAt: 1 }

  it('reports changed when a field differs and keeps other rows and keys', () => {
    const result = patchRows(stored, { 'T-1': { calSync: 'synced' } })
    expect(result.changed).toBe(true)
    expect(result.doc).toEqual({ added: [{ id: 'T-1', status: 'Open', calSync: 'synced' }, { id: 'T-2', status: 'Open' }], removed: ['T-9'] })
  })

  it('unchanged when the patch matches current values', () => {
    expect(patchRows(stored, { 'T-1': { status: 'Open', calSync: '' } }).changed).toBe(false)
  })

  it('unchanged for unknown row ids and empty patches', () => {
    expect(patchRows(stored, { 'T-404': { status: 'Done' } }).changed).toBe(false)
    expect(patchRows(stored, {}).changed).toBe(false)
  })

  it('does not mutate the input', () => {
    const copy = structuredClone(stored)
    patchRows(stored, { 'T-1': { status: 'Done' } })
    expect(stored).toEqual(copy)
  })

  it.each([null, undefined, {}, { doc: 'x' }])('malformed stored %j → empty added, unchanged', input => {
    expect(patchRows(input, { 'T-1': { status: 'Done' } })).toEqual({ doc: { added: [] }, changed: false })
  })
})

describe('admin scheduling settings', () => {
  const custom = (raw: Record<string, unknown>) => sanitizeScheduling(raw)

  it('defaults passed explicitly give exactly the same hash, event and plan as no settings', () => {
    for (const kind of ['call', 'site_visit', 'meeting', 'task'] as const) {
      const target = item({ kind })
      expect(syncHash(target, DEFAULT_SCHEDULING)).toBe(syncHash(target))
      expect(syncHash(target, sanitizeScheduling(undefined))).toBe(syncHash(target))
      expect(toEvent(target, '9876500001', DEFAULT_SCHEDULING)).toEqual(toEvent(target, '9876500001'))
    }
    const target = item()
    expect(planSync([target], { [target.ref]: linkFor(target) }, staff, NOW, sanitizeScheduling({}))).toEqual([])
  })

  it('custom reminders change the event reminders and the hash (so linked events are re-pushed)', () => {
    const settings = custom({ kinds: { call: { reminders: [30, 5] } } })
    expect(toEvent(item(), '', settings).reminders).toEqual({ useDefault: false, overrides: [{ method: 'popup', minutes: 30 }, { method: 'popup', minutes: 5 }] })
    expect(syncHash(item(), settings)).not.toBe(syncHash(item()))
    const target = item()
    expect(planSync([target], { [target.ref]: linkFor(target) }, staff, NOW, settings)[0]).toMatchObject({ type: 'update' })
  })

  it('an empty reminder list sends no popup overrides', () => {
    expect(toEvent(item(), '', custom({ kinds: { call: { reminders: [] } } })).reminders).toEqual({ useDefault: false, overrides: [] })
  })

  it('custom fallback length changes the default end and the hash', () => {
    const settings = custom({ kinds: { call: { fallbackMinutes: 45 } } })
    expect(toEvent(item(), '', settings).end).toEqual({ dateTime: '2026-12-17T10:15:00.000Z', timeZone: TIME_ZONE })
    expect(syncHash(item(), settings)).not.toBe(syncHash(item()))
  })

  it('a given end still wins over the fallback', () => {
    expect(toEvent(item({ end: '2026-12-17T16:00' }), '', custom({ kinds: { call: { fallbackMinutes: 45 } } })).end).toEqual({ dateTime: '2026-12-17T10:30:00.000Z', timeZone: TIME_ZONE })
  })

  it('custom CRM link base changes the description link and the hash', () => {
    const settings = custom({ crmBaseUrl: 'https://crm.example.com' })
    expect(toEvent(item(), '', settings).description).toContain('CRM: https://crm.example.com/#/leads/L-1')
    expect(toEvent(item(), '', settings).description).not.toContain(CRM_BASE_URL)
    expect(syncHash(item(), settings)).not.toBe(syncHash(item()))
  })

  it('a custom label changes the summary and the hash', () => {
    const settings = custom({ kinds: { site_visit: { label: 'Property tour' } } })
    expect(toEvent(item({ kind: 'site_visit' }), '', settings).summary).toBe('Property tour: Test Lead')
    expect(syncHash(item({ kind: 'site_visit' }), settings)).not.toBe(syncHash(item({ kind: 'site_visit' })))
  })

  it("settings for another kind do not change this kind's hash", () => {
    expect(syncHash(item({ kind: 'call' }), custom({ kinds: { meeting: { reminders: [99] } } }))).toBe(syncHash(item({ kind: 'call' })))
  })
})

describe('admin visit statuses', () => {
  const statesFrom = (lists: unknown) => Object.fromEntries(sanitizeLists(lists).visitStatuses.map(entry => [entry.id, { state: entry.state, removeEvent: entry.removeEvent }]))
  const visitsDoc = (status: string) => ({ visits: { doc: { added: [{ id: 'V-1', when: '2026-12-17T11:00', status }] } } })
  const statusOfVisit = (status: string, lists?: unknown) => normaliseItems(visitsDoc(status), lists === undefined ? undefined : statesFrom(lists))[0].status

  it('built-in statuses map the same with or without the default list', () => {
    for (const status of ['Scheduled', 'Rescheduled', 'Completed', 'No-show', 'Cancelled']) expect(statusOfVisit(status, {})).toBe(statusOfVisit(status))
  })

  it.each([
    [{ state: 'open', removeEvent: false }, 'open'],
    [{ state: 'done', removeEvent: false }, 'done'],
    [{ state: 'cancelled', removeEvent: true }, 'cancelled'],
    [{ state: 'cancelled', removeEvent: false }, 'done'],
  ])('custom c- status %j → %s', (flags, expected) => {
    const lists = { visitStatuses: [{ id: 'c-onhold01', label: 'On hold', active: true, ...flags }] }
    expect(statusOfVisit('c-onhold01', lists)).toBe(expected)
  })

  it('an unknown custom status without settings stays open', () => {
    expect(statusOfVisit('c-unknown99')).toBe('open')
  })

  it('a cancelled-and-remove custom status deletes the linked event', () => {
    const lists = { visitStatuses: [{ id: 'c-dropped1', label: 'Dropped', active: true, state: 'cancelled', removeEvent: true }] }
    const [visit] = normaliseItems(visitsDoc('c-dropped1'), statesFrom(lists))
    expect(planSync([visit], { [visit.ref]: linkFor(visit) }, staff, NOW)).toEqual([{ type: 'delete', ref: visit.ref, calendarId: RAVI, eventId: eventIdFor(visit.ref) }])
  })
})
