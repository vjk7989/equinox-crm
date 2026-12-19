// Issued cost-sheet PDF, in the style of hr/pdf.ts. Built-in PDF fonts only cover Latin-1, so text is sanitised and amounts are written as "Rs.".
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import { fillLabel } from './paymentLib'
import { labelOf, type CostSheet, type Rates } from './pricingLib'

const PAGE = { width: 595.28, height: 841.89 }
const MARGIN = 48
const WIDTH = PAGE.width - MARGIN * 2
const INK = rgb(0.1, 0.1, 0.12)
const MUTED = rgb(0.4, 0.4, 0.45)
const RULE = rgb(0.8, 0.8, 0.84)

const SWAPS: [RegExp, string][] = [[/₹\s?/g, 'Rs. '], [/[—–]/g, '-'], [/[‘’]/g, "'"], [/[“”]/g, '"'], [/…/g, '...']]
export const pdfText = (value: unknown): string =>
  SWAPS.reduce((text, [pattern, to]) => text.replace(pattern, to), String(value ?? '')).replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
export const pdfRupees = (amount: number) => `Rs. ${Math.round(amount).toLocaleString('en-IN')}`

export type CostSheetPdfInput = {
  project: string
  unitNo: string
  villaType?: string
  version: number
  issuedOn: string // yyyy-mm-dd
  sheet: CostSheet
  plotArea: number
  facing: string
  rates: Pick<Rates, 'labels' | 'costSheetTemplate'>
}

class Page {
  readonly doc: PDFDocument
  page!: PDFPage
  y = 0
  regular!: PDFFont
  bold!: PDFFont
  private constructor(doc: PDFDocument) { this.doc = doc }
  static async create(): Promise<Page> {
    const out = new Page(await PDFDocument.create())
    out.regular = await out.doc.embedFont(StandardFonts.Helvetica)
    out.bold = await out.doc.embedFont(StandardFonts.HelveticaBold)
    out.newPage()
    return out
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
    for (const word of pdfText(value).split(' ')) {
      let rest = word
      // A word wider than the column is cut so it can never overflow the page.
      while (font.widthOfTextAtSize(rest, size) > width) {
        let cut = rest.length - 1
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut--
        if (row) rows.push(row)
        row = ''
        rows.push(rest.slice(0, cut))
        rest = rest.slice(cut)
      }
      const next = row ? `${row} ${rest}` : rest
      if (row && font.widthOfTextAtSize(next, size) > width) { rows.push(row); row = rest } else row = next
    }
    if (row) rows.push(row)
    return rows.length ? rows : ['']
  }
  text(value: string, options: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; x?: number; right?: number; advance?: boolean } = {}) {
    const size = options.size ?? 10
    const font = options.bold ? this.bold : this.regular
    this.ensure(size + 6)
    const content = pdfText(value)
    const x = options.right !== undefined ? options.right - font.widthOfTextAtSize(content, size) : options.x ?? MARGIN
    this.page.drawText(content, { x, y: this.y - size, size, font, color: options.color ?? INK })
    if (options.x === undefined && options.right === undefined) this.y -= size + 5
  }
  paragraph(value: string, size = 10, color = INK, x = MARGIN, width = WIDTH, bold = false) {
    for (const row of this.wrap(value, size, width, bold)) {
      this.text(row, { size, color, x, bold })
      this.y -= size + 5
    }
  }
  advance(height: number) { this.y -= height }
  rule() {
    this.ensure(10)
    this.page.drawLine({ start: { x: MARGIN, y: this.y - 4 }, end: { x: PAGE.width - MARGIN, y: this.y - 4 }, thickness: 0.7, color: RULE })
    this.y -= 12
  }
  // Wrapped label on the left, amount right-aligned.
  row(label: string, value: number | string, bold = false) {
    const lines = this.wrap(label, 10, WIDTH - 130, bold)
    this.ensure(lines.length * 15 + 4)
    const top = this.y
    lines.forEach(line => this.text(line, { size: 10, bold }))
    const bottom = this.y
    this.y = top
    this.text(typeof value === 'number' ? pdfRupees(value) : String(value), { size: 10, bold, right: PAGE.width - MARGIN })
    this.y = bottom
  }
  async finish(): Promise<Uint8Array> {
    const pages = this.doc.getPages()
    pages.forEach((page, index) => page.drawText(`Page ${index + 1} of ${pages.length}`, { x: PAGE.width - MARGIN - 50, y: 28, size: 8, font: this.regular, color: MUTED }))
    return this.doc.save()
  }
}

export async function renderCostSheetPdf(input: CostSheetPdfInput): Promise<Uint8Array> {
  const { sheet, rates } = input
  const L = (key: Parameters<typeof labelOf>[1]) => labelOf(rates, key)
  const template = rates.costSheetTemplate
  const page = await Page.create()
  page.paragraph(input.project || ' ', 16, INK, MARGIN, WIDTH, true)
  page.paragraph(`${template?.title ?? L('sheetTitle')} - ${L('villaNo')} ${input.unitNo}${input.villaType ? ` (${input.villaType})` : ''}`, 12, INK, MARGIN, WIDTH, true)
  page.text(`Version ${input.version} - issued ${input.issuedOn}`, { size: 9, color: MUTED })
  page.rule()
  page.row(L('dimension'), sheet.dimension)
  page.row(L('plotArea'), input.plotArea > 0 ? input.plotArea.toLocaleString('en-IN') : '—')
  page.row(L('facing'), input.facing)
  page.row(`${L('bua')} - ${sheet.basis}`, sheet.bua)
  page.row(L('baseSalePrice'), sheet.baseSalePrice)
  page.row(sheet.plcLabel, sheet.plc)
  if (sheet.plcWarning) page.paragraph(sheet.plcWarning, 8.5, MUTED, MARGIN + 10)
  if (sheet.warnings?.includes('plot-area-missing')) page.paragraph(L('warningPlotAreaMissing'), 8.5, MUTED, MARGIN + 10)
  for (const line of sheet.premiums ?? []) page.row(line.label, line.amount)
  page.row(L('villaPricing'), sheet.villaPricing, true)
  page.row(L('clubhouse'), sheet.clubhouse)
  page.row(L('infra'), sheet.infra)
  page.row(L('bescom'), sheet.bescom)
  for (const line of sheet.charges ?? []) page.row(line.label, line.amount)
  page.row(L('additional'), sheet.additional, true)
  page.row(L('totalVillaCost'), sheet.totalVillaCost, true)
  page.row(L('perSqft'), sheet.perSqft)

  page.advance(6)
  page.text(L('gstHeading'), { size: 11, bold: true, color: MUTED })
  page.row(L('gstConstruction'), sheet.gstConstruction)
  if (sheet.gstPremiums !== undefined) page.row(L('gstPremiums'), sheet.gstPremiums)
  page.row(L('gstAdditional'), sheet.gstAdditional)
  page.row(L('legal'), sheet.legal)
  page.row(L('gstLegalTotal'), sheet.gstLegalTotal, true)

  page.advance(6)
  page.text(L('prePossessionHeading'), { size: 11, bold: true, color: MUTED })
  page.row(`${L('maintenance')} ${sheet.maintenanceLabel}`, sheet.maintenance)
  page.row(L('corpus'), sheet.corpus)
  page.row(L('maintenanceGst'), sheet.maintenanceGst)
  page.row(L('maintenanceTotal'), sheet.maintenanceTotal, true)
  page.row(L('grandTotal'), sheet.grandTotal, true)

  page.advance(6)
  page.text(L('scheduleHeading'), { size: 11, bold: true, color: MUTED })
  for (const row of sheet.schedule) {
    if (row.header) { page.advance(2); page.text(row.particulars, { size: 10, bold: true }); continue }
    const amount = row.memo ? (row.amount === null ? L('asAgreed') : `${pdfRupees(row.amount)} ${L('adjustedInAtbSuffix')}`) : row.amount === null ? L('adjustedInAtb') : row.amount
    page.row(row.particulars, amount)
    const detail = [row.percentage, row.timeline].filter(Boolean).join(' - ')
    if (detail) page.paragraph(detail, 8.5, MUTED, MARGIN + 10)
  }
  page.row(L('total'), sheet.grandTotal, true)

  page.advance(8)
  page.text(L('termsHeading'), { size: 11, bold: true, color: MUTED })
  for (const term of sheet.terms) page.paragraph(term, 9)
  if (template?.validityDays) { page.advance(6); page.paragraph(fillLabel(L('validityNote'), { days: template.validityDays }), 9, INK) }
  if (template?.footer) { page.advance(4); page.paragraph(template.footer, 9, MUTED) }
  return page.finish()
}
