import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CSV_HEADERS, MAX_CSV_ROWS, buildImportDocs, csvTemplate, parseCsv, previewEmployeeCsv, type KnownEmployee } from './employeeCsv'
import { DEFAULT_HR_SETTINGS } from './settings'

const TODAY = '2026-12-17'
const HEADER = 'name,email,department,designation,joinDate,managerEmail,status,dob'
const DEPTS = ['Sales', 'Accounts']
const preview = (body: string, existing: KnownEmployee[] = [], header = HEADER) => previewEmployeeCsv(`${header}\n${body}`, existing, DEPTS, TODAY)
const states = (body: string, existing: KnownEmployee[] = []) => preview(body, existing).rows.map(row => row.state)

describe('parseCsv', () => {
  it('splits plain rows', () => {
    expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([['a', 'b', 'c'], ['1', '2', '3']])
  })

  it('a quoted field may hold commas and doubled quotes', () => {
    expect(parseCsv('"Rao, Asha","She said ""hi"""\n')).toEqual([['Rao, Asha', 'She said "hi"']])
  })

  it('a quoted field may hold line breaks (LF and CRLF)', () => {
    expect(parseCsv('"line1\nline2",x\n"a\r\nb",y')).toEqual([['line1\nline2', 'x'], ['a\r\nb', 'y']])
  })

  it('CRLF row endings and a final row without a newline', () => {
    expect(parseCsv('a,b\r\n1,2\r\n3,4')).toEqual([['a', 'b'], ['1', '2'], ['3', '4']])
  })

  it('a lone CR ends a row too', () => {
    expect(parseCsv('a,b\r1,2')).toEqual([['a', 'b'], ['1', '2']])
  })

  it('strips a UTF-8 byte order mark (Excel exports)', () => {
    expect(parseCsv('﻿name,joinDate\nA,2026-01-01')[0]).toEqual(['name', 'joinDate'])
  })

  it('blank lines and all-blank rows are dropped', () => {
    expect(parseCsv('a,b\n\n , \n1,2\n\n')).toEqual([['a', 'b'], ['1', '2']])
  })

  it('empty cells are kept in place', () => {
    expect(parseCsv('a,,c\n')).toEqual([['a', '', 'c']])
  })

  it('empty text -> no rows', () => {
    expect(parseCsv('')).toEqual([])
  })
})

describe('previewEmployeeCsv: header', () => {
  it('the template parses with no errors', () => {
    const result = previewEmployeeCsv(csvTemplate(), [], DEPTS, TODAY)
    expect(result.headerError).toBe('')
    expect(result.rows.map(row => row.state)).toEqual(['ok'])
    expect(parseCsv(csvTemplate())[0]).toEqual([...CSV_HEADERS])
  })

  it('an empty file is reported', () => {
    expect(previewEmployeeCsv('', [], DEPTS, TODAY).headerError).toBe('The file is empty')
    expect(previewEmployeeCsv('\n\n', [], DEPTS, TODAY).headerError).toBe('The file is empty')
  })

  it('name and joinDate columns are required', () => {
    expect(previewEmployeeCsv('name,email\nA,a@x.com', [], DEPTS, TODAY).headerError).toBe('Missing column: joinDate')
    expect(previewEmployeeCsv('email\na@x.com', [], DEPTS, TODAY).headerError).toBe('Missing column: name, joinDate')
  })

  it('headers are case-insensitive and in any order; unknown headers are listed', () => {
    const result = previewEmployeeCsv('JOINDATE,Name,Salary\n2026-01-15,Asha,50000', [], DEPTS, TODAY)
    expect(result.headerError).toBe('')
    expect(result.unknownHeaders).toEqual(['Salary'])
    expect(result.rows[0]).toMatchObject({ state: 'ok', values: { name: 'Asha', joinDate: '2026-01-15' } })
  })

  it(`${MAX_CSV_ROWS} rows are accepted; ${MAX_CSV_ROWS + 1} are refused`, () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `P${i},,,,2026-01-15,,,`).join('\n')
    expect(preview(rows(MAX_CSV_ROWS)).rows).toHaveLength(2000)
    expect(preview(rows(MAX_CSV_ROWS + 1))).toMatchObject({ rows: [], headerError: 'Too many rows (limit 2000)' })
  })
})

describe('previewEmployeeCsv: rows', () => {
  it('a full valid row is ok; status defaults to probation; emails lower-cased', () => {
    const [row] = preview('Asha Rao,Asha@X.com,sales,Executive,2026-01-15,,,1994-06-21').rows
    expect(row).toEqual({ line: 2, state: 'ok', messages: [], values: { name: 'Asha Rao', email: 'asha@x.com', department: 'sales', designation: 'Executive', joinDate: '2026-01-15', managerEmail: '', status: 'probation', dob: '1994-06-21' } })
  })

  it('name and a YYYY-MM-DD joinDate are required', () => {
    expect(preview(',,,,2026-01-15,,,').rows[0].messages).toEqual(['Name is required'])
    expect(preview('A,,,,15/01/2026,,,').rows[0].messages).toEqual(['joinDate must be YYYY-MM-DD'])
    expect(preview('A,,,,,,,').rows[0].messages).toEqual(['joinDate must be YYYY-MM-DD'])
  })

  it('bad email, status and managerEmail are errors', () => {
    expect(preview('A,not-mail,,,2026-01-15,,,').rows[0].messages).toEqual(['Email is not valid'])
    expect(preview('A,,,,2026-01-15,,retired,').rows[0].messages[0]).toMatch(/^Status must be one of/)
    expect(preview('A,,,,2026-01-15,boss,,').rows[0].messages).toEqual(['managerEmail is not valid'])
  })

  it('dob must be in the past: today and tomorrow are errors, yesterday is fine', () => {
    expect(preview('A,,,,2026-01-15,,,2026-12-18').rows[0].messages).toEqual(['dob must be a past date, YYYY-MM-DD'])
    expect(preview('A,,,,2026-01-15,,,2026-12-17').rows[0].state).toBe('error')
    expect(preview('A,,,,2026-01-15,,,2026-12-16').rows[0].state).toBe('ok')
    expect(preview('A,,,,2026-01-15,,,21-06-1994').rows[0].state).toBe('error')
  })

  it('an unknown department is an error; matching is case-insensitive', () => {
    expect(preview('A,,Marketing,,2026-01-15,,,').rows[0].messages).toEqual(['Unknown department "Marketing"'])
    expect(preview('A,,ACCOUNTS,,2026-01-15,,,').rows[0].state).toBe('ok')
  })

  it('an employee cannot report to themselves', () => {
    expect(preview('A,a@x.com,,,2026-01-15,A@x.com,,').rows[0].messages).toContain('An employee cannot report to themselves')
  })

  it('every problem on a row is reported at once', () => {
    expect(preview(',bad,Nope,,x,,zzz,x').rows[0].messages).toHaveLength(6)
  })

  it('an email already on file is skipped (case-insensitive)', () => {
    expect(preview('A,ASHA@x.com,,,2026-01-15,,,', [{ id: 'E1', email: 'asha@x.com' }]).rows[0]).toMatchObject({ state: 'skip', messages: ['Email already exists, skipped'] })
  })

  it('a duplicate email inside the file: the first is ok, the second skipped', () => {
    expect(states('A,a@x.com,,,2026-01-15,,,\nB,A@X.com,,,2026-01-15,,,')).toEqual(['ok', 'skip'])
  })

  const SAME_PERSON = 'Skipped: already imported (same name and join date)'

  it('a row without email is a duplicate of an earlier no-email row with the same name and join date', () => {
    const rows = preview('Asha Rao,,,,2026-01-15,,,\nAsha Rao,,,,2026-01-15,,,').rows
    expect(rows.map(row => row.state)).toEqual(['ok', 'skip'])
    expect(rows[1].messages).toEqual([SAME_PERSON])
  })

  it('a row without email is a duplicate of an existing employee with the same name and join date', () => {
    const rows = preview('Asha Rao,,,,2026-01-15,,,', [{ id: 'E1', name: 'Asha Rao', joinDate: '2026-01-15' }]).rows
    expect(rows[0]).toMatchObject({ state: 'skip', messages: [SAME_PERSON] })
  })

  it('names differing only in case and spacing still match', () => {
    expect(states('  ASHA   rao ,,,,2026-01-15,,,', [{ id: 'E1', name: 'Asha Rao', joinDate: '2026-01-15' }])).toEqual(['skip'])
    expect(states('Asha Rao,,,,2026-01-15,,,\nasha  RAO,,,,2026-01-15,,,')).toEqual(['ok', 'skip'])
  })

  it('the same name with a different join date imports', () => {
    expect(states('Asha Rao,,,,2026-01-15,,,\nAsha Rao,,,,2026-02-01,,,')).toEqual(['ok', 'ok'])
    expect(states('Asha Rao,,,,2026-02-01,,,', [{ id: 'E1', name: 'Asha Rao', joinDate: '2026-01-15' }])).toEqual(['ok'])
  })

  it('a different name with the same join date imports', () => {
    expect(states('Asha Rao,,,,2026-01-15,,,\nAsha Rai,,,,2026-01-15,,,')).toEqual(['ok', 'ok'])
  })

  it('an existing employee missing name or join date never matches', () => {
    expect(states('Asha Rao,,,,2026-01-15,,,', [{ id: 'E1', name: 'Asha Rao' }, { id: 'E2', joinDate: '2026-01-15' }])).toEqual(['ok'])
  })

  it('an error row does not block a later identical row', () => {
    expect(states('Asha Rao,bad,,,2026-01-15,,,\nAsha Rao,,,,2026-01-15,,,')).toEqual(['error', 'ok'])
  })

  it('rows with an email are matched by email only, so same name + join date with different emails both import', () => {
    expect(states('Asha Rao,a1@x.com,,,2026-01-15,,,\nAsha Rao,a2@x.com,,,2026-01-15,,,')).toEqual(['ok', 'ok'])
  })

  // The rule covers "an earlier row" with the same name and join date; an earlier row that had an email is still that person.
  it('a no-email row after an emailed row for the same name and join date is skipped', () => {
    expect(states('Asha Rao,asha@x.com,,,2026-01-15,,,\nAsha Rao,,,,2026-01-15,,,')).toEqual(['ok', 'skip'])
  })

  it('a manager listed earlier in the file links; listed later is an error (forward reference)', () => {
    expect(states('Boss,boss@x.com,,,2026-01-15,,,\nAsha,a@x.com,,,2026-01-15,boss@x.com,,')).toEqual(['ok', 'ok'])
    const later = preview('Asha,a@x.com,,,2026-01-15,boss@x.com,,\nBoss,boss@x.com,,,2026-01-15,,,').rows
    expect(later.map(row => row.state)).toEqual(['error', 'ok'])
    expect(later[0].messages).toEqual(['Manager not found: list the manager first or add them beforehand'])
  })

  it('a manager already on file links', () => {
    expect(states('Asha,a@x.com,,,2026-01-15,Dir@x.com,,', [{ id: 'E9', email: 'dir@x.com' }])).toEqual(['ok'])
  })

  it('a manager whose own row has an error cannot be linked', () => {
    expect(states('Boss,boss@x.com,,,bad-date,,,\nAsha,a@x.com,,,2026-01-15,boss@x.com,,')).toEqual(['error', 'error'])
  })

  it('a quoted name with a comma and a line break survives', () => {
    expect(preview('"Rao, Asha\nK",,,,2026-01-15,,,').rows[0].values.name).toBe('Rao, Asha\nK')
  })

  it('CRLF files with a BOM preview the same as LF files', () => {
    const lf = previewEmployeeCsv(`${HEADER}\nA,a@x.com,,,2026-01-15,,,\n`, [], DEPTS, TODAY)
    const crlf = previewEmployeeCsv(`﻿${HEADER}\r\nA,a@x.com,,,2026-01-15,,,\r\n`, [], DEPTS, TODAY)
    expect(crlf).toEqual(lf)
  })
})

describe('buildImportDocs', () => {
  const NOW = 1_780_000_000_000
  const build = (body: string, existing: KnownEmployee[] = []) => buildImportDocs(preview(body, existing).rows, existing, DEFAULT_HR_SETTINGS, NOW)

  it('only ok rows become docs, each with a unique id', () => {
    const docs = build('A,a@x.com,,,2026-01-15,,,\nB,bad,,,2026-01-15,,,\nC,c@x.com,,,2026-01-15,,,\nD,a@x.com,,,2026-01-15,,,')
    expect(docs.map(item => item.doc.name)).toEqual(['A', 'C'])
    expect(new Set(docs.map(item => item.id)).size).toBe(2)
    expect(docs.every(item => item.doc.id === item.id)).toBe(true)
  })

  it('probation end = join date + probationDays (2026-01-15 + 180 = 2026-07-14)', () => {
    expect(build('A,,,,2026-01-15,,probation,')[0].doc.probationEnd).toBe('2026-07-14')
  })

  it('a custom probation length is used', () => {
    const docs = buildImportDocs(preview('A,,,,2026-01-15,,,').rows, [], { ...DEFAULT_HR_SETTINGS, probationDays: 90 }, NOW)
    expect(docs[0].doc.probationEnd).toBe('2026-04-15')
  })

  it('confirmed staff get no probation end', () => {
    expect('probationEnd' in build('A,,,,2020-01-15,,confirmed,')[0].doc).toBe(false)
  })

  it('dob goes on the import item for hr_private, never into the employee doc', () => {
    const [withDob, without] = build('A,,,,2026-01-15,,,1994-06-21\nB,,,,2026-01-15,,,')
    expect(withDob.dob).toBe('1994-06-21')
    expect(JSON.stringify(withDob.doc)).not.toContain('1994')
    expect('dob' in without).toBe(false)
  })

  it('managers resolve to employee ids, from existing staff and from earlier rows of the same import', () => {
    const docs = build('Boss,boss@x.com,,,2026-01-15,,,\nAsha,a@x.com,,,2026-01-15,boss@x.com,,\nRavi,r@x.com,,,2026-01-15,dir@x.com,,', [{ id: 'E9', email: 'Dir@x.com' }])
    expect(docs[1].doc).toMatchObject({ managerEmpId: docs[0].id, managerEmail: 'boss@x.com' })
    expect(docs[2].doc).toMatchObject({ managerEmpId: 'E9', managerEmail: 'dir@x.com' })
    expect(docs[0].doc).toMatchObject({ managerEmpId: '', managerEmail: '' })
  })

  it('department and designation carry over; blank email is not stored', () => {
    const [docData] = build('A,,Sales,Executive,2026-01-15,,,')
    expect(docData.doc).toMatchObject({ department: 'Sales', designation: 'Executive', joinDate: '2026-01-15', status: 'probation' })
    expect('email' in docData.doc).toBe(false)
  })

  it('no ok rows -> no docs', () => {
    expect(buildImportDocs([], [], DEFAULT_HR_SETTINGS, NOW)).toEqual([])
  })
})

// The batched write lives inside the Employees page (no pure seam), so it is checked at source level.
describe('import writer (Employees page)', () => {
  const page = readFileSync(join(fileURLToPath(new URL('.', import.meta.url)), 'pages', 'Employees.tsx'), 'utf8').replace(/\r\n/g, '\n')
  const run = /const run = async \(\) => \{([\s\S]*?)\n {2}\}/.exec(page)?.[1] ?? ''

  it('chunks rows so a batch (up to 2 writes per row) stays at or under 500 operations', () => {
    const steps = [...run.matchAll(/at \+= (\d+)/g)].map(match => Number(match[1]))
    const slices = [...run.matchAll(/slice\(at, at \+ (\d+)\)/g)].map(match => Number(match[1]))
    expect(steps).toHaveLength(1)
    expect(slices).toEqual(steps)
    expect(steps[0] * 2).toBeLessThanOrEqual(500)
  })

  it('writes hr_private only when there is a dob, and only { personal: { dob } } merged', () => {
    expect(run).toMatch(/if \(item\.dob\) batch\.set\(doc\(db, 'hr_private', item\.id\), \{ personal: \{ dob: item\.dob \} \}, \{ merge: true \}\)/)
    expect(run.match(/hr_private/g)).toHaveLength(1)
  })

  it('employee docs go to hr_employees from buildImportDocs', () => {
    expect(run).toContain("batch.set(doc(db, 'hr_employees', item.id), item.doc)")
    expect(run).toContain('buildImportDocs(')
  })
})
