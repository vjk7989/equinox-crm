import { inflateSync } from 'node:zlib'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { monthLabel, renderLetter, renderPayslip, rupees, type PayslipView } from './pdf'

// Text drawn with the standard fonts is stored as hex WinAnsi strings inside (usually deflated) content streams.
function contentText(pdf: Uint8Array): string {
  const raw = Buffer.from(pdf)
  const chunks: string[] = []
  let at = 0
  while ((at = raw.indexOf('stream', at)) !== -1) {
    const start = raw[at + 6] === 0x0d ? at + 8 : at + 7
    const end = raw.indexOf('endstream', start)
    if (end === -1) break
    const body = raw.subarray(start, end)
    try {
      chunks.push(inflateSync(body).toString('latin1'))
    } catch {
      chunks.push(body.toString('latin1'))
    }
    at = end + 9
  }
  const joined = chunks.join('\n')
  // Decode <hex> strings to text so assertions read naturally.
  return joined.replace(/<([0-9A-Fa-f]+)>/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'))
}

const slip = (extra: Partial<PayslipView> = {}): PayslipView => ({
  employeeId: 'E1', employeeName: 'Test Person', designation: 'Executive', department: 'Sales', joinDate: '2026-01-05', month: '2026-11',
  paidDays: 29, lopDays: 1, calendarDays: 30,
  earnings: [{ name: 'Basic', amount: 29000 }, { name: 'HRA', amount: 11600 }], reimbursements: [{ name: 'Taxi', amount: 750, ref: 'C1' }],
  deductions: [{ name: 'EPF', amount: 1800 }, { name: 'Professional tax', amount: 200 }],
  gross: 40600, reimbursementTotal: 750, totalDeductions: 2000, net: 39350, carryForward: 0, advanceRecoveries: [],
  employer: { epf: 550, eps: 1250, esi: 0, edli: 75 }, basicEarned: 29000, tdsTaxable: 0, ...extra,
})

describe('rupees / monthLabel', () => {
  it('formats Indian grouping with "Rs." and never the rupee sign', () => {
    expect(rupees(100000)).toBe('Rs. 1,00,000')
    expect(rupees(1234567.6)).toBe('Rs. 12,34,568')
    expect(rupees(0)).toBe('Rs. 0')
    expect(rupees(100000)).not.toContain('₹')
  })

  it('month labels; an invalid month passes through', () => {
    expect(monthLabel('2026-11')).toBe('November 2026')
    expect(monthLabel('2026-01')).toBe('January 2026')
    expect(monthLabel('2026-13')).toBe('2026-13')
  })
})

describe('renderPayslip', () => {
  it('produces a PDF starting with %PDF', async () => {
    const pdf = await renderPayslip(slip(), { name: 'Sterlitee Regal Park', address: 'Test Road, Bengaluru' })
    expect(Buffer.from(pdf).subarray(0, 5).toString('latin1')).toBe('%PDF-')
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1)
  })

  it('shows amounts as "Rs." and sanitises the rupee sign and non-Latin text', async () => {
    const text = contentText(await renderPayslip(slip({ employeeName: 'Test ₹ Person 测试', earnings: [{ name: 'Basic ₹', amount: 29000 }] }), { name: 'Sterlitee' }))
    expect(text).toContain('Rs. 29,000')
    expect(text).toContain('Rs. 39,350')
    expect(text).toContain('Payslip for November 2026')
    expect(text).toContain('Test ? Person ??')
    expect(text).not.toContain('₹')
  })

  it('employer contributions list only non-zero amounts', async () => {
    const text = contentText(await renderPayslip(slip(), { name: 'Sterlitee' }))
    expect(text).toContain('EDLI')
    expect(text).not.toContain('ESI')
  })

  it('long names wrap and many lines spill onto extra pages without throwing', async () => {
    const many = Array.from({ length: 80 }, (_, index) => ({ name: `Allowance ${index} ${'x'.repeat(index % 3 ? 10 : 120)}`, amount: 100 + index }))
    const pdf = await renderPayslip(slip({ earnings: many, employeeName: 'A'.repeat(300) }), { name: 'Sterlitee', address: 'Road '.repeat(60) })
    const pages = (await PDFDocument.load(pdf)).getPageCount()
    expect(pages).toBeGreaterThan(1)
    expect(contentText(pdf)).toContain(`Page ${pages} of ${pages}`)
  })

  it('empty sections and a carry-forward are handled', async () => {
    const text = contentText(await renderPayslip(slip({ earnings: [], deductions: [], reimbursements: [], gross: 0, net: 0, totalDeductions: 0, carryForward: 500 }), { name: 'Sterlitee' }))
    expect(text).toContain('Deductions carried to next month')
    expect(text).not.toContain('Reimbursements')
  })
})

describe('renderLetter', () => {
  it('produces a PDF with the title and paragraphs', async () => {
    const pdf = await renderLetter('Offer letter', ['Dear Test,', 'Welcome aboard.'], { name: 'Sterlitee Regal Park' })
    expect(Buffer.from(pdf).subarray(0, 5).toString('latin1')).toBe('%PDF-')
    const text = contentText(pdf)
    expect(text).toContain('Offer letter')
    expect(text).toContain('Welcome aboard.')
  })

  it('no paragraphs still renders; very long text paginates', async () => {
    expect(Buffer.from(await renderLetter('Empty', [], { name: 'S' })).subarray(0, 4).toString('latin1')).toBe('%PDF')
    const long = await renderLetter('Long', Array.from({ length: 120 }, () => 'word '.repeat(60)), { name: 'S' })
    expect((await PDFDocument.load(long)).getPageCount()).toBeGreaterThan(1)
  })

  it('control characters and tabs never break the text', async () => {
    const text = contentText(await renderLetter('T\tab\r\nTitle', ['Line\u0007bell'], { name: 'S' }))
    expect(text).toContain('T ab Title')
    expect(text).toContain('Line?bell')
  })
})
