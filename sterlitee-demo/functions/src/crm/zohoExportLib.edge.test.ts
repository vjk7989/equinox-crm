import { describe, expect, it } from 'vitest'
import { DEFAULT_LEDGER_MAP, type LedgerMap } from './financeSettingsLib'
import { istDate } from './moneyLib'
import { zohoBills, zohoCustomerPayments, zohoVendorPayments } from './zohoExportLib'

const map: LedgerMap = { ...DEFAULT_LEDGER_MAP, bankByMode: { upi: 'HDFC Bank' }, expenseByHead: { civil: 'Civil Works' } }

function parseCsv(text: string): string[][] {
  const out: string[][] = []
  let row: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') q = false
      else cell += c
    } else if (c === '"') q = true
    else if (c === ',') { row.push(cell); cell = '' } else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); out.push(row); row = []; cell = ''; i++ } else cell += c
  }
  return out
}

describe('dates', () => {
  it('yyyy-MM-dd from an IST date at midnight', () => {
    const d = istDate(Date.UTC(2027, 2, 31, 18, 30)) // 2027-04-01 00:00 IST
    const rows = parseCsv(zohoCustomerPayments([{ id: 'R', date: d, party: 'P', amountPaise: 1, mode: 'upi' }], map).csv)
    expect(rows[1][0]).toBe('2027-04-01')
    expect(rows[1][0]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
  it('bill due date defaults to bill date', () => {
    const rows = parseCsv(zohoBills([{ id: 'B', date: '2026-12-21', vendor: 'V', headId: 'civil', taxablePaise: 100 }], map).csv)
    expect(rows[1][3]).toBe('2026-12-21')
  })
})

describe('CSV escaping', () => {
  it('commas, quotes and newlines in names and refs round-trip', () => {
    const party = 'Rao, "Sons"\nLtd'
    const r = zohoCustomerPayments([{ id: 'R1', date: '2026-12-21', party, amountPaise: 123_456, mode: 'upi', ref: 'UTR,1"2' }], map)
    expect(parseCsv(r.csv)[1]).toEqual(['2026-12-21', 'R1', party, '1234.56', 'upi', 'HDFC Bank', 'UTR,1"2'])
  })
  it('vendor payments escape too', () => {
    const r = zohoVendorPayments([{ id: 'P1', date: '2026-12-21', vendor: 'A, B', amountPaise: 5, mode: 'upi' }], map)
    expect(parseCsv(r.csv)[1]).toEqual(['2026-12-21', 'P1', 'A, B', '0.05', 'upi', 'HDFC Bank', ''])
  })
  it('formula-injection names are neutralised', () => {
    const r = zohoCustomerPayments([{ id: 'R1', date: '2026-12-21', party: '=HYPERLINK("http://x")', amountPaise: 1, mode: 'upi' }], map)
    expect(parseCsv(r.csv)[1][2].startsWith('=')).toBe(false)
  })
})

describe('amounts', () => {
  it('bill total = taxable + GST; TDS shown separately', () => {
    const rows = parseCsv(zohoBills([{ id: 'B', date: '2026-12-21', vendor: 'V', headId: 'civil', taxablePaise: 100_001, gstPaise: 18_000, tdsSection: '194C', tdsPaise: 1_001 }], map).csv)
    expect(rows[1].slice(5)).toEqual(['1000.01', '180.00', '194C', '10.01', '1180.01'])
  })
  it('fractional paise is rejected, not written as a malformed amount', () => {
    expect(() => zohoCustomerPayments([{ id: 'R', date: '2026-12-21', party: 'P', amountPaise: 150.5, mode: 'upi' }], map)).toThrow()
  })
  it('negative amounts are rejected', () => {
    expect(() => zohoVendorPayments([{ id: 'P', date: '2026-12-21', vendor: 'V', amountPaise: -100, mode: 'upi' }], map)).toThrow()
  })
})

describe('missing mappings', () => {
  it('unmapped bank / head rows are skipped and reported', () => {
    const p = zohoCustomerPayments([{ id: 'R1', date: '2026-12-21', party: 'P', amountPaise: 1, mode: 'cheque' }, { id: 'R2', date: '2026-12-21', party: 'P', amountPaise: 1, mode: 'upi' }], map)
    expect(p.missing).toEqual(['R1: bank ledger for mode cheque'])
    expect(p.count).toBe(1)
    expect(parseCsv(p.csv)).toHaveLength(2)
    const b = zohoBills([{ id: 'B1', date: '2026-12-21', vendor: 'V', headId: 'steel', taxablePaise: 1 }], map)
    expect(b).toMatchObject({ count: 0, missing: ['B1: expense ledger for head steel'] })
    const v = zohoVendorPayments([{ id: 'P1', date: '2026-12-21', vendor: 'V', amountPaise: 1, mode: 'cash' }], map)
    expect(v).toMatchObject({ count: 0, missing: ['P1: bank ledger for mode cash'] })
  })
  it('empty input gives header only', () => {
    const r = zohoVendorPayments([], map)
    expect(r).toMatchObject({ count: 0, missing: [] })
    expect(r.csv).toBe('Payment Date,Payment Number,Vendor Name,Amount,Payment Mode,Paid Through,Reference#\r\n')
  })
  it('a mode named like an Object prototype key is not treated as mapped', () => {
    const r = zohoCustomerPayments([{ id: 'R', date: '2026-12-21', party: 'P', amountPaise: 1, mode: 'constructor' }], map)
    expect(r.count).toBe(0)
  })
})
