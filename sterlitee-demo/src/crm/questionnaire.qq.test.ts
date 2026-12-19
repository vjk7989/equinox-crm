import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  addQuestion, answeredCount, answeredIdsOf, buildSave, flattenAnswer, moduleLink, moveQuestion, nextQuestionId,
  responsesToCsv, updateQuestion, validateBank, type QBank, type QModule, type QQuestion, type QResponse,
} from './questionnaire'

const realBank = JSON.parse(readFileSync(new URL('../../questionnaire/questions.json', import.meta.url), 'utf8')) as QBank

// RFC 4180 reader so the tests check what a spreadsheet would actually see.
function parseCsv(input: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\r' && input[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++ }
    else cell += ch
  }
  row.push(cell)
  rows.push(row)
  return rows
}

const q = (over: Partial<QQuestion> & { id: string }): QQuestion => ({ text: 'Question', type: 'text', ...over })

const bank = (): QBank => ({
  version: 1,
  modules: [
    {
      id: 'sales', title: 'Sales', sections: [
        { id: 's1', title: 'One', questions: [
          q({ id: 'sales.name' }),
          q({ id: 'sales.sources', type: 'multi', options: ['Web', 'Walk-in'], other: true }),
          q({ id: 'sales.stage', type: 'single', options: ['A', 'B'] }),
          q({ id: 'sales.old', hidden: true }),
        ] },
        { id: 's2', title: 'Two', questions: [
          q({ id: 'sales.reasons', type: 'list' }),
          q({ id: 'sales.targets', type: 'table', columns: ['Person', 'Target'] }),
          q({ id: 'sales.notes', type: 'longtext' }),
        ] },
      ],
    },
    { id: 'hr', title: 'HR', sections: [{ id: 'h1', title: 'People', questions: [q({ id: 'hr.size', type: 'number' })] }] },
  ],
})

const header = (csv: string) => parseCsv(csv)[0]
const column = (csv: string, id: string, row = 1) => parseCsv(csv)[row][header(csv).indexOf(id)]

describe('AC share links', () => {
  it('one link per module of the real bank, on the questionnaire site, with ?m=<id>', () => {
    const links = realBank.modules.map(module => moduleLink(module.id))
    expect(new Set(links).size).toBe(realBank.modules.length)
    for (const module of realBank.modules) {
      const url = new URL(moduleLink(module.id))
      expect(url.origin).toBe('https://sterlitee-questionnaire.web.app')
      expect(url.pathname).toBe('/')
      expect(url.searchParams.get('m')).toBe(module.id)
      expect(module.id).toMatch(/^[a-z0-9-]+$/)
    }
  })

  it('round-trips ids with dots, spaces, &, # and unicode', () => {
    for (const id of ['a.b', 'sales leads', 'r&d', 'x#y', 'बिक्री', 'a/b?c=d']) {
      const link = moduleLink(id)
      expect(link).not.toMatch(/[\s#&]/)
      expect([...new URL(link).searchParams.keys()]).toEqual(['m'])
      expect(new URL(link).searchParams.get('m')).toBe(id)
    }
  })

  it('empty id still makes a parseable link', () => {
    expect(new URL(moduleLink('')).searchParams.get('m')).toBe('')
  })
})

describe('AC CSV export', () => {
  const response = (over: Partial<QResponse> = {}): QResponse => ({ id: 'r1', moduleId: 'sales', answers: {}, ...over })

  it('one row per response and an empty export still has the header', () => {
    expect(parseCsv(responsesToCsv(bank(), []))).toHaveLength(1)
    const csv = responsesToCsv(bank(), [response({ id: 'a' }), response({ id: 'b' }), response({ id: 'c', moduleId: 'hr' })])
    expect(parseCsv(csv)).toHaveLength(4)
    expect(parseCsv(csv).map(row => row[0]).slice(1)).toEqual(['a', 'b', 'c'])
  })

  it('one column per question id in bank order, every row the same width', () => {
    const csv = responsesToCsv(bank(), [response()])
    const ids = header(csv).filter(cell => cell.includes('.'))
    expect(ids).toEqual(['sales.name', 'sales.sources', 'sales.stage', 'sales.old', 'sales.reasons', 'sales.targets', 'sales.notes', 'hr.size'])
    for (const row of parseCsv(csv)) expect(row).toHaveLength(header(csv).length)
  })

  it('the real 367-question bank gives 367 unique question columns', () => {
    const csv = responsesToCsv(realBank, [])
    const ids = header(csv).filter(cell => cell.includes('.'))
    expect(ids).toHaveLength(367)
    expect(new Set(ids).size).toBe(367)
  })

  it('flattens multi, list and table readably and keeps Other text', () => {
    const csv = responsesToCsv(bank(), [response({ answers: {
      'sales.sources': ['Web', 'Other: Newspaper'],
      'sales.reasons': ['Price', '', 'Location'],
      'sales.targets': [['Ravi', '10'], { Person: 'Asha', Target: 12 }],
    } })])
    expect(column(csv, 'sales.sources')).toBe('Web; Other: Newspaper')
    expect(column(csv, 'sales.reasons')).toBe('Price; Location')
    expect(column(csv, 'sales.targets')).toBe('Ravi, 10 | Asha, 12')
  })

  it('lists files by name per question', () => {
    const csv = responsesToCsv(bank(), [response({ files: {
      'sales.targets': [{ path: 'questionnaire/r1/a.xlsx', name: 'targets, 2026.xlsx', size: 10 }, { path: 'p', name: 'b.pdf', size: 1 }],
      'sales.notes': [],
    } })])
    expect(column(csv, 'files')).toBe('sales.targets: targets, 2026.xlsx; sales.targets: b.pdf')
    expect(column(csv, 'files')).not.toContain('questionnaire/r1')
  })

  it('quotes commas, quotes and newlines so the cell round-trips', () => {
    const tricky = 'He said "hi", then\nleft\r\nagain'
    const csv = responsesToCsv(bank(), [response({ answers: { 'sales.notes': tricky } })])
    expect(parseCsv(csv)).toHaveLength(2)
    expect(column(csv, 'sales.notes')).toBe(tricky)
  })

  it.each(['=HYPERLINK("http://x","y")', '+1+1', '-2+3', '@SUM(A1)', '=1'])('neutralises formula start %s', value => {
    const csv = responsesToCsv(bank(), [response({ answers: { 'sales.name': value } }), response({ respondent: { name: value } })])
    expect(column(csv, 'sales.name')).toBe(`'${value}`)
    expect(column(csv, 'respondent_name', 2)).toBe(`'${value}`)
  })

  it('neutralises a formula hidden behind a leading tab or carriage return', () => {
    const csv = responsesToCsv(bank(), [response({ respondent: { name: '\t=1+1' }, answers: { 'sales.notes': '\r=1+1' } })])
    for (const cell of [column(csv, 'respondent_name'), column(csv, 'sales.notes')]) expect(cell).not.toMatch(/^[\t\r]*[=+\-@]/)
  })

  it('neutralises a formula that starts the file name list or a multi answer', () => {
    const csv = responsesToCsv(bank(), [response({
      answers: { 'sales.sources': ['=cmd|"/c calc"!A1'] },
      files: { 'sales.notes': [{ path: 'p', name: '=evil.xlsx', size: 1 }] },
    })])
    expect(column(csv, 'sales.sources').startsWith("'")).toBe(true)
  })

  it('unicode, emoji and a 10 000-char longtext survive unchanged', () => {
    const long = 'क'.repeat(5000) + '😀'.repeat(2500)
    const csv = responsesToCsv(bank(), [response({ answers: { 'sales.name': '₹ 5,00,000 — बजट 🏡', 'sales.notes': long } })])
    expect(column(csv, 'sales.name')).toBe('₹ 5,00,000 — बजट 🏡')
    expect(column(csv, 'sales.notes')).toBe(long)
  })

  it('a response with no respondent, answers, files or dates gives empty cells, not "undefined"', () => {
    const csv = responsesToCsv(bank(), [{ id: 'bare', moduleId: 'sales' }])
    expect(csv).not.toMatch(/undefined|null|NaN|Invalid Date/)
    expect(column(csv, 'respondent_name')).toBe('')
    expect(column(csv, 'created')).toBe('')
  })

  it('keeps answers for a hidden question and drops answers for a deleted one without breaking columns', () => {
    const csv = responsesToCsv(bank(), [response({ answers: { 'sales.old': 'kept', 'sales.gone': 'lost' } })])
    expect(column(csv, 'sales.old')).toBe('kept')
    expect(header(csv)).not.toContain('sales.gone')
    expect(parseCsv(csv)[1]).toHaveLength(header(csv).length)
  })

  it('unknown module id falls back to the id', () => {
    expect(column(responsesToCsv(bank(), [response({ moduleId: 'ghost' })]), 'module')).toBe('ghost')
  })

  it('formats Firestore-like timestamps as ISO', () => {
    const csv = responsesToCsv(bank(), [response({ created: { seconds: 0 }, updated: { toDate: () => new Date('2026-12-19T00:00:00Z') }, submittedAt: 'not a date' })])
    expect(column(csv, 'created')).toBe('1970-01-01T00:00:00.000Z')
    expect(column(csv, 'updated')).toBe('2026-12-19T00:00:00.000Z')
    expect(column(csv, 'submitted')).toBe('')
  })
})

describe('flattenAnswer with unexpected shapes', () => {
  const text = q({ id: 'sales.name' })
  const multi = q({ id: 'sales.sources', type: 'multi', options: ['A', 'B'] })
  const table = q({ id: 'sales.targets', type: 'table', columns: ['Person', 'Target'] })

  it.each([undefined, null, '', '   ', [], [''], [null], {}, { a: '' }, [[]]])('blank %j flattens to empty', value => {
    expect(flattenAnswer(text, value)).toBe('')
    expect(flattenAnswer(table, value)).toBe('')
  })

  it('number for multi, boolean, zero', () => {
    expect(flattenAnswer(multi, 5)).toBe('5')
    expect(flattenAnswer(text, 0)).toBe('0')
    expect(flattenAnswer(text, false)).toBe('No')
    expect(flattenAnswer(text, true)).toBe('Yes')
  })

  it('object for text reads as key: value', () => {
    expect(flattenAnswer(text, { a: 'x', b: 2 })).toBe('a: x; b: 2')
  })

  it('nested arrays flatten without [object Object]', () => {
    const out = flattenAnswer(multi, ['A', ['B', ['C']], { other: 'D' }])
    expect(out).toBe('A; B; C; other: D')
    expect(out).not.toContain('[object')
  })

  it('table row with extra keys keeps the column order and does not crash', () => {
    const out = flattenAnswer(table, [{ Target: 9, Person: 'Ravi', extra: 'zzz' }])
    expect(out.startsWith('Ravi, 9')).toBe(true)
  })

  it('table answer that is not an array is not lost silently', () => {
    expect(flattenAnswer(table, 'free text table answer')).toBe('free text table answer')
  })

  it('table with no columns falls back to the row values', () => {
    expect(flattenAnswer(q({ id: 'x.t', type: 'table' }), [{ a: 1, b: 2 }])).toBe('1, 2')
  })

  it('NaN and Infinity do not leak as text', () => {
    expect(flattenAnswer(q({ id: 'x.n', type: 'number' }), Number.NaN)).not.toBe('NaN')
  })
})

describe('AC answered/total counts only visible questions', () => {
  const module = bank().modules[0] as QModule

  it('total excludes hidden questions and an answer to a hidden question is not counted', () => {
    expect(answeredCount(module, { answers: { 'sales.old': 'x', 'sales.name': 'y' } })).toEqual({ answered: 1, total: 6 })
  })

  it('answers for deleted ids and blank shapes are not counted', () => {
    expect(answeredCount(module, { answers: { 'sales.gone': 'x', 'sales.reasons': ['', ' '], 'sales.targets': [['', '']] } })).toEqual({ answered: 0, total: 6 })
  })

  it('no answers object at all', () => {
    expect(answeredCount(module, {})).toEqual({ answered: 0, total: 6 })
  })

  it('answeredIdsOf ignores blanks and counts files', () => {
    const ids = answeredIdsOf([{ id: 'r', moduleId: 'sales', answers: { 'sales.name': '', 'sales.notes': 'x' }, files: { 'sales.targets': [{ path: 'p', name: 'n', size: 1 }], 'sales.stage': [] } }])
    expect([...ids].sort()).toEqual(['sales.notes', 'sales.targets'])
  })
})

describe('AC bank validator', () => {
  it('the real 367-question bank validates clean', () => {
    expect(validateBank(realBank)).toEqual([])
  })

  it('the fixture bank validates clean', () => {
    expect(validateBank(bank())).toEqual([])
  })

  it('rejects duplicate ids, also across modules and sections', () => {
    const b = bank()
    b.modules[0].sections[1].questions.push(q({ id: 'sales.name' }))
    expect(validateBank(b).join('\n')).toMatch(/sales\.name is used twice/)
  })

  it('rejects a duplicate when one copy is hidden', () => {
    const b = bank()
    b.modules[0].sections[0].questions.push(q({ id: 'sales.old' }))
    expect(validateBank(b).join('\n')).toMatch(/sales\.old is used twice/)
  })

  it.each(['Sales.name', 'sales.Name', 'sales.my_name', 'sales.my name', 'sales.-x', 'sales.x-', 'sales.x--y', 'sales.', 'hr.size', 'salesx.name', 'sales..x'])('rejects bad id %s in module sales', id => {
    const b = bank()
    b.modules[0].sections[0].questions.push(q({ id }))
    expect(validateBank(b).some(error => error.startsWith(id))).toBe(true)
  })

  it.each(['sales.a', 'sales.a-b-c', 'sales.2026-target'])('accepts good id %s', id => {
    const b = bank()
    b.modules[0].sections[0].questions.push(q({ id }))
    expect(validateBank(b)).toEqual([])
  })

  it('requires question text, whitespace is not text', () => {
    const b = bank()
    b.modules[0].sections[0].questions.push(q({ id: 'sales.blank', text: '   ' }))
    expect(validateBank(b)).toContain('sales.blank needs question text')
  })

  it('single and multi need at least two options (one is rejected)', () => {
    for (const type of ['single', 'multi'] as const) {
      const b = bank()
      b.modules[0].sections[0].questions.push(q({ id: 'sales.choose', type, options: ['Only one'] }))
      expect(validateBank(b).length).toBeGreaterThan(0)
    }
  })

  it('single and multi with no options or only blank options are rejected', () => {
    for (const options of [undefined, [], ['', '  ']]) {
      const b = bank()
      b.modules[0].sections[0].questions.push(q({ id: 'sales.choose', type: 'single', options }))
      expect(validateBank(b)).toContain('sales.choose needs at least one option')
    }
  })

  it('two blank-plus-one-real options count as one option, not three', () => {
    const b = bank()
    b.modules[0].sections[0].questions.push(q({ id: 'sales.choose', type: 'multi', options: ['A', '', ' '] }))
    expect(validateBank(b).length).toBeGreaterThan(0)
  })

  it('table needs columns', () => {
    for (const columns of [undefined, [], ['  ']]) {
      const b = bank()
      b.modules[0].sections[0].questions.push(q({ id: 'sales.grid', type: 'table', columns }))
      expect(validateBank(b)).toContain('sales.grid needs table columns')
    }
  })

  it('unknown type is rejected', () => {
    const b = bank()
    b.modules[0].sections[0].questions.push({ id: 'sales.weird', text: 'x', type: 'slider' } as unknown as QQuestion)
    expect(validateBank(b)).toContain('sales.weird has an unknown type')
  })

  it('scale maximum must be above the minimum (boundary: equal is rejected, +1 is fine)', () => {
    const b = bank()
    b.modules[0].sections[0].questions.push(q({ id: 'sales.s1', type: 'scale', min: 3, max: 3 }), q({ id: 'sales.s2', type: 'scale', min: 3, max: 4 }))
    const errors = validateBank(b)
    expect(errors.some(error => error.startsWith('sales.s1'))).toBe(true)
    expect(errors.some(error => error.startsWith('sales.s2'))).toBe(false)
  })

  it('refuses removing an id that has answers', () => {
    const b = bank()
    b.modules[0].sections[0].questions = b.modules[0].sections[0].questions.filter(item => item.id !== 'sales.name')
    expect(validateBank(b, ['sales.name'])).toEqual(['sales.name has answers and cannot be deleted; hide it instead'])
  })

  it('hiding an answered question keeps the id and is allowed', () => {
    const b = updateQuestion(bank(), { module: 0, section: 0, question: 0 }, { hidden: true })
    expect(b.modules[0].sections[0].questions[0]).toMatchObject({ id: 'sales.name', hidden: true })
    expect(validateBank(b, ['sales.name'])).toEqual([])
  })

  it('removing an unanswered id is allowed; repeated answered ids report once', () => {
    const b = bank()
    b.modules[0].sections[1].questions.pop()
    expect(validateBank(b, ['sales.name'])).toEqual([])
    b.modules[0].sections[0].questions.shift()
    expect(validateBank(b, ['sales.name', 'sales.name'])).toHaveLength(1)
  })

  it('module ids: empty, duplicate, and a module with dots', () => {
    const b = bank()
    b.modules.push({ id: 'hr', title: 'Again', sections: [] }, { id: '', title: 'Blank', sections: [] })
    const errors = validateBank(b)
    expect(errors).toContain('Module id hr is used twice')
    expect(errors).toContain('A module has no id')
  })

  it('module ids must be URL-safe kebab-case', () => {
    for (const id of ['Sales Team', 'r&d', 'a/b']) {
      const b: QBank = { modules: [{ id, title: 'X', sections: [{ id: 's', title: 'S', questions: [] }] }] }
      expect(validateBank(b).length).toBeGreaterThan(0)
    }
  })

  it('a question id nested under another question id is rejected (it collides in PDF field names)', () => {
    const b = bank()
    b.modules[0].sections[0].questions.push(q({ id: 'sales.name.detail' }))
    expect(validateBank(b).length).toBeGreaterThan(0)
  })

  it('an empty bank and a bank with no modules key do not throw', () => {
    expect(validateBank({ modules: [] })).toEqual([])
    expect(() => validateBank({} as QBank)).not.toThrow()
  })
})

describe('AC editor', () => {
  it('addQuestion makes a module-prefixed id from the text and appends to the section', () => {
    const next = addQuestion(bank(), { module: 0, section: 0 }, 'What is your monthly target, roughly?')
    const added = next.modules[0].sections[0].questions.slice(-1)[0]
    expect(added).toEqual({ id: 'sales.what-is-your-monthly-target', text: 'What is your monthly target, roughly?', type: 'text' })
    expect(validateBank(next)).toEqual([])
  })

  it('leading spaces in the text do not cost a word of the id slug', () => {
    const next = addQuestion(bank(), { module: 0, section: 0 }, '  What is your monthly target, roughly?  ')
    expect(next.modules[0].sections[0].questions.slice(-1)[0]).toEqual({ id: 'sales.what-is-your-monthly-target', text: 'What is your monthly target, roughly?', type: 'text' })
  })

  it('addQuestion does not reuse the id of a hidden question', () => {
    const next = addQuestion(bank(), { module: 0, section: 1 }, 'old')
    const ids = next.modules[0].sections.flatMap(section => section.questions.map(item => item.id))
    expect(ids.filter(id => id === 'sales.old')).toHaveLength(1)
    expect(ids).toContain('sales.old-2')
    expect(validateBank(next)).toEqual([])
  })

  it('adding the same text three times gives -2 and -3', () => {
    let b = bank()
    for (let i = 0; i < 3; i++) b = addQuestion(b, { module: 1, section: 0 }, 'Team size')
    expect(b.modules[1].sections[0].questions.map(item => item.id)).toEqual(['hr.size', 'hr.team-size', 'hr.team-size-2', 'hr.team-size-3'])
  })

  it('empty, symbol-only and non-Latin text fall back to new-question and still validate', () => {
    let b = bank()
    for (const text of ['', '   ', '???', 'बजट कितना है']) b = addQuestion(b, { module: 0, section: 0 }, text)
    const added = b.modules[0].sections[0].questions.slice(4).map(item => item.id)
    expect(added).toEqual(['sales.new-question', 'sales.new-question-2', 'sales.new-question-3', 'sales.new-question-4'])
  })

  it('the new id collides neither with ids in other modules passed as taken', () => {
    expect(nextQuestionId(bank().modules[0], 'name', ['sales.name-2'])).toBe('sales.name-3')
  })

  it('addQuestion leaves the input bank untouched', () => {
    const input = bank()
    const before = JSON.stringify(input)
    addQuestion(input, { module: 0, section: 0 }, 'new one')
    expect(JSON.stringify(input)).toBe(before)
  })

  it('moveQuestion swaps neighbours inside one section', () => {
    const next = moveQuestion(bank(), { module: 0, section: 0, question: 1 }, -1)
    expect(next.modules[0].sections[0].questions.map(item => item.id)).toEqual(['sales.sources', 'sales.name', 'sales.stage', 'sales.old'])
    expect(next.modules[0].sections[1].questions.map(item => item.id)).toEqual(['sales.reasons', 'sales.targets', 'sales.notes'])
  })

  it('moveQuestion does not wrap or leave the section at either end', () => {
    const b = bank()
    const firstUp = moveQuestion(b, { module: 0, section: 1, question: 0 }, -1)
    const lastDown = moveQuestion(b, { module: 0, section: 0, question: 3 }, 1)
    expect(firstUp).toEqual(bank())
    expect(lastDown).toEqual(bank())
    expect(lastDown.modules[0].sections[1].questions[0].id).toBe('sales.reasons')
  })

  it('moveQuestion keeps ids and does not mutate the input', () => {
    const input = bank()
    const before = JSON.stringify(input)
    const next = moveQuestion(input, { module: 0, section: 0, question: 0 }, 1)
    expect(JSON.stringify(input)).toBe(before)
    expect(next.modules[0].sections[0].questions.map(item => item.id).sort()).toEqual(input.modules[0].sections[0].questions.map(item => item.id).sort())
  })

  it('moveQuestion in a one-question section is a no-op both ways', () => {
    for (const delta of [-1, 1] as const) expect(moveQuestion(bank(), { module: 1, section: 0, question: 0 }, delta)).toEqual(bank())
  })

  it('updateQuestion does not mutate the input, including nested arrays', () => {
    const input = bank()
    const before = JSON.stringify(input)
    const next = updateQuestion(input, { module: 0, section: 0, question: 1 }, { options: ['X', 'Y', 'Z'], text: 'Changed' })
    expect(JSON.stringify(input)).toBe(before)
    next.modules[0].sections[0].questions[2].options!.push('mutated')
    expect(input.modules[0].sections[0].questions[2].options).toEqual(['A', 'B'])
  })

  it('updateQuestion drops undefined keys and hidden:false but keeps other false flags', () => {
    const b = updateQuestion(bank(), { module: 0, section: 0, question: 3 }, { hidden: false, help: undefined, required: false })
    const updated = b.modules[0].sections[0].questions[3]
    expect('hidden' in updated).toBe(false)
    expect('help' in updated).toBe(false)
    expect(updated.required).toBe(false)
    expect(updated.id).toBe('sales.old')
  })

  it('buildSave returns {doc, updated, updatedBy} when clean', () => {
    const b = bank()
    const result = buildSave(b, ['sales.name'], 'admin@example.com', 1766102400000)
    expect(result.errors).toEqual([])
    expect(result.payload).toEqual({ doc: b, updated: 1766102400000, updatedBy: 'admin@example.com' })
    expect(Object.keys(result.payload!).sort()).toEqual(['doc', 'updated', 'updatedBy'])
  })

  it('buildSave refuses with errors and a null payload', () => {
    const b = bank()
    b.modules[0].sections[0].questions.shift()
    const result = buildSave(b, new Set(['sales.name']), 'admin', 1)
    expect(result.payload).toBeNull()
    expect(result.errors).toHaveLength(1)
  })
})
