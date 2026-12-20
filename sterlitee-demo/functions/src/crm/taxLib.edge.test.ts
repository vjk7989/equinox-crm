import { describe, expect, it } from 'vitest'
import { DEFAULT_TDS_SECTIONS } from './financeSettingsLib'
import { gstOnTaxable, splitInclusive, taxForAllocations, tdsOn, type TdsSection } from './taxLib'

// Deterministic PRNG so failures reproduce.
const rng = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648)

describe('gstOnTaxable edges', () => {
  it('odd paise: cgst gets the floor, sgst the extra paise, sum exact', () => {
    const g = gstOnTaxable(10_006, 1800, false) // 1801.08 -> 1801
    expect(g).toEqual({ cgst: 900, sgst: 901, igst: 0, total: 1801 })
    const one = gstOnTaxable(6, 1800, false) // 1.08 -> 1
    expect(one).toEqual({ cgst: 0, sgst: 1, igst: 0, total: 1 })
  })
  it('half-paise rounds up (half-up)', () => {
    expect(gstOnTaxable(50, 100, false).total).toBe(1) // 0.5 -> 1
    expect(gstOnTaxable(49, 100, false).total).toBe(0) // 0.49 -> 0
  })
  it('interstate puts everything in IGST', () => {
    expect(gstOnTaxable(10_006, 1800, true)).toEqual({ cgst: 0, sgst: 0, igst: 1801, total: 1801 })
  })
  it('property: cgst+sgst = total and |cgst-sgst| <= 1 for random amounts', () => {
    const r = rng(7)
    for (let i = 0; i < 5000; i++) {
      const t = Math.floor(r() * 1e10), bp = Math.floor(r() * 2801)
      const g = gstOnTaxable(t, bp, false)
      expect(g.cgst + g.sgst).toBe(g.total)
      expect(g.sgst - g.cgst === 0 || g.sgst - g.cgst === 1).toBe(true)
      expect(Math.abs(g.total - (t * bp) / 10_000)).toBeLessThanOrEqual(0.5)
    }
  })
  it('zero amount and zero rate give zero tax', () => {
    expect(gstOnTaxable(0, 1800, false).total).toBe(0)
    expect(gstOnTaxable(123_456, 0, false)).toEqual({ cgst: 0, sgst: 0, igst: 0, total: 0 })
  })
  it('2800bp (top slab)', () => {
    expect(gstOnTaxable(100, 2800, false)).toEqual({ cgst: 14, sgst: 14, igst: 0, total: 28 })
    expect(gstOnTaxable(1, 2800, false).total).toBe(0) // 0.28 -> 0
    expect(gstOnTaxable(2, 2800, false).total).toBe(1) // 0.56 -> 1
  })
  it('negative, fractional, NaN inputs throw', () => {
    expect(() => gstOnTaxable(-1, 1800, false)).toThrow()
    expect(() => gstOnTaxable(100, -1, false)).toThrow()
    expect(() => gstOnTaxable(100.5, 1800, false)).toThrow()
    expect(() => gstOnTaxable(100, 18.5, false)).toThrow()
    expect(() => gstOnTaxable(Number.NaN, 1800, false)).toThrow()
  })
})

describe('splitInclusive edges', () => {
  it('property: taxable + tax = gross exactly, tax within 1 paise of exclusive recompute', () => {
    const r = rng(42)
    const rates = [0, 1, 100, 500, 1200, 1800, 2800]
    for (let i = 0; i < 10_000; i++) {
      const gross = Math.floor(r() * 1e11)
      const bp = i % 3 === 0 ? Math.floor(r() * 2801) : rates[i % rates.length]
      const s = splitInclusive(gross, bp)
      expect(s.taxablePaise + s.taxPaise).toBe(gross)
      expect(Number.isInteger(s.taxablePaise) && Number.isInteger(s.taxPaise)).toBe(true)
      expect(s.taxablePaise).toBeGreaterThanOrEqual(0)
      expect(Math.abs(gstOnTaxable(s.taxablePaise, bp, false).total - s.taxPaise)).toBeLessThanOrEqual(1)
    }
  })
  it('every gross from 0 to 3000 at 500bp and 2800bp is exact', () => {
    for (const bp of [500, 2800]) for (let g = 0; g <= 3000; g++) {
      const s = splitInclusive(g, bp)
      expect(s.taxablePaise + s.taxPaise).toBe(g)
    }
  })
  it('zero, rate 0, 2800bp', () => {
    expect(splitInclusive(0, 1800)).toEqual({ taxablePaise: 0, taxPaise: 0 })
    expect(splitInclusive(12_345, 0)).toEqual({ taxablePaise: 12_345, taxPaise: 0 })
    expect(splitInclusive(128, 2800)).toEqual({ taxablePaise: 100, taxPaise: 28 })
    expect(splitInclusive(1, 2800)).toEqual({ taxablePaise: 1, taxPaise: 0 })
  })
  it('negative / fractional throw', () => {
    expect(() => splitInclusive(-100, 1800)).toThrow()
    expect(() => splitInclusive(100, -1)).toThrow()
    expect(() => splitInclusive(0.5, 1800)).toThrow()
  })
})

describe('taxForAllocations edges', () => {
  const settings = { byTrack: { ats: { mode: 'exempt' as const }, atb: { mode: 'exclusive' as const, rateBp: 500 } } }
  it('ATS exempt, ATB exclusive on top; odd paise', () => {
    const r = taxForAllocations([{ rowId: 's', amountPaise: 100_001 }, { rowId: 'b', amountPaise: 100_001 }], [{ id: 's', track: 'ats' }, { id: 'b', track: 'atb' }], settings)
    expect(r.lines[0].gst.total).toBe(0)
    expect(r.lines[1].gst).toEqual({ cgst: 2500, sgst: 2500, igst: 0, total: 5000 }) // 5000.05 -> 5000
    expect(r.taxablePaise).toBe(200_002)
    expect(r.grossPaise).toBe(205_002)
    expect(r.gst.cgst + r.gst.sgst).toBe(r.gst.total)
  })
  it('row rule overrides track rule; inclusive keeps gross = amount', () => {
    const r = taxForAllocations([{ rowId: 'b', amountPaise: 105_000 }], [{ id: 'b', track: 'atb', tax: { mode: 'inclusive', rateBp: 500 } }], settings)
    expect(r.taxablePaise).toBe(100_000)
    expect(r.gst.total).toBe(5_000)
    expect(r.grossPaise).toBe(105_000)
  })
  it('no rule at all = exempt; unknown row with no track = exempt', () => {
    const r = taxForAllocations([{ rowId: 'ghost', amountPaise: 999 }], [])
    expect(r.lines[0].mode).toBe('exempt')
    expect(r.gst.total).toBe(0)
    expect(r.grossPaise).toBe(999)
  })
  it('allocation track (advance) uses track rule', () => {
    const r = taxForAllocations([{ rowId: 'advance', amountPaise: 1000, track: 'atb' }], [], settings)
    expect(r.gst.total).toBe(50)
  })
  it('empty allocations give zeros', () => {
    expect(taxForAllocations([], [], settings)).toEqual({ taxablePaise: 0, gst: { cgst: 0, sgst: 0, igst: 0, total: 0 }, grossPaise: 0, lines: [] })
  })
  it('exclusive rule without rate throws; negative allocation throws', () => {
    expect(() => taxForAllocations([{ rowId: 'b', amountPaise: 1 }], [{ id: 'b', tax: { mode: 'exclusive' } }])).toThrow()
    expect(() => taxForAllocations([{ rowId: 'b', amountPaise: -1 }], [{ id: 'b', track: 'atb' }], settings)).toThrow()
  })
  it('property: totals equal the sum of lines', () => {
    const r = rng(3)
    const rows = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, track: (i % 2 ? 'atb' : 'ats') as 'ats' | 'atb' }))
    const allocs = rows.map((x) => ({ rowId: x.id, amountPaise: Math.floor(r() * 1e8) }))
    const res = taxForAllocations(allocs, rows, { ...settings, interState: true })
    expect(res.gst.igst).toBe(res.lines.reduce((s, l) => s + l.gst.igst, 0))
    expect(res.gst.total).toBe(res.gst.igst)
    expect(res.grossPaise).toBe(res.taxablePaise + res.gst.total)
  })
})

describe('tdsOn edges', () => {
  const sections: Record<string, TdsSection> = { '194C': { rateBp: { individual: 100, company: 200 }, singleLimitPaise: 3_000_000, annualLimitPaise: 10_000_000 } }
  it('exactly at the single limit with YTD under annual: 0', () => {
    expect(tdsOn(3_000_000, '194C', 'company', sections, 0)).toBe(0)
  })
  it('one paise over the single limit: taxed on the whole base', () => {
    expect(tdsOn(3_000_001, '194C', 'company', sections, 0)).toBe(60_000)
  })
  it('YTD + base exactly at the annual limit: 0', () => {
    expect(tdsOn(1_000_000, '194C', 'individual', sections, 9_000_000)).toBe(0)
  })
  it('YTD crosses the annual limit mid-bill: whole bill taxed', () => {
    expect(tdsOn(1_000_001, '194C', 'individual', sections, 9_000_000)).toBe(10_000)
    expect(tdsOn(1, '194C', 'individual', sections, 10_000_000)).toBe(0) // 0.01 -> 0
    expect(tdsOn(100, '194C', 'individual', sections, 10_000_000)).toBe(1)
  })
  it('base 0 is never taxed', () => {
    expect(tdsOn(0, '194C', 'company', sections, 50_000_000)).toBe(0)
  })
  it('unknown payee kind: falls back to default, else throws', () => {
    expect(() => tdsOn(5_000_000, '194C', 'huf', sections, 0)).toThrow(/no TDS rate/)
    const withDefault = { '194C': { ...sections['194C'], rateBp: { ...sections['194C'].rateBp, default: 150 } } }
    expect(tdsOn(5_000_000, '194C', 'huf', withDefault, 0)).toBe(75_000)
  })
  it('unknown payee kind under the threshold returns 0 without throwing', () => {
    expect(tdsOn(100, '194C', 'huf', sections, 0)).toBe(0)
  })
  it('unknown section, negative / fractional input throw', () => {
    expect(() => tdsOn(1, '194Z', 'company', sections, 0)).toThrow(/unknown TDS section/)
    expect(() => tdsOn(-1, '194C', 'company', sections, 0)).toThrow()
    expect(() => tdsOn(1, '194C', 'company', sections, -1)).toThrow()
    expect(() => tdsOn(1.5, '194C', 'company', sections, 0)).toThrow()
  })
  it('default 194J (annual-only threshold) is 0 for a small first bill', () => {
    // 194J has no per-payment threshold in law; the default seeds singleLimitPaise 0, which taxes every payment.
    const s = Object.fromEntries(DEFAULT_TDS_SECTIONS.map((x) => [x.id, x]))
    expect(tdsOn(1_000_000, '194J', 'company', s, 0)).toBe(0) // Rs 10,000 with YTD 0, annual limit Rs 50,000
  })
})
