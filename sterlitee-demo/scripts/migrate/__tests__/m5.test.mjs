import { describe, expect, it } from 'vitest'
import { fromFields } from '../lib.mjs'
import { buildPlan, statusSetAt, todayEleven } from '../m5-backfill.mjs'

const NOW = new Date('2026-12-18T09:00:00Z') // 14:30 IST
const doc = (id, data) => ({ id, data })
const leadSettings = [
  { id: 'pre-fresh' }, { id: 'pre-rnr', followUp: { kind: 'call', dueInHours: 24 } }, { id: 'pre-task', followUp: { kind: 'task', dueInHours: 5 } },
  { id: 'sm-fresh-visit-done' }, { id: 'sm-revisit-done' }, { id: 'sm-lost', isFinal: true, followUp: { kind: 'call', dueInHours: 1 } },
]
const data = (over = {}) => ({
  leads: [
    doc('L1', { name: 'Asha', status: 'sm-fresh-visit-done', exec: 'Ravi', execEmail: 'Ravi@X.com', project: 'RP', created: '2026-10-01T00:00:00.000Z' }),
    doc('L2', { name: 'Bala', status: 'sm-revisit-done', created: '2026-09-01T00:00:00.000Z' }),
    doc('L3', { name: 'Chitra', status: 'pre-rnr', execEmail: 'ravi@x.com' }),
    doc('L4', { name: 'Dev', status: 'sm-lost' }),
    doc('L5', { name: 'Esha', status: 'pre-fresh' }),
    doc('L6', { name: 'Farid', status: 'sm-fresh-visit-done', execEmail: 'a@x.com', created: '2026-08-01T00:00:00.000Z' }),
    doc('L7', { name: 'Gita', status: 'pre-task' }),
  ],
  visits: [doc('V6', { leadId: 'L6', status: 'Completed' })],
  tasks: [doc('T7', { leadId: 'L7', status: 'Open' })],
  activities: [
    doc('A1', { lead_id: 'L1', at: '2026-10-05T10:00:00.000Z', kind: 'status', meta: { from: 'pre-fresh', to: 'sm-fresh-visit-done' } }),
    doc('A2', { lead_id: 'L1', at: '2026-10-09T10:00:00.000Z', kind: 'status', meta: { from: 'sm-fresh-visit-done', to: 'sm-fresh-visit-done' } }),
    doc('A3', { lead_id: 'L1', at: '2026-10-20T10:00:00.000Z', kind: 'note', meta: {} }),
  ],
  ...over,
})
const run = (over, extra = {}) => buildPlan(data(over), { leadSettings, doneVisitStatus: 'Completed', now: NOW, ...extra })
const named = writes => Object.fromEntries(writes.map(w => [w.update.name.split('/documents/')[1], fromFields(w.update.fields)]))

describe('helpers', () => {
  it('today 11:00 IST', () => expect(todayEleven(NOW).toISOString()).toBe('2026-12-18T05:30:00.000Z'))
  it('status set date is the latest move into the status, else created', () => {
    const lead = data().leads[0]
    expect(statusSetAt(lead, data().activities)).toBe('2026-10-09T10:00:00.000Z')
    expect(statusSetAt(data().leads[1], [])).toBe('2026-09-01T00:00:00.000Z')
  })
})

describe('legacy visits', () => {
  const { report, writes } = run()
  const docs = named(writes)
  it('creates one Completed legacy visit for a visit-done lead with none, dated from the status entry', () => {
    expect(docs['crm_visits/legacy-visit-L1']).toMatchObject({ leadId: 'L1', lead: 'Asha', when: '2026-10-09T10:00:00.000Z', status: 'Completed', legacy: true, execEmail: 'ravi@x.com', exec: 'Ravi', project: 'RP' })
    expect(writes.find(w => w.update.name.endsWith('legacy-visit-L1')).update.fields.created).toHaveProperty('timestampValue')
  })
  it('falls back to the created date, and skips leads that already have a visit', () => {
    expect(docs['crm_visits/legacy-visit-L2']).toMatchObject({ when: '2026-09-01T00:00:00.000Z', execEmail: '' })
    expect(docs['crm_visits/legacy-visit-L6']).toBeUndefined()
    expect(report.skipped.hasVisit).toBe(1)
  })
  it('reports leads without any date', () => {
    expect(run({ leads: [doc('L9', { name: 'X', status: 'sm-revisit-done' })] }).report.skipped.noDate).toEqual(['L9'])
  })
})

describe('follow-up tasks', () => {
  const { writes, report } = run()
  const docs = named(writes)
  it('creates a backfill task due today 11:00 IST with the follow-up kind and lead owner', () => {
    expect(docs['crm_tasks/fu-L3-pre-rnr-backfill']).toMatchObject({ kind: 'call', leadId: 'L3', execEmail: 'ravi@x.com', start: '2026-12-18T05:30:00.000Z', end: '2026-12-18T06:00:00.000Z', status: 'Open', title: 'Call: Chitra' })
  })
  it('skips leads with an open task, final leads and statuses without a follow-up', () => {
    expect(docs['crm_tasks/fu-L7-pre-task-backfill']).toBeUndefined()
    expect(report.skipped.hasOpenTask).toBe(1)
    expect(report.skipped.final).toBe(1)
    expect(Object.keys(docs).filter(key => key.startsWith('crm_tasks/'))).toEqual(['crm_tasks/fu-L3-pre-rnr-backfill'])
  })
  it('a done task does not count as open', () => {
    expect(named(run({ tasks: [doc('T7', { leadId: 'L7', status: 'Done' })] }).writes)['crm_tasks/fu-L7-pre-task-backfill']).toMatchObject({ kind: 'task' })
  })
})

describe('idempotency', () => {
  it('a second pass over its own output plans nothing', () => {
    const first = named(run().writes)
    const visits = Object.entries(first).filter(([key]) => key.startsWith('crm_visits/')).map(([key, value]) => doc(key.split('/')[1], value))
    const tasks = Object.entries(first).filter(([key]) => key.startsWith('crm_tasks/')).map(([key, value]) => doc(key.split('/')[1], value))
    expect(run({ visits: [...data().visits, ...visits], tasks: [...data().tasks, ...tasks] }).writes).toEqual([])
  })
})
