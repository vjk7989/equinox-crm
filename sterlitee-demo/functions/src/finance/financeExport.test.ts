import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { financeExport } = await import('./financeExport')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const run = (email: string, data: unknown) => (financeExport as unknown as Fn)(as(email, { entityId: 'sterlitee-developers-llp', from: '2026-04-01', to: '2027-03-31', ...(data as object) }))
const logs = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('finance_exports/')).map(([, data]) => data)
const ledgerMap = { bankByMode: { NEFT: 'HDFC Bank' }, customerPattern: 'Cust - {name}', vendorPattern: 'Ven - {name}', gstOutput: 'Output GST', gstInput: 'Input GST', tdsPayable: { '194C': 'TDS 194C' }, expenseByHead: { rent: 'Rent' }, refunds: 'Refunds' }

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('shared_documents/crm_settings', { doc: { finance: { ledgerMap } } })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi' }] })
  fake.docs.set('crm_vendors/V1', { name: 'Acme =Ltd' })
  const E = 'sterlitee-developers-llp'
  fake.docs.set('crm_receipts/R1', { entityId: E, number: 'RC-1', customerId: 'C1', amountPaise: 10500000, mode: 'NEFT', reference: 'U1', receivedOn: '2026-06-10', status: 'active', tax: { taxable: 10000000, cgst: 250000, sgst: 250000, igst: 0 } })
  fake.docs.set('crm_receipts/R2', { entityId: E, number: 'RC-2', customerId: 'C1', amountPaise: 500000, mode: 'TDS (26QB)', reference: 'CH1', receivedOn: '2026-06-11', status: 'active' })
  fake.docs.set('crm_receipts/R3', { entityId: E, number: 'RC-3', customerId: 'C1', amountPaise: 700000, mode: 'NEFT', receivedOn: '2026-06-12', status: 'cancelled', cancelledAt: 0, tax: { taxable: 700000, cgst: 0, sgst: 0, igst: 0 } })
  fake.docs.set('crm_receipts/R3x', { entityId: E, number: 'RC-3-R', customerId: 'C1', amountPaise: -700000, mode: 'NEFT', receivedOn: '2026-06-12', status: 'cancelled', reversalOf: 'R3' })
  fake.docs.set('crm_receipts/RO', { entityId: E, number: 'OP-1', customerId: 'C1', amountPaise: 900000, mode: 'NEFT', receivedOn: '2026-05-01', status: 'active', opening: true })
  fake.docs.set('crm_receipts/OTHER', { entityId: 'other', number: 'X-1', customerId: 'C1', amountPaise: 100, mode: 'NEFT', receivedOn: '2026-06-10', status: 'active' })
  fake.docs.set('crm_bills/B1', { entityId: E, number: 'BILL-1', vendorId: 'V1', billDate: '2026-07-01', dueOn: '2026-07-31', headId: 'rent', taxablePaise: 1000000, tax: { cgst: 45000, sgst: 45000, igst: 0 }, tdsSection: '194C', tdsPaise: 10000, netPayablePaise: 1080000, paidPaise: 0, status: 'open' })
  fake.docs.set('crm_bills/B2', { entityId: E, number: 'BILL-2', vendorId: 'V1', billDate: '2026-07-02', dueOn: '2026-07-31', headId: 'rent', taxablePaise: 500, netPayablePaise: 500, status: 'cancelled' })
  fake.docs.set('crm_vendor_payments/P1', { entityId: E, number: 'PAY-1', vendorId: 'V1', amountPaise: 500000, mode: 'NEFT', reference: 'UTR', paidOn: '2026-08-01', status: 'paid' })
  fake.docs.set('crm_commission_payouts/K1', { entityId: E, number: 'COM-1', status: 'paid', paidOn: '2026-09-01', tdsSection: '194H', tdsPaise: 20000 })
})

describe('financeExport', () => {
  it('is role-checked, validates input and logs each export', async () => {
    await expect(run('exe@x.com', { kind: 'tally' })).rejects.toThrow('Not permitted')
    await expect(run('adm@x.com', { kind: 'nope' })).rejects.toThrow('what to export')
    await expect(run('adm@x.com', { kind: 'tally', entityId: 'ghost' })).rejects.toThrow('company')
    await expect(run('adm@x.com', { kind: 'tally', from: '2026-01-01', to: '2027-01-02' })).rejects.toThrow('366')
    await expect(run('adm@x.com', { kind: 'tally', from: '2026-02-30' })).rejects.toThrow('date')
    await expect(run('adm@x.com', { kind: 'tally', from: '2027-01-01', to: '2026-01-01' })).rejects.toThrow('after')
    expect(logs()).toHaveLength(0)
    await run('adm@x.com', { kind: 'tally', from: '2026-01-01', to: '2026-12-31' })
    expect(logs()).toEqual([expect.objectContaining({ kind: 'tally', by: 'adm@x.com', entityId: 'sterlitee-developers-llp', from: '2026-01-01' })])
  })
  it('builds one Tally file for this company only, without opening, TDS or cancelled receipts', async () => {
    const out = await run('adm@x.com', { kind: 'tally' })
    expect(out).toMatchObject({ mime: 'application/xml', filename: expect.stringMatching(/^tally-SDL-2026-04-01-2027-03-31\.xml$/) })
    expect(out.content).toContain('Cust - Ravi')
    expect(out.content).toContain('HDFC Bank')
    expect(out.content).toContain('Ven - Acme')
    expect(out.content).toContain('TDS 194C')
    expect(out.content).toContain('Sterlitee Developers LLP')
    expect(out.content).not.toContain('X-1')
    expect(out.content).not.toContain('OP-1')
    expect(out.content).not.toContain('RC-2')
    expect(out.content).not.toContain('RC-3')
    expect(out.warnings).toEqual([])
  })
  it('lists unmapped ledgers as warnings and leaves those vouchers out', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { ledgerMap: { ...ledgerMap, bankByMode: {} } } } })
    const out = await run('adm@x.com', { kind: 'tally' })
    expect(out.warnings.join('\n')).toContain('bank ledger for mode NEFT')
    expect(out.content).not.toContain('RC-1')
  })
  it('gives no file when a voucher cannot balance', async () => {
    fake.docs.set('crm_receipts/R1', { ...fake.docs.get('crm_receipts/R1'), tax: { taxable: 0, cgst: 20000000, sgst: 0, igst: 0 } })
    await expect(run('adm@x.com', { kind: 'tally' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(logs()).toHaveLength(0)
  })
  it('makes the three Zoho CSVs', async () => {
    const pay = await run('adm@x.com', { kind: 'zoho-payments' })
    expect(pay.content.split('\r\n')).toHaveLength(3)
    expect(pay.content).toContain('RC-1,Ravi,105000.00,NEFT,HDFC Bank,U1')
    const bills = await run('adm@x.com', { kind: 'zoho-bills' })
    expect(bills.content).toContain('BILL-1,Acme =Ltd,')
    expect(bills.content).not.toContain('BILL-2')
    const vendor = await run('adm@x.com', { kind: 'zoho-vendor-payments' })
    expect(vendor.content).toContain('PAY-1')
    expect(vendor.filename).toBe('zoho-vendor-payments-SDL-2026-04-01-2027-03-31.csv')
  })
  it('GST output counts the receipt tax and reverses a cancelled receipt; opening receipts are out', async () => {
    fake.docs.set('crm_receipts/R3', { ...fake.docs.get('crm_receipts/R3'), cancelledAt: Date.parse('2026-06-20T06:00:00Z') })
    const out = await run('adm@x.com', { kind: 'gst-output' })
    const lines = out.content.trim().split('\r\n')
    expect(lines[0]).toBe('Date,Ref,Taxable,CGST,SGST,IGST,Total')
    expect(out.content).toContain('2026-06-10,RC-1,')
    expect(out.content).toContain('2026-06-20,RC-3,"-7,000.00"')
    expect(out.content).not.toContain('OP-1')
    expect(lines[lines.length - 1].startsWith('Total,,')).toBe(true)
  })
  it('GST input, TDS payable (bills and payouts), TDS receivable and payables ageing', async () => {
    expect((await run('adm@x.com', { kind: 'gst-input' })).content).toContain('BILL-1')
    const tds = (await run('adm@x.com', { kind: 'tds-payable' })).content
    expect(tds).toContain('194C')
    expect(tds).toContain('194H')
    const recv = (await run('adm@x.com', { kind: 'tds-receivable' })).content
    expect(recv).toContain('CH1')
    const age = await run('adm@x.com', { kind: 'payables-ageing', to: '2026-10-31' })
    expect(age.content).toContain('Vendor,Not yet due,0-30 days overdue')
    expect(age.content).toContain('"10,800.00"')
  })
})
