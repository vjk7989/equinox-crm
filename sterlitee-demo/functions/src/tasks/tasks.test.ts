import { describe, expect, it, vi } from 'vitest'
import { normaliseItems } from '../calendarLib'
import { DEFAULT_LISTS, sanitizeLists } from '../crm/listsLib'
import { planDueTasks, planEscalations, sanitizeEscalation } from '../crm/notifyLib'
import { createTask } from './create'

vi.mock('../options', () => ({}))
const { planTaskHistory, recordTaskHistory } = await import('./history')

const AT = '2026-12-22T10:00:00.000Z'
const task = { title: 'Call back', kind: 'call', status: 'Open', execEmail: 'a@x.com', exec: 'Asha', leadId: 'L1', start: '2026-12-22T10:05:00.000Z' }

describe('task history', () => {
  it('records what changed and who stamped it', () => {
    expect(planTaskHistory(task, { ...task, status: 'Done', priority: 'high', updatedBy: 'b@x.com' }, AT)).toEqual({
      at: AT, by: 'b@x.com', kind: 'updated', changes: { status: { from: 'Open', to: 'Done' }, priority: { from: null, to: 'high' } },
    })
  })

  it('leaves the author empty when the write did not stamp one', () => {
    expect(planTaskHistory({ ...task, updatedBy: 'b@x.com' }, { ...task, title: 'New', updatedBy: 'b@x.com' }, AT)).toMatchObject({ by: '' })
  })

  it('ignores stamp and sync writes, and names archive, restore and delete', () => {
    expect(planTaskHistory(task, { ...task, visibleTo: ['a@x.com'], calSync: 'synced' }, AT)).toBeNull()
    expect(planTaskHistory(task, { ...task, archived: true }, AT)).toMatchObject({ kind: 'archived' })
    expect(planTaskHistory({ ...task, archived: true }, { ...task, archived: false }, AT)).toMatchObject({ kind: 'restored' })
    expect(planTaskHistory(task, undefined, AT)).toMatchObject({ kind: 'deleted', changes: { title: { from: 'Call back', to: null } } })
  })

  it('writes one entry per event under the task', async () => {
    const set = vi.fn()
    const doc = vi.fn(() => ({ set }))
    await recordTaskHistory({ doc } as never, 'T1', 'ev1', undefined, task, AT)
    expect(doc).toHaveBeenCalledWith('crm_tasks/T1/history/ev1')
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ kind: 'created' }))
  })
})

describe('createTask', () => {
  const write = (patch: object = {}) => {
    const set = vi.fn()
    createTask({ set } as never, { doc: (path: string) => path } as never, 'wf-1-0', { title: 'Check site', due: new Date(AT), people: ['B@x.com', 'b@x.com', 'c@x.com'], name: 'Bala', departmentId: 'Sales', ...patch })
    return set.mock.calls[0]
  }

  it('writes an open task the screens can read, under the id given', () => {
    const [path, data] = write({ leadId: undefined })
    expect(path).toBe('crm_tasks/wf-1-0')
    expect(data).toMatchObject({ title: 'Check site', kind: 'task', status: 'Open', exec: 'Bala', execEmail: 'b@x.com', teamEmails: ['b@x.com', 'c@x.com'], departmentId: 'Sales', start: AT, end: '2026-12-22T10:30:00.000Z' })
    expect('leadId' in data).toBe(false)
  })

  it('needs someone to do it', () => {
    expect(() => write({ people: [' '] })).toThrow()
  })
})

describe('an archived task', () => {
  const data = { ...task, archived: true }

  it('raises no reminder or escalation and leaves the calendar', () => {
    expect(planDueTasks([{ id: 'T1', data }], new Date(AT))).toEqual([])
    const late = [{ id: 'T1', data: { ...data, start: '2026-12-20T00:00:00.000Z' } }]
    expect(planEscalations(late, new Date(AT), { ...sanitizeEscalation(undefined), enabled: true }, () => ['boss@x.com'])).toEqual([])
    expect(normaliseItems({ tasks: { doc: { added: [{ id: 'T1', ...data }] } } })).toEqual([])
    expect(normaliseItems({ tasks: { doc: { added: [{ id: 'T1', ...data, archived: false }] } } })).toHaveLength(1)
  })
})

describe('task lists', () => {
  it('keeps Open, Done and Cancelled whatever is saved, and takes new items', () => {
    const lists = sanitizeLists({ taskStatuses: [{ id: 'Open', label: 'To do', active: false }, { id: 'c-waiting', label: 'Waiting', active: true }], taskKinds: [{ id: 'c-sitecheck', label: 'Site check', active: true }] })
    expect(lists.taskStatuses.map(item => [item.id, item.active])).toEqual([['Open', true], ['c-waiting', true], ['Done', true], ['Cancelled', true]])
    expect(lists.taskKinds.map(item => item.id)).toEqual(['c-sitecheck', 'call', 'meeting', 'task'])
    expect(DEFAULT_LISTS.taskStatuses.map(item => item.id)).toEqual(['Open', 'Done', 'Cancelled'])
  })
})

describe('priorities and added task types', () => {
  it('keeps the built-in priorities, in the order the admin sets', () => {
    const lists = sanitizeLists({ taskPriorities: [{ id: 'urgent', label: 'Now', active: true }, { id: 'low', label: 'low', active: false }] })
    expect(lists.taskPriorities.map(item => [item.id, item.label, item.active])).toEqual([['urgent', 'Now', true], ['low', 'low', false], ['normal', 'normal', true], ['high', 'high', true]])
  })

  it('syncs an added type as an ordinary task', () => {
    expect(normaliseItems({ tasks: { doc: { added: [{ id: 'T9', ...task, kind: 'c-sitecheck' }] } } })).toMatchObject([{ kind: 'task' }])
  })
})
