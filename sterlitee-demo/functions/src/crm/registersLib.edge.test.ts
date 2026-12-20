import { describe, expect, it } from 'vitest'
import { istDate } from './moneyLib'
import { csvText, fyOf, fyPeriod, gstCsv, gstInput, gstOutput, inPeriod, quarterOf, tdsPayable, tdsReceivable, type RegReceipt } from './registersLib'

const rng = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648)
const tax = { taxablePaise: 100_001, cgst: 2_501, sgst: 2_500, igst: 0 }

// Minimal RFC 4180 parser so escaping is checked by round trip.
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

describe('gstOutput cancellation month', () => {
  const receipts: RegReceipt[] = [{ id: 'R1', date: '2026-11-30', cancelledOn: '2026-12-01', tax }]
  it('receipt month shows only the positive row', () => {
    const r = gstOutput(receipts, { from: '2026-11-01', to: '2026-11-30' })
    expect(r.rows).toHaveLength(1)
    expect(r.totals.totalPaise).toBe(5_001)
  })
  it('cancellation month shows only the negative row', () => {
    const r = gstOutput(receipts, { from: '2026-12-01', to: '2026-12-31' })
    expect(r.rows).toEqual([{ date: '2026-12-01', ref: 'R1', taxablePaise: -100_001, cgst: -2_501, sgst: -2_500, igst: -0, totalPaise: -5_001 }])
    expect(r.totals.taxablePaise).toBe(-100_001)
  })
  it('a period spanning both nets to zero', () => {
    const r = gstOutput(receipts, fyPeriod('2026-27'))
    expect(r.rows).toHaveLength(2)
    expect(r.totals).toEqual({ taxablePaise: 0, cgst: 0, sgst: 0, igst: 0, totalPaise: 0 })
  })
  it('cancellation across the FY boundary lands in the next FY', () => {
    const rs: RegReceipt[] = [{ id: 'R2', date: '2027-03-31', cancelledOn: '2027-04-01', tax }]
    expect(gstOutput(rs, fyPeriod('2026-27')).totals.totalPaise).toBe(5_001)
    expect(gstOutput(rs, fyPeriod('2027-28')).totals.totalPaise).toBe(-5_001)
  })
  it('receipts without a tax snapshot are skipped', () => {
    expect(gstOutput([{ id: 'X', date: '2026-12-01' }]).rows).toEqual([])
  })
  it('fractional tax throws', () => {
    expect(() => gstOutput([{ id: 'X', date: '2026-12-01', tax: { ...tax, cgst: 1.5 } }])).toThrow()
  })
})

describe('IST FY / quarter edges', () => {
  it('FY flips on 1 April', () => {
    expect([fyOf('2027-03-31'), fyOf('2027-04-01'), fyOf('2026-01-01'), fyOf('2099-04-01'), fyOf('2100-03-31')]).toEqual(['2026-27', '2027-28', '2025-26', '2099-00', '2099-00'])
  })
  it('quarter boundaries on both sides', () => {
    const d = ['2026-03-31', '2026-04-01', '2026-06-30', '2026-07-01', '2026-09-30', '2026-10-01', '2026-12-31', '2027-01-01']
    expect(d.map(quarterOf)).toEqual(['Q4', 'Q1', 'Q1', 'Q2', 'Q2', 'Q3', 'Q3', 'Q4'])
  })
  it('IST midnight: 18:30Z on 31 Mar is already the new FY', () => {
    const atMidnightIst = Date.UTC(2027, 2, 31, 18, 30)
    expect(fyOf(istDate(atMidnightIst))).toBe('2027-28')
    expect(fyOf(istDate(atMidnightIst - 1))).toBe('2026-27')
    expect(quarterOf(istDate(atMidnightIst))).toBe('Q1')
  })
  it('fyPeriod inclusive ends; bad FY throws', () => {
    const p = fyPeriod('2026-27')
    expect(inPeriod('2026-04-01', p) && inPeriod('2027-03-31', p)).toBe(true)
    expect(inPeriod('2026-03-31', p) || inPeriod('2027-04-01', p)).toBe(false)
    expect(() => fyPeriod('2026')).toThrow()
    expect(() => fyPeriod('26-27')).toThrow()
  })
})

describe('tdsPayable', () => {
  it('groups by FY, quarter and section; FY boundary splits rows', () => {
    const rows = tdsPayable(
      [{ id: 'B1', date: '2027-03-31', tdsSection: '194C', tdsPaise: 100 }, { id: 'B2', date: '2027-04-01', tdsSection: '194C', tdsPaise: 200 }],
      [{ id: 'P1', date: '2027-03-01', tdsSection: '194C', tdsPaise: 7 }, { id: 'P2', date: '2027-03-01', tdsSection: '194H', tdsPaise: 9 }],
    )
    expect(rows).toEqual([
      { fy: '2026-27', quarter: 'Q4', section: '194C', tdsPaise: 107, count: 2 },
      { fy: '2026-27', quarter: 'Q4', section: '194H', tdsPaise: 9, count: 1 },
      { fy: '2027-28', quarter: 'Q1', section: '194C', tdsPaise: 200, count: 1 },
    ])
  })
  it('zero TDS or missing section skipped; fractional throws', () => {
    expect(tdsPayable([{ id: 'B', date: '2026-05-01', tdsSection: '194C', tdsPaise: 0 }, { id: 'C', date: '2026-05-01', tdsPaise: 5 }], [])).toEqual([])
    expect(() => tdsPayable([{ id: 'B', date: '2026-05-01', tdsSection: '194C', tdsPaise: 0.5 }], [])).toThrow()
  })
})

describe('tdsReceivable', () => {
  it('needs a challan; is26QB false excluded; period inclusive', () => {
    const r = tdsReceivable([
      { id: 'A', date: '2026-04-01', tdsPaise: 100, challan: 'C1' },
      { id: 'B', date: '2026-04-02', tdsPaise: 200 },
      { id: 'C', date: '2026-04-03', tdsPaise: 300, challan: 'C3', is26QB: false },
      { id: 'D', date: '2026-04-04', tdsPaise: 400, challan: '' },
    ], { from: '2026-04-01', to: '2026-04-04' })
    expect(r.rows.map((x) => x.id)).toEqual(['A'])
    expect(r.totalPaise).toBe(100)
  })
})

describe('totals exact', () => {
  it('random input register: totals equal the row sums, total = cgst+sgst+igst', () => {
    const r = rng(5)
    const bills = Array.from({ length: 2000 }, (_, i) => {
      const t = Math.floor(r() * 1e9), g = Math.floor(t * 0.18)
      return { id: `B${i}`, date: '2026-06-15', gst: i % 2 ? { taxablePaise: t, cgst: Math.floor(g / 2), sgst: g - Math.floor(g / 2), igst: 0 } : { taxablePaise: t, cgst: 0, sgst: 0, igst: g } }
    })
    const reg = gstInput(bills)
    const sum = (k: 'taxablePaise' | 'cgst' | 'sgst' | 'igst' | 'totalPaise') => reg.rows.reduce((s, x) => s + x[k], 0)
    expect(reg.totals).toEqual({ taxablePaise: sum('taxablePaise'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'), totalPaise: sum('totalPaise') })
    expect(reg.totals.totalPaise).toBe(reg.totals.cgst + reg.totals.sgst + reg.totals.igst)
    expect(Number.isSafeInteger(reg.totals.taxablePaise)).toBe(true)
  })
  it('gstCsv total row is exact and negative rows formatted', () => {
    const csv = gstCsv(gstOutput([{ id: 'R1', date: '2026-11-30', cancelledOn: '2026-12-01', tax }], { from: '2026-12-01' }))
    const rows = parseCsv(csv)
    expect(rows[1]).toEqual(['2026-12-01', 'R1', '-1,000.01', '-25.01', '-25.00', '0.00', '-50.01'])
    expect(rows[2]).toEqual(['Total', '', '-1,000.01', '-25.01', '-25.00', '0.00', '-50.01'])
  })
})

describe('CSV escaping', () => {
  it('commas, quotes, CR/LF round-trip', () => {
    const nasty = ['a,b', 'say "hi"', 'line1\nline2', 'cr\r\nlf', '', 'plain']
    const csv = csvText(['h1', 'h,2'], [nasty])
    expect(parseCsv(csv)).toEqual([['h1', 'h,2'], nasty])
    expect(csv.endsWith('\r\n')).toBe(true)
  })
  it('numbers written as-is', () => {
    expect(csvText(['n'], [[0], [-12]])).toBe('n\r\n0\r\n-12\r\n')
  })
  it('formula-injection text cells (=, +, -, @) are neutralised', () => {
    // Exports are opened in Excel by the accountant; a leading = + - @ in a ref/name runs as a formula.
    for (const bad of ['=HYPERLINK("http://x","y")', '+1+cmd', '-2+3', '@SUM(A1)']) {
      const cell = parseCsv(csvText(['ref'], [[bad]]))[1][0]
      expect(/^[=+\-@]/.test(cell), `cell ${JSON.stringify(cell)}`).toBe(false)
    }
  })
  it('formula-injection through a register ref (gstCsv)', () => {
    const csv = gstCsv(gstInput([{ id: '=cmd|"/c calc"!A1', date: '2026-06-01', gst: tax }]))
    const ref = parseCsv(csv)[1][1]
    expect(ref.startsWith('=')).toBe(false)
  })
})
