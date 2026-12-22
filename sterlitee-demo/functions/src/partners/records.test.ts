import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => (b ?? a) as object }
})

const { partnerRecords } = await import('./records')

const run = (email: string, data: unknown) => (partnerRecords as unknown as (r: unknown) => Promise<any>)({ auth: { token: { email, email_verified: true } }, data })
const set = (path: string, value: object) => fake.docs.set(path, value)

beforeEach(() => {
  fake.docs.clear()
  set('allowlist/adm@x.com', { role: 'admin' })
  set('allowlist/acc@x.com', { role: 'accounts' })
  set('allowlist/sales@x.com', { role: 'executive' })
  set('crm_partners/ag-1', { kind: 'agency', name: 'Ads' })
  set('partner_logins/U1', { partnerId: 'ag-1', username: 'asha', name: 'Asha', active: true, sessionsAfter: 5, passwordHash: 'x' })
  set('partner_logins/U2', { partnerId: 'other', username: 'ravi', name: 'Ravi', active: true })
  set('agency_claims/C1', { partnerId: 'ag-1', kind: 'invoice', invoiceNo: 'A1', invoiceDate: '2026-12-01', amountPaise: 100, status: 'billed', billId: 'B1', by: 'x' })
  set('crm_bills/B1', { status: 'open' })
  for (let index = 0; index < 205; index += 1) set(`partner_access_log/L${index}`, { partnerId: 'ag-1', uid: 'U1', username: 'asha', action: 'view', at: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString() })
})

describe('partnerRecords', () => {
  it('returns only the named fields of this partner', async () => {
    const out = await run('adm@x.com', { partnerId: 'ag-1' })
    expect(out.logins).toEqual([{ uid: 'U1', username: 'asha', name: 'Asha', active: true }])
    expect(out.claims).toEqual([{ id: 'C1', kind: 'invoice', invoiceNo: 'A1', invoiceDate: '2026-12-01', amountPaise: 100, description: '', status: 'billed', reason: '', staffNote: '', billStatus: 'open' }])
    expect(out).toMatchObject({ contracts: [], targets: [] })
  })

  it('sends the access log to admins only, newest first and capped', async () => {
    const log = (await run('adm@x.com', { partnerId: 'ag-1' })).accessLog
    expect(log).toHaveLength(200)
    expect(log[0]).toEqual({ at: '2026-12-01T03:24:00.000Z', username: 'asha', action: 'view' })
    expect('accessLog' in await run('acc@x.com', { partnerId: 'ag-1' })).toBe(false)
  })

  it('refuses other roles, unknown partners and bad ids', async () => {
    await expect(run('sales@x.com', { partnerId: 'ag-1' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run('adm@x.com', { partnerId: 'nobody' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(run('adm@x.com', { partnerId: 'a/b' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
