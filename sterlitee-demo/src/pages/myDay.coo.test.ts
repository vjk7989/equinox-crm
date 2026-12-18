import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_STATUSES } from '../crm/leadStatuses'
import { myDayItems } from './myDay'

// A9: today's tasks/visits, my new leads today, overdue tasks/callbacks, skipping final-status leads.
const TODAY = '2026-12-18'
const open = DEFAULT_STATUSES.find(status => status.label === 'Callback')!.id
const finals = DEFAULT_STATUSES.filter(status => status.isFinal).map(status => status.id)
const empty = () => ({ leads: [] as Record<string, unknown>[], visits: [] as Record<string, unknown>[], tasks: [] as Record<string, unknown>[] })
const ids = (rows: Record<string, unknown>[]) => rows.map(row => row.id)

describe('A9 myDayItems boundaries', () => {
  it('empty store -> every list empty', () => {
    const items = myDayItems(empty(), 'Ravi', DEFAULT_STATUSES, TODAY)
    expect(Object.values(items).every(list => list.length === 0)).toBe(true)
  })

  it('a blank person sees nothing, even unassigned rows (exec "")', () => {
    const store = {
      leads: [{ id: 'l', exec: '', status: open, created: TODAY, followUpDate: '2026-12-01' }],
      visits: [{ id: 'v', exec: '', status: 'Scheduled', when: `${TODAY}T10:00` }],
      tasks: [{ id: 't', exec: '', status: 'Open', start: `${TODAY}T09:00` }, { id: 't2', exec: '', status: 'Open', start: '2026-12-01T09:00' }],
    }
    const items = myDayItems(store, '', DEFAULT_STATUSES, TODAY)
    expect([items.visits, items.tasks, items.newLeads, items.overdueTasks, items.overdueLeads].flat()).toEqual([])
  })

  it('task at 00:00 and 23:59 today counts as today; yesterday 23:59 is overdue; tomorrow 00:00 is neither', () => {
    const store = { ...empty(), tasks: [
      { id: 'start', exec: 'Ravi', status: 'Open', start: `${TODAY}T00:00` },
      { id: 'end', exec: 'Ravi', status: 'Open', start: `${TODAY}T23:59` },
      { id: 'yday', exec: 'Ravi', status: 'Open', start: '2026-12-17T23:59' },
      { id: 'tmrw', exec: 'Ravi', status: 'Open', start: '2026-12-19T00:00' },
    ] }
    const items = myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY)
    expect(ids(items.tasks)).toEqual(['start', 'end'])
    expect(ids(items.overdueTasks)).toEqual(['yday'])
  })

  it('done / non-Open tasks are never overdue', () => {
    const store = { ...empty(), tasks: [{ id: 'd', exec: 'Ravi', status: 'Done', start: '2026-12-01T09:00' }, { id: 'c', exec: 'Ravi', status: 'Cancelled', start: '2026-12-01T09:00' }] }
    expect(myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY).overdueTasks).toEqual([])
  })

  it('a task with no start date is not counted as overdue', () => {
    const store = { ...empty(), tasks: [{ id: 'n', exec: 'Ravi', status: 'Open' }, { id: 'e', exec: 'Ravi', status: 'Open', start: '' }] }
    expect(myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY).overdueTasks).toEqual([])
  })

  it('callback due today is not overdue; yesterday is', () => {
    const store = { ...empty(), leads: [
      { id: 'today', exec: 'Ravi', status: open, created: '2026-12-01', followUpDate: TODAY },
      { id: 'yday', exec: 'Ravi', status: open, created: '2026-12-01', followUpDate: '2026-12-17' },
      { id: 'none', exec: 'Ravi', status: open, created: '2026-12-01', followUpDate: '' },
    ] }
    expect(ids(myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY).overdueLeads)).toEqual(['yday'])
  })

  it.each(finals)('final status %s is skipped for new and overdue leads', status => {
    const store = { ...empty(), leads: [{ id: 'f', exec: 'Ravi', status, created: TODAY, followUpDate: '2026-12-01' }] }
    const items = myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY)
    expect(items.newLeads).toEqual([])
    expect(items.overdueLeads).toEqual([])
  })

  it('legacy/unknown statuses are treated as open (not hidden)', () => {
    const store = { ...empty(), leads: [{ id: 'u', exec: 'Ravi', status: 'whatever', created: TODAY }] }
    expect(ids(myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY).newLeads)).toEqual(['u'])
  })

  it('a cancelled visit today is excluded; someone else\'s visit is excluded', () => {
    const store = { ...empty(), visits: [
      { id: 'mine', exec: 'Ravi', status: 'Scheduled', when: `${TODAY}T10:00` },
      { id: 'cx', exec: 'Ravi', status: 'Cancelled', when: `${TODAY}T10:00` },
      { id: 'other', exec: 'Meera', status: 'Scheduled', when: `${TODAY}T10:00` },
    ] }
    expect(ids(myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY).visits)).toEqual(['mine'])
  })
})

describe('A9 stored timestamp formats', () => {
  const originalTz = process.env.TZ
  afterEach(() => { process.env.TZ = originalTz })

  it('a lead whose created is a full ISO timestamp from today counts as new today', () => {
    // App.tsx and crmCollections.ts store created as new Date().toISOString() / toIso(serverTimestamp).
    const store = { ...empty(), leads: [{ id: 'iso', exec: 'Ravi', status: open, created: `${TODAY}T04:00:00.000Z` }] }
    expect(ids(myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY).newLeads)).toEqual(['iso'])
  })

  it('Asia/Kolkata: a lead created 00:30 IST (19:00Z the day before) is new on the IST day', () => {
    process.env.TZ = 'Asia/Kolkata'
    const store = { ...empty(), leads: [{ id: 'midnight', exec: 'Ravi', status: open, created: '2026-12-17T19:00:00.000Z' }] }
    expect(ids(myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY).newLeads)).toEqual(['midnight'])
  })
})

describe('A9 "today" passed by the My Day page', () => {
  const homes = readFileSync(fileURLToPath(new URL('./Homes.tsx', import.meta.url)), 'utf8')
  it('is not the UTC date (toISOString), which is yesterday from 00:00 to 05:30 IST', () => {
    const line = homes.split('\n').find(text => /const TODAY\b/.test(text)) ?? ''
    expect(line).not.toMatch(/toISOString\(\)/)
  })
  it('is not frozen at module load (a tab left open past midnight keeps yesterday)', () => {
    expect(homes).not.toMatch(/^const TODAY = new Date\(\)/m)
  })
})
