import { describe, expect, it } from 'vitest'
import { DEFAULT_LEDGER_MAP, type LedgerMap } from './financeSettingsLib'
import { zohoBills, zohoCustomerPayments, zohoVendorPayments } from './zohoExportLib'

const map: LedgerMap = { ...DEFAULT_LEDGER_MAP, bankByMode: { upi: 'HDFC Bank' }, expenseByHead: { civil: 'Civil Works' } }

describe('zoho exports', () => {
  it('customer payments', () => {
    const r = zohoCustomerPayments([{ id: 'RC-1', date: '2026-12-21', party: 'A, B', amountPaise: 123_450, mode: 'upi', ref: 'U1' }, { id: 'RC-2', date: '2026-12-21', party: 'C', amountPaise: 1, mode: 'cash' }], map)
    expect(r.csv.split('\r\n')[1]).toBe('2026-12-21,RC-1,"A, B",1234.50,upi,HDFC Bank,U1')
    expect(r.count).toBe(1)
    expect(r.missing).toEqual(['RC-2: bank ledger for mode cash'])
  })
  it('bills', () => {
    const r = zohoBills([{ id: 'B-1', date: '2026-12-01', dueDate: '2026-12-31', vendor: 'Acme', headId: 'civil', taxablePaise: 100_000, gstPaise: 18_000, tdsSection: '194C', tdsPaise: 1_000 }, { id: 'B-2', date: '2026-12-01', vendor: 'V', headId: 'zz', taxablePaise: 1 }], map)
    expect(r.csv.split('\r\n')[1]).toBe('2026-12-01,B-1,Acme,2026-12-31,Civil Works,1000.00,180.00,194C,10.00,1180.00')
    expect(r.missing).toEqual(['B-2: expense ledger for head zz'])
  })
  it('vendor payments', () => {
    const r = zohoVendorPayments([{ id: 'P-1', date: '2026-12-02', vendor: 'Acme', amountPaise: 500, mode: 'upi' }], map)
    expect(r.csv).toBe('Payment Date,Payment Number,Vendor Name,Amount,Payment Mode,Paid Through,Reference#\r\n2026-12-02,P-1,Acme,5.00,upi,HDFC Bank,\r\n')
    expect(r.missing).toEqual([])
  })
})
