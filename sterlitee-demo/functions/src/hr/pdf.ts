// Server-side PDFs. Built-in PDF fonts only cover Latin-1, so text is sanitised and amounts are written as "Rs.".
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import type { Line, Payslip } from './payrollLib'

export type PdfEntity = { name: string; address?: string }
export type PayslipView = Payslip & { employeeName: string; designation?: string; department?: string; joinDate?: string }

const PAGE = { width: 595.28, height: 841.89 }
const MARGIN = 48
const INK = rgb(0.1, 0.1, 0.12)
const MUTED = rgb(0.4, 0.4, 0.45)
const RULE = rgb(0.8, 0.8, 0.84)
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const clean = (value: string) => value.replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
export const rupees = (amount: number) => `Rs. ${Math.round(amount).toLocaleString('en-IN')}`
export const monthLabel = (month: string) => {
  const [year, index] = month.split('-').map(Number)
  return MONTHS[index - 1] ? `${MONTHS[index - 1]} ${year}` : month
}

class Sheet {
  readonly doc: PDFDocument
  page!: PDFPage
  y = 0
  regular!: PDFFont
  bold!: PDFFont
  private constructor(doc: PDFDocument) {
    this.doc = doc
  }
  static async create(entity: PdfEntity): Promise<Sheet> {
    const sheet = new Sheet(await PDFDocument.create())
    sheet.regular = await sheet.doc.embedFont(StandardFonts.Helvetica)
    sheet.bold = await sheet.doc.embedFont(StandardFonts.HelveticaBold)
    sheet.newPage()
    sheet.text(entity.name, { size: 16, bold: true })
    if (entity.address) for (const row of sheet.wrap(entity.address, 10, MUTED_WIDTH)) sheet.text(row, { size: 10, color: MUTED })
    sheet.rule()
    return sheet
  }
  newPage() {
    this.page = this.doc.addPage([PAGE.width, PAGE.height])
    this.y = PAGE.height - MARGIN
  }
  ensure(height: number) {
    if (this.y - height < MARGIN + 20) this.newPage()
  }
  wrap(value: string, size: number, width: number, bold = false): string[] {
    const font = bold ? this.bold : this.regular
    const rows: string[] = []
    let row = ''
    for (const word of clean(value).split(' ')) {
      // A word wider than the column is cut so it can never overflow the page.
      let rest = word
      while (font.widthOfTextAtSize(rest, size) > width) {
        let cut = rest.length - 1
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut--
        if (row) rows.push(row)
        row = ''
        rows.push(rest.slice(0, cut))
        rest = rest.slice(cut)
      }
      const next = row ? `${row} ${rest}` : rest
      if (row && font.widthOfTextAtSize(next, size) > width) {
        rows.push(row)
        row = rest
      } else row = next
    }
    if (row) rows.push(row)
    return rows.length ? rows : ['']
  }
  text(value: string, options: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; x?: number; right?: number } = {}) {
    const size = options.size ?? 11
    const font = options.bold ? this.bold : this.regular
    this.ensure(size + 6)
    const content = clean(value)
    const x = options.right !== undefined ? options.right - font.widthOfTextAtSize(content, size) : options.x ?? MARGIN
    this.page.drawText(content, { x, y: this.y - size, size, font, color: options.color ?? INK })
    if (options.x === undefined && options.right === undefined) this.y -= size + 5
  }
  advance(height: number) {
    this.y -= height
  }
  rule() {
    this.ensure(10)
    this.page.drawLine({ start: { x: MARGIN, y: this.y - 4 }, end: { x: PAGE.width - MARGIN, y: this.y - 4 }, thickness: 0.7, color: RULE })
    this.y -= 12
  }
  // Label on the left, right-aligned amount, label wrapped so long names never collide with the figure.
  amountRow(label: string, amount: number | string, bold = false) {
    const rows = this.wrap(label, 10.5, CONTENT_WIDTH - 130, bold)
    this.ensure(rows.length * 15 + 4)
    const top = this.y
    rows.forEach(row => this.text(row, { size: 10.5, bold }))
    const bottom = this.y
    this.y = top
    this.text(typeof amount === 'number' ? rupees(amount) : amount, { size: 10.5, bold, right: PAGE.width - MARGIN })
    this.y = bottom
  }
  async finish(): Promise<Uint8Array> {
    const pages = this.doc.getPages()
    pages.forEach((page, index) => page.drawText(`Page ${index + 1} of ${pages.length}`, { x: PAGE.width - MARGIN - 50, y: 28, size: 8, font: this.regular, color: MUTED }))
    return this.doc.save()
  }
}
const CONTENT_WIDTH = PAGE.width - MARGIN * 2
const MUTED_WIDTH = CONTENT_WIDTH

function section(sheet: Sheet, title: string, lines: Line[]) {
  if (!lines.length) return
  sheet.advance(6)
  sheet.text(title, { size: 11, bold: true, color: MUTED })
  for (const line of lines) sheet.amountRow(line.name, line.amount)
}

export async function renderPayslip(slip: PayslipView, entity: PdfEntity): Promise<Uint8Array> {
  const sheet = await Sheet.create(entity)
  sheet.text(`Payslip for ${monthLabel(slip.month)}`, { size: 13, bold: true })
  sheet.advance(4)
  for (const row of [
    ['Employee', slip.employeeName],
    ['Employee ID', slip.employeeId],
    ...(slip.designation ? [['Designation', slip.designation]] : []),
    ...(slip.department ? [['Department', slip.department]] : []),
    ...(slip.joinDate ? [['Date of joining', slip.joinDate]] : []),
    ['Paid days', `${slip.paidDays} of ${slip.calendarDays} (loss of pay ${slip.lopDays})`],
  ]) sheet.amountRow(row[0], row[1])
  sheet.rule()
  section(sheet, 'Earnings', slip.earnings)
  sheet.amountRow('Gross earnings', slip.gross, true)
  section(sheet, 'Deductions', slip.deductions)
  sheet.amountRow('Total deductions', slip.totalDeductions, true)
  section(sheet, 'Reimbursements', slip.reimbursements)
  sheet.rule()
  sheet.amountRow('Net pay', slip.net, true)
  if (slip.carryForward > 0) sheet.amountRow('Deductions carried to next month', slip.carryForward)
  sheet.advance(8)
  sheet.text('Employer contributions (not part of net pay)', { size: 10, bold: true, color: MUTED })
  for (const [name, amount] of [['EPF', slip.employer.epf], ['EPS', slip.employer.eps], ['ESI', slip.employer.esi], ['EDLI', slip.employer.edli]] as const) if (amount > 0) sheet.amountRow(name, amount)
  sheet.advance(10)
  sheet.text('This is a computer-generated payslip and does not need a signature.', { size: 8.5, color: MUTED })
  return sheet.finish()
}

export async function renderLetter(title: string, paragraphs: string[], entity: PdfEntity): Promise<Uint8Array> {
  const sheet = await Sheet.create(entity)
  sheet.advance(8)
  sheet.text(title, { size: 14, bold: true })
  sheet.advance(6)
  for (const paragraph of paragraphs) {
    for (const row of sheet.wrap(paragraph, 11, CONTENT_WIDTH)) sheet.text(row, { size: 11 })
    sheet.advance(6)
  }
  return sheet.finish()
}
