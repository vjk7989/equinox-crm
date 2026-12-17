import type { TaxRegime } from './types'

export type PtSlab = { from: number; to?: number; amount: number; febAmount?: number }
export type TaxSlab = { from: number; to?: number; rate: number }
export type StatutoryConfig = {
  epf: { rate: number; wageCap: number; epsRate: number; epsWageCap: number }
  esi: { employeeRate: number; employerRate: number; grossLimit: number }
  ptSlabs: PtSlab[]
  tds: { newSlabs: TaxSlab[]; oldSlabs: TaxSlab[]; stdDeductionNew: number; stdDeductionOld: number; rebateLimitNew: number; rebateMaxNew: number; rebateLimitOld: number; rebateMaxOld: number; cess: number }
}

// Defaults only; the accountant confirms them and HR Settings overrides them.
export const DEFAULT_STATUTORY: StatutoryConfig = {
  epf: { rate: 0.12, wageCap: 15000, epsRate: 0.0833, epsWageCap: 15000 },
  esi: { employeeRate: 0.0075, employerRate: 0.0325, grossLimit: 21000 },
  ptSlabs: [{ from: 0, to: 24999, amount: 0 }, { from: 25000, amount: 200, febAmount: 300 }],
  tds: {
    newSlabs: [{ from: 0, to: 400000, rate: 0 }, { from: 400000, to: 800000, rate: 0.05 }, { from: 800000, to: 1200000, rate: 0.1 }, { from: 1200000, to: 1600000, rate: 0.15 }, { from: 1600000, to: 2000000, rate: 0.2 }, { from: 2000000, to: 2400000, rate: 0.25 }, { from: 2400000, rate: 0.3 }],
    oldSlabs: [{ from: 0, to: 250000, rate: 0 }, { from: 250000, to: 500000, rate: 0.05 }, { from: 500000, to: 1000000, rate: 0.2 }, { from: 1000000, rate: 0.3 }],
    stdDeductionNew: 75000, stdDeductionOld: 50000, rebateLimitNew: 1200000, rebateMaxNew: 60000, rebateLimitOld: 500000, rebateMaxOld: 12500, cess: 0.04,
  },
}

export type EpfResult = { wage: number; employee: number; eps: number; employerEpf: number; employerTotal: number }

// 12% of earned basic capped at the wage ceiling; the employer's 12% splits into EPS (capped) and the EPF difference.
export function epf(earnedBasic: number, cfg: StatutoryConfig['epf'] = DEFAULT_STATUTORY.epf): EpfResult {
  const wage = Math.max(0, Math.min(earnedBasic, cfg.wageCap))
  const employee = Math.round(wage * cfg.rate)
  const eps = Math.min(Math.round(Math.min(wage, cfg.epsWageCap) * cfg.epsRate), Math.round(cfg.epsWageCap * cfg.epsRate))
  return { wage, employee, eps, employerEpf: employee - eps, employerTotal: employee }
}

// Contribution periods run Apr-Sep and Oct-Mar; the first month of a period.
export function esiPeriodStart(month: string): string {
  const [year, m] = month.split('-').map(Number)
  if (m >= 4 && m <= 9) return `${year}-04`
  return m >= 10 ? `${year}-10` : `${year - 1}-10`
}

export type EsiResult = { eligible: boolean; wages: number; employee: number; employer: number }

// Coverage is fixed by the gross at the start of the period (eligibilityGross) and holds even if pay later passes the limit.
export function esi(gross: number, cfg: StatutoryConfig['esi'] = DEFAULT_STATUTORY.esi, eligibilityGross = gross): EsiResult {
  if (eligibilityGross > cfg.grossLimit || gross <= 0) return { eligible: false, wages: 0, employee: 0, employer: 0 }
  return { eligible: true, wages: gross, employee: Math.ceil(gross * cfg.employeeRate - 1e-9), employer: Math.ceil(gross * cfg.employerRate - 1e-9) }
}

export function professionalTax(gross: number, month: string, slabs: PtSlab[] = DEFAULT_STATUTORY.ptSlabs): number {
  const slab = slabs.find(item => gross >= item.from && (item.to === undefined || gross <= item.to))
  if (!slab) return 0
  return month.endsWith('-02') && slab.febAmount !== undefined ? slab.febAmount : slab.amount
}

const slabTax = (taxable: number, slabs: TaxSlab[]) => slabs.reduce((sum, slab) => sum + Math.max(0, Math.min(taxable, slab.to ?? Infinity) - slab.from) * slab.rate, 0)

export type TdsInput = { annualProjected: number; regime: TaxRegime; slabs?: StatutoryConfig['tds']; ytdTds: number; monthsLeft: number; declarations?: number }
export type TdsResult = { taxable: number; annualTax: number; monthly: number }

// Annual tax on projected pay, then what is still due spread over the months left (current month included).
export function tds({ annualProjected, regime, slabs = DEFAULT_STATUTORY.tds, ytdTds, monthsLeft, declarations = 0 }: TdsInput): TdsResult {
  const isNew = regime === 'new'
  const taxable = Math.max(0, annualProjected - (isNew ? slabs.stdDeductionNew : slabs.stdDeductionOld) - (isNew ? 0 : Math.max(0, declarations)))
  let tax = slabTax(taxable, isNew ? slabs.newSlabs : slabs.oldSlabs)
  const limit = isNew ? slabs.rebateLimitNew : slabs.rebateLimitOld
  if (taxable <= limit) tax = Math.max(0, tax - (isNew ? slabs.rebateMaxNew : slabs.rebateMaxOld))
  else if (isNew) tax = Math.min(tax, taxable - limit) // marginal relief just above the rebate limit
  const annualTax = Math.round(tax * (1 + slabs.cess))
  return { taxable, annualTax, monthly: Math.max(0, Math.round((annualTax - ytdTds) / Math.max(1, monthsLeft))) }
}
