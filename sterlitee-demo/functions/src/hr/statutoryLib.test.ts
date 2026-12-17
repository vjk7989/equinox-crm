import { describe, expect, it } from 'vitest'
import { DEFAULT_STATUTORY, epf, esi, esiPeriodStart, professionalTax, tds } from './statutoryLib'

// annualProjected for a target taxable income under the new regime (standard deduction 75,000).
const fromTaxableNew = (taxable: number) => taxable + 75000

describe('EPF (12% of earned basic, wage cap 15,000; EPS 8.33% capped)', () => {
  it('basic 15,000 -> EE 1,800; EPS 1,250 (1,249.5 rounded); ER EPF 550', () => {
    expect(epf(15000)).toEqual({ wage: 15000, employee: 1800, eps: 1250, employerEpf: 550, employerTotal: 1800 })
  })

  it('basic 14,999 -> EE 1,800 (1,799.88); EPS 1,249; ER EPF 551', () => {
    expect(epf(14999)).toEqual({ wage: 14999, employee: 1800, eps: 1249, employerEpf: 551, employerTotal: 1800 })
  })

  it('basic 40,000 is capped like 15,000', () => {
    expect(epf(40000)).toEqual(epf(15000))
  })

  it('basic 10,000 -> EE 1,200; EPS 833; ER EPF 367', () => {
    expect(epf(10000)).toEqual({ wage: 10000, employee: 1200, eps: 833, employerEpf: 367, employerTotal: 1200 })
  })

  it('EPS never exceeds 1,250 even with a higher EPF wage cap', () => {
    const result = epf(30000, { ...DEFAULT_STATUTORY.epf, wageCap: 30000 })
    expect(result).toEqual({ wage: 30000, employee: 3600, eps: 1250, employerEpf: 2350, employerTotal: 3600 })
  })

  it('zero or negative basic -> all zero', () => {
    expect(epf(0)).toEqual({ wage: 0, employee: 0, eps: 0, employerEpf: 0, employerTotal: 0 })
    expect(epf(-500)).toEqual({ wage: 0, employee: 0, eps: 0, employerEpf: 0, employerTotal: 0 })
  })
})

describe('ESI (0.75% / 3.25%, gross <= 21,000, rounded up)', () => {
  it('gross 21,000 -> eligible; EE 158 (157.5 up); ER 683 (682.5 up)', () => {
    expect(esi(21000)).toEqual({ eligible: true, wages: 21000, employee: 158, employer: 683 })
  })

  it('gross 21,001 -> not eligible', () => {
    expect(esi(21001)).toEqual({ eligible: false, wages: 0, employee: 0, employer: 0 })
  })

  it('gross 20,000 -> EE 150 and ER 650 exactly (no spurious round-up)', () => {
    expect(esi(20000)).toEqual({ eligible: true, wages: 20000, employee: 150, employer: 650 })
  })

  it('gross 15,000 -> EE 113 (112.5 up); ER 488 (487.5 up)', () => {
    expect(esi(15000)).toMatchObject({ employee: 113, employer: 488 })
  })

  it('period eligibility: covered at 20,000 at period start stays covered at 22,000 (EE 165, ER 715)', () => {
    expect(esi(22000, DEFAULT_STATUTORY.esi, 20000)).toEqual({ eligible: true, wages: 22000, employee: 165, employer: 715 })
  })

  it('period eligibility: not covered at 21,500 at period start stays out at 20,000', () => {
    expect(esi(20000, DEFAULT_STATUTORY.esi, 21500).eligible).toBe(false)
  })

  it('zero gross -> not eligible', () => {
    expect(esi(0).eligible).toBe(false)
  })

  it.each([
    ['2026-04', '2026-04'],
    ['2026-09', '2026-04'],
    ['2026-10', '2026-10'],
    ['2026-12', '2026-10'],
    ['2027-01', '2026-10'],
    ['2027-03', '2026-10'],
  ])('contribution period of %s starts %s', (month, start) => {
    expect(esiPeriodStart(month)).toBe(start)
  })
})

describe('Karnataka professional tax', () => {
  it.each([
    [24999, '2026-03', 0],
    [25000, '2026-03', 200],
    [100000, '2026-12', 200],
    [25000, '2027-02', 300],
    [24999, '2027-02', 0],
    [0, '2026-04', 0],
  ])('gross %i in %s -> %i', (gross, month, amount) => {
    expect(professionalTax(gross, month)).toBe(amount)
  })

  it('a gross between slabs (24,999.5) matches no slab -> 0', () => {
    expect(professionalTax(24999.5, '2026-03')).toBe(0)
  })
})

describe('TDS new regime (FY 2025-26 slabs, 75k standard deduction, 87A up to 12L, 4% cess)', () => {
  const run = (taxable: number, ytdTds = 0, monthsLeft = 12) => tds({ annualProjected: fromTaxableNew(taxable), regime: 'new', ytdTds, monthsLeft })

  it('taxable 12,00,000 -> slab tax 60,000 fully rebated -> 0', () => {
    expect(run(1200000)).toEqual({ taxable: 1200000, annualTax: 0, monthly: 0 })
  })

  it('taxable 12,10,000 -> slab 61,500, marginal relief caps at 10,000, +4% cess = 10,400; 867/month', () => {
    expect(run(1210000)).toEqual({ taxable: 1210000, annualTax: 10400, monthly: 867 })
  })

  it('taxable 12,70,000 -> slab 70,500 vs excess 70,000 -> 70,000 + cess = 72,800', () => {
    expect(run(1270000).annualTax).toBe(72800)
  })

  it('taxable 13,00,000 -> slab 75,000 (relief no longer applies) + cess = 78,000', () => {
    expect(run(1300000).annualTax).toBe(78000)
  })

  it('taxable 20,00,000 -> 2,00,000 + cess = 2,08,000', () => {
    expect(run(2000000).annualTax).toBe(208000)
  })

  it('taxable 25,00,000 -> 3,30,000 + cess = 3,43,200 (30% band)', () => {
    expect(run(2500000).annualTax).toBe(343200)
  })

  it('monthly = (annual - YTD TDS) / months left: (2,08,000 - 50,000) / 4 = 39,500', () => {
    expect(run(2000000, 50000, 4).monthly).toBe(39500)
  })

  it('YTD above the annual tax -> monthly 0, never negative', () => {
    expect(run(1300000, 100000, 3).monthly).toBe(0)
  })

  it('0 months left is treated as 1', () => {
    expect(run(1300000, 0, 0).monthly).toBe(78000)
  })

  it('projected income below the standard deduction -> taxable 0', () => {
    expect(tds({ annualProjected: 50000, regime: 'new', ytdTds: 0, monthsLeft: 12 })).toEqual({ taxable: 0, annualTax: 0, monthly: 0 })
  })

  it('declarations do not reduce new-regime taxable income', () => {
    expect(tds({ annualProjected: 1375000, regime: 'new', ytdTds: 0, monthsLeft: 12, declarations: 150000 }).taxable).toBe(1300000)
  })
})

describe('TDS old regime (50k standard deduction, declarations, 87A up to 5L)', () => {
  it('10,00,000 - 50,000 - 1,50,000 declarations = 8,00,000 taxable -> 72,500 + cess = 75,400', () => {
    expect(tds({ annualProjected: 1000000, regime: 'old', ytdTds: 0, monthsLeft: 12, declarations: 150000 })).toEqual({ taxable: 800000, annualTax: 75400, monthly: 6283 })
  })

  it('taxable exactly 5,00,000 -> 12,500 fully rebated -> 0', () => {
    expect(tds({ annualProjected: 550000, regime: 'old', ytdTds: 0, monthsLeft: 12 }).annualTax).toBe(0)
  })

  it('taxable 5,00,001 -> no rebate and no marginal relief -> 13,000', () => {
    expect(tds({ annualProjected: 550001, regime: 'old', ytdTds: 0, monthsLeft: 12 }).annualTax).toBe(13000)
  })

  it('negative declarations are ignored', () => {
    expect(tds({ annualProjected: 1000000, regime: 'old', ytdTds: 0, monthsLeft: 12, declarations: -200000 }).taxable).toBe(950000)
  })
})
