export type FnfInput = {
  lastWorkingDay: string
  joinDate: string
  monthlyGross: number
  lastBasic: number // monthly
  paidDays: number // paid days in the final month up to the last working day
  calendarDays: number
  encashableLeaveDays: number
  pendingReimbursements: number
  outstandingAdvances: number
  noticeShortfallDays: number
  assetRecoveries: number
  gratuityCap?: number
}
export type FnfLine = { name: string; amount: number }
export type FnfResult = { earnings: FnfLine[]; deductions: FnfLine[]; gratuityYears: number; total: number; net: number }

export const GRATUITY_CAP = 2000000

// Completed years, with a remainder over six months (months and days together) counted as a full year; payable from five completed years.
export function gratuityYears(joinDate: string, lastWorkingDay: string): number {
  const [jy, jm, jd] = joinDate.split('-').map(Number)
  const [ly, lm, ld] = lastWorkingDay.split('-').map(Number)
  const months = Math.max(0, (ly - jy) * 12 + (lm - jm) - (ld < jd ? 1 : 0))
  const years = Math.floor(months / 12)
  if (years < 5) return 0
  const monthsPart = months % 12
  const extraDays = Math.round((Date.UTC(ly, lm - 1, ld) - Date.UTC(jy, jm - 1 + months, jd)) / 86400000)
  return years + (monthsPart > 6 || (monthsPart === 6 && extraDays > 0) ? 1 : 0)
}

export function settle(input: FnfInput): FnfResult {
  const salary = input.calendarDays > 0 ? Math.round((input.monthlyGross * Math.max(0, input.paidDays)) / input.calendarDays) : 0
  const gratuityYearsPaid = gratuityYears(input.joinDate, input.lastWorkingDay)
  const gratuity = Math.min(Math.round((15 / 26) * input.lastBasic * gratuityYearsPaid), input.gratuityCap ?? GRATUITY_CAP)
  const earnings: FnfLine[] = [
    { name: 'Salary up to last working day', amount: salary },
    { name: 'Leave encashment', amount: Math.round((input.lastBasic / 26) * Math.max(0, input.encashableLeaveDays)) },
    { name: 'Pending reimbursements', amount: Math.max(0, input.pendingReimbursements) },
    { name: 'Gratuity', amount: gratuity },
  ].filter(item => item.amount > 0)
  const deductions: FnfLine[] = [
    { name: 'Outstanding advances', amount: Math.max(0, input.outstandingAdvances) },
    { name: 'Notice shortfall', amount: input.calendarDays > 0 ? Math.round((input.monthlyGross / 30) * Math.max(0, input.noticeShortfallDays)) : 0 },
    { name: 'Asset recoveries', amount: Math.max(0, input.assetRecoveries) },
  ].filter(item => item.amount > 0)
  const total = earnings.reduce((sum, item) => sum + item.amount, 0)
  // Negative means the employee owes the company.
  return { earnings, deductions, gratuityYears: gratuityYearsPaid, total, net: total - deductions.reduce((sum, item) => sum + item.amount, 0) }
}
