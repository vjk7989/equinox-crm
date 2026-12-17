import { describe, expect, it } from 'vitest'
import { computePayslip, runTotals, type Advance, type Claim, type SalaryStructure, type Ytd } from './payrollLib'
import { DEFAULT_STATUTORY } from './statutoryLib'

const SETTINGS = { statutory: DEFAULT_STATUTORY }
const FULL = { calendarDays: 30, paidDays: 30, lopDays: 0 }
const YTD: Ytd = { gross: 0, tds: 0, monthsLeft: 12 }
// Gross 50,000 = Basic 25,000 + HRA 10,000 + Special 15,000.
const STD: SalaryStructure = { basic: 25000, hra: 10000, allowances: [{ name: 'Special allowance', amount: 15000 }], epf: true, esi: true, pt: true, tds: true }
const NEW = { id: 'EMP-1', regime: 'new' as const }

const slip = (overrides: { structure?: SalaryStructure; summary?: typeof FULL; claims?: Claim[]; advances?: Advance[]; ytd?: Ytd; month?: string; employee?: typeof NEW | { id: string; regime?: 'new' | 'old' }; settings?: typeof SETTINGS } = {}) =>
  computePayslip(overrides.employee ?? NEW, overrides.structure ?? STD, overrides.summary ?? FULL, overrides.claims ?? [], overrides.advances ?? [], overrides.settings ?? SETTINGS, overrides.ytd ?? YTD, overrides.month ?? '2026-04')
const amount = (lines: { name: string; amount: number }[], name: string) => lines.find(line => line.name === name)?.amount

describe('computePayslip: earnings and pro-rata', () => {
  it('full month 50,000: EPF 1,800 + PT 200; no ESI (over 21k); TDS 0 (5.25L taxable is rebated) -> net 48,000', () => {
    const result = slip()
    expect(result.gross).toBe(50000)
    expect(result.deductions).toEqual([{ name: 'EPF', amount: 1800 }, { name: 'Professional tax', amount: 200 }])
    expect(result.net).toBe(48000)
    expect(result.tdsTaxable).toBe(525000)
    expect(result.employer).toMatchObject({ epf: 550, eps: 1250, esi: 0 })
  })

  it('LOP 3 of 30 days: 27/30 of each component -> gross 45,000; EPF still 1,800 (basic 22,500 over the cap)', () => {
    const result = slip({ summary: { calendarDays: 30, paidDays: 27, lopDays: 3 } })
    expect(result.earnings).toEqual([{ name: 'Basic', amount: 22500 }, { name: 'HRA', amount: 9000 }, { name: 'Special allowance', amount: 13500 }])
    expect(result.gross).toBe(45000)
    expect([result.paidDays, result.lopDays, result.calendarDays]).toEqual([27, 3, 30])
    expect(amount(result.deductions, 'EPF')).toBe(1800)
  })

  it('pro-rata 20 of 31 days rounds each line: basic 16,129, HRA 6,452, special 9,677 -> gross 32,258', () => {
    const result = slip({ summary: { calendarDays: 31, paidDays: 20, lopDays: 11 } })
    expect(result.earnings.map(line => line.amount)).toEqual([16129, 6452, 9677])
    expect(result.gross).toBe(32258)
    expect(result.basicEarned).toBe(16129)
  })

  it('0 paid days drops zero earnings lines; gross 0, net 0', () => {
    const result = slip({ summary: { calendarDays: 30, paidDays: 0, lopDays: 30 } })
    expect(result.earnings).toEqual([])
    expect([result.gross, result.net, result.totalDeductions]).toEqual([0, 0, 0])
  })

  it('0 calendar days pays nothing instead of dividing by zero', () => {
    expect(slip({ summary: { calendarDays: 0, paidDays: 0, lopDays: 0 } }).gross).toBe(0)
  })

  it('negative paid days are treated as 0', () => {
    expect(slip({ summary: { calendarDays: 30, paidDays: -2, lopDays: 32 } }).gross).toBe(0)
  })
})

describe('computePayslip: statutory toggles', () => {
  // Gross 18,000 = Basic 9,000 + HRA 3,600 + Special 5,400.
  const LOW: SalaryStructure = { basic: 9000, hra: 3600, allowances: [{ name: 'Special allowance', amount: 5400 }], epf: true, esi: true, pt: true, tds: true }

  it('gross 18,000: EPF 1,080, ESI 135, PT 0 (under 25k), TDS 0; employer EPS 750, ER EPF 330, ESI 585', () => {
    const result = slip({ structure: LOW })
    expect(result.deductions).toEqual([{ name: 'EPF', amount: 1080 }, { name: 'ESI', amount: 135 }])
    expect(result.employer).toMatchObject({ epf: 330, eps: 750, esi: 585 })
    expect(result.net).toBe(18000 - 1080 - 135)
  })

  it('ESI coverage uses the period-start gross: 22,000 now but 20,000 at period start -> ESI 165', () => {
    const structure: SalaryStructure = { basic: 11000, hra: 4400, allowances: [{ name: 'Special allowance', amount: 6600 }], epf: false, esi: true, pt: false, tds: false }
    expect(amount(slip({ structure, ytd: { ...YTD, esiPeriodGross: 20000 } }).deductions, 'ESI')).toBe(165)
    expect(amount(slip({ structure }).deductions, 'ESI')).toBeUndefined()
  })

  it('February PT is 300', () => {
    expect(amount(slip({ month: '2027-02' }).deductions, 'Professional tax')).toBe(300)
  })

  it('every statutory flag off -> no deductions and zero employer cost', () => {
    const result = slip({ structure: { ...STD, epf: false, esi: false, pt: false, tds: false } })
    expect(result.deductions).toEqual([])
    expect(result.net).toBe(50000)
    expect(result.employer).toEqual({ epf: 0, eps: 0, esi: 0, edli: 0 }) // no PF: no EDLI either way
    expect(result.tdsTaxable).toBe(0)
  })

  it('TDS on 1,50,000/month in April: projected 18L, taxable 17.25L -> 1,45,000 + cess = 1,50,800 -> 12,567/month', () => {
    const structure: SalaryStructure = { basic: 75000, hra: 30000, allowances: [{ name: 'Special allowance', amount: 45000 }], epf: true, esi: false, pt: true, tds: true }
    const result = slip({ structure })
    expect(result.tdsTaxable).toBe(1725000)
    expect(amount(result.deductions, 'TDS')).toBe(12567)
  })

  it('TDS later in the year projects YTD gross + this month x months left and subtracts YTD TDS', () => {
    const structure: SalaryStructure = { basic: 75000, hra: 30000, allowances: [{ name: 'Special allowance', amount: 45000 }], epf: false, esi: false, pt: false, tds: true }
    // Oct: 6 months paid 9L, 6 left incl. Oct -> projected 18L, 1,50,800 annual; 6 x 12,567 = 75,402 already paid -> (1,50,800 - 75,402) / 6 = 12,566
    const result = slip({ structure, ytd: { gross: 900000, tds: 75402, monthsLeft: 6 }, month: '2026-10' })
    expect(result.tdsTaxable).toBe(1725000)
    expect(amount(result.deductions, 'TDS')).toBe(12566)
  })

  it('old regime employee uses declarations', () => {
    const structure: SalaryStructure = { ...STD, epf: false, esi: false, pt: false, declarations: 150000 }
    // 6L projected - 50k std - 1.5L = 4L taxable -> 7,500 rebated -> 0
    const result = slip({ structure, employee: { id: 'EMP-2', regime: 'old' } })
    expect(result.tdsTaxable).toBe(400000)
    expect(amount(result.deductions, 'TDS')).toBeUndefined()
  })

  it('a missing regime defaults to new', () => {
    const structure: SalaryStructure = { ...STD, epf: false, esi: false, pt: false, declarations: 150000 }
    expect(slip({ structure, employee: { id: 'EMP-3' } }).tdsTaxable).toBe(525000)
  })
})

describe('computePayslip: reimbursements and advances', () => {
  it('a 5,000 reimbursement is paid on top, untaxed: same gross, PT and TDS base; net +5,000', () => {
    const plain = slip()
    const withClaim = slip({ claims: [{ id: 'c1', description: 'Fuel', amount: 5000 }] })
    expect(withClaim.gross).toBe(plain.gross)
    expect(withClaim.tdsTaxable).toBe(plain.tdsTaxable)
    expect(withClaim.deductions).toEqual(plain.deductions)
    expect(withClaim.reimbursements).toEqual([{ name: 'Fuel', amount: 5000, ref: 'c1' }])
    expect(withClaim.reimbursementTotal).toBe(5000)
    expect(withClaim.net).toBe(plain.net + 5000)
  })

  it('zero or negative claims are dropped; a blank description becomes "Reimbursement"', () => {
    const result = slip({ claims: [{ id: 'a', description: '', amount: 300 }, { id: 'b', description: 'Bad', amount: 0 }, { id: 'c', description: 'Neg', amount: -50 }] })
    expect(result.reimbursements).toEqual([{ name: 'Reimbursement', amount: 300, ref: 'a' }])
  })

  it('advance recovery is the instalment, capped at the outstanding amount: 5,000 instalment on 3,000 owed -> 3,000', () => {
    const result = slip({ advances: [{ id: 'adv1', outstanding: 3000, instalment: 5000 }] })
    expect(result.advanceRecoveries).toEqual([{ id: 'adv1', amount: 3000 }])
    expect(result.deductions[result.deductions.length - 1]).toEqual({ name: 'Advance recovery', amount: 3000, ref: 'adv1' })
    expect(result.carryForward).toBe(0)
    expect(result.net).toBe(45000)
  })

  it('advance with 20,000 outstanding recovers one 5,000 instalment', () => {
    expect(slip({ advances: [{ id: 'adv1', outstanding: 20000, instalment: 5000 }] }).advanceRecoveries).toEqual([{ id: 'adv1', amount: 5000 }])
  })

  it('net never goes below 0: basic 10,000 at 3/30 days = 1,000 - EPF 120 leaves 880 for a 5,000 instalment -> 880 recovered, 4,120 carried, net 0', () => {
    const structure: SalaryStructure = { basic: 10000, hra: 0, allowances: [], epf: true, esi: false, pt: false, tds: false }
    const result = slip({ structure, summary: { calendarDays: 30, paidDays: 3, lopDays: 27 }, advances: [{ id: 'adv1', outstanding: 10000, instalment: 5000 }] })
    expect(result.gross).toBe(1000)
    expect(result.advanceRecoveries).toEqual([{ id: 'adv1', amount: 880 }])
    expect(result.carryForward).toBe(4120)
    expect(result.net).toBe(0)
  })

  it('advances are recovered in order until pay runs out; a later one gets nothing', () => {
    const structure: SalaryStructure = { basic: 6000, hra: 0, allowances: [], epf: false, esi: false, pt: false, tds: false }
    const result = slip({ structure, advances: [{ id: 'a', outstanding: 4000, instalment: 4000 }, { id: 'b', outstanding: 5000, instalment: 3000 }] })
    expect(result.advanceRecoveries).toEqual([{ id: 'a', amount: 4000 }, { id: 'b', amount: 2000 }])
    expect(result.carryForward).toBe(1000)
    expect(result.net).toBe(0)
  })

  it('statutory deductions above pay: net 0 and the shortfall is carried forward', () => {
    const settings = { statutory: { ...DEFAULT_STATUTORY, ptSlabs: [{ from: 0, amount: 200 }] } }
    const structure: SalaryStructure = { basic: 3000, hra: 0, allowances: [], epf: false, esi: false, pt: true, tds: false }
    const result = slip({ structure, settings, summary: { calendarDays: 30, paidDays: 1, lopDays: 29 } })
    expect(result.gross).toBe(100)
    expect(result.net).toBe(0)
    expect(result.carryForward).toBe(100)
  })

  it('reimbursements count toward room for advance recovery', () => {
    const structure: SalaryStructure = { basic: 1000, hra: 0, allowances: [], epf: false, esi: false, pt: false, tds: false }
    const result = slip({ structure, claims: [{ id: 'c', description: 'Fuel', amount: 2000 }], advances: [{ id: 'a', outstanding: 5000, instalment: 5000 }] })
    expect(result.advanceRecoveries).toEqual([{ id: 'a', amount: 3000 }])
    expect(result.net).toBe(0)
  })
})

describe('runTotals', () => {
  it('sums two slips line by line', () => {
    const a = slip()
    const b = slip({ structure: { basic: 9000, hra: 3600, allowances: [{ name: 'Special allowance', amount: 5400 }], epf: true, esi: true, pt: true, tds: true }, claims: [{ id: 'c', description: 'Fuel', amount: 700 }] })
    expect(runTotals([a, b])).toEqual({
      count: 2, gross: 68000, reimbursements: 700, deductions: 1800 + 200 + 1080 + 135, net: 48000 + 18000 + 700 - 1215,
      epf: 2880, esi: 135, pt: 200, tds: 0, employerContribution: 550 + 1250 + 330 + 750 + 585,
    })
  })

  it('an empty run is all zeros', () => {
    expect(runTotals([])).toEqual({ count: 0, gross: 0, reimbursements: 0, deductions: 0, net: 0, epf: 0, esi: 0, pt: 0, tds: 0, employerContribution: 0 })
  })
})

describe('computePayslip: one-off incentives', () => {
  type Bases = { enabled: boolean; label: string; inEsi: boolean; inPt: boolean; inTds: boolean; inPf: boolean }
  const BASES: Bases = { enabled: true, label: 'Incentive', inEsi: true, inPt: true, inTds: true, inPf: false }
  const withOneOffs = (oneOffs: { name: string; amount: number; ref?: string }[], bases: Partial<Bases> = {}, extra: { structure?: SalaryStructure; ytd?: Ytd; month?: string } = {}) =>
    computePayslip(NEW, extra.structure ?? STD, FULL, [], [], { statutory: DEFAULT_STATUTORY, incentives: { ...BASES, ...bases } }, extra.ytd ?? YTD, extra.month ?? '2026-04', oneOffs)
  // Small salary so ESI applies: gross 18,000 = Basic 12,000 + HRA 6,000.
  const SMALL: SalaryStructure = { basic: 12000, hra: 6000, allowances: [], epf: true, esi: true, pt: true, tds: true }

  it('no incentives → identical to the call without one-offs (empty list, zero and negative amounts)', () => {
    const base = slip()
    expect(withOneOffs([])).toEqual(base)
    expect(withOneOffs([{ name: 'Incentive', amount: 0 }, { name: 'Incentive', amount: -500 }])).toEqual(base)
  })

  it('adds the incentive as an earning line (with its ref) and to gross and net', () => {
    const result = withOneOffs([{ name: 'Sales incentive', amount: 10000, ref: 'R1' }])
    expect(result.earnings.at(-1)).toEqual({ name: 'Sales incentive', amount: 10000, ref: 'R1' })
    expect(result.gross).toBe(60000)
  })

  it('inPf: EPF stays on basic by default; included when inPf (cap still applies)', () => {
    const lowBasic: SalaryStructure = { ...SMALL, basic: 8000 }
    expect(amount(withOneOffs([{ name: 'I', amount: 5000 }], {}, { structure: lowBasic }).deductions, 'EPF')).toBe(960)
    expect(amount(withOneOffs([{ name: 'I', amount: 5000 }], { inPf: true }, { structure: lowBasic }).deductions, 'EPF')).toBe(1560)
    expect(amount(withOneOffs([{ name: 'I', amount: 50000 }], { inPf: true }, { structure: lowBasic }).deductions, 'EPF')).toBe(1800)
  })

  it('inEsi: ESI is charged on the incentive too when included, not when excluded', () => {
    const included = withOneOffs([{ name: 'I', amount: 2000 }], { inEsi: true }, { structure: SMALL })
    const excluded = withOneOffs([{ name: 'I', amount: 2000 }], { inEsi: false }, { structure: SMALL })
    expect(amount(included.deductions, 'ESI')).toBe(Math.ceil(20000 * 0.0075))
    expect(amount(excluded.deductions, 'ESI')).toBe(Math.ceil(18000 * 0.0075))
  })

  it('ESI eligibility is decided on regular gross: an incentive pushing gross over 21,000 keeps ESI', () => {
    const result = withOneOffs([{ name: 'I', amount: 10000 }], { inEsi: true }, { structure: SMALL })
    expect(amount(result.deductions, 'ESI')).toBe(Math.ceil(28000 * 0.0075))
  })

  it('inPt: the PT slab uses regular gross unless the incentive is included', () => {
    expect(amount(withOneOffs([{ name: 'I', amount: 10000 }], { inPt: false }, { structure: SMALL }).deductions, 'Professional tax')).toBeUndefined()
    expect(amount(withOneOffs([{ name: 'I', amount: 10000 }], { inPt: true }, { structure: SMALL }).deductions, 'Professional tax')).toBe(200)
  })

  it('inTds: the projection counts the incentive once (not times months left); excluded leaves TDS unchanged', () => {
    const rich: SalaryStructure = { basic: 100000, hra: 40000, allowances: [], epf: false, esi: false, pt: false, tds: true }
    const none = withOneOffs([], {}, { structure: rich })
    const counted = withOneOffs([{ name: 'I', amount: 120000 }], { inTds: true }, { structure: rich })
    const skipped = withOneOffs([{ name: 'I', amount: 120000 }], { inTds: false }, { structure: rich })
    expect(counted.tdsTaxable - none.tdsTaxable).toBe(120000)
    expect(skipped.tdsTaxable).toBe(none.tdsTaxable)
    expect(amount(skipped.deductions, 'TDS')).toBe(amount(none.deductions, 'TDS'))
    expect(amount(counted.deductions, 'TDS')!).toBeGreaterThan(amount(none.deductions, 'TDS')!)
  })

  it('without incentive settings the defaults include ESI/PT/TDS and exclude PF', () => {
    const result = computePayslip(NEW, SMALL, FULL, [], [], SETTINGS, YTD, '2026-04', [{ name: 'I', amount: 2000 }])
    expect(amount(result.deductions, 'ESI')).toBe(Math.ceil(20000 * 0.0075))
    expect(amount(result.deductions, 'EPF')).toBe(1440)
  })
})
