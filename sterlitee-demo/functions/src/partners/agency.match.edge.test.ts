import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as kit from './portalKit.testutil'
import { NOW, call, docs, row } from './portalKit.testutil'

vi.mock('firebase-admin/auth', async () => (await import('./portalKit.testutil')).authMock)
vi.mock('firebase-admin/firestore', async () => (await import('./portalKit.testutil')).firestoreMock)
const agency = await import('./agency')
const { billCreate } = await import('../finance/bills')

const ACCOUNTS = 'acc@x.com'
const heads = { projectId: 'regal', departmentId: 'Construction', headId: 'Materials', gstRateBp: 1800 }
const claim = async (invoiceNo: string) => (await call(agency.agencyClaimSave, ACCOUNTS, { partnerId: 'ag-1', invoiceNo, invoiceDate: '2026-12-01', amountPaise: 1_000_000 })).id as string
const bill = (id: string, extra: object = {}) => call(agency.agencyClaimBill, ACCOUNTS, { id, ...heads, ...extra })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  kit.start()
  docs.set('crm_vendors/V1', { name: 'V1', state: 'Karnataka', termsDays: 30, payeeKind: 'company', archived: false })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('agency claims and purchase order rules', () => {
  it('are billed when every kind needs an order, while a typed bill is refused', async () => {
    docs.set('procurement_settings/main', { poRequiredKinds: ['bill', 'expense'] })
    const made = await bill(await claim('AH-1'))
    expect(made.billStatus).toBe('open')
    const stored = row(`crm_bills/${made.billId}`)
    for (const key of ['poId', 'grnIds', 'matchStatus', 'hold', 'fromClaim', 'duplicateOf']) expect(stored).not.toHaveProperty(key)
    await expect(call(billCreate, ACCOUNTS, { ...heads, vendorId: 'V1', vendorBillNo: 'T-1', billDate: '2026-12-02', taxable: 10, fromClaim: true })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('do not pass an order or receipts through from the caller', async () => {
    const made = await bill(await claim('AH-1'), { poId: 'po1', grnIds: ['g1'] })
    expect(row(`crm_bills/${made.billId}`)).not.toHaveProperty('poId')
  })
  it('are still billed, held, when they repeat another bill and duplicates are held', async () => {
    docs.set('procurement_settings/main', { holdDuplicates: true })
    await bill(await claim('AH-1'))
    const id = await claim('AH-2')
    const made = await bill(id)
    expect(row(`crm_bills/${made.billId}`)).toMatchObject({ status: 'open', hold: true })
    expect(row(`agency_claims/${id}`)).toMatchObject({ status: 'billed', billId: made.billId })
  })
})
