import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
const { planChanges } = await import('../data/crmCollections')
const { RECORD_STORES } = await import('../data/records')
const { taskKindLabel, taskChanges, kindMinutes, buildScheduledRow } = await import('../crm/schedule')
const { DEFAULT_SCHEDULING } = await import('../../functions/src/crm/schedulingLib')

const store = RECORD_STORES.tasks
const doc = (rows: Record<string, unknown>[]) => store.fromRemote({ added: rows })
const task = { id: 'T1', title: 'Call', kind: 'call', exec: 'Ravi', execEmail: 'ravi@x.com', start: '2026-12-22T05:00:00.000Z', status: 'Open' }

describe('R5.2 task records', () => {
  it('keeps admin kinds, statuses and the new fields', () => {
    const [row] = store.merge(doc([{ ...task, kind: 'c-abc123', status: 'c-def456', priority: 'high', departmentId: 'Sales', teamEmails: ['ravi@x.com'], approvalRequired: true }])) as unknown as Record<string, unknown>[]
    expect(row).toMatchObject({ priority: 'high', departmentId: 'Sales', teamEmails: ['ravi@x.com'], approvalRequired: 1 })
    expect(String(row.kind)).toBe('c-abc123')
  })
  it('archives with a boolean, stamps the editor, and never writes server keys', () => {
    const before = doc([{ ...task, approvalRequired: true }])
    const plan = planChanges('tasks', before, store.patch(before as never, 'T1', { archived: 1 } as never) as never, null, 'admin@x.com')
    expect(plan.updates).toEqual([{ docId: 'T1', fields: { archived: true, updatedBy: 'admin@x.com' } }])
  })
  it('never deletes a task document', () => expect(planChanges('tasks', doc([task]), doc([]), null).deletes).toEqual([]))
  it('an admin task type has a name and a duration, and an edit keeps a custom status', () => {
    expect(taskKindLabel('call', DEFAULT_SCHEDULING, [{ id: 'call', label: 'Ring', active: true }])).toBe('Ring')
    expect(kindMinutes('c-abc123' as never)).toBe(DEFAULT_SCHEDULING.kinds.task.defaultMinutes)
    const result = taskChanges({ kind: 'task', leadId: '', leadName: '', project: '', start: '2026-12-22T10:00', minutes: 30, exec: 'Ravi', notes: '', title: 'X', status: 'Cancelled' })
    expect(result).toMatchObject({ changes: { status: 'Cancelled' } })
  })
})

describe('R5.3 and R5.4 on the client', () => {
  it('names the new approval and notification kinds', async () => {
    const { approvalLabel } = await import('../crm/approvalsClient')
    const { notificationLabel, parseNotification } = await import('../crm/notifications')
    expect([approvalLabel('task-close'), approvalLabel('workflow-step')]).toEqual(['Close task', 'Workflow step'])
    expect(['workflow_step', 'workflow_attention'].map(kind => notificationLabel(parseNotification('n', { kind })))).toEqual(['Workflow task', 'Workflow stopped'])
  })
  it('a new task keeps the priority chosen for it', () => {
    const built = buildScheduledRow({ kind: 'task', leadId: '', leadName: '', project: '', start: '2026-12-22T10:00', minutes: 30, exec: 'Ravi', notes: '', title: 'X', priority: 'urgent' })
    expect(built).toMatchObject({ row: { priority: 'urgent' } })
  })
  it('reads the server’s pending mark and never writes it', () => {
    const before = doc([{ ...task, closePending: true }])
    expect((store.merge(before) as unknown as Record<string, unknown>[])[0].closePending).toBe(1)
    expect(planChanges('tasks', before, store.patch(before as never, 'T1', { closePending: 0 } as never) as never, null).updates).toEqual([])
  })
  it('says how often a task repeats', async () => {
    const { repeatText } = await import('../crm/RecurringTasks')
    expect([repeatText({ frequency: 'daily', interval: 1 }), repeatText({ frequency: 'weekly', interval: 2 })]).toEqual(['Every day', 'Every 2 weeks'])
  })
})

describe('R5.7 pending work', () => {
  it('counts open tasks by person, department, project and age', async () => {
    const { pendingGroups } = await import('../crm/PendingWork')
    const rows = [
      { id: 'a', exec: 'Ravi', status: 'Open', start: '2026-12-22T04:00:00.000Z', departmentId: 'Sales' },
      { id: 'b', exec: 'Ravi', status: 'c-parked', start: '2026-12-01T04:00:00.000Z' },
      { id: 'c', exec: 'Meera', status: 'Done', start: '2026-12-01T04:00:00.000Z' },
    ]
    const [person, department, , age] = pendingGroups(rows, '2026-12-22', { departments: [], projects: [] })
    expect(person.figures).toEqual([{ label: 'Ravi', ids: ['a', 'b'] }])
    expect(department.figures.map(figure => figure.label).sort()).toEqual(['Not set', 'Sales'])
    expect(age.figures.map(figure => figure.label)).toEqual(['Due today', '8 to 30 days late'])
  })
})

describe('R5.5 and R5.6 screens open before their data arrives', () => {
  it('render without the server', async () => {
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { WorkReport } = await import('../crm/WorkReport')
    const { Workflows } = await import('../crm/Workflows')
    const report = renderToStaticMarkup(createElement(WorkReport, { email: 'a@x.com', staff: [] }))
    expect(report).toContain('Submit report')
    const flows = renderToStaticMarkup(createElement(Workflows, { email: 'a@x.com', isAdmin: true, roleId: 'admin', roles: [], staff: [] }))
    for (const text of ['Start a workflow', 'Running and needs attention', 'New workflow']) expect(flows).toContain(text)
  })
})
