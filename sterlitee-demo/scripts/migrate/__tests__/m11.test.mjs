import { describe, expect, it } from 'vitest'
import { buildPlan, disableAccounts, DEAL_ID, LEAD_ID, VISIT_ID } from '../m11-test-data.mjs'

const fixture = () => ({
  leads: [{ id: LEAD_ID, data: { name: 'Just a test' } }, { id: 'L-1', data: { name: 'Real' } }],
  visits: [{ id: VISIT_ID, data: { leadId: LEAD_ID, status: 'Scheduled' } }],
  tasks: [{ id: 'T-1', data: { leadId: LEAD_ID, status: 'Open' } }, { id: 'T-2', data: { leadId: LEAD_ID, status: 'Done' } }, { id: 'T-3', data: { leadId: 'L-1', status: 'Open' } }],
  deals: [{ id: DEAL_ID, data: { customer: 'demo', stage: 'Enquiry' } }],
  access: { doc: {
    users: [{ name: 'Demo', email: 'demo@x.com', roleId: 'executive', status: 'Active' }, { name: 'Real', email: 'r@x.com', roleId: 'executive', status: 'Active' }, ...Array(7).fill(0).map((_, i) => ({ name: `U${i}`, email: `u${i}@x.com`, roleId: 'executive', status: 'Active' })), { name: 'QA tester', email: 'qa@x.com', roleId: 'manager', status: 'Active' }],
    roles: [{ id: 'custom-1', label: 'sales member' }, { id: 'custom-2', label: 'demo' }], overrides: {},
  } },
  dealsDoc: { doc: { added: [{ id: DEAL_ID }, { id: 'D-2' }] } },
})

describe('m11 buildPlan', () => {
  it('lists exactly the planned targets', () => {
    const { report, writes, authDisable } = buildPlan(fixture())
    expect(report.lead.archive).toBe(true)
    expect(report.visit.to).toBe('Cancelled')
    expect(report.tasks).toEqual(['T-1'])
    expect(report.deal.droppedFromAdded).toBe(true)
    expect(report.users.map(u => u.idx)).toEqual([0])
    expect(report.role.id).toBe('custom-2')
    expect(authDisable).toEqual(['demo@x.com'])
    // lead, visit, task, deal, deals doc, access
    expect(writes).toHaveLength(6)
  })
  it('never deletes: lead write is an archive patch', () => {
    const { writes } = buildPlan(fixture())
    expect(writes.every(write => write.update && !write.delete)).toBe(true)
    const lead = writes.find(write => write.update.name.endsWith(`crm_leads/${LEAD_ID}`))
    expect(lead.updateMask.fieldPaths).toEqual(['archived', 'archivedAt', 'archivedBy', 'updatedBy'])
  })
  it('leaves QA alone unless --qa', () => {
    expect(buildPlan(fixture()).report.users.some(u => u.idx === 9)).toBe(false)
    const withQa = buildPlan(fixture(), { qa: true })
    expect(withQa.report.users.map(u => u.idx)).toEqual([0, 9])
    expect(withQa.authDisable).toEqual(['demo@x.com', 'qa@x.com'])
  })
  it('refuses when a target is missing or not test data', () => {
    const a = fixture(); a.leads = a.leads.filter(l => l.id !== LEAD_ID)
    expect(() => buildPlan(a)).toThrow(/refuses/)
    const b = fixture(); b.leads[0].data.name = 'Asha Rao'
    expect(() => buildPlan(b)).toThrow(/refuses/)
    const c = fixture(); c.deals[0].data.customer = 'Real Buyer'
    expect(() => buildPlan(c)).toThrow(/refuses/)
    const d = fixture(); d.access.doc.users[0].name = 'Real'; d.access.doc.users[0].email = 'r2@x.com'
    expect(() => buildPlan(d)).toThrow(/refuses/)
    const e = fixture(); e.access.doc.users[1].roleId = 'custom-2'
    expect(() => buildPlan(e)).toThrow(/in use/)
  })
  it('a re-run on cleaned data writes nothing', () => {
    const f = fixture()
    f.leads[0].data.archived = true; f.visits[0].data.status = 'Cancelled'; f.tasks = []; f.deals[0].data.archived = true
    f.access.doc.users[0].status = 'Deactivated'; f.access.doc.roles = [f.access.doc.roles[0]]; f.dealsDoc = { doc: { added: [] } }
    expect(buildPlan(f).writes).toHaveLength(0)
  })
  it('disableAccounts disables each found account', async () => {
    const calls = []
    const request = async (url, body) => { calls.push([url.split('/').pop(), body]); return url.endsWith('lookup') ? { users: [{ localId: 'u1' }] } : {} }
    expect(await disableAccounts(['demo@x.com'], request)).toBe(1)
    expect(calls[1][1]).toEqual({ localId: 'u1', disableUser: true })
    expect(await disableAccounts([], request)).toBe(0)
  })
})
