import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkFile, cleanAnswers, extensionOf, missingRequired, parseRespondent, rateAllowed, safeFileName, validateAnswer, type Bank, type Question } from './qLib'

const bank = JSON.parse(readFileSync(new URL('../../questionnaire/sample.json', import.meta.url), 'utf8')) as Bank
const q = (extra: Partial<Question>): Question => ({ id: 'x.q', text: 'Q', type: 'text', ...extra })

describe('validateAnswer', () => {
  it('treats empty values as no answer', () => {
    for (const empty of [null, '', []]) expect(validateAnswer(q({ type: 'number' }), empty)).toBeNull()
  })
  it('single and multi accept listed options and Other only when allowed', () => {
    const single = q({ type: 'single', options: ['A', 'B'] })
    expect(validateAnswer(single, 'A')).toBeNull()
    expect(validateAnswer(single, 'C')).not.toBeNull()
    expect(validateAnswer(single, 'Other: C')).not.toBeNull()
    expect(validateAnswer({ ...single, other: true }, 'Other: C')).toBeNull()
    const multi = q({ type: 'multi', options: ['A', 'B'], other: true })
    expect(validateAnswer(multi, ['A', 'Other: z'])).toBeNull()
    expect(validateAnswer(multi, ['A', 'Z'])).not.toBeNull()
    expect(validateAnswer(multi, 'A')).not.toBeNull()
  })
  it('checks scalar types', () => {
    expect(validateAnswer(q({ type: 'yesno' }), 'yes')).toBeNull()
    expect(validateAnswer(q({ type: 'yesno' }), true)).not.toBeNull()
    expect(validateAnswer(q({ type: 'number' }), 12.5)).toBeNull()
    expect(validateAnswer(q({ type: 'number' }), '12')).not.toBeNull()
    expect(validateAnswer(q({ type: 'number' }), Infinity)).not.toBeNull()
    expect(validateAnswer(q({ type: 'money' }), -1)).not.toBeNull()
    expect(validateAnswer(q({ type: 'date' }), '2026-12-19')).toBeNull()
    expect(validateAnswer(q({ type: 'date' }), '19/12/2026')).not.toBeNull()
    expect(validateAnswer(q({ type: 'date' }), '2026-13-40')).not.toBeNull()
    expect(validateAnswer(q({ type: 'scale', min: 1, max: 5 }), 5)).toBeNull()
    expect(validateAnswer(q({ type: 'scale', min: 1, max: 5 }), 6)).not.toBeNull()
    expect(validateAnswer(q({ type: 'scale', min: 1, max: 5 }), 2.5)).not.toBeNull()
  })
  it('limits string length to 5000', () => {
    expect(validateAnswer(q({ type: 'longtext' }), 'a'.repeat(5000))).toBeNull()
    expect(validateAnswer(q({ type: 'longtext' }), 'a'.repeat(5001))).not.toBeNull()
    expect(validateAnswer(q({ type: 'list' }), ['ok', 'a'.repeat(5001)])).not.toBeNull()
  })
  it('table rows must match the columns and stay within 200 rows', () => {
    const table = q({ type: 'table', columns: ['a', 'b'] })
    expect(validateAnswer(table, [['1', '2']])).toBeNull()
    expect(validateAnswer(table, [['1']])).not.toBeNull()
    expect(validateAnswer(table, Array.from({ length: 200 }, () => ['1', '2']))).toBeNull()
    expect(validateAnswer(table, Array.from({ length: 201 }, () => ['1', '2']))).not.toBeNull()
    expect(validateAnswer(q({ type: 'list' }), Array.from({ length: 201 }, () => 'x'))).not.toBeNull()
  })
})

describe('cleanAnswers and missingRequired', () => {
  it('rejects unknown questions and questions from another module', () => {
    expect(cleanAnswers(bank, 'sales', { 'nope.x': 'a' })).toHaveProperty('error')
    expect(cleanAnswers(bank, 'sales', { 'inventory.launch': '2026-12-19' })).toHaveProperty('error')
  })
  it('drops empty answers and keeps valid ones', () => {
    expect(cleanAnswers(bank, 'sales', { 'sales.team-name': 'Asha', 'sales.team-size': null, 'sales.sources': [] })).toEqual({ answers: { 'sales.team-name': 'Asha' } })
  })
  it('rejects a bad shape and non-object answers', () => {
    expect(cleanAnswers(bank, 'sales', { 'sales.team-size': 'ten' })).toHaveProperty('error')
    expect(cleanAnswers(bank, 'sales', [])).toHaveProperty('error')
  })
  it('lists required questions that are unanswered', () => {
    expect(missingRequired(bank, 'sales', {})).toEqual(['sales.sources'])
    expect(missingRequired(bank, 'sales', { 'sales.sources': ['Website'] })).toEqual([])
  })
})

describe('parseRespondent', () => {
  it('requires a name and trims', () => {
    expect(parseRespondent({ name: ' Asha ', email: 'a@b.c' })).toEqual({ name: 'Asha', role: '', email: 'a@b.c', phone: '' })
    expect(parseRespondent({ name: ' ' })).toHaveProperty('error')
    expect(parseRespondent(null)).toHaveProperty('error')
  })
})

describe('file checks', () => {
  it('accepts the allowed types', () => {
    for (const [name, type] of [['a.pdf', 'application/pdf'], ['a.XLSX', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['a.csv', ''], ['a.html', 'text/html'], ['a.jpeg', 'image/jpeg']]) expect(checkFile(name, 1000, type)).toBeNull()
  })
  it('refuses other extensions, mismatched types and bad sizes', () => {
    expect(checkFile('a.exe', 10, 'application/octet-stream')).not.toBeNull()
    expect(checkFile('a.pdf', 10, 'image/png')).not.toBeNull()
    expect(checkFile('a.pdf', 25 * 1024 * 1024 + 1, 'application/pdf')).not.toBeNull()
    expect(checkFile('a.pdf', 25 * 1024 * 1024, 'application/pdf')).toBeNull()
    expect(checkFile('a.pdf', 0, 'application/pdf')).not.toBeNull()
    expect(checkFile('noext', 10, '')).not.toBeNull()
  })
  it('builds a safe storage name', () => {
    expect(extensionOf('Price List.XLSX')).toBe('xlsx')
    expect(safeFileName('../../Price List (final).XLSX')).toBe('Price-List-final.xlsx')
    expect(safeFileName('###.pdf')).toBe('file.pdf')
  })
})

describe('rateAllowed', () => {
  it('allows 60 per minute per key then resets', () => {
    const hits = new Map()
    for (let i = 0; i < 60; i += 1) expect(rateAllowed(hits, 'ip', 1000)).toBe(true)
    expect(rateAllowed(hits, 'ip', 1500)).toBe(false)
    expect(rateAllowed(hits, 'other', 1500)).toBe(true)
    expect(rateAllowed(hits, 'ip', 61_000)).toBe(true)
  })
})

describe('the real question bank', () => {
  const real = JSON.parse(readFileSync(new URL('../../questionnaire/questions.json', import.meta.url), 'utf8')) as Bank
  const all = real.modules.flatMap(mod => mod.sections.flatMap(section => section.questions.map(question => ({ mod, question }))))
  const sampleAnswer = (question: Question) => {
    switch (question.type) {
      case 'single': return question.options![0]
      case 'multi': return [question.options![0]]
      case 'yesno': return 'yes'
      case 'number': case 'money': return 5
      case 'date': return '2026-12-19'
      case 'scale': return question.min ?? 1
      case 'list': return ['a']
      case 'table': return [question.columns!.map(() => 'x')]
      default: return 'text'
    }
  }
  it('has unique module-prefixed ids and complete type fields', () => {
    expect(new Set(all.map(item => item.question.id)).size).toBe(all.length)
    for (const { mod, question } of all) {
      expect(question.id.startsWith(mod.id + '.')).toBe(true)
      if (question.type === 'single' || question.type === 'multi') expect(question.options?.length).toBeGreaterThan(0)
      if (question.type === 'table') expect(question.columns?.length).toBeGreaterThan(0)
      if (question.default !== undefined) expect(['single', 'yesno']).toContain(question.type)
    }
  })
  it('validates a sample answer for every question and every module as a whole', () => {
    for (const { question } of all) expect(validateAnswer(question, sampleAnswer(question)), question.id).toBeNull()
    for (const mod of real.modules) {
      const answers = Object.fromEntries(mod.sections.flatMap(section => section.questions).map(question => [question.id, sampleAnswer(question)]))
      expect(cleanAnswers(real, mod.id, answers), mod.id).toHaveProperty('answers')
      expect(missingRequired(real, mod.id, answers)).toEqual([])
    }
  })
})
