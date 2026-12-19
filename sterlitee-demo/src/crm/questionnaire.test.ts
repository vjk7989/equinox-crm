import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { addQuestion, answeredCount, answeredIdsOf, buildSave, flattenAnswer, moduleLink, moveQuestion, nextQuestionId, responsesToCsv, updateQuestion, validateBank, type QBank, type QResponse } from './questionnaire'

const bank = JSON.parse(readFileSync(new URL('../../scripts/questionnaire/fixtures/sample.json', import.meta.url), 'utf8')) as QBank
const q = (id: string) => bank.modules.flatMap(m => m.sections.flatMap(s => s.questions)).find(item => item.id === id)!
const clone = () => JSON.parse(JSON.stringify(bank)) as QBank

describe('flattenAnswer', () => {
  it('joins multi and list answers', () => {
    expect(flattenAnswer(q('sales.sources'), ['Google Ads', 'Walk-ins'])).toBe('Google Ads; Walk-ins')
    expect(flattenAnswer(q('sales.loss-reasons'), ['Price', '', 'Location'])).toBe('Price; Location')
  })
  it('reads yes/no, numbers and blanks', () => {
    expect(flattenAnswer(q('sales.follow-up'), true)).toBe('Yes')
    expect(flattenAnswer(q('sales.team-size'), 12)).toBe('12')
    expect(flattenAnswer(q('sales.notes'), '  ')).toBe('')
    expect(flattenAnswer(q('sales.notes'), undefined)).toBe('')
  })
  it('flattens tables from cell rows or keyed rows, skipping empty rows', () => {
    const rows = [['Asha', '5,00,000', '2'], ['', '', ''], { Person: 'Ravi', 'Target (₹)': '3,00,000', Villas: '1' }]
    expect(flattenAnswer(q('sales.targets'), rows)).toBe('Asha, 5,00,000, 2 | Ravi, 3,00,000, 1')
  })
  it('flattens an Other object', () => {
    expect(flattenAnswer(q('sales.sources'), { selected: ['Google Ads'], other: 'Hoardings' })).toBe('selected: Google Ads; other: Hoardings')
  })
})

describe('responsesToCsv', () => {
  const responses: QResponse[] = [{ id: 'r1', moduleId: 'sales', status: 'submitted', respondent: { name: 'Asha, S', email: 'a@x.com' }, updated: '2026-12-19T10:00:00Z',
    answers: { 'sales.sources': ['Google Ads', 'Walk-ins'], 'sales.notes': 'Line "one"\nline two', 'sales.loss-reasons': ['=cmd'] }, files: { 'sales.sources': [{ path: 'p', name: 'leads.xlsx', size: 1 }] } }]
  const lines = responsesToCsv(bank, responses).split('\r\n')
  it('has one header, one row per response and one column per question id', () => {
    const header = lines[0].split(',')
    expect(header).toContain('sales.sources')
    expect(header).toContain('hr.old')
    expect(header[0]).toBe('response_id')
  })
  it('quotes commas, quotes and newlines and neutralises formulas', () => {
    const csv = lines.join('\r\n')
    expect(csv).toContain('"Asha, S"')
    expect(csv).toContain('"Line ""one""\nline two"')
    expect(csv).toContain("\"'=cmd\"")
    expect(csv).toContain('Google Ads; Walk-ins')
    expect(csv).toContain('sales.sources: leads.xlsx')
    expect(csv).toContain('Sales and leads')
  })
})

describe('counts', () => {
  it('counts answered of visible questions only', () => {
    const count = answeredCount(bank.modules[1], { answers: { 'hr.headcount': 4, 'hr.old': 'x' } })
    expect(count).toEqual({ answered: 1, total: 1 })
  })
  it('collects ids with answers or files', () => {
    expect([...answeredIdsOf([{ id: '1', moduleId: 'sales', answers: { a: '', b: 'x' }, files: { c: [{ path: 'p', name: 'n', size: 1 }] } }])].sort()).toEqual(['b', 'c'])
  })
})

describe('validateBank', () => {
  it('accepts the sample', () => expect(validateBank(bank)).toEqual([]))
  it('rejects duplicate ids', () => {
    const copy = clone(); copy.modules[0].sections[0].questions[1].id = 'sales.sources'
    expect(validateBank(copy).join()).toContain('used twice')
  })
  it('rejects ids without the module prefix or not kebab-case', () => {
    const copy = clone(); copy.modules[0].sections[0].questions[0].id = 'hr.sources'; copy.modules[0].sections[0].questions[1].id = 'sales.Bad_Id'
    expect(validateBank(copy)).toHaveLength(2)
  })
  it('requires options, columns and text', () => {
    const copy = clone(); const list = copy.modules[0].sections[0].questions
    list[3].options = []; list[0].text = ' '
    expect(validateBank(copy).join()).toMatch(/needs at least one option/)
    expect(validateBank(copy).join()).toMatch(/needs question text/)
  })
  it('refuses to drop an answered id', () => {
    const copy = clone(); copy.modules[0].sections[0].questions.pop()
    expect(validateBank(copy, ['sales.stage'])).toEqual(['sales.stage has answers and cannot be deleted; hide it instead'])
    expect(validateBank(copy, ['sales.sources'])).toEqual([])
  })
})

describe('editor changes', () => {
  const at = { module: 0, section: 0, question: 1 }
  it('updates without mutating the original', () => {
    const next = updateQuestion(bank, at, { text: 'New text', hidden: true })
    expect(next.modules[0].sections[0].questions[1]).toMatchObject({ text: 'New text', hidden: true, id: 'sales.follow-up' })
    expect(q('sales.follow-up').text).not.toBe('New text')
    expect(updateQuestion(next, at, { hidden: false }).modules[0].sections[0].questions[1]).not.toHaveProperty('hidden')
  })
  it('moves within a section and keeps ids', () => {
    const next = moveQuestion(bank, at, -1)
    expect(next.modules[0].sections[0].questions.map(x => x.id).slice(0, 2)).toEqual(['sales.follow-up', 'sales.sources'])
    expect(moveQuestion(bank, { ...at, question: 0 }, -1)).toBe(bank)
  })
  it('adds a question with a unique prefixed id', () => {
    const once = addQuestion(bank, { module: 0, section: 0 }, 'Team size?')
    const twice = addQuestion(once, { module: 0, section: 0 }, 'Team size?')
    const ids = twice.modules[0].sections[0].questions.map(x => x.id)
    expect(ids.slice(-2)).toEqual(['sales.team-size-2', 'sales.team-size-3'])
    expect(validateBank(twice)).toEqual([])
  })
  it('does not reuse the id of a hidden question', () => expect(nextQuestionId(bank.modules[1], 'old')).toBe('hr.old-2'))
  it('builds the save payload only when valid', () => {
    const ok = buildSave(bank, [], 'admin@x.com', 5)
    expect(ok.payload).toEqual({ doc: bank, updated: 5, updatedBy: 'admin@x.com' })
    const copy = clone(); copy.modules[0].sections[0].questions[0].id = 'x'
    const bad = buildSave(copy, [], 'admin@x.com', 5)
    expect(bad.payload).toBeNull()
    expect(bad.errors.length).toBeGreaterThan(0)
  })
  it('links per module', () => expect(moduleLink('sales')).toBe('https://sterlitee-questionnaire.web.app/?m=sales'))
})
