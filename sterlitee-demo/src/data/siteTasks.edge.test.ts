// R10: a task raised from the site carries unitId and construction, which only the server may write. The office edits it like any other.
import { describe, expect, it, vi } from 'vitest'
vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: null }, storage: {}, functions: {} }))
const { planChanges, rowsToDoc } = await import('./crmCollections')
const { RECORD_STORES } = await import('./records')

const site = { id: 'con-1', data: { title: 'Fix the door', kind: 'task', status: 'Open', exec: 'Ravi', execEmail: 'r@x.com', teamEmails: ['r@x.com'], start: '2026-12-22T04:30:00.000Z', end: '2026-12-22T05:00:00.000Z', projectId: 'Park', unitId: 'V1', construction: true, notes: 'Raised from the site by a@x.com' } }
const SERVER = ['unitId', 'construction']

describe('a site task in the office pages', () => {
  it.each<[string, Record<string, unknown>]>([['a new title', { title: 'Fix both doors' }], ['done', { status: 'Done' }], ['another person', { exec: 'Mani', execEmail: 'm@x.com', teamEmails: ['m@x.com'] }], ['another day', { start: '2026-12-24T04:30:00.000Z' }], ['archived', { archived: true }]])('%s writes only what changed', (_name, change) => {
    const before = rowsToDoc('tasks', [site])
    const plan = planChanges('tasks', before, RECORD_STORES.tasks.patch(before, 'con-1', change), null, 'a@x.com')
    expect(plan.creates).toEqual([])
    expect(plan.updates).toHaveLength(1)
    expect(Object.keys(plan.updates[0].fields).filter(key => SERVER.includes(key))).toEqual([])
    expect(plan.updates[0].fields).toMatchObject(change)
  })
  it('an ordinary new task carries neither mark', () => {
    const before = rowsToDoc('tasks', [site])
    const plan = planChanges('tasks', before, RECORD_STORES.tasks.add(before, { id: 'T-new', title: 'Call', kind: 'call', exec: 'Ravi', start: '2026-12-22T04:30:00.000Z', status: 'Open' } as never), null, 'a@x.com')
    expect(plan.creates).toHaveLength(1)
    expect(Object.keys(plan.creates[0].fields).filter(key => SERVER.includes(key))).toEqual([])
  })
})
