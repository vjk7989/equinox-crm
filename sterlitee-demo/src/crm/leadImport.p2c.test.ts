import { describe, expect, it } from 'vitest'
import type { FieldDef } from '../../functions/src/crm/customFieldsLib'
import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import { DEFAULT_FORMS } from './formSettings'
import { dryRun, detectDelimiter, leadsToImport, mapColumns, MAX_IMPORT_ROWS, mergeMapping, parseCsv, phoneKey, skippedCsv, targetsFor, type ImportContext } from './leadImport'

// OA2.12 edge cases: CSV parsing, mapping reuse, duplicate detection, the row cap, and "nothing is overwritten".
const customDef = (extra: Partial<FieldDef> = {}): FieldDef => ({ id: 'plot', entity: 'leads', label: 'Plot size', type: 'number', required: false, order: 1, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...extra })
let counter = 0
const context = (extra: Partial<ImportContext> = {}): ImportContext => ({
  lists: DEFAULT_LISTS, forms: DEFAULT_FORMS, phoneLength: 10, customDefs: [], role: 'admin', staff: [{ email: 'asha@x.com', name: 'Asha' }], existing: [],
  importer: { email: 'boss@x.com', name: 'Boss' }, defaultStatus: 'new', now: new Date('2026-12-19T00:00:00Z'), newId: () => 'L-' + ++counter, ...extra,
})
const targets = targetsFor([customDef()])
const runCsv = (text: string, extra: Partial<ImportContext> = {}) => {
  const rows = parseCsv(text)
  return dryRun(rows, mapColumns(rows[0] ?? [], targets), context({ customDefs: [customDef()], ...extra }))
}

describe('parseCsv edges', () => {
  it('parses a semicolon file with a quoted semicolon', () => {
    expect(parseCsv('Name;Phone\r\n"Rao; A";9876543210\r\n')).toEqual([['Name', 'Phone'], ['Rao; A', '9876543210']])
  })
  it('detects semicolons even when a quoted header holds a comma', () => {
    expect(detectDelimiter('"Name, full";Phone\n"Rao, A";9876543210')).toBe(';')
  })
  it('keeps a CRLF inside a quoted cell', () => {
    expect(parseCsv('a,b\r\n"x\r\ny",z')).toEqual([['a', 'b'], ['x\r\ny', 'z']])
  })
  it('handles old Mac CR-only line endings', () => {
    expect(parseCsv('a,b\r1,2\r3,4')).toEqual([['a', 'b'], ['1', '2'], ['3', '4']])
  })
  it('drops whitespace-only and delimiter-only lines, and a trailing newline adds no row', () => {
    expect(parseCsv('a,b\n   \n,\n1,2\n')).toEqual([['a', 'b'], ['1', '2']])
  })
  it('a BOM alone is empty', () => {
    expect(parseCsv('\uFEFF')).toEqual([])
  })
  it('an unterminated quote does not throw and keeps the rest as one cell', () => {
    expect(parseCsv('a,b\n"x,y\n1,2')).toEqual([['a', 'b'], ['x,y\n1,2']])
  })
})

describe('mapColumns edges', () => {
  it('a duplicate header maps one target only once', () => {
    const mapped = mapColumns(['Phone', 'Name', 'Phone'], targets)
    expect(Object.values(mapped).filter(target => target === 'phone')).toHaveLength(1)
  })
  it('a duplicate header does not lose the first column value when the second is empty', () => {
    const report = runCsv('Phone,Name,Phone\n9876543210,Asha,')
    expect(report.counts.new).toBe(1)
    expect(leadsToImport(report)[0].phone).toBe('9876543210')
  })
  it('an unknown column is left out of the lead', () => {
    const report = runCsv('Name,Phone,Favourite colour\nAsha,9876543210,blue')
    expect(mapColumns(['Name', 'Phone', 'Favourite colour'], targets)['favourite colour']).toBe('')
    const lead = leadsToImport(report)[0]
    expect(JSON.stringify(lead)).not.toContain('blue')
    expect(lead.custom).toBeUndefined()
  })
  it('a saved mapping matches headers regardless of case and spaces', () => {
    expect(mapColumns([' Mobile No '], targets, { 'mobile no': 'phone' })).toEqual({ 'mobile no': 'phone' })
  })
  it('a column the admin chose to leave out stays left out next time', () => {
    expect(mapColumns(['Name', 'Email'], targets, { email: '' }).email).toBe('')
  })
  it('two saved headers pointing at one target: the first wins', () => {
    const mapped = mapColumns(['Mobile', 'Cell'], targets, { mobile: 'phone', cell: 'phone' })
    expect(mapped).toEqual({ mobile: 'phone', cell: '' })
  })
  it('a saved custom-field target that was deactivated falls back', () => {
    const live = targetsFor([customDef({ active: false })])
    expect(mapColumns(['Plot size'], live, { 'plot size': 'custom:plot' })['plot size']).toBe('')
  })
  it('custom fields map by key too; file, inactive and non-lead fields are not targets', () => {
    const list = targetsFor([customDef(), customDef({ id: 'doc', label: 'Doc', type: 'file' }), customDef({ id: 'old', label: 'Old', active: false }), customDef({ id: 'vf', label: 'Visit feel', entity: 'visits' })])
    expect(list.map(item => item.key)).not.toEqual(expect.arrayContaining(['custom:doc']))
    expect(list.map(item => item.key)).not.toContain('custom:old')
    expect(list.map(item => item.key)).not.toContain('custom:vf')
    expect(mapColumns(['plot'], list)).toEqual({ plot: 'custom:plot' })
  })
  it('mergeMapping never drops remembered columns from other files', () => {
    expect(mergeMapping({ x: 'name' }, {})).toEqual({ x: 'name' })
  })
})

describe('dryRun edges', () => {
  const rowsOf = (count: number) => [['Name', 'Phone'], ...Array.from({ length: count }, (_, index) => [`N${index}`, String(9000000000 + index)])]
  it('exactly 5000 rows is not too many', () => {
    const report = dryRun(rowsOf(MAX_IMPORT_ROWS), { name: 'name', phone: 'phone' }, context())
    expect(report.tooMany).toBe(false)
    expect(report.counts.new).toBe(5000)
  })
  it('5001 rows is too many and the 5001st row is not processed', () => {
    const report = dryRun(rowsOf(MAX_IMPORT_ROWS + 1), { name: 'name', phone: 'phone' }, context())
    expect(report.tooMany).toBe(true)
    expect(report.results[report.results.length - 1]?.line).toBe(5001)
  })
  it('empty input and a header-only file give an empty report', () => {
    expect(dryRun([], {}, context())).toEqual({ results: [], counts: { new: 0, duplicate: 0, invalid: 0 }, tooMany: false })
    expect(runCsv('Name,Phone').results).toEqual([])
  })
  it('normalises +91 with spaces and a leading 0 to the last 10 digits', () => {
    const report = runCsv('Name,Phone\nA,+91 98765 43210\nB,098765 43211')
    expect(leadsToImport(report).map(lead => lead.phone)).toEqual(['9876543210', '9876543211'])
    expect(phoneKey('+91-98765-43210')).toBe('9876543210')
  })
  it('the same phone twice in the file, written differently, is a duplicate of the earlier line', () => {
    const report = runCsv('Name,Phone\nA,+91 98765 43210\nB,(0)98765-43210')
    expect(report.results.map(item => item.status)).toEqual(['new', 'duplicate'])
    expect(report.results[1].reason).toContain('line 2')
  })
  it('an email differing only in case (and padded) is a duplicate, in the file and against existing leads', () => {
    const report = runCsv('Name,Email\nA,  Asha@Example.COM \nB,asha@example.com\nC,RAVI@x.com', { existing: [{ name: 'Ravi', email: 'ravi@X.com' }] })
    expect(report.results.map(item => item.status)).toEqual(['new', 'duplicate', 'duplicate'])
    expect(report.results[2].reason).toContain('existing lead Ravi')
  })
  it('existing leads without phone or email never match a blank', () => {
    expect(runCsv('Name,Email\nA,a@b.co', { existing: [{ name: 'Blank', phone: '', email: '' }, { name: 'Null' }] }).counts.new).toBe(1)
  })
  it('an invalid row does not reserve its phone for later rows', () => {
    const report = runCsv('Name,Phone,Email\nA,9876543210,bad\nB,9876543210,')
    expect(report.results.map(item => item.status)).toEqual(['invalid', 'new'])
  })
  it('an existing lead with no name is labelled', () => {
    expect(runCsv('Name,Phone\nA,9876543210', { existing: [{ phone: '9876543210' }] }).results[0].reason).toContain('(no name)')
  })
  it('salesperson matched with padding and case; empty assigns the importer', () => {
    const report = runCsv('Name,Phone,Assigned to\nA,9111111111,  ASHA \nB,9111111112,')
    expect(leadsToImport(report).map(lead => [lead.exec, lead.execEmail])).toEqual([['Asha', 'asha@x.com'], ['Boss', 'boss@x.com']])
  })
  it('phone length boundaries: 9 digits invalid, 10 ok, alternate phone checked too', () => {
    const report = runCsv('Name,Phone,Alternate phone\nA,987654321,\nB,9876543210,\nC,9876543211,12345')
    expect(report.results.map(item => item.status)).toEqual(['invalid', 'new', 'invalid'])
    expect(report.results[2].reason).toBe('Alternate phone must be 10 digits')
  })
  it('custom field values are validated and typed', () => {
    const report = runCsv('Name,Phone,Plot size\nA,9111111111,1200\nB,9111111112,abc')
    expect(leadsToImport(report)[0].custom).toEqual({ plot: 1200 })
    expect(report.results[1].status).toBe('invalid')
  })
  it('never mutates the existing leads or the parsed rows, and gives every new lead a fresh id', () => {
    const existing = Object.freeze([Object.freeze({ name: 'Old', phone: '9876543210', email: 'o@x.com' })])
    const rows = parseCsv('Name,Phone\nOld again,9876543210\nNew,9111111111\nNew 2,9111111112')
    const snapshot = JSON.stringify(rows)
    const report = dryRun(rows, mapColumns(rows[0], targets), context({ existing: existing as ImportContext['existing'] }))
    expect(JSON.stringify(rows)).toBe(snapshot)
    expect(existing[0]).toEqual({ name: 'Old', phone: '9876543210', email: 'o@x.com' })
    const ids = leadsToImport(report).map(lead => lead.id)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
    expect(leadsToImport(report).some(lead => lead.name === 'Old again')).toBe(false)
  })
  it('line numbers point at the file line even after a blank line', () => {
    const report = runCsv('Name,Phone\nA,9111111111\n\nB,123')
    expect(report.results[1]).toMatchObject({ status: 'invalid', line: 4 })
  })
  it('skippedCsv quotes reasons that hold commas and quotes', () => {
    const report = runCsv('Name,Phone,Assigned to\nA,9111111111,"a,""b"""')
    expect(skippedCsv(report)).toBe('line,result,reason\r\n2,invalid,"Unknown salesperson: a,""b"""')
  })
})
