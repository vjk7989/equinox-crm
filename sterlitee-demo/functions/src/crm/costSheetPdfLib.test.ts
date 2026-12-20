import { inflateSync } from 'node:zlib'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { pdfRupees, pdfText, renderCostSheetPdf, type CostSheetPdfInput } from './costSheetPdfLib'
import { priceVilla, type Rates } from './pricingLib'

function contentText(pdf: Uint8Array): string {
  const raw = Buffer.from(pdf)
  const chunks: string[] = []
  let at = 0
  while ((at = raw.indexOf('stream', at)) !== -1) {
    const start = raw[at + 6] === 0x0d ? at + 8 : at + 7
    const end = raw.indexOf('endstream', start)
    if (end === -1) break
    const body = raw.subarray(start, end)
    try { chunks.push(inflateSync(body).toString('latin1')) } catch { chunks.push(body.toString('latin1')) }
    at = end + 9
  }
  return chunks.join('\n').replace(/<([0-9A-Fa-f]+)>/g, (_match, hex: string) => Buffer.from(hex, 'hex').toString('latin1'))
}

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [{ dimension: '30 X 50', plotArea: 1500 }], plc: [{ type: 'East', rate: 500 }],
  premiums: [{ id: 'corner', label: 'Corner premium', basis: 'fixed', amount: 100000, taxable: true }],
}
const sheet = priceVilla({ plotArea: 1500, facing: 'East', plc: 'East', premiumIds: ['corner'] }, RATES)!
const input = (extra: Partial<CostSheetPdfInput> = {}): CostSheetPdfInput => ({ project: 'Palm Grove', unitNo: '7', version: 3, issuedOn: '2026-12-19', sheet, plotArea: 1500, facing: 'East', rates: RATES, ...extra })

describe('renderCostSheetPdf', () => {
  it('makes a PDF with the project, villa, version, figures, schedule and terms', async () => {
    const pdf = await renderCostSheetPdf(input({ villaType: '3BHK East' }))
    expect(Buffer.from(pdf).subarray(0, 4).toString()).toBe('%PDF')
    const text = contentText(pdf)
    for (const part of ['Palm Grove', 'Villa Cost Sheet - Villa No. 7 (3BHK East)', 'Version 3 - issued 2026-12-19', 'Corner premium', 'Grand total', 'Payment schedule', 'Terms and conditions', pdfRupees(sheet.grandTotal)]) expect(text, part).toContain(part)
    expect(text).toContain('GST on premiums')
  })
  it('uses the admin wording and template: title, footer and validity', async () => {
    const rates = { ...RATES, labels: { grandTotal: 'Payable amount', sheetTitle: 'Quote' }, costSheetTemplate: { title: 'Offer letter', footer: 'Subject to RERA.', validityDays: 15 } }
    const text = contentText(await renderCostSheetPdf(input({ rates })))
    expect(text).toContain('Offer letter - Villa No. 7')
    expect(text).toContain('Payable amount')
    expect(text).toContain('This cost sheet is valid for 15 days.')
    expect(text).toContain('Subject to RERA.')
  })
  it('survives text outside Latin-1, a very long word and many terms across pages', async () => {
    const long = 'x'.repeat(400)
    const many = { ...sheet, terms: Array.from({ length: 60 }, (_, index) => `${index + 1}. Term ${long} का ₹5000 — end`) }
    const pdf = await renderCostSheetPdf(input({ project: `Park ${long}`, sheet: many }))
    expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThan(1)
    expect(contentText(pdf)).toContain('Rs. 5000 - end')
  }, 30000)
  it('maps typographic characters and rupee signs to Latin-1', () => {
    expect(pdfText('₹5 — “a” … é')).toBe('Rs. 5 - "a" ... é')
    expect(pdfText('日本')).toBe('??')
  })
})
