import { describe, expect, it } from 'vitest'
import { DEFAULT_LEDGER_MAP, type LedgerMap } from './financeSettingsLib'
import { buildTallyXml, escapeXml, tallyDate, tallyRupees } from './tallyExportLib'

const map: LedgerMap = { ...DEFAULT_LEDGER_MAP, bankByMode: { upi: 'HDFC Bank' }, expenseByHead: { civil: 'Civil Works' } }
const amounts = (xml: string, v: string) => [...v.matchAll(/<AMOUNT>(-?[\d.]+)<\/AMOUNT>/g)].map((m) => Number(m[1])).reduce((s, n) => s + n, 0) + 0 * xml.length

describe('formatting', () => {
  it('rupees 2dp, dates YYYYMMDD, escaping', () => {
    expect(tallyRupees(12_345_600)).toBe('123456.00')
    expect(tallyRupees(5)).toBe('0.05')
    expect(tallyDate('2026-12-21')).toBe('20261221')
    expect(escapeXml(`A&B <"x"> 'y'`)).toBe('A&amp;B &lt;&quot;x&quot;&gt; &apos;y&apos;')
  })
})
describe('buildTallyXml', () => {
  it('receipt: debit bank, credit customer and output GST, balanced', () => {
    const r = buildTallyXml({ receipts: [{ id: 'RC-1', date: '2026-12-21', party: 'A & B', amountPaise: 105_000, mode: 'upi', gstPaise: 5_000 }] }, map)
    expect(r.missing).toEqual([])
    expect(r.count).toBe(1)
    expect(r.xml).toContain('<LEDGERNAME>Customer - A &amp; B</LEDGERNAME><ISDEEMPOSITIVE>No</ISDEEMPOSITIVE><AMOUNT>1000.00</AMOUNT>')
    expect(r.xml).toContain('<LEDGERNAME>HDFC Bank</LEDGERNAME><ISDEEMPOSITIVE>Yes</ISDEEMPOSITIVE><AMOUNT>-1050.00</AMOUNT>')
    expect(r.xml).toContain('<DATE>20261221</DATE>')
    expect(amounts(r.xml, r.xml)).toBe(0)
  })
  it('purchase: head, input GST, vendor net of TDS, TDS payable', () => {
    const r = buildTallyXml({ bills: [{ id: 'B-1', date: '2026-12-01', vendor: 'Acme', headId: 'civil', taxablePaise: 100_000, gstPaise: 18_000, tdsSection: '194C', tdsPaise: 1_000 }] }, map)
    expect(r.missing).toEqual([])
    expect(r.xml).toContain('Civil Works')
    expect(r.xml).toContain('TDS Payable 194C')
    expect(r.xml).toContain('<AMOUNT>1170.00</AMOUNT>')
    expect(amounts(r.xml, r.xml)).toBeCloseTo(0, 6)
  })
  it('payment and refund are Payment vouchers', () => {
    const r = buildTallyXml({ payments: [{ id: 'P-1', date: '2026-12-02', vendor: 'Acme', amountPaise: 500, mode: 'upi' }], refunds: [{ id: 'F-1', date: '2026-12-03', customer: 'Z', amountPaise: 900, mode: 'upi' }] }, map)
    expect(r.count).toBe(2)
    expect(r.xml.match(/VCHTYPE="Payment"/g)).toHaveLength(2)
    expect(r.xml).toContain('Customer Refunds')
  })
  it('unmapped ledgers go to missing[] and the voucher is skipped', () => {
    const r = buildTallyXml({
      receipts: [{ id: 'RC-2', date: '2026-12-21', party: 'X', amountPaise: 100, mode: 'cheque' }],
      bills: [{ id: 'B-2', date: '2026-12-01', vendor: 'V', headId: 'unknown', taxablePaise: 100 }],
    }, map)
    expect(r.count).toBe(0)
    expect(r.xml).not.toContain('VOUCHERNUMBER')
    expect(r.missing).toEqual(['RC-2: bank ledger for mode cheque', 'B-2: expense ledger for head unknown'])
  })
  it('rejects bad money', () => {
    expect(() => buildTallyXml({ payments: [{ id: 'P', date: '2026-12-02', vendor: 'A', amountPaise: 1.5, mode: 'upi' }] }, map)).toThrow()
    expect(() => buildTallyXml({ bills: [{ id: 'B', date: '2026-12-02', vendor: 'A', headId: 'civil', taxablePaise: 100, tdsSection: '194C', tdsPaise: 200 }] }, map)).toThrow()
  })
})
