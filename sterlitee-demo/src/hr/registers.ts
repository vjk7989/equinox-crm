import type { Payslip } from '../../functions/src/hr/payrollLib'

export type RegisterRow = { name: string; uan?: string; esiNo?: string; pan?: string; slip: Payslip }

const cell = (value: string | number | undefined): string => {
  const text = String(value ?? '')
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
const csv = (header: string[], rows: (string | number | undefined)[][]) => [header, ...rows].map(row => row.map(cell).join(',')).join('\n') + '\n'
const deducted = (slip: Payslip, name: string) => slip.deductions.find(line => line.name === name)?.amount ?? 0

// Each register lists only the people it applies to; an empty run gives the header row alone.
export const epfEcrCsv = (rows: RegisterRow[]) =>
  csv(['UAN', 'Name', 'Gross wages', 'EPF wages', 'EPS wages', 'EDLI wages', 'EE share', 'EPS contribution', 'ER difference', 'NCP days'],
    rows.filter(row => deducted(row.slip, 'EPF') > 0).map(({ uan, name, slip }) => [uan, name, slip.gross, slip.edliWage, slip.edliWage, slip.edliWage, deducted(slip, 'EPF'), slip.employer.eps, slip.employer.epf, slip.lopDays]))

export const esiCsv = (rows: RegisterRow[]) =>
  csv(['IP number', 'Name', 'Days', 'Wages', 'Employee contribution', 'Employer contribution'],
    rows.filter(row => deducted(row.slip, 'ESI') > 0).map(({ esiNo, name, slip }) => [esiNo, name, slip.paidDays, slip.gross, deducted(slip, 'ESI'), slip.employer.esi]))

export const ptCsv = (rows: RegisterRow[]) =>
  csv(['Name', 'Gross', 'Professional tax'], rows.filter(row => deducted(row.slip, 'Professional tax') > 0).map(({ name, slip }) => [name, slip.gross, deducted(slip, 'Professional tax')]))

export const tdsCsv = (rows: RegisterRow[]) =>
  csv(['PAN', 'Name', 'Gross', 'Taxable income', 'TDS'], rows.filter(row => deducted(row.slip, 'TDS') > 0).map(({ pan, name, slip }) => [pan, name, slip.gross, slip.tdsTaxable, deducted(slip, 'TDS')]))
