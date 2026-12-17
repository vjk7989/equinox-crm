import { describe, expect, it } from 'vitest'
import { computePayslip, type SalaryStructure } from '../../functions/src/hr/payrollLib'
import { DEFAULT_STATUTORY } from '../../functions/src/hr/statutoryLib'
import { epfEcrCsv, esiCsv, ptCsv, tdsCsv, type RegisterRow } from './registers'

const make = (structure: SalaryStructure, paidDays = 30) =>
  computePayslip({ id: 'E', regime: 'new' }, structure, { calendarDays: 30, paidDays, lopDays: 30 - paidDays }, [], [], { statutory: DEFAULT_STATUTORY }, { gross: 0, tds: 0, monthsLeft: 12 }, '2026-04')

// 50,000 gross: EPF + PT, no ESI, no TDS. 18,000 gross: EPF + ESI. 1,50,000 gross: EPF + PT + TDS.
const MID = make({ basic: 25000, hra: 10000, allowances: [{ name: 'Special allowance', amount: 15000 }], epf: true, esi: true, pt: true, tds: true }, 28)
const LOW = make({ basic: 9000, hra: 3600, allowances: [{ name: 'Special allowance', amount: 5400 }], epf: true, esi: true, pt: true, tds: true })
const HIGH = make({ basic: 75000, hra: 30000, allowances: [{ name: 'Special allowance', amount: 45000 }], epf: true, esi: false, pt: true, tds: true })
const NONE = make({ basic: 9000, hra: 0, allowances: [], epf: false, esi: false, pt: false, tds: false })

const rows: RegisterRow[] = [
  { name: 'Ravi Kumar', uan: '100200300400', pan: 'ABCDE1234F', slip: MID },
  { name: 'Asha', uan: '100200300401', esiNo: '3100123456', slip: LOW },
  { name: 'Dev Rao', pan: 'PQRSX6789K', slip: HIGH },
  { name: 'No Deductions', slip: NONE },
]
const lines = (csv: string) => csv.split('\n')

describe('EPF ECR register', () => {
  it('has the ECR columns in order', () => {
    expect(lines(epfEcrCsv([]))[0]).toBe('UAN,Name,Gross wages,EPF wages,EPS wages,EDLI wages,EE share,EPS contribution,ER difference,NCP days')
  })

  it('an empty run gives the header row only, newline-terminated', () => {
    expect(epfEcrCsv([])).toBe('UAN,Name,Gross wages,EPF wages,EPS wages,EDLI wages,EE share,EPS contribution,ER difference,NCP days\n')
  })

  it('lists only people with EPF; wages capped at 15,000; NCP days = LOP days', () => {
    const body = lines(epfEcrCsv(rows)).slice(1, -1)
    expect(body).toEqual([
      `100200300400,Ravi Kumar,${MID.gross},15000,15000,15000,1800,1250,550,2`,
      '100200300401,Asha,18000,9000,9000,9000,1080,750,330,0',
      `,Dev Rao,150000,15000,15000,15000,1800,1250,550,0`,
    ])
  })
})

describe('ESI, PT and TDS registers', () => {
  it('ESI lists only covered people: days, wages, EE and ER shares', () => {
    expect(esiCsv(rows)).toBe('IP number,Name,Days,Wages,Employee contribution,Employer contribution\n3100123456,Asha,30,18000,135,585\n')
  })

  it('PT lists only people who paid PT', () => {
    expect(ptCsv(rows)).toBe(`Name,Gross,Professional tax\nRavi Kumar,${MID.gross},200\nDev Rao,150000,200\n`)
  })

  it('TDS lists PAN, gross, projected taxable income and TDS', () => {
    expect(tdsCsv(rows)).toBe('PAN,Name,Gross,Taxable income,TDS\nPQRSX6789K,Dev Rao,150000,1725000,12567\n')
  })

  it('every register of an empty run is the header alone', () => {
    expect([esiCsv([]), ptCsv([]), tdsCsv([])]).toEqual(['IP number,Name,Days,Wages,Employee contribution,Employer contribution\n', 'Name,Gross,Professional tax\n', 'PAN,Name,Gross,Taxable income,TDS\n'])
  })

  it('a run where nobody has a deduction gives headers only', () => {
    const only = [{ name: 'No Deductions', slip: NONE }]
    expect(lines(epfEcrCsv(only))).toHaveLength(2)
    expect(lines(tdsCsv(only))).toHaveLength(2)
  })
})

describe('CSV escaping', () => {
  it('quotes a cell with a comma and doubles embedded quotes', () => {
    const csv = ptCsv([{ name: 'Rao, "Ravi"', slip: MID }])
    expect(lines(csv)[1]).toBe(`"Rao, ""Ravi""",${MID.gross},200`)
  })

  it('quotes a cell with a newline or carriage return so the row stays one record', () => {
    expect(ptCsv([{ name: 'Line\nBreak', slip: MID }])).toContain('"Line\nBreak"')
    expect(ptCsv([{ name: 'CR\rName', slip: MID }])).toContain('"CR\rName"')
  })

  it('a plain name is not quoted; a missing UAN is an empty cell', () => {
    const line = lines(epfEcrCsv([{ name: 'Plain', slip: MID }]))[1]
    expect(line.startsWith(',Plain,')).toBe(true)
  })
})
