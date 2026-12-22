import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../marketing/mktFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../marketing/mktFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => (b ?? a) as object }
})

const { partnerRanking } = await import('./ranking')

const run = (email: string, data: unknown) => (partnerRanking as unknown as (r: unknown) => Promise<any>)({ auth: { token: { email, email_verified: true } }, data })
const set = (path: string, value: object) => fake.docs.set(path, value)

beforeEach(() => {
  fake.docs.clear()
  set('allowlist/adm@x.com', { role: 'admin' })
  set('allowlist/sales@x.com', { role: 'sales' })
  set('shared_documents/crm_settings', { doc: { lists: { channelPartners: [{ id: 'c-aaa111', label: 'Asha Realty', active: true }, { id: 'c-bbb222', label: 'Ravi Homes', active: true }] } } })
  set('crm_partners/c-aaa111', { kind: 'cp', name: 'Asha Realty', listItemId: 'c-aaa111' })
  const lead = (id: string, patch: object) => set(`crm_leads/${id}`, { created: '2026-11-05T05:00:00Z', ...patch })
  lead('L1', { partner: 'c-aaa111' })
  lead('L2', { partner: ' asha  realty ', project: 'P1' })
  lead('L3', { partner: 'c-aaa111' })
  set('lead_partners/L3', { partner: 'c-bbb222' })
  lead('L4', { partner: 'c-aaa111', archived: true })
  lead('L5', { partner: '' })
  lead('L6', { partner: 'c-aaa111', created: '2026-09-05T05:00:00Z' })
  set('crm_visits/V1', { leadId: 'L3', status: 'Completed' })
  set('crm_visits/V2', { leadId: 'L1', status: 'Scheduled' })
  const commission = (id: string, patch: object) => set(`crm_commissions/${id}`, { partnerId: 'c-aaa111', kind: 'accrual', status: 'eligible', accruedOn: '2026-11-20', accruedPaise: 1000, projectId: 'P1', ...patch })
  commission('C1', {})
  commission('C2', { kind: 'clawback', accruedPaise: 300, accruedOn: '2026-12-02' })
  commission('C3', { status: 'reversed' })
  commission('CF-pay1', { kind: 'clawback', accruedPaise: 50 })
  commission('C4', { accruedOn: '2026-10-30' })
})

describe('partnerRanking', () => {
  it('counts each verified partner for the period', async () => {
    const out = await run('adm@x.com', { from: '2026-11', to: '2026-12' })
    expect(out.totals).toEqual({ leads: 3, visits: 1, bookings: 0, commissionPaise: 700 })
    expect(out.months).toEqual([
      { month: '2026-11', leads: 3, visits: 1, bookings: 0, commissionPaise: 1000 },
      { month: '2026-12', leads: 0, visits: 0, bookings: 0, commissionPaise: -300 },
    ])
    expect(out.partners).toEqual([
      { partnerId: 'c-bbb222', name: 'Ravi Homes', leads: 1, visits: 1, bookings: 0, commissionPaise: 0 },
      { partnerId: 'c-aaa111', name: 'Asha Realty', leads: 2, visits: 0, bookings: 0, commissionPaise: 700 },
    ])
  })

  it('narrows to a project', async () => {
    const out = await run('adm@x.com', { from: '2026-11', to: '2026-11', projectId: 'P1' })
    expect(out.totals).toEqual({ leads: 1, visits: 0, bookings: 0, commissionPaise: 1000 })
  })

  it('is for the commission desk only and checks the range', async () => {
    await expect(run('sales@x.com', { from: '2026-11', to: '2026-11' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run('adm@x.com', { from: '2026-12', to: '2026-11' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
