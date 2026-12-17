import { DEFAULT_STATUTORY, epf, esi, esiPeriodStart, professionalTax, tds, type StatutoryConfig } from './statutoryLib'
import type { Employee } from './types'

export type SalaryStructure = {
  basic: number // monthly, full month
  hra: number
  allowances: { name: string; amount: number }[]
  epf: boolean
  esi: boolean
  pt: boolean
  tds: boolean
  declarations?: number // old regime deductions, annual
}
export type MonthSummary = { calendarDays: number; paidDays: number; lopDays: number }
export type Claim = { id: string; description: string; amount: number }
export type Advance = { id: string; outstanding: number; instalment: number }
// Year-to-date before this month; monthsLeft counts the current month. gross and tds are what earlier months already paid.
export type Ytd = { gross: number; tds: number; monthsLeft: number; esiPeriodGross?: number }
// Which statutory bases a one-off earning (an incentive) enters; PF is off by default.
export type OneOffBases = { inEsi: boolean; inPt: boolean; inTds: boolean; inPf: boolean }
export const DEFAULT_ONE_OFF_BASES: OneOffBases = { inEsi: true, inPt: true, inTds: true, inPf: false }
export type PayrollSettings = { statutory: StatutoryConfig; incentives?: OneOffBases }
export type Line = { name: string; amount: number; ref?: string }

export type Payslip = {
  employeeId: string
  month: string
  paidDays: number
  lopDays: number
  calendarDays: number
  earnings: Line[]
  reimbursements: Line[]
  deductions: Line[]
  gross: number
  reimbursementTotal: number
  totalDeductions: number
  net: number
  carryForward: number // deductions that could not be recovered this month
  advanceRecoveries: { id: string; amount: number }[]
  employer: { epf: number; eps: number; esi: number; edli: number } // edli is the contribution (0.5% of edliWage)
  regularGross: number // earnings without one-offs: what ESI eligibility is judged on
  tdsGross: number // regular gross plus the one-offs that count for TDS, summed for the year projection
  edliWage: number // EPF wage capped at the ceiling, also the ECR wage columns
  basicEarned: number
  tdsTaxable: number // projected annual taxable income used for TDS
}

const EDLI_RATE = 0.005

const pro = (amount: number, summary: MonthSummary) => (summary.calendarDays > 0 ? Math.round((amount * Math.max(0, summary.paidDays)) / summary.calendarDays) : 0)

export function computePayslip(employee: Pick<Employee, 'id' | 'regime'>, structure: SalaryStructure, summary: MonthSummary, claims: Claim[], advances: Advance[], settings: PayrollSettings, ytd: Ytd, month: string, oneOffs: Line[] = []): Payslip {
  const stat = settings.statutory ?? DEFAULT_STATUTORY
  const basicEarned = pro(structure.basic, summary)
  const earnings: Line[] = [{ name: 'Basic', amount: basicEarned }, { name: 'HRA', amount: pro(structure.hra, summary) }, ...structure.allowances.map(item => ({ name: item.name, amount: pro(item.amount, summary) }))].filter(line => line.amount > 0)
  const regularGross = earnings.reduce((sum, line) => sum + line.amount, 0)
  const bases = settings.incentives ?? DEFAULT_ONE_OFF_BASES
  const oneOffLines = oneOffs.filter(line => line.amount > 0)
  const oneOffTotal = oneOffLines.reduce((sum, line) => sum + line.amount, 0)
  earnings.push(...oneOffLines)
  const gross = regularGross + oneOffTotal
  const wagesFor = (included: boolean) => regularGross + (included ? oneOffTotal : 0)
  const reimbursements: Line[] = claims.filter(claim => claim.amount > 0).map(claim => ({ name: claim.description || 'Reimbursement', amount: claim.amount, ref: claim.id }))
  const reimbursementTotal = reimbursements.reduce((sum, line) => sum + line.amount, 0)

  const pf = structure.epf ? epf(basicEarned + (bases.inPf ? oneOffTotal : 0), stat.epf) : null
  const insurance = structure.esi ? esi(wagesFor(bases.inEsi), stat.esi, ytd.esiPeriodGross ?? regularGross) : null
  const deductions: Line[] = []
  if (pf && pf.employee > 0) deductions.push({ name: 'EPF', amount: pf.employee })
  if (insurance && insurance.employee > 0) deductions.push({ name: 'ESI', amount: insurance.employee })
  const pt = structure.pt ? professionalTax(wagesFor(bases.inPt), month, stat.ptSlabs) : 0
  if (pt > 0) deductions.push({ name: 'Professional tax', amount: pt })
  const taxResult = structure.tds ? tds({ annualProjected: ytd.gross + regularGross * Math.max(1, ytd.monthsLeft) + (bases.inTds ? oneOffTotal : 0), regime: employee.regime ?? 'new', slabs: stat.tds, ytdTds: ytd.tds, monthsLeft: ytd.monthsLeft, declarations: structure.declarations }) : null
  const tax = taxResult?.monthly ?? 0
  if (tax > 0) deductions.push({ name: 'TDS', amount: tax })

  // Advances are recovered last and only as far as pay allows; the rest stays outstanding.
  const pay = gross + reimbursementTotal
  const fixed = deductions.reduce((sum, line) => sum + line.amount, 0)
  let room = Math.max(0, pay - fixed)
  const advanceRecoveries: { id: string; amount: number }[] = []
  for (const advance of advances) {
    const amount = Math.min(advance.instalment, advance.outstanding, room)
    if (amount > 0) {
      advanceRecoveries.push({ id: advance.id, amount })
      deductions.push({ name: 'Advance recovery', amount, ref: advance.id })
      room -= amount
    }
  }
  const totalDeductions = deductions.reduce((sum, line) => sum + line.amount, 0)
  const wanted = advances.reduce((sum, advance) => sum + Math.min(advance.instalment, advance.outstanding), 0)
  const carryForward = Math.max(0, wanted - advanceRecoveries.reduce((sum, item) => sum + item.amount, 0)) + Math.max(0, fixed - pay)
  return {
    employeeId: employee.id, month, paidDays: summary.paidDays, lopDays: summary.lopDays, calendarDays: summary.calendarDays,
    earnings, reimbursements, deductions, gross, reimbursementTotal, totalDeductions, net: Math.max(0, pay - totalDeductions), carryForward, advanceRecoveries,
    employer: { epf: pf?.employerEpf ?? 0, eps: pf?.eps ?? 0, esi: insurance?.employer ?? 0, edli: Math.round((pf?.wage ?? 0) * EDLI_RATE) }, edliWage: pf?.wage ?? 0, regularGross, tdsGross: regularGross + (bases.inTds ? oneOffTotal : 0), basicEarned, tdsTaxable: taxResult?.taxable ?? 0,
  }
}

export type RunTotals = { count: number; gross: number; reimbursements: number; deductions: number; net: number; epf: number; esi: number; pt: number; tds: number; employerContribution: number }
const line = (slip: Payslip, name: string) => slip.deductions.find(item => item.name === name)?.amount ?? 0

export function runTotals(slips: Payslip[]): RunTotals {
  const sum = (pick: (slip: Payslip) => number) => slips.reduce((total, slip) => total + pick(slip), 0)
  return { count: slips.length, gross: sum(s => s.gross), reimbursements: sum(s => s.reimbursementTotal), deductions: sum(s => s.totalDeductions), net: sum(s => s.net), epf: sum(s => line(s, 'EPF')), esi: sum(s => line(s, 'ESI')), pt: sum(s => line(s, 'Professional tax')), tds: sum(s => line(s, 'TDS')), employerContribution: sum(s => s.employer.epf + s.employer.eps + s.employer.esi) }
}

export { esiPeriodStart }
