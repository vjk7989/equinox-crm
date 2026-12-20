import { describe, expect, it } from 'vitest'
import { gstOnTaxable, splitInclusive, taxForAllocations, tdsOn, type TdsSection } from './taxLib'

describe('gstOnTaxable', () => {
  it('splits intra-state into cgst+sgst that add up exactly', () => {
    const g = gstOnTaxable(10_001, 1800, false)
    expect(g.total).toBe(1800)
    expect(g.cgst + g.sgst).toBe(g.total)
    expect(g.igst).toBe(0)
  })
  it('odd totals keep the extra paisa on sgst', () => {
    const g = gstOnTaxable(100, 500, false)
    expect(g).toEqual({ cgst: 2, sgst: 3, igst: 0, total: 5 })
  })
  it('inter-state is all igst', () => {
    expect(gstOnTaxable(100_000, 1800, true)).toEqual({ cgst: 0, sgst: 0, igst: 18_000, total: 18_000 })
  })
  it('rejects non-integer and negative', () => {
    expect(() => gstOnTaxable(1.5, 1800, false)).toThrow()
    expect(() => gstOnTaxable(-1, 1800, false)).toThrow()
    expect(() => gstOnTaxable(1, -1, false)).toThrow()
  })
})

describe('splitInclusive', () => {
  it('taxable + tax = gross', () => {
    for (const gross of [1, 99, 11_800, 123_457, 9_999_999]) {
      const s = splitInclusive(gross, 1800)
      expect(s.taxablePaise + s.taxPaise).toBe(gross)
    }
    expect(splitInclusive(11_800, 1800)).toEqual({ taxablePaise: 10_000, taxPaise: 1_800 })
  })
})

describe('taxForAllocations', () => {
  const rows = [
    { id: 'land', track: 'ats' as const },
    { id: 'build', track: 'atb' as const },
    { id: 'build-incl', track: 'atb' as const, tax: { mode: 'inclusive' as const, rateBp: 1800 } },
  ]
  const settings = { byTrack: { atb: { mode: 'exclusive' as const, rateBp: 500 } } }
  it('land exempt, construction taxed on top', () => {
    const r = taxForAllocations([{ rowId: 'land', amountPaise: 100_000 }, { rowId: 'build', amountPaise: 100_000 }], rows, settings)
    expect(r.gst.total).toBe(5_000)
    expect(r.taxablePaise).toBe(200_000)
    expect(r.grossPaise).toBe(205_000)
    expect(r.lines[0].mode).toBe('exempt')
  })
  it('row rule overrides track rule; inclusive keeps gross', () => {
    const r = taxForAllocations([{ rowId: 'build-incl', amountPaise: 11_800 }], rows, settings)
    expect(r.taxablePaise).toBe(10_000)
    expect(r.gst.total).toBe(1_800)
    expect(r.grossPaise).toBe(11_800)
  })
  it('no rule means exempt; inter-state uses igst', () => {
    expect(taxForAllocations([{ rowId: 'land', amountPaise: 500 }], rows).gst.total).toBe(0)
    const r = taxForAllocations([{ rowId: 'build', amountPaise: 100_000 }], rows, { ...settings, interState: true })
    expect(r.gst.igst).toBe(5_000)
  })
  it('rejects bad amounts and missing rate', () => {
    expect(() => taxForAllocations([{ rowId: 'build', amountPaise: 1.5 }], rows, settings)).toThrow()
    expect(() => taxForAllocations([{ rowId: 'build', amountPaise: 5 }], rows, { byTrack: { atb: { mode: 'exclusive' } } })).toThrow()
  })
})

describe('tdsOn', () => {
  const sections: Record<string, TdsSection> = {
    '194C': { rateBp: { individual: 100, company: 200, default: 200 }, singleLimitPaise: 3_000_000, annualLimitPaise: 10_000_000 },
  }
  it('0 below single and annual limits', () => {
    expect(tdsOn(3_000_000, '194C', 'individual', sections, 0)).toBe(0)
  })
  it('deducts when single limit exceeded, rate by payee kind', () => {
    expect(tdsOn(4_000_000, '194C', 'individual', sections, 0)).toBe(40_000)
    expect(tdsOn(4_000_000, '194C', 'company', sections, 0)).toBe(80_000)
    expect(tdsOn(4_000_000, '194C', 'firm', sections, 0)).toBe(80_000)
  })
  it('deducts when annual limit crossed', () => {
    expect(tdsOn(2_000_000, '194C', 'individual', sections, 8_500_000)).toBe(20_000)
    expect(tdsOn(2_000_000, '194C', 'individual', sections, 7_000_000)).toBe(0)
  })
  it('throws on unknown section, bad input', () => {
    expect(() => tdsOn(1, 'x', 'individual', sections, 0)).toThrow()
    expect(() => tdsOn(-1, '194C', 'individual', sections, 0)).toThrow()
    expect(() => tdsOn(1, '194C', 'individual', sections, 0.5)).toThrow()
  })
})
