import { describe, expect, it } from 'vitest'
import { MAX_FILE_BYTES, checkFile, cleanAnswers, extensionOf, missingRequired, parseRespondent, rateAllowed, safeFileName, validateAnswer, type Bank, type Question } from './qLib'

const q = (extra: Partial<Question>): Question => ({ id: 'x.q', text: 'Q', type: 'text', ...extra })
const ok = (question: Question, value: unknown) => expect(validateAnswer(question, value), JSON.stringify(value)?.slice(0, 60)).toBeNull()
const bad = (question: Question, value: unknown) => expect(validateAnswer(question, value), JSON.stringify(value)?.slice(0, 60)).not.toBeNull()

const BANK: Bank = {
  version: 1, title: 'T', modules: [
    { id: 'sales', title: 'Sales', sections: [{ id: 's', title: 'S', questions: [
      q({ id: 'sales.name', type: 'text', required: true }),
      q({ id: 'sales.contacts', type: 'table', columns: ['Name', 'Phone'], required: true }),
      q({ id: 'sales.areas', type: 'list', required: true }),
      q({ id: 'sales.notes', type: 'longtext' }),
    ] }] },
    { id: 'hr', title: 'HR', sections: [{ id: 'h', title: 'H', questions: [q({ id: 'hr.size', type: 'number', required: true })] }] },
  ],
}

describe('dates', () => {
  const date = q({ type: 'date' })
  it('accepts real calendar dates including a leap day', () => {
    ok(date, '2024-02-29')
    ok(date, '2026-12-31')
    ok(date, '2026-01-01')
  })
  it('refuses days that do not exist in the month', () => {
    bad(date, '2026-02-29')
    bad(date, '2026-02-30')
    bad(date, '2026-04-31')
  })
  it('refuses other formats and non-strings', () => {
    for (const value of ['2026-00-10', '2026-1-5', '2026-12-19T00:00', ' 2026-12-19', '20261219', 20261219, ['2026-12-19']]) bad(date, value)
  })
})

describe('numbers, money and scale', () => {
  it('money is finite and not negative', () => {
    const money = q({ type: 'money' })
    ok(money, 0)
    ok(money, 1e15)
    ok(money, 0.01)
    for (const value of [-0.01, -1, NaN, Infinity, -Infinity, '100', '1,000']) bad(money, value)
  })
  it('number allows negatives and fractions but not strings or non-finite', () => {
    const number = q({ type: 'number' })
    ok(number, -3.5)
    ok(number, 0)
    for (const value of [NaN, Infinity, '5', true]) bad(number, value)
  })
  it('scale checks both sides of min and max', () => {
    const scale = q({ type: 'scale', min: 0, max: 10 })
    ok(scale, 0)
    ok(scale, 10)
    bad(scale, -1)
    bad(scale, 11)
    bad(scale, '5')
    bad(scale, NaN)
  })
  it('scale defaults to 1..5 when the bank gives no range', () => {
    const scale = q({ type: 'scale' })
    ok(scale, 1)
    ok(scale, 5)
    bad(scale, 0)
    bad(scale, 6)
  })
})

describe('options and Other', () => {
  const single = q({ type: 'single', options: ['A', 'B'] })
  it('Other: is refused unless other is true', () => {
    bad(single, 'Other: X')
    bad({ ...single, other: false }, 'Other: X')
    ok({ ...single, other: true }, 'Other: X')
  })
  it('the Other prefix is exact', () => {
    const open = { ...single, other: true }
    bad(open, 'other: X')
    bad(open, 'Other:X')
    bad(open, 'Other')
  })
  it('an Other entry with no text is not an answer', () => {
    bad({ ...single, other: true }, 'Other: ')
  })
  it('Other text is capped at 5000 characters', () => {
    const open = { ...single, other: true }
    ok(open, 'Other: ' + 'x'.repeat(5000 - 7))
    bad(open, 'Other: ' + 'x'.repeat(5000 - 6))
  })
  it('multi refuses non-string items, nested arrays and too many items', () => {
    const multi = q({ type: 'multi', options: ['A', 'B'], other: true })
    ok(multi, ['A', 'B', 'Other: c'])
    bad(multi, ['A', 'B', 'Other: c', 'Other: d'])
    bad(multi, ['A', 1])
    bad(multi, [['A']])
    bad(multi, { 0: 'A' })
  })
  it('yesno is lower-case yes or no only', () => {
    for (const value of ['Yes', 'NO', true, 1, 'y']) bad(q({ type: 'yesno' }), value)
  })
})

describe('text, list and table limits', () => {
  it('text must be a string of at most 5000 characters', () => {
    ok(q({ type: 'text' }), 'a'.repeat(5000))
    bad(q({ type: 'text' }), 'a'.repeat(5001))
    bad(q({ type: 'text' }), 42)
    bad(q({ type: 'text' }), ['a'])
  })
  it('list holds strings only, up to 200 items', () => {
    const list = q({ type: 'list' })
    ok(list, Array.from({ length: 200 }, () => 'x'))
    bad(list, Array.from({ length: 201 }, () => 'x'))
    bad(list, ['a', 2])
    bad(list, 'a')
  })
  it('table rows must have exactly the column count and string cells', () => {
    const table = q({ type: 'table', columns: ['a', 'b'] })
    bad(table, [['1', '2', '3']])
    bad(table, [['1', 2]])
    bad(table, [['1', 'x'.repeat(5001)]])
    bad(table, ['1', '2'])
    bad(table, [null])
  })
  it('an unknown type is refused', () => {
    bad({ ...q({}), type: 'colour' as Question['type'] }, 'red')
  })
})

describe('cleanAnswers edges', () => {
  it('refuses null, undefined and arrays as the answers map', () => {
    for (const raw of [null, undefined, 'x', 5, []]) expect(cleanAnswers(BANK, 'sales', raw)).toHaveProperty('error')
  })
  it('an own __proto__ key is an unknown question and does not pollute', () => {
    const raw = JSON.parse('{"__proto__":{"polluted":true},"sales.name":"A"}')
    expect(cleanAnswers(BANK, 'sales', raw)).toHaveProperty('error')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
  it('an unknown module refuses every answer', () => {
    expect(cleanAnswers(BANK, 'nope', { 'sales.name': 'A' })).toHaveProperty('error')
  })
  it('truncates a very long unknown id in the message', () => {
    const result = cleanAnswers(BANK, 'sales', { ['z'.repeat(500)]: 'A' }) as { error: string }
    expect(result.error.length).toBeLessThan(120)
  })
})

describe('missingRequired edges', () => {
  it('lists every unanswered required question in bank order', () => {
    expect(missingRequired(BANK, 'sales', {})).toEqual(['sales.name', 'sales.contacts', 'sales.areas'])
  })
  it('a table of only blank rows does not satisfy a required table', () => {
    expect(missingRequired(BANK, 'sales', { 'sales.name': 'A', 'sales.areas': ['x'], 'sales.contacts': [['', '']] })).toEqual(['sales.contacts'])
  })
  it('whitespace-only text and blank list items do not satisfy required', () => {
    expect(missingRequired(BANK, 'sales', { 'sales.name': '   ', 'sales.contacts': [['a', 'b']], 'sales.areas': [''] })).toEqual(['sales.name', 'sales.areas'])
  })
  it('a number 0 counts as answered', () => {
    expect(missingRequired(BANK, 'hr', { 'hr.size': 0 })).toEqual([])
  })
})

describe('parseRespondent edges', () => {
  it('200 characters pass and 201 fail on every field', () => {
    for (const field of ['name', 'role', 'email', 'phone']) {
      expect(parseRespondent({ name: 'A', [field]: 'x'.repeat(200) })).not.toHaveProperty('error')
      expect(parseRespondent({ name: 'A', [field]: 'x'.repeat(201) })).toHaveProperty('error')
    }
  })
  it('ignores non-string fields and extra keys', () => {
    expect(parseRespondent({ name: 'A', email: 5, admin: true })).toEqual({ name: 'A', role: '', email: '', phone: '' })
    expect(parseRespondent({ name: ['A'] })).toHaveProperty('error')
    expect(parseRespondent('A')).toHaveProperty('error')
  })
})

describe('checkFile edges', () => {
  const pairs: [string, string][] = [
    ['a.pdf', 'application/pdf'], ['a.doc', 'application/msword'], ['a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['a.xls', 'application/vnd.ms-excel'], ['a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['a.csv', 'text/csv'],
    ['a.csv', 'text/plain'], ['a.htm', 'text/html'], ['a.png', 'image/png'], ['a.jpg', 'image/jpeg'],
  ]
  it('accepts each allowed extension with its MIME type, case-insensitively', () => {
    for (const [name, type] of pairs) expect(checkFile(name, 10, type), name + type).toBeNull()
    expect(checkFile('a.pdf', 10, 'APPLICATION/PDF')).toBeNull()
  })
  it('refuses a MIME type that belongs to another allowed extension', () => {
    expect(checkFile('a.docx', 10, 'application/pdf')).not.toBeNull()
    expect(checkFile('a.png', 10, 'image/jpeg')).not.toBeNull()
    expect(checkFile('a.html', 10, 'application/javascript')).not.toBeNull()
  })
  it('refuses double extensions ending in a bad one, trailing dots and spaces', () => {
    for (const name of ['report.pdf.exe', 'report.pdf.', 'report.pdf ', 'report.svg', 'report.js', '.pdf.html.php', 'pdf']) expect(checkFile(name, 10, ''), name).not.toBeNull()
  })
  it('size boundaries: 1 byte and exactly 25 MB pass; 0, negative, 25 MB + 1, NaN and Infinity fail', () => {
    expect(checkFile('a.pdf', 1, '')).toBeNull()
    expect(checkFile('a.pdf', MAX_FILE_BYTES, '')).toBeNull()
    for (const size of [0, -1, MAX_FILE_BYTES + 1, NaN, Infinity]) expect(checkFile('a.pdf', size, ''), String(size)).not.toBeNull()
  })
})

describe('safeFileName edges', () => {
  const SAFE = /^[A-Za-z0-9._-]+$/
  const cases = [
    '../../etc/passwd.pdf', '..\\..\\Windows\\System32\\evil.pdf', 'C:\\Users\\me\\Desktop\\Price List.xlsx', '\\\\server\\share\\a.pdf',
    '/abs/path.pdf', 'a/../b.pdf', 'प्रस्ताव.pdf', 'café.pdf', 'Ｐｒｉｃｅ.pdf', 'na\u0000me.pdf', 'line\nbreak.pdf', '%2e%2e%2fx.pdf', '.pdf', '....pdf', '-x-.pdf',
  ]
  it('never keeps a slash, backslash or leading dot and only uses safe characters', () => {
    for (const name of cases) {
      const safe = safeFileName(name)
      expect(safe, name).toMatch(SAFE)
      expect(safe, name).not.toMatch(/^[.-]/)
      expect(safe.endsWith('.' + extensionOf(name)), name).toBe(true)
    }
  })
  it('maps unicode sensibly', () => {
    expect(safeFileName('café.pdf')).toBe('cafe.pdf')
    expect(safeFileName('Ｐｒｉｃｅ.pdf')).toBe('Price.pdf')
    expect(safeFileName('प्रस्ताव.pdf')).toBe('file.pdf')
    expect(safeFileName('C:\\Users\\me\\Price List.xlsx')).toBe('C-Users-me-Price-List.xlsx')
  })
  it('caps the base at 60 characters for very long names', () => {
    const safe = safeFileName('a'.repeat(10_000) + '.pdf')
    expect(safe).toBe('a'.repeat(60) + '.pdf')
  })
})

describe('rateAllowed edges', () => {
  it('the window resets at exactly 60 s, not before', () => {
    const hits = new Map()
    for (let i = 0; i < 60; i += 1) rateAllowed(hits, 'ip', 0)
    expect(rateAllowed(hits, 'ip', 59_999)).toBe(false)
    expect(rateAllowed(hits, 'ip', 60_000)).toBe(true)
  })
  it('evicts stale keys once the map is large', () => {
    const hits = new Map()
    for (let i = 0; i < 5001; i += 1) rateAllowed(hits, 'k' + i, 0)
    rateAllowed(hits, 'fresh', 60_000)
    expect(hits.size).toBe(1)
  })
})
