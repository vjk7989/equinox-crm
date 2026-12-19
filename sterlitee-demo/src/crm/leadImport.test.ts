import { describe, expect, it } from 'vitest'
import type { FieldDef } from '../../functions/src/crm/customFieldsLib'
import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import { DEFAULT_FORMS } from './formSettings'
import { dryRun, detectDelimiter, leadsToImport, mapColumns, mergeMapping, parseCsv, skippedCsv, targetsFor, type ImportContext } from './leadImport'

const customDef = (extra: Partial<FieldDef> = {}): FieldDef => ({ id: 'plot', entity: 'leads', label: 'Plot size', type: 'number', required: false, order: 1, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...extra })
let counter = 0
const context = (extra: Partial<ImportContext> = {}): ImportContext => ({
  lists: DEFAULT_LISTS, forms: DEFAULT_FORMS, phoneLength: 10, customDefs: [], role: 'admin', staff: [{ email: 'asha@x.com', name: 'Asha' }], existing: [],
  importer: { email: 'boss@x.com', name: 'Boss' }, defaultStatus: 'new', now: new Date('2026-12-19T00:00:00Z'), newId: () => 'L-' + ++counter, ...extra,
})

describe('parseCsv', () => {
  it('handles quotes, embedded commas, doubled quotes, line breaks and a BOM', () => {
    const rows = parseCsv('\uFEFFName,Note\r\n"Rao, A","say ""hi""\nthere"\r\nB,\r\n\r\n')
    expect(rows).toEqual([['Name', 'Note'], ['Rao, A', 'say "hi"\nthere'], ['B', '']])
  })
  it('detects semicolons and tabs', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';')
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']])
  })
  it('returns nothing for empty input', () => { expect(parseCsv('')).toEqual([]) })
})

describe('mapColumns', () => {
  const targets = targetsFor([customDef()])
  it('matches headers to targets by label and keeps custom fields', () => {
    expect(mapColumns(['Full Name', 'Name', 'Phone', 'Plot size', 'Junk'], targets)).toMatchObject({ name: 'name', phone: 'phone', 'plot size': 'custom:plot', junk: '', 'full name': '' })
  })
  it('prefers the saved mapping and ignores targets that no longer exist', () => {
    const mapped = mapColumns(['Mobile', 'Who'], targets, { mobile: 'phone', who: 'gone' })
    expect(mapped).toEqual({ mobile: 'phone', who: '' })
  })
  it('merges so other files keep their remembered columns', () => {
    expect(mergeMapping({ a: 'name', b: 'phone' }, { b: 'email' })).toEqual({ a: 'name', b: 'email' })
  })
})

describe('dryRun', () => {
  const csv = (...lines: string[]) => parseCsv(['Name,Phone,Email,Source,Plot size', ...lines].join('\n'))
  const targets = targetsFor([customDef()])
  const run = (rows: string[][], extra: Partial<ImportContext> = {}) => dryRun(rows, mapColumns(rows[0], targets), context({ customDefs: [customDef()], ...extra }))

  it('accepts a valid row and fills defaults like the New lead form', () => {
    const report = run(csv('Asha Rao,+91 98765 43210,a@b.co,,1200'))
    expect(report.counts).toEqual({ new: 1, duplicate: 0, invalid: 0 })
    expect(leadsToImport(report)[0]).toMatchObject({ name: 'Asha Rao', phone: '9876543210', email: 'a@b.co', status: 'new', exec: 'Boss', execEmail: 'boss@x.com', custom: { plot: 1200 }, created: '2026-12-19T00:00:00.000Z' })
    expect(leadsToImport(report)[0].config).toBeTruthy()
  })
  it('runs the normal validation', () => {
    const report = run(csv(',9876543210,,,', 'X,12345,,,', 'Y,,bad,,', 'Z,,,,', 'W,9876543211,,Nowhere,', 'V,9876543212,,,abc'))
    expect(report.results.map(item => item.status)).toEqual(Array(6).fill('invalid'))
    expect(report.results.map(item => item.reason)).toEqual(['Name is required', 'Phone must be 10 digits', 'Enter a valid email address', 'Enter a phone number or an email', 'Unknown source: Nowhere', expect.stringContaining('Plot size')])
  })
  it('honours the admin phone length and required custom fields', () => {
    expect(run(csv('A,12345678,,,'), { phoneLength: 8 }).counts.new).toBe(1)
    expect(run(csv('A,9876543210,,,'), { customDefs: [customDef({ required: true })] }).counts.invalid).toBe(1)
  })
  it('flags duplicates by phone last 10 digits or email, against existing leads and earlier rows', () => {
    const report = run(csv('A,09876543210,,,', 'B,9876543210,,,', 'C,,A@B.CO,,', 'D,9123456780,a@b.co,,', 'E,9123456780,,,'), { existing: [{ name: 'Old', phone: '+91 98765 43210' }, { name: 'Mail', email: 'a@b.co' }] })
    expect(report.results.map(item => item.status)).toEqual(['duplicate', 'duplicate', 'duplicate', 'duplicate', 'new'])
    expect(report.results[0].reason).toContain('existing lead Old')
    const inFile = run(csv('A,9111111111,,,', 'B,9111111111,,,'))
    expect(inFile.results.map(item => item.status)).toEqual(['new', 'duplicate'])
    expect(inFile.results[1].reason).toContain('line 2')
  })
  it('resolves a salesperson by name or email and rejects unknown ones', () => {
    const rows = parseCsv('Name,Phone,Assigned to\nA,9111111111,asha\nB,9111111112,ASHA@x.com\nC,9111111113,ghost')
    const report = dryRun(rows, mapColumns(rows[0], targets), context())
    expect(leadsToImport(report).map(lead => lead.execEmail)).toEqual(['asha@x.com', 'asha@x.com'])
    expect(report.results[2].reason).toBe('Unknown salesperson: ghost')
  })
  it('does not write anything and caps the row count', () => {
    const many = [['Name', 'Phone'], ...Array.from({ length: 5001 }, (_, index) => [`N${index}`, String(9000000000 + index)])]
    const report = dryRun(many, { name: 'name', phone: 'phone' }, context())
    expect(report.tooMany).toBe(true)
    expect(report.results).toHaveLength(5000)
  })
  it('lists skipped rows as CSV', () => {
    const report = run(csv(',9876543210,,,', 'A,9876543211,,,'))
    expect(skippedCsv(report)).toBe('line,result,reason\r\n2,invalid,"Name is required"')
  })
})
