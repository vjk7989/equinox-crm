import { describe, expect, it } from 'vitest'
import { DEFAULT_LEDGER_MAP, type LedgerMap } from './financeSettingsLib'
import { istDate } from './moneyLib'
import { buildTallyXml, ledgerFromPattern, tallyDate, tallyRupees, type ExportBill, type ExportPayment, type ExportReceipt, type ExportRefund } from './tallyExportLib'

const rng = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648)
const map: LedgerMap = { ...DEFAULT_LEDGER_MAP, bankByMode: { upi: 'HDFC Bank', cash: 'Cash' }, expenseByHead: { civil: 'Civil Works' } }

// Rupee string -> integer paise without float maths.
const toPaise = (s: string): number => {
  const neg = s.startsWith('-'), [w, f] = s.replace('-', '').split('.')
  return (neg ? -1 : 1) * (Number(w) * 100 + Number(f))
}
const vouchers = (xml: string) => [...xml.matchAll(/<VOUCHER [\s\S]*?<\/VOUCHER>/g)].map((m) => m[0])
const amounts = (v: string) => [...v.matchAll(/<AMOUNT>([^<]*)<\/AMOUNT>/g)].map((m) => m[1])

describe('tallyRupees / tallyDate', () => {
  it('2-decimal rupees from paise, both sides of each digit boundary', () => {
    expect([0, 1, 9, 10, 99, 100, 101, 1_000_00, 123_456_789_012].map(tallyRupees)).toEqual(['0.00', '0.01', '0.09', '0.10', '0.99', '1.00', '1.01', '1000.00', '1234567890.12'])
    expect([-1, -100, -12_345].map(tallyRupees)).toEqual(['-0.01', '-1.00', '-123.45'])
  })
  it('YYYYMMDD at IST midnight', () => {
    const midnightIst = Date.UTC(2026, 11, 31, 18, 30) // 2027-01-01 00:00 IST
    expect(tallyDate(istDate(midnightIst))).toBe('20270101')
    expect(tallyDate(istDate(midnightIst - 1))).toBe('20261231')
    expect(tallyDate('2027-04-01')).toBe('20270401')
  })
  it('voucher DATE uses the IST date string', () => {
    const r = buildTallyXml({ receipts: [{ id: 'R', date: istDate(Date.UTC(2027, 2, 31, 18, 30)), party: 'P', amountPaise: 100, mode: 'upi' }] }, map)
    expect(r.xml).toContain('<DATE>20270401</DATE>')
  })
})

describe('XML escaping', () => {
  it('& < > and quotes in party, vendor, voucher number, company and ref', () => {
    const r = buildTallyXml({
      company: `Sterlite & "Co" <Pvt>`,
      receipts: [{ id: `R<1>&"2"`, date: '2026-12-21', party: `O'Brien & <Sons> "Ltd"`, amountPaise: 100, mode: 'upi', ref: 'a&b' }],
      bills: [{ id: 'B1', date: '2026-12-21', vendor: 'M&M <Steel>', headId: 'civil', taxablePaise: 100 }],
    }, map)
    expect(r.count).toBe(2)
    expect(r.xml).toContain('<SVCURRENTCOMPANY>Sterlite &amp; &quot;Co&quot; &lt;Pvt&gt;</SVCURRENTCOMPANY>')
    expect(r.xml).toContain('<VOUCHERNUMBER>R&lt;1&gt;&amp;&quot;2&quot;</VOUCHERNUMBER>')
    expect(r.xml).toContain('<LEDGERNAME>Customer - O&apos;Brien &amp; &lt;Sons&gt; &quot;Ltd&quot;</LEDGERNAME>')
    expect(r.xml).toContain('<LEDGERNAME>Vendor - M&amp;M &lt;Steel&gt;</LEDGERNAME>')
    expect(r.xml).toContain('<NARRATION>Receipt a&amp;b from O&apos;Brien &amp; &lt;Sons&gt; &quot;Ltd&quot;</NARRATION>')
    // No raw & / < left inside text nodes.
    const text = r.xml.replace(/<[^>]+>/g, '')
    expect(/&(?!amp;|lt;|gt;|quot;|apos;)/.test(text)).toBe(false)
  })
  it('a party name with $ replacement tokens keeps its literal ledger name', () => {
    // String.replace treats $& $$ $` $' in the replacement as patterns.
    expect(ledgerFromPattern('Customer - {name}', 'A $& B')).toBe('Customer - A $& B')
    expect(ledgerFromPattern('Customer - {name}', 'Rs$$ Traders')).toBe('Customer - Rs$$ Traders')
  })
  it('empty pattern means unmapped', () => {
    const r = buildTallyXml({ receipts: [{ id: 'R', date: '2026-12-21', party: 'P', amountPaise: 1, mode: 'upi' }] }, { ...map, customerPattern: '' })
    expect(r.count).toBe(0)
    expect(r.missing).toEqual(['R: customer ledger'])
  })
})

describe('balance', () => {
  it('every voucher balances to the paise across many random vouchers', () => {
    const r = rng(9)
    const n = (max: number) => Math.floor(r() * max)
    const receipts: ExportReceipt[] = [], bills: ExportBill[] = [], payments: ExportPayment[] = [], refunds: ExportRefund[] = []
    for (let i = 0; i < 300; i++) {
      const amt = 1 + n(1e10)
      receipts.push({ id: `R${i}`, date: '2026-12-21', party: `P${i}`, amountPaise: amt, mode: i % 2 ? 'upi' : 'cash', gstPaise: i % 3 ? n(amt) : undefined })
      const taxable = n(1e10), gst = i % 2 ? n(taxable) : 0
      bills.push({ id: `B${i}`, date: '2026-12-21', vendor: `V${i}`, headId: 'civil', taxablePaise: taxable, gstPaise: gst, tdsSection: '194C', tdsPaise: i % 4 ? n(taxable + gst) : 0 })
      payments.push({ id: `PY${i}`, date: '2026-12-21', vendor: `V${i}`, amountPaise: n(1e10), mode: 'upi' })
      refunds.push({ id: `F${i}`, date: '2026-12-21', customer: `C${i}`, amountPaise: n(1e10), mode: 'cash' })
    }
    const res = buildTallyXml({ receipts, bills, payments, refunds }, map)
    expect(res.missing).toEqual([])
    expect(res.count).toBe(1200)
    const vs = vouchers(res.xml)
    expect(vs).toHaveLength(1200)
    for (const v of vs) {
      const a = amounts(v)
      for (const s of a) expect(s).toMatch(/^-?\d+\.\d{2}$/)
      expect(a.reduce((s, x) => s + toPaise(x), 0)).toBe(0)
    }
  })
  it('debits carry ISDEEMPOSITIVE Yes with negative amounts, credits No with positive', () => {
    const res = buildTallyXml({ bills: [{ id: 'B', date: '2026-12-21', vendor: 'V', headId: 'civil', taxablePaise: 100_001, gstPaise: 18_000, tdsSection: '194C', tdsPaise: 1_001 }] }, map)
    for (const m of res.xml.matchAll(/<ISDEEMPOSITIVE>(Yes|No)<\/ISDEEMPOSITIVE><AMOUNT>([^<]*)<\/AMOUNT>/g)) expect(m[1] === 'Yes').toBe(m[2].startsWith('-'))
    expect(res.xml).toContain('<LEDGERNAME>Vendor - V</LEDGERNAME><ISDEEMPOSITIVE>No</ISDEEMPOSITIVE><AMOUNT>1170.00</AMOUNT>')
  })
  it('TDS exactly equal to the bill is allowed; one paise more throws', () => {
    const b = { id: 'B', date: '2026-12-21', vendor: 'V', headId: 'civil', taxablePaise: 100, gstPaise: 18, tdsSection: '194C' }
    expect(buildTallyXml({ bills: [{ ...b, tdsPaise: 118 }] }, map).count).toBe(1)
    expect(() => buildTallyXml({ bills: [{ ...b, tdsPaise: 119 }] }, map)).toThrow(/TDS exceeds/)
  })
  it('receipt GST larger than the receipt amount is rejected', () => {
    // Otherwise the customer line becomes a debit and the voucher "balances" with nonsense.
    expect(() => buildTallyXml({ receipts: [{ id: 'R', date: '2026-12-21', party: 'P', amountPaise: 100, mode: 'upi', gstPaise: 101 }] }, map)).toThrow()
  })
  it('negative / fractional amounts throw', () => {
    expect(() => buildTallyXml({ payments: [{ id: 'P', date: '2026-12-21', vendor: 'V', amountPaise: -1, mode: 'upi' }] }, map)).toThrow()
    expect(() => buildTallyXml({ refunds: [{ id: 'F', date: '2026-12-21', customer: 'C', amountPaise: 1.5, mode: 'upi' }] }, map)).toThrow()
  })
})

describe('missing ledgers', () => {
  it('unmapped bank mode, head, TDS section and GST ledger: voucher skipped, reported, never guessed', () => {
    const res = buildTallyXml({
      receipts: [
        { id: 'R1', date: '2026-12-21', party: 'P', amountPaise: 100, mode: 'neft' },
        { id: 'R2', date: '2026-12-21', party: 'P', amountPaise: 100, mode: 'upi', gstPaise: 5 },
        { id: 'R3', date: '2026-12-21', party: 'P', amountPaise: 100, mode: 'upi' },
      ],
      bills: [
        { id: 'B1', date: '2026-12-21', vendor: 'V', headId: 'electrical', taxablePaise: 100 },
        { id: 'B2', date: '2026-12-21', vendor: 'V', headId: 'civil', taxablePaise: 100, tdsPaise: 1 },
        { id: 'B3', date: '2026-12-21', vendor: 'V', headId: 'civil', taxablePaise: 100, tdsSection: '194Z', tdsPaise: 1 },
      ],
      refunds: [{ id: 'F1', date: '2026-12-21', customer: 'C', amountPaise: 100, mode: 'upi' }],
    }, { ...map, gstOutput: '', refunds: '' })
    expect(res.count).toBe(1)
    expect(res.missing).toEqual([
      'R1: bank ledger for mode neft',
      'R2: output GST ledger',
      'B1: expense ledger for head electrical',
      'B2: TDS payable ledger for no section',
      'B3: TDS payable ledger for 194Z',
      'F1: refunds ledger',
    ])
    expect(vouchers(res.xml)).toHaveLength(1)
    expect(res.xml).toContain('<VOUCHERNUMBER>R3</VOUCHERNUMBER>')
    expect(res.xml).not.toContain('electrical')
  })
  it('GST/TDS ledgers not required when the amounts are zero', () => {
    const res = buildTallyXml({ receipts: [{ id: 'R', date: '2026-12-21', party: 'P', amountPaise: 100, mode: 'upi', gstPaise: 0 }], bills: [{ id: 'B', date: '2026-12-21', vendor: 'V', headId: 'civil', taxablePaise: 100, tdsPaise: 0 }] }, { ...map, gstOutput: '', tdsPayable: {} })
    expect(res.missing).toEqual([])
    expect(res.count).toBe(2)
  })
  it('empty input: valid envelope, no vouchers', () => {
    const res = buildTallyXml({}, map)
    expect(res).toMatchObject({ count: 0, missing: [] })
    expect(res.xml).toContain('<REQUESTDATA></REQUESTDATA>')
  })
})
