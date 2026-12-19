import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { buildPdf, moduleFileName } from './make-pdf.mjs'

// pdf-lib is slow when the machine is loaded.
vi.setConfig({ testTimeout: 20000 })

const bank = JSON.parse(readFileSync(new URL('./fixtures/sample.json', import.meta.url), 'utf8'))

describe('questionnaire pdf', () => {
  it('names files from the module title', () => expect(moduleFileName(bank.modules[0])).toBe('Sterlitee_Questionnaire_Sales_and_leads.pdf'))

  it('writes fillable fields named after the question ids and skips hidden questions', async () => {
    const pdf = await PDFDocument.load(await buildPdf(bank, [bank.modules[0]]))
    const names = pdf.getForm().getFields().map(field => field.getName())
    for (const name of ['sales.respondent__name', 'sales.respondent__phone', 'sales.sources__1', 'sales.sources__5', 'sales.sources__other', 'sales.sources__other-text',
      'sales.follow-up', 'sales.team-size', 'sales.stage', 'sales.stage__other-text', 'sales.loss-reasons__5', 'sales.targets__r4c3', 'sales.notes', 'sales.budget', 'sales.launch', 'sales.satisfaction']) expect(names).toContain(name)
    expect(names).not.toContain('sales.targets__r5c1')
    expect(new Set(names).size).toBe(names.length)
    const hr = await PDFDocument.load(await buildPdf(bank, [bank.modules[1]]))
    expect(hr.getForm().getFields().map(field => field.getName())).not.toContain('hr.old')
  })

  it('can be filled and read back', async () => {
    const pdf = await PDFDocument.load(await buildPdf(bank, bank.modules, { complete: true }))
    const form = pdf.getForm()
    form.getTextField('sales.budget').setText('5,00,000')
    form.getRadioGroup('sales.follow-up').select('Yes')
    form.getCheckBox('sales.sources__2').check()
    const again = await PDFDocument.load(await pdf.save())
    expect(again.getForm().getTextField('sales.budget').getText()).toBe('5,00,000')
    expect(again.getForm().getRadioGroup('sales.follow-up').getSelected()).toBe('Yes')
    expect(again.getForm().getCheckBox('sales.sources__2').isChecked()).toBe(true)
    expect(again.getForm().getTextField('hr.respondent__email')).toBeTruthy()
  })
})
