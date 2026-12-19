// Builds the fillable + printable questionnaire PDFs from questions.json (pdf-lib, AcroForm).
// Usage: node scripts/questionnaire/make-pdf.mjs <questions.json> <output folder>
//
// Field names, so a filled PDF can be read back with the bank:
//   single / yesno / scale   radio group named <questionId>; export value = the option text (scale: the number)
//   multi                    checkboxes <questionId>__<n>, n = 1-based position in `options`
//   other                    checkbox <questionId>__other and text <questionId>__other-text
//   text/number/money/date/longtext   text <questionId>
//   list                     text <questionId>__<n>, n = 1..5
//   table                    text <questionId>__r<row>c<column>, both 1-based
//   respondent               text <moduleId>.respondent__name | role | email | phone
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PDFDocument, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'

const here = dirname(fileURLToPath(import.meta.url))
const PAGE = { w: 595.28, h: 841.89 }
const M = 48
const W = PAGE.w - 2 * M
const INK = rgb(0.1, 0.1, 0.12)
const MUTED = rgb(0.4, 0.4, 0.44)
const LINE = rgb(0.62, 0.64, 0.68)
const ACCENT = rgb(0.09, 0.3, 0.42)
const TINT = rgb(0.93, 0.95, 0.97)
const BOTTOM = 56
const TITLE = 'Client questionnaire'

export const moduleFileName = module => `Sterlitee_Questionnaire_${String(module.title).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || module.id}.pdf`

export async function buildPdf(bank, modules, { complete = false } = {}) {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const regular = await doc.embedFont(readFileSync(join(here, 'fonts/NotoSans-Regular.ttf')), { subset: false })
  const bold = await doc.embedFont(readFileSync(join(here, 'fonts/NotoSans-Bold.ttf')), { subset: true })
  const logo = await doc.embedPng(readFileSync(resolve(here, '../../public/brand-logo-h.png')))
  const form = doc.getForm()
  const footers = []
  let page = null
  let y = 0
  let label = ''

  const newPage = () => { page = doc.addPage([PAGE.w, PAGE.h]); footers.push({ page, label }); y = PAGE.h - M }
  const ensure = height => { if (y - height < BOTTOM) newPage() }
  const widths = new Map()
  const widthOf = (text, font, size) => {
    const key = `${size}|${font === bold ? 'b' : 'r'}|${text}`
    let value = widths.get(key)
    if (value === undefined) { value = font.widthOfTextAtSize(text, size); widths.set(key, value) }
    return value
  }
  // Greedy wrap; a single word wider than the line is split by characters so it stays inside the margins.
  const wrap = (text, font, size, width) => {
    const out = []
    const space = widthOf(' ', font, size)
    for (const paragraph of String(text ?? '').split('\n')) {
      let line = ''
      let lineW = 0
      for (let word of paragraph.split(/\s+/).filter(Boolean)) {
        while (widthOf(word, font, size) > width) {
          if (line) { out.push(line); line = ''; lineW = 0 }
          let cut = word.length - 1
          while (cut > 1 && widthOf(word.slice(0, cut), font, size) > width) cut--
          out.push(word.slice(0, cut)); word = word.slice(cut)
        }
        const w = widthOf(word, font, size)
        if (line && lineW + space + w > width) { out.push(line); line = word; lineW = w } else { line = line ? `${line} ${word}` : word; lineW = line === word ? w : lineW + space + w }
      }
      out.push(line)
    }
    return out
  }
  const draw = (text, { x = M, font = regular, size = 10, color = INK, width = W, gap = 1.35 } = {}) => {
    const lines = wrap(text, font, size, width)
    for (const line of lines) {
      ensure(size * gap)
      y -= size * gap
      if (line) page.drawText(line, { x, y: y + size * 0.25, size, font, color })
    }
    return lines.length
  }
  const heightOf = (text, font, size, width, gap = 1.35) => wrap(text, font, size, width).length * size * gap
  // A field name that would nest under (or collide with) an existing one has its dots replaced, so the build never fails.
  const used = new Set()
  const parents = new Set()
  const prefixes = name => name.split('.').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('.'))
  const clash = name => used.has(name) || parents.has(name) || prefixes(name).some(prefix => used.has(prefix))
  const fname = name => {
    let candidate = name
    if (clash(candidate)) candidate = name.replace(/\./g, '-')
    for (let n = 2; clash(candidate); n++) candidate = `${name.replace(/\./g, '-')}-${n}`
    used.add(candidate)
    prefixes(candidate).forEach(prefix => parents.add(prefix))
    return candidate
  }
  const textField = (name, x, top, width, height, { multiline = false, size = 10 } = {}) => {
    const field = form.createTextField(fname(name))
    if (multiline) field.enableMultiline()
    field.addToPage(page, { x, y: top - height, width, height, borderWidth: 0.8, borderColor: LINE, backgroundColor: rgb(1, 1, 1), textColor: INK, font: regular })
    field.setFontSize(size)
    return field
  }
  const box = { width: 11, height: 11, borderWidth: 0.8, borderColor: LINE, backgroundColor: rgb(1, 1, 1) }

  // ----- header pieces -----
  const drawLogo = (width) => {
    const height = (width * logo.height) / logo.width
    ensure(height + 8)
    page.drawImage(logo, { x: M, y: y - height, width, height })
    y -= height + 10
  }
  const instructions = () => {
    const lines = ['Fill this in on screen (any PDF reader) or print it and write by hand. Tick the boxes that apply and write in the lines.',
      'Not sure? Leave it blank, or tick "Other" and tell us. "Suggested" marks what we recommend; you can choose differently.',
      'Where a question asks you to attach a file (price list, Excel sheet, policy), send it back with this PDF by email.']
    const h = lines.reduce((sum, line) => sum + heightOf(line, regular, 9, W - 24), 0) + 20
    ensure(h + 10)
    page.drawRectangle({ x: M, y: y - h, width: W, height: h, color: TINT })
    y -= 8
    for (const line of lines) draw(line, { x: M + 12, size: 9, color: INK, width: W - 24 })
    y -= 14
  }

  const respondent = module => {
    ensure(130)
    draw('About you', { font: bold, size: 11, color: ACCENT })
    y -= 4
    const fields = [['name', 'Name'], ['role', 'Role'], ['email', 'Email'], ['phone', 'Phone']]
    const colW = (W - 14) / 2
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 2; col++) {
        const [key, text] = fields[row * 2 + col]
        const x = M + col * (colW + 14)
        page.drawText(text, { x, y: y - 9, size: 8.5, font: regular, color: MUTED })
        textField(`${module.id}.respondent__${key}`, x, y - 12, colW, 22)
      }
      y -= 12 + 22 + 8
    }
    y -= 6
  }

  const moduleHeader = (module, number) => {
    label = module.title
    newPage()
    if (!complete) { drawLogo(170); draw(TITLE, { size: 10, color: MUTED }) } else draw(`Module ${number}`, { size: 9, color: MUTED })
    y -= 4
    draw(module.title, { font: bold, size: 20, color: ACCENT, gap: 1.25 })
    y -= 3
    draw(`To be filled by: ${module.who || 'the person who knows this area best'}${module.minutes ? `   |   About ${module.minutes} minutes` : ''}`, { size: 10, font: bold })
    if (module.intro) { y -= 2; draw(module.intro, { size: 10, color: MUTED }) }
    y -= 8
    if (!complete) instructions()
    respondent(module)
  }

  // ----- question controls -----
  const choiceList = (q, options, kind) => {
    let group = null
    if (kind === 'radio') group = form.createRadioGroup(fname(q.id))
    const seen = new Set()
    options.forEach((option, index) => {
      const labelW = W - 60 - (q.default === option ? 56 : 0)
      const h = Math.max(15, heightOf(option, regular, 10, labelW))
      ensure(h + 3 + (q.other && index === options.length - 1 ? 24 : 0))
      const top = y
      if (group) {
        if (seen.has(option)) return
        seen.add(option)
        group.addOptionToPage(option, page, { x: M + 18, y: top - 13, ...box, borderColor: LINE })
      } else form.createCheckBox(fname(`${q.id}__${index + 1}`)).addToPage(page, { x: M + 18, y: top - 13, ...box })
      const lines = wrap(option, regular, 10, labelW)
      lines.forEach((line, i) => page.drawText(line, { x: M + 36, y: top - 10.5 - i * 13.5, size: 10, font: regular, color: INK }))
      if (q.default === option) {
        const tagX = M + 36 + regular.widthOfTextAtSize(lines.at(-1), 10) + 8
        const tagY = top - 10.5 - (lines.length - 1) * 13.5
        page.drawRectangle({ x: tagX, y: tagY - 3, width: 50, height: 12, color: TINT, borderColor: ACCENT, borderWidth: 0.5 })
        page.drawText('Suggested', { x: tagX + 5, y: tagY, size: 7.5, font: bold, color: ACCENT })
      }
      y = top - h - 3
    })
    if (q.other) {
      ensure(24)
      const top = y
      form.createCheckBox(fname(`${q.id}__other`)).addToPage(page, { x: M + 18, y: top - 13, ...box })
      page.drawText('Other:', { x: M + 36, y: top - 10.5, size: 10, font: regular, color: INK })
      textField(`${q.id}__other-text`, M + 74, top - 1, W - 74, 17, { size: 9.5 })
      y = top - 24
    }
  }

  const scale = q => {
    const min = Number.isFinite(q.min) ? q.min : 1
    const max = Math.min(Number.isFinite(q.max) ? q.max : 5, min + 10)
    const group = form.createRadioGroup(fname(q.id))
    const count = max - min + 1
    const step = Math.min(44, (W - 80) / Math.max(1, count - 1))
    ensure(54)
    const top = y
    const x0 = M + 40
    for (let n = min; n <= max; n++) {
      const x = x0 + (n - min) * step
      group.addOptionToPage(String(n), page, { x: x - 5.5, y: top - 14, ...box })
      const label = String(n)
      page.drawText(label, { x: x - regular.widthOfTextAtSize(label, 9) / 2, y: top - 26, size: 9, font: regular, color: MUTED })
    }
    if (q.minLabel) page.drawText(q.minLabel, { x: M, y: top - 40, size: 8, font: regular, color: MUTED })
    if (q.maxLabel) page.drawText(q.maxLabel, { x: M + W - regular.widthOfTextAtSize(q.maxLabel, 8), y: top - 40, size: 8, font: regular, color: MUTED })
    y = top - 50
  }

  const table = q => {
    const columns = q.columns?.length ? q.columns : ['']
    const rows = Number.isInteger(q.rows) && q.rows > 0 ? q.rows : 5
    const colW = W / columns.length
    const size = columns.length > 5 ? 8.5 : 9.5
    const headH = Math.max(...columns.map(c => heightOf(c, bold, 8.5, colW - 8))) + 8
    const header = () => {
      ensure(headH + 24)
      columns.forEach((column, c) => {
        page.drawRectangle({ x: M + c * colW, y: y - headH, width: colW, height: headH, color: TINT, borderColor: LINE, borderWidth: 0.6 })
        wrap(column, bold, 8.5, colW - 8).forEach((line, i) => page.drawText(line, { x: M + c * colW + 4, y: y - 11 - i * 11.5, size: 8.5, font: bold, color: INK }))
      })
      y -= headH
    }
    header()
    for (let r = 1; r <= rows; r++) {
      if (y - 22 < BOTTOM) { newPage(); header() }
      columns.forEach((_, c) => textField(`${q.id}__r${r}c${c + 1}`, M + c * colW, y, colW, 22, { size }))
      y -= 22
    }
    y -= 4
  }

  const control = q => {
    switch (q.type) {
      case 'single': return choiceList(q, q.options ?? [], 'radio')
      case 'yesno': return choiceList(q, ['Yes', 'No'], 'radio')
      case 'multi': return choiceList(q, q.options ?? [], 'check')
      case 'longtext': ensure(96); textField(q.id, M, y, W, 90, { multiline: true }); y -= 96; return
      case 'list':
        for (let n = 1; n <= 5; n++) {
          ensure(26)
          page.drawText(`${n}.`, { x: M + 2, y: y - 14, size: 9.5, font: regular, color: MUTED })
          textField(`${q.id}__${n}`, M + 18, y, W - 18, 21)
          y -= 24
        }
        return
      case 'table': return table(q)
      case 'scale': return scale(q)
      default: {
        const widths = { number: 180, money: 200, date: 150 }
        ensure(30)
        const width = widths[q.type] ?? W
        let x = M
        if (q.type === 'money') { page.drawText('₹', { x, y: y - 15, size: 11, font: regular, color: MUTED }); x += 16 }
        textField(q.id, x, y, q.type === 'money' ? width - 16 : width, 22)
        if (q.type === 'date') page.drawText('DD / MM / YYYY', { x: x + width + 8, y: y - 15, size: 8.5, font: regular, color: MUTED })
        y -= 30
      }
    }
  }

  const question = (q, number) => {
    const numW = 22
    const head = heightOf(q.text, bold, 10.5, W - numW) + (q.help ? heightOf(q.help, regular, 9, W - numW) : 0) + 6
    ensure(head + ({ table: 100, longtext: 100, list: 60, scale: 60 }[q.type] ?? 40))
    const top = y
    page.drawText(`${number}.`, { x: M, y: top - 10.5 * 1.1, size: 10.5, font: bold, color: ACCENT })
    draw(q.text + (q.required ? ' *' : ''), { x: M + numW, font: bold, size: 10.5, width: W - numW })
    if (q.help) draw(q.help, { x: M + numW, size: 9, color: MUTED, width: W - numW })
    y -= 5
    control(q)
    if (q.upload) {
      const text = `Attach: ${q.uploadHint || 'a file if you have one'} - attach the file when you send this back`
      draw(text, { x: M + numW, size: 8.5, color: ACCENT, width: W - numW })
    }
    y -= 12
  }

  // ----- document -----
  if (complete) {
    label = ''
    newPage()
    drawLogo(210)
    y -= 70
    draw(bank.title || TITLE, { font: bold, size: 28, color: ACCENT, gap: 1.2 })
    y -= 8
    if (bank.intro) draw(bank.intro, { size: 11, color: MUTED })
    y -= 24
    instructions()
    y -= 8
    draw('Modules', { font: bold, size: 12, color: ACCENT })
    y -= 4
    modules.forEach((module, i) => {
      draw(`${i + 1}.  ${module.title}`, { font: bold, size: 10.5 })
      draw(`To be filled by: ${module.who || '-'}${module.minutes ? `  |  about ${module.minutes} min` : ''}`, { x: M + 22, size: 9, color: MUTED })
      y -= 3
    })
  }
  modules.forEach((module, mi) => {
    moduleHeader(module, mi + 1)
    let number = 0
    for (const section of module.sections ?? []) {
      const qs = (section.questions ?? []).filter(q => !q.hidden)
      if (!qs.length) continue
      ensure(70)
      y -= 6
      draw(section.title, { font: bold, size: 13, color: ACCENT })
      page.drawLine({ start: { x: M, y: y - 1 }, end: { x: M + W, y: y - 1 }, thickness: 0.8, color: ACCENT })
      y -= 10
      for (const q of qs) question(q, ++number)
    }
  })

  const total = doc.getPageCount()
  footers.forEach(({ page: p, label: text }, i) => {
    const left = `Sterlitee  |  ${text ? `${TITLE}: ${text}` : TITLE}`
    p.drawText(left, { x: M, y: 28, size: 8, font: regular, color: MUTED })
    const right = `Page ${i + 1} of ${total}`
    p.drawText(right, { x: PAGE.w - M - regular.widthOfTextAtSize(right, 8), y: 28, size: 8, font: regular, color: MUTED })
  })
  form.updateFieldAppearances(regular)
  return doc.save()
}

export async function makeAll(bank, outDir) {
  mkdirSync(outDir, { recursive: true })
  const modules = (bank.modules ?? []).filter(module => !module.hidden)
  const written = []
  for (const module of modules) {
    const file = join(outDir, moduleFileName(module))
    writeFileSync(file, await buildPdf(bank, [module]))
    written.push(file)
  }
  const complete = join(outDir, 'Sterlitee_Questionnaire_Complete.pdf')
  writeFileSync(complete, await buildPdf(bank, modules, { complete: true }))
  return [...written, complete]
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output] = process.argv.slice(2)
  if (!input || !output) { console.error('Usage: node scripts/questionnaire/make-pdf.mjs <questions.json> <output folder>'); process.exit(1) }
  const files = await makeAll(JSON.parse(readFileSync(input, 'utf8')), output)
  for (const file of files) console.log(file)
}
