import { describe, expect, it } from 'vitest'
import { DEFAULT_STATUSES } from '../crm/leadStatuses'
import { myDayItems } from './myDay'

const TODAY = '2026-12-18'
const final = DEFAULT_STATUSES.find(status => status.isFinal)
const open = DEFAULT_STATUSES.find(status => !status.isFinal)!
const store = {
  leads: [
    { id: 'a', exec: 'Ravi', status: open.id, created: TODAY, followUpDate: '2026-12-10' },
    { id: 'b', exec: 'Ravi', status: final?.id ?? 'x', created: TODAY, followUpDate: '2026-12-10' },
    { id: 'c', exec: 'Meera', status: open.id, created: TODAY },
    { id: 'd', exec: 'Ravi', status: open.id, created: '2026-12-01', followUpDate: TODAY },
  ],
  visits: [{ id: 'v1', exec: 'Ravi', status: 'Scheduled', when: TODAY + 'T10:00' }, { id: 'v2', exec: 'Ravi', status: 'Cancelled', when: TODAY + 'T11:00' }, { id: 'v3', exec: 'Meera', status: 'Scheduled', when: TODAY + 'T10:00' }],
  tasks: [{ id: 't1', exec: 'Ravi', status: 'Open', start: TODAY + 'T09:00' }, { id: 't2', exec: 'Ravi', status: 'Open', start: '2026-12-01T09:00' }, { id: 't3', exec: 'Ravi', status: 'Done', start: TODAY + 'T09:00' }],
}

describe('myDayItems', () => {
  const items = myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY)
  it('lists my visits and tasks for today only', () => {
    expect(items.visits.map(v => v.id)).toEqual(['v1'])
    expect(items.tasks.map(t => t.id)).toEqual(['t1'])
    expect(items.overdueTasks.map(t => t.id)).toEqual(['t2'])
  })
  it('lists new leads created today that are assigned to me', () => {
    expect(items.newLeads.map(l => l.id)).toEqual(final ? ['a'] : ['a', 'b'])
  })
  it('lists overdue follow-ups and skips final-status leads', () => {
    expect(items.overdueLeads.map(l => l.id)).toEqual(final ? ['a'] : ['a', 'b'])
  })
})
