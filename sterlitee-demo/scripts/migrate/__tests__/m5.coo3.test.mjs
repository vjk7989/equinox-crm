import { describe, expect, it } from 'vitest'
import { fromFields } from '../lib.mjs'
import { buildPlan, statusSetAt, todayEleven } from '../m5-backfill.mjs'

// M5 edge cases: legacy visit per visit-done lead, its date, follow-up task per followUp status, final skipped, idempotent.
const NOW = new Date('2026-12-18T05:00:00Z')
const SETTINGS = [
  { id: 'sm-fresh-visit-done', label: 'Visit done' },
  { id: 'sm-revisit-done', label: 'Revisit done' },
  { id: 'sm-rnr', label: 'RNR', followUp: { kind: 'call', dueInHours: 24 } },
  { id: 'sm-callback', label: 'Callback', followUp: { kind: 'followup', dueInHours: 24 } },
  { id: 'sm-lost', label: 'Lost', isFinal: true, followUp: { kind: 'call', dueInHours: 24 } },
  { id: 'sm-new', label: 'New' },
]
const lead = (id, status, extra = {}) => ({ id, data: { name: `Lead ${id}`, status, exec: 'Ravi', execEmail: 'Ravi@X.com', created: '2025-05-01T10:00:00Z', ...extra } })
const plan = (data, now = NOW) => buildPlan({ leads: [], visits: [], tasks: [], activities: [], ...data }, { leadSettings: SETTINGS, doneVisitStatus: 'Completed', now })
const docs = (writes, collection) => writes.filter(w => w.update.name.includes(`/${collection}/`)).map(w => fromFields(w.update.fields))
const move = (leadId, to, at) => ({ id: `${leadId}-${at}`, data: { lead_id: leadId, kind: 'status', at, meta: { to } } })

describe('M5 legacy visits', () => {
  it('only visit-done statuses get one Completed legacy visit', () => {
    const result = plan({ leads: [lead('L1', 'sm-fresh-visit-done'), lead('L2', 'sm-revisit-done'), lead('L3', 'sm-new'), lead('L4', 'sm-rnr')] })
    const visits = docs(result.writes, 'crm_visits')
    expect(visits.map(v => v.leadId).sort()).toEqual(['L1', 'L2'])
    for (const visit of visits) expect(visit).toMatchObject({ legacy: true, status: 'Completed', execEmail: 'ravi@x.com' })
  })

  it('lead that already has any visit gets none', () => {
    const result = plan({ leads: [lead('L1', 'sm-fresh-visit-done')], visits: [{ id: 'V', data: { leadId: 'L1', status: 'Cancelled' } }] })
    expect(docs(result.writes, 'crm_visits')).toEqual([])
    expect(result.report.skipped.hasVisit).toBe(1)
  })

  it('date = latest status move into the current status', () => {
    const activities = [move('L1', 'sm-fresh-visit-done', '2025-06-01T10:00:00Z'), move('L1', 'sm-fresh-visit-done', '2025-07-01T10:00:00Z'), move('L1', 'sm-rnr', '2025-08-01T10:00:00Z'), move('L2', 'sm-fresh-visit-done', '2025-09-01T00:00:00Z')]
    const [visit] = docs(plan({ leads: [lead('L1', 'sm-fresh-visit-done')], activities }).writes, 'crm_visits')
    expect(visit.when).toBe('2025-07-01T10:00:00Z')
  })

  it('no status move -> created date', () => {
    const [visit] = docs(plan({ leads: [lead('L1', 'sm-revisit-done')] }).writes, 'crm_visits')
    expect(visit.when).toBe('2025-05-01T10:00:00Z')
  })

  it('no move and no created -> skipped as noDate, nothing written', () => {
    const result = plan({ leads: [lead('L1', 'sm-revisit-done', { created: undefined })] })
    expect(result.writes).toEqual([])
    expect(result.report.skipped.noDate).toEqual(['L1'])
  })

  it('statusSetAt ignores moves with a blank time and non-status entries', () => {
    const activities = [{ id: 'x', data: { kind: 'note', at: '2026-01-01', meta: { to: 'sm-revisit-done' } } }, move('L1', 'sm-revisit-done', '')]
    expect(statusSetAt(lead('L1', 'sm-revisit-done'), activities)).toBe('2025-05-01T10:00:00Z')
  })
})

describe('M5 follow-up tasks', () => {
  it('one Open task per lead in a followUp status without an open task', () => {
    const tasks = docs(plan({ leads: [lead('L1', 'sm-rnr'), lead('L2', 'sm-callback'), lead('L3', 'sm-new')] }).writes, 'crm_tasks')
    expect(tasks.map(t => t.leadId).sort()).toEqual(['L1', 'L2'])
    expect(tasks.find(t => t.leadId === 'L1')).toMatchObject({ status: 'Open', kind: 'call', title: 'Call: Lead L1', backfilled: true })
    expect(tasks.find(t => t.leadId === 'L2').title).toBe('Follow up: Lead L2')
  })

  it.each([['Open', 1], [undefined, 1], [null, 1], ['Done', 0], ['Cancelled', 0]])('existing task status %j -> skipped %d', (status, skipped) => {
    const result = plan({ leads: [lead('L1', 'sm-rnr')], tasks: [{ id: 'T', data: { leadId: 'L1', status } }] })
    expect(result.report.skipped.hasOpenTask).toBe(skipped)
    expect(docs(result.writes, 'crm_tasks')).toHaveLength(1 - skipped)
  })

  it('final status: no task and no visit even with a followUp rule', () => {
    const result = plan({ leads: [lead('L1', 'sm-lost')] })
    expect(result.writes).toEqual([])
    expect(result.report.skipped.final).toBe(1)
  })

  it('unknown status (no rule) is ignored', () => expect(plan({ leads: [lead('L1', 'sm-mystery')] }).writes).toEqual([]))

  it('due 11:00 IST on the IST day of now (late UTC evening is next IST day)', () => {
    expect(todayEleven(new Date('2026-12-18T05:00:00Z')).toISOString()).toBe('2026-12-18T05:30:00.000Z')
    expect(todayEleven(new Date('2026-12-18T18:29:00Z')).toISOString()).toBe('2026-12-18T05:30:00.000Z')
    expect(todayEleven(new Date('2026-12-18T18:30:00Z')).toISOString()).toBe('2026-12-19T05:30:00.000Z')
  })

  it('task end is 30 minutes after start', () => {
    const [task] = docs(plan({ leads: [lead('L1', 'sm-rnr')] }).writes, 'crm_tasks')
    expect(Date.parse(task.end) - Date.parse(task.start)).toBe(30 * 60000)
  })
})

describe('M5 idempotent', () => {
  it('second run over written visits/tasks writes nothing, even if the task was later closed', () => {
    const leads = [lead('L1', 'sm-fresh-visit-done'), lead('L2', 'sm-rnr')]
    const first = plan({ leads })
    const visits = docs(first.writes, 'crm_visits').map(v => ({ id: v.id, data: v }))
    const tasks = docs(first.writes, 'crm_tasks').map(t => ({ id: t.id, data: { ...t, status: 'Done' } }))
    expect(plan({ leads, visits, tasks }).writes).toEqual([])
  })

  it('ids are deterministic', () => {
    const a = plan({ leads: [lead('L1', 'sm-revisit-done'), lead('L2', 'sm-rnr')] }).writes.map(w => w.update.name)
    const b = plan({ leads: [lead('L1', 'sm-revisit-done'), lead('L2', 'sm-rnr')] }, new Date('2026-12-19T05:00:00Z')).writes.map(w => w.update.name)
    expect(a).toEqual(b)
  })
})
