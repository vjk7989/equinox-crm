import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import type { Deal, Lead, Payment } from '../data'
import { csvCell, csvFilename, dealColumns, leadColumns, paymentColumns, toCsv } from './csvExport'
import { DEFAULT_STATUSES } from './leadStatuses'

// B11: RFC4180 quoting, formula guard, labels not ids, no "undefined", kind-YYYY-MM-DD.csv.
const labels = { lists: DEFAULT_LISTS, statuses: DEFAULT_STATUSES }

// Minimal RFC4180 reader to prove the output round-trips.
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index++ }
      else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"') quoted = true
    else if (char === ',') { row.push(cell); cell = '' }
    else if (char === '\r' && text[index + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; index++ }
    else cell += char
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows
}

describe('B11 csvCell quoting', () => {
  it.each([
    ['a,b', '"a,b"'],
    ['"', '""""'],
    ['""', '""""""'],
    ['a\r\nb', '"a\r\nb"'],
    ['a\rb', '"a\rb"'],
    ['x, "y"\nz', '"x, ""y""\nz"'],
    ['', ''],
    [' ', ' '],
  ])('%j -> %j', (input, expected) => {
    expect(csvCell(input)).toBe(expected)
  })

  it('a quote-only value in the middle of a row does not break columns', () => {
    const csv = toCsv([{ header: 'A', value: (row: string[]) => row[0] }, { header: 'B', value: (row: string[]) => row[1] }], [['he said "hi", then left\nbye', 'ok']])
    expect(parseCsv(csv)).toEqual([['A', 'B'], ['he said "hi", then left\nbye', 'ok']])
  })
})

describe('B11 formula guard', () => {
  it.each(['=', '+', '-', '@', '\t', '\r'])('start char %j is prefixed with an apostrophe', start => {
    const cell = csvCell(`${start}HYPERLINK("http://evil")`)
    const inner = cell.startsWith('"') ? cell.slice(1, -1).replace(/""/g, '"') : cell
    expect(inner.startsWith(`'${start}`)).toBe(true)
  })

  it('a guarded value that also needs quoting is quoted around the apostrophe', () => {
    expect(csvCell('=A1,B1')).toBe(`"'=A1,B1"`)
    expect(csvCell('=1+"x"')).toBe(`"'=1+""x"""`)
  })

  it('formula char later in the text is not touched', () => {
    expect(csvCell('a=1')).toBe('a=1')
    expect(csvCell('x@y.com')).toBe('x@y.com')
  })

  it('numbers stringify; a plain negative number stays a number', () => {
    expect(csvCell(42)).toBe('42')
    expect(csvCell(-5)).toBe('-5')
    expect(csvCell('-500.00')).toBe('-500.00')
  })

  it('non-numeric text starting with "-" is still guarded', () => {
    expect(csvCell('-cmd')).toBe("'-cmd")
    expect(csvCell('-5+1')).toBe("'-5+1")
    expect(csvCell('-2+3+cmd|x')).toBe("'-2+3+cmd|x")
  })

  it('a value made only of the guard char is still guarded', () => {
    expect(csvCell('=')).toBe("'=")
    expect(csvCell('\t')).toBe("'\t")
  })
})

describe('B11 labels, not ids', () => {
  it('lead status id is exported as its label', () => {
    const csv = toCsv(leadColumns(labels), [{ id: 'L1', name: 'A', status: 'pre-rnr' } as unknown as Lead])
    const row = parseCsv(csv)[1]
    expect(row).toContain('RNR')
    expect(row).not.toContain('pre-rnr')
  })

  it('a legacy stored status maps to the current label', () => {
    const row = parseCsv(toCsv(leadColumns(labels), [{ id: 'L1', status: 'sm-svdnb' } as unknown as Lead]))[1]
    expect(row).toContain('Fresh visit done')
  })

  it('an unknown list id falls back to the raw value, not blank and not "undefined"', () => {
    const row = parseCsv(toCsv(dealColumns(labels), [{ id: 'D1', stage: 'gone-stage' } as unknown as Deal]))[1]
    expect(row).toContain('gone-stage')
  })
})

describe('B11 empty values', () => {
  it.each([
    ['leads', () => toCsv(leadColumns(labels), [{} as Lead, { id: 'L', budget: NaN, status: undefined } as unknown as Lead])],
    ['deals', () => toCsv(dealColumns(labels), [{} as Deal, { id: 'D', value: Infinity } as unknown as Deal])],
    ['payments', () => toCsv(paymentColumns(labels), [{} as Payment, { id: 'P', amount: NaN, paid: null } as unknown as Payment])],
  ])('%s with missing fields never prints undefined/null/NaN/Infinity', (_kind, build) => {
    const csv = build()
    expect(csv).not.toMatch(/undefined|null|NaN|Infinity/)
  })

  it('no rows -> header line only, CRLF terminated', () => {
    const csv = toCsv(leadColumns(labels), [])
    expect(csv.endsWith('\r\n')).toBe(true)
    expect(csv.split('\r\n').filter(Boolean).length).toBe(1)
  })

  it('every row has the same number of columns as the header', () => {
    const csv = toCsv(leadColumns(labels), [{ id: 'L1', name: 'a,b', city: 'x\ny' } as unknown as Lead, {} as Lead])
    const rows = parseCsv(csv)
    for (const row of rows) expect(row.length).toBe(rows[0].length)
  })
})

describe('B11 filename', () => {
  const originalTz = process.env.TZ
  afterEach(() => { process.env.TZ = originalTz })

  it.each(['leads', 'deals', 'payments'] as const)('%s-YYYY-MM-DD.csv', kind => {
    expect(csvFilename(kind, new Date('2026-03-05T12:00:00Z'))).toBe(`${kind}-2026-03-05.csv`)
  })

  it('format is exactly kind-YYYY-MM-DD.csv with zero padding', () => {
    expect(csvFilename('leads', new Date('2026-01-09T12:00:00Z'))).toMatch(/^leads-\d{4}-\d{2}-\d{2}\.csv$/)
  })

  it('uses the local (IST) calendar date just after midnight, not the UTC date', () => {
    process.env.TZ = 'Asia/Kolkata'
    // 00:30 IST on 18 Dec is still 17 Dec in UTC.
    const date = new Date('2026-12-17T19:00:00Z')
    const local = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    expect(local).toBe('2026-12-18')
    expect(csvFilename('leads', date)).toBe('leads-2026-12-18.csv')
  })
})
