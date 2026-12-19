import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PDFDocument, PDFCheckBox, PDFRadioGroup, PDFTextField } from 'pdf-lib'
import { buildPdf, moduleFileName } from './make-pdf.mjs'

const sample = JSON.parse(readFileSync(new URL('./fixtures/sample.json', import.meta.url), 'utf8'))
const real = JSON.parse(readFileSync(new URL('../../questionnaire/questions.json', import.meta.url), 'utf8'))

const PAGE = { w: 595.28, h: 841.89 }
const M = 48
// pdf-lib widens a widget rectangle by half its 0.8pt border.
const TOL = 0.5

const load = async (bank, modules, options) => PDFDocument.load(await buildPdf(bank, modules, options))
const names = pdf => pdf.getForm().getFields().map(field => field.getName())
const visible = module => (module.sections ?? []).flatMap(section => section.questions ?? []).filter(q => !q.hidden)

// The field names the generator documents for one question.
function expectedNames(q) {
  const opts = q.type === 'yesno' ? ['Yes', 'No'] : q.options ?? []
  const other = q.other && ['single', 'multi', 'yesno'].includes(q.type) ? [`${q.id}__other`, `${q.id}__other-text`] : []
  switch (q.type) {
    case 'multi': return [...opts.map((_, i) => `${q.id}__${i + 1}`), ...other]
    case 'single': case 'yesno': case 'scale': return [q.id, ...other]
    case 'list': return [1, 2, 3, 4, 5].map(n => `${q.id}__${n}`)
    case 'table': {
      const columns = q.columns?.length ? q.columns.length : 1
      const rows = Number.isInteger(q.rows) && q.rows > 0 ? q.rows : 5
      const out = []
      for (let r = 1; r <= rows; r++) for (let c = 1; c <= columns; c++) out.push(`${q.id}__r${r}c${c}`)
      return out
    }
    default: return [q.id]
  }
}

const mini = (questions, extra = {}) => ({
  title: 'T',
  modules: [{ id: 'zz', title: 'Edge module', who: 'Someone', sections: [{ id: 's', title: 'Section', questions }], ...extra }],
})

function expectInsideMargins(pdf) {
  const outside = []
  for (const field of pdf.getForm().getFields()) {
    for (const widget of field.acroField.getWidgets()) {
      const { x, y, width, height } = widget.getRectangle()
      if (x < M - TOL || y < M - TOL || x + width > PAGE.w - M + TOL || y + height > PAGE.h - M + TOL) outside.push(`${field.getName()} ${[x, y, width, height].map(n => n.toFixed(1)).join(',')}`)
    }
  }
  expect(outside).toEqual([])
}

describe('AC pdf: real bank, Complete PDF', () => {
  let pdf
  const getPdf = async () => (pdf ??= await load(real, real.modules, { complete: true }))

  it('every visible question of every module has its documented fields, plus respondent fields', async () => {
    const got = new Set(names(await getPdf()))
    const missing = []
    for (const module of real.modules) {
      for (const key of ['name', 'role', 'email', 'phone']) if (!got.has(`${module.id}.respondent__${key}`)) missing.push(`${module.id}.respondent__${key}`)
      for (const q of visible(module)) for (const name of expectedNames(q)) if (!got.has(name)) missing.push(name)
    }
    expect(missing).toEqual([])
  }, 120_000)

  it('no extra fields beyond the documented ones and no duplicates', async () => {
    const all = names(await getPdf())
    expect(new Set(all).size).toBe(all.length)
    const expected = new Set(real.modules.flatMap(module => [...['name', 'role', 'email', 'phone'].map(key => `${module.id}.respondent__${key}`), ...visible(module).flatMap(expectedNames)]))
    expect(all.filter(name => !expected.has(name))).toEqual([])
  }, 120_000)

  it('field rectangles stay inside the page margins', async () => {
    expectInsideMargins(await getPdf())
  }, 120_000)

  it('each module PDF also builds, has unique names and a unique file name', async () => {
    const files = new Set()
    for (const module of real.modules) {
      const one = await load(real, [module])
      const list = names(one)
      expect(new Set(list).size).toBe(list.length)
      files.add(moduleFileName(module))
    }
    expect(files.size).toBe(real.modules.length)
  }, 180_000)
})

describe('AC pdf: field types and names', () => {
  it('controls have the right field type', async () => {
    const pdf = await load(sample, [sample.modules[0]])
    const form = pdf.getForm()
    expect(form.getField('sales.follow-up')).toBeInstanceOf(PDFRadioGroup)
    expect(form.getField('sales.sources__1')).toBeInstanceOf(PDFCheckBox)
    expect(form.getField('sales.sources__other')).toBeInstanceOf(PDFCheckBox)
    expect(form.getField('sales.sources__other-text')).toBeInstanceOf(PDFTextField)
    expect(form.getField('sales.notes')).toBeInstanceOf(PDFTextField)
    expect(form.getTextField('sales.notes').isMultiline()).toBe(true)
  })

  it('hidden questions are omitted; a section with only hidden questions draws no fields', async () => {
    const bank = mini([{ id: 'zz.a', text: 'A', type: 'text', hidden: true }, { id: 'zz.t', text: 'T', type: 'table', columns: ['a'], hidden: true }])
    const list = names(await load(bank, bank.modules))
    expect(list.filter(name => !name.includes('respondent__'))).toEqual([])
  })

  it('a hidden question in the real bank shape does not appear even when other questions share its prefix', async () => {
    const bank = mini([{ id: 'zz.a', text: 'A', type: 'text', hidden: true }, { id: 'zz.a-2', text: 'A2', type: 'text' }])
    const list = names(await load(bank, bank.modules))
    expect(list).toContain('zz.a-2')
    expect(list).not.toContain('zz.a')
  })
})

describe('AC pdf: stress shapes do not throw', () => {
  it('₹ and Hindi text in titles, help, options, columns and labels', async () => {
    const bank = mini([
      { id: 'zz.money', text: 'Budget in ₹ (बजट)?', help: '₹ lakh / crore', type: 'money' },
      { id: 'zz.pick', text: 'Pick ₹', type: 'single', options: ['Below ₹50 lakh', '₹50 lakh – ₹1 crore', 'Above ₹1 crore'], other: true, default: '₹50 lakh – ₹1 crore' },
      { id: 'zz.grid', text: 'Grid', type: 'table', columns: ['Item', 'Rate (₹)'] },
      { id: 'zz.rate', text: 'Rate', type: 'scale', min: 1, max: 5, minLabel: 'Poor ₹', maxLabel: 'Great ₹' },
    ], { title: 'Pricing ₹ module' })
    const list = names(await load(bank, bank.modules, { complete: true }))
    expect(list).toContain('zz.money')
    expect(list).toContain('zz.pick')
    expect(list).toContain('zz.grid__r5c2')
  })

  it('emoji in question text does not throw', async () => {
    const bank = mini([{ id: 'zz.e', text: 'How happy are you? 😀🏡', type: 'text' }])
    await expect(buildPdf(bank, bank.modules)).resolves.toBeTruthy()
  })

  it('a 6-column table fits and creates r<row>c6 fields', async () => {
    const columns = ['Villa type', 'Plot area (sq yd)', 'Built-up (sq ft)', 'Base price (₹)', 'Premium per sq ft (₹)', 'Notes']
    const bank = mini([{ id: 'zz.six', text: 'Six', type: 'table', columns, rows: 8 }])
    const pdf = await load(bank, bank.modules)
    const list = names(pdf)
    expect(list).toContain('zz.six__r8c6')
    expect(list).not.toContain('zz.six__r9c1')
    expect(list).not.toContain('zz.six__r1c7')
    expectInsideMargins(pdf)
  })

  it('a 40-row table that breaks across pages keeps every row and stays in margins', async () => {
    const bank = mini([{ id: 'zz.long', text: 'Long', type: 'table', columns: ['A', 'B'], rows: 40 }])
    const pdf = await load(bank, bank.modules)
    expect(pdf.getPageCount()).toBeGreaterThan(1)
    expect(names(pdf)).toContain('zz.long__r40c2')
    expectInsideMargins(pdf)
  })

  it('a 19-option single and multi with Other', async () => {
    const options = Array.from({ length: 19 }, (_, i) => `Option ${i + 1} with a reasonably long label that may wrap onto the next line on a narrow page`)
    const bank = mini([
      { id: 'zz.single', text: 'Single', type: 'single', options, other: true, default: options[18] },
      { id: 'zz.multi', text: 'Multi', type: 'multi', options, other: true },
    ])
    const pdf = await load(bank, bank.modules)
    const list = names(pdf)
    expect(list).toContain('zz.multi__19')
    expect(list).not.toContain('zz.multi__20')
    expect(list).toContain('zz.single__other-text')
    expect(pdf.getForm().getRadioGroup('zz.single').getOptions()).toHaveLength(19)
    expectInsideMargins(pdf)
  })

  it('duplicate options in a single question do not throw', async () => {
    const bank = mini([{ id: 'zz.dup', text: 'Dup', type: 'single', options: ['A', 'A', 'B'] }])
    expect(names(await load(bank, bank.modules))).toContain('zz.dup')
  })

  it('table without columns and rows: 0 / -1 / 2.5 fall back to 5 rows of one column', async () => {
    const bank = mini([
      { id: 'zz.t0', text: 't', type: 'table', rows: 0 },
      { id: 'zz.t1', text: 't', type: 'table', columns: [], rows: -1 },
      { id: 'zz.t2', text: 't', type: 'table', columns: ['A'], rows: 2.5 },
    ])
    const list = names(await load(bank, bank.modules))
    for (const id of ['zz.t0', 'zz.t1', 'zz.t2']) {
      expect(list).toContain(`${id}__r5c1`)
      expect(list).not.toContain(`${id}__r6c1`)
    }
  })

  it('a 10 000-char question text and help wrap without throwing and stay in margins', async () => {
    const long = 'word '.repeat(2000)
    const bank = mini([{ id: 'zz.long', text: long, help: long, type: 'longtext' }])
    const pdf = await load(bank, bank.modules)
    expect(names(pdf)).toContain('zz.long')
    expectInsideMargins(pdf)
  })

  it('one unbroken 300-char word does not throw', async () => {
    const bank = mini([{ id: 'zz.url', text: 'https://example.com/' + 'a'.repeat(300), type: 'text' }])
    await expect(buildPdf(bank, bank.modules)).resolves.toBeTruthy()
  })

  it('scale with a huge range is capped to 11 points', async () => {
    const bank = mini([{ id: 'zz.s', text: 's', type: 'scale', min: 0, max: 100 }])
    const pdf = await load(bank, bank.modules)
    expect(pdf.getForm().getRadioGroup('zz.s').getOptions()).toHaveLength(11)
    expectInsideMargins(pdf)
  })

  it('a module with no sections and a section with no questions key still build', async () => {
    const bank = { modules: [{ id: 'aa', title: 'Empty', sections: [] }, { id: 'bb', title: 'No qs', sections: [{ id: 's', title: 'S' }] }] }
    const list = names(await load(bank, bank.modules, { complete: true }))
    expect(list).toContain('aa.respondent__name')
    expect(list).toContain('bb.respondent__phone')
  })

  it('module ids with dots keep respondent and question field names intact', async () => {
    const bank = { modules: [{ id: 'ops.site', title: 'Ops', sections: [{ id: 's', title: 'S', questions: [{ id: 'ops.site.crew', text: 'Crew', type: 'number' }] }] }] }
    const list = names(await load(bank, bank.modules))
    expect(list).toContain('ops.site.respondent__name')
    expect(list).toContain('ops.site.crew')
  })

  it('two ids where one is a dotted child of the other (both pass the validator) do not throw', async () => {
    const bank = mini([{ id: 'zz.budget', text: 'Budget', type: 'text' }, { id: 'zz.budget.detail', text: 'Detail', type: 'text' }])
    await expect(buildPdf(bank, bank.modules)).resolves.toBeTruthy()
  })

  it('the filled PDF round-trips Unicode in a text field', async () => {
    const pdf = await load(sample, sample.modules, { complete: true })
    pdf.getForm().getTextField('sales.budget').setText('₹ 5,00,000')
    // pdf-lib regenerates appearances in Helvetica (WinAnsi) unless told not to; PDF viewers draw their own.
    const again = await PDFDocument.load(await pdf.save({ updateFieldAppearances: false }))
    expect(again.getForm().getTextField('sales.budget').getText()).toBe('₹ 5,00,000')
  })
})

describe('moduleFileName', () => {
  it('is filesystem safe for odd titles, including Windows-reserved characters', () => {
    for (const title of ['Villas & pricing', 'A/B\\C:D*E?F"G<H>I|J', 'बिक्री', '  ₹ money  ']) {
      const file = moduleFileName({ id: 'mod-id', title })
      expect(file).toMatch(/^Sterlitee_Questionnaire_[A-Za-z0-9_-]+\.pdf$/)
      expect(file).not.toMatch(/__/)
    }
  })

  it('a non-Latin-only title falls back to the module id', () => {
    expect(moduleFileName({ id: 'sales', title: 'बिक्री' })).toBe('Sterlitee_Questionnaire_sales.pdf')
    expect(moduleFileName({ id: 'sales', title: 'बिक्री' })).not.toBe(moduleFileName({ id: 'finance', title: 'वित्त' }))
  })
})
