import { describe, expect, it } from 'vitest'
import { applyFormat, lineHash, parseBankDate, parseCsv, suggestMatches, type BankLine, type MatchCandidate } from './bankImportLib'
import type { BankFormat } from './financeSettingsLib'

const F = (o: Partial<BankFormat> = {}): BankFormat => ({ id: 'f', label: 'F', skipRows: 1, dateCol: 0, dateFormat: 'DD/MM/YYYY', narrationCol: 1, refCol: 2, debitCol: 3, creditCol: 4, balanceCol: null, archived: false, ...o })
const hdr = ['Date', 'Narration', 'Ref', 'Debit', 'Credit']
const row = (debit: string, credit: string, date = '05/01/2027') => [date, 'n', '', debit, credit]
const L = (rowNo: number, date: string, amountPaise: number, o: Partial<BankLine> = {}): BankLine => ({ rowNo, date, narration: '', reference: '', direction: 'credit', amountPaise, ...o })
const C = (id: string, date: string, amountPaise: number, o: Partial<MatchCandidate> = {}): MatchCandidate => ({ id, direction: 'credit', amountPaise, date, ...o })

describe('parseCsv quirks', () => {
  it('empty input and BOM-only input give no rows', () => {
    expect(parseCsv('')).toEqual([])
    expect(parseCsv('\uFEFF')).toEqual([])
    expect(parseCsv('\r\n\r\n\n')).toEqual([])
  })
  it('BOM is stripped only at the start; a mid-file BOM-like char is data', () => {
    expect(parseCsv('\uFEFFDate,Amt')[0][0]).toBe('Date')
    expect(parseCsv('a,\uFEFFb')).toEqual([['a', '\uFEFFb']])
  })
  it('BOM before a quoted first field', () => {
    expect(parseCsv('\uFEFF"Date",x\r\n')).toEqual([['Date', 'x']])
  })
  it('many empty trailing lines (CRLF and LF mixed) are dropped', () => {
    expect(parseCsv('a,b\r\n1,2\r\n\r\n\n\r\n')).toEqual([['a', 'b'], ['1', '2']])
  })
  it('quoted CRLF newline inside a field is preserved verbatim', () => {
    expect(parseCsv('"line1\r\nline2",x\r\ny,z')).toEqual([['line1\r\nline2', 'x'], ['y', 'z']])
  })
  it('old-Mac lone CR line endings', () => {
    expect(parseCsv('a,b\rc,d\r')).toEqual([['a', 'b'], ['c', 'd']])
  })
  it('row of only commas keeps its empty fields', () => {
    expect(parseCsv(',,\nx,y,z')).toEqual([['', '', ''], ['x', 'y', 'z']])
  })
  it('quoted commas in Indian amounts stay one field', () => {
    expect(parseCsv('05/01/2027,"NEFT, A",,"1,23,456.70",')).toEqual([['05/01/2027', 'NEFT, A', '', '1,23,456.70', '']])
  })
  it('escaped quotes and a quoted empty field mid-row', () => {
    expect(parseCsv('"say ""hi""","",x')).toEqual([['say "hi"', '', 'x']])
  })
  it('trailing comma yields a trailing empty field', () => {
    expect(parseCsv('a,b,\n')).toEqual([['a', 'b', '']])
  })
  it('unterminated quote across lines throws', () => {
    expect(() => parseCsv('a,"b\r\nc,d\r\n')).toThrow()
  })
})

describe('parseBankDate edges', () => {
  it('leap day valid only in leap years', () => {
    expect(parseBankDate('29/02/2028', 'DD/MM/YYYY')).toBe('2028-02-29')
    expect(parseBankDate('29/02/2027', 'DD/MM/YYYY')).toBeNull()
  })
  it('FY boundary dates', () => {
    expect(parseBankDate('31/03/2027', 'DD/MM/YYYY')).toBe('2027-03-31')
    expect(parseBankDate('01-Apr-2027', 'DD-MMM-YYYY')).toBe('2027-04-01')
    expect(parseBankDate('31 MAR 2027', 'DD-MMM-YYYY')).toBe('2027-03-31')
  })
  it('month 13, day 0, day 32, padded whitespace', () => {
    expect(parseBankDate('01/13/2027', 'DD/MM/YYYY')).toBeNull()
    expect(parseBankDate('00/01/2027', 'DD/MM/YYYY')).toBeNull()
    expect(parseBankDate('32/01/2027', 'DD/MM/YYYY')).toBeNull()
    expect(parseBankDate('  05/01/2027 ', 'DD/MM/YYYY')).toBe('2027-01-05')
    expect(parseBankDate('', 'DD/MM/YYYY')).toBeNull()
  })
  it('two-digit year and timestamps are rejected, not guessed', () => {
    expect(parseBankDate('05/01/27', 'DD/MM/YYYY')).toBeNull()
    expect(parseBankDate('05/01/2027 10:30', 'DD/MM/YYYY')).toBeNull()
    expect(parseBankDate('5-Sept-2027', 'DD-MMM-YYYY')).toBeNull()
  })
})

describe('applyFormat amounts', () => {
  it('Indian grouping "1,23,456.70" and western "123,456.70" both parse', () => {
    const r = applyFormat([hdr, row('', '1,23,456.70'), row('123,456.70', ''), row('', '12,34,56,789.01')], F())
    expect(r.errors).toEqual([])
    expect(r.lines.map(l => [l.direction, l.amountPaise])).toEqual([['credit', 12345670], ['debit', 12345670], ['credit', 12345678901]])
  })
  it('currency prefixes are stripped', () => {
    const r = applyFormat([hdr, row('', '₹ 1,000'), row('Rs. 2,000.5', ''), row('', 'INR 3')], F())
    expect(r.errors).toEqual([])
    expect(r.lines.map(l => l.amountPaise)).toEqual([100000, 200050, 300])
  })
  it('"(1,000)" accounting negative is never silently accepted as a positive line', () => {
    const r = applyFormat([hdr, row('', '(1,000)')], F())
    expect(r.lines).toEqual([])
    expect(r.errors.map(e => e.rowNo)).toEqual([2])
  })
  it('"-500" negative is an error row', () => {
    const r = applyFormat([hdr, row('-500', '')], F())
    expect(r.lines).toEqual([])
    expect(r.errors).toHaveLength(1)
  })
  it('bad grouping, 3 decimals and two dots are error rows', () => {
    const r = applyFormat([hdr, row('12,34', ''), row('1.234', ''), row('1.2.3', ''), row('1,2345', '')], F())
    expect(r.lines).toEqual([])
    expect(r.errors.map(e => e.rowNo)).toEqual([2, 3, 4, 5])
  })
  it('zero on one side and an amount on the other is a valid line', () => {
    const r = applyFormat([hdr, row('0.00', '500.00'), row('250', '0')], F())
    expect(r.errors).toEqual([])
    expect(r.lines.map(l => [l.direction, l.amountPaise])).toEqual([['credit', 50000], ['debit', 25000]])
  })
  it('one paisa is kept', () => {
    expect(applyFormat([hdr, row('0.01', '')], F()).lines[0].amountPaise).toBe(1)
  })
  it('Dr/Cr suffix variants in a single amount column', () => {
    const f = F({ debitCol: 3, creditCol: 3 })
    const r = applyFormat([hdr, row('1,000.00 Dr.', ''), row('500cr', ''), row('2,50,000.00 CR', ''), row('7 DR', '')], f)
    expect(r.errors).toEqual([])
    expect(r.lines.map(l => [l.direction, l.amountPaise])).toEqual([['debit', 100000], ['credit', 50000], ['credit', 25000000], ['debit', 700]])
  })
  it('single column with "0.00 Cr" is an error, never a zero line', () => {
    const r = applyFormat([hdr, row('0.00 Cr', '')], F({ debitCol: 3, creditCol: 3 }))
    expect(r.lines).toEqual([])
    expect(r.errors).toHaveLength(1)
  })
  it('matching suffix in its own column is accepted', () => {
    const r = applyFormat([hdr, row('10 Dr', ''), row('', '20 Cr')], F())
    expect(r.errors).toEqual([])
    expect(r.lines.map(l => l.direction)).toEqual(['debit', 'credit'])
  })
  it('short row missing the amount columns is an error, not skipped', () => {
    const r = applyFormat([hdr, ['05/01/2027', 'only narration']], F())
    expect(r.errors).toEqual([{ rowNo: 2, message: expect.any(String) }])
  })
  it('balance column: Dr makes it negative, zero kept, junk is an error row', () => {
    const f = F({ balanceCol: 5 })
    const r = applyFormat([hdr, [...row('10', ''), '1,000.00 Dr'], [...row('10', ''), '0.00'], [...row('10', ''), 'junk'], [...row('10', ''), '']], f)
    expect(r.lines.map(l => l.balancePaise)).toEqual([-100000, 0, undefined])
    expect(r.errors.map(e => e.rowNo)).toEqual([4])
  })
  it('every data row ends up as a line or an error (never silent); amounts sum exactly', () => {
    const rows = [hdr, row('', '1,23,456.70'), row('99.99', ''), row('', ''), row('1', '2'), row('', '0.01'), row('x', ''), row('5', '', '31/02/2027')]
    const r = applyFormat(rows, F())
    expect(r.lines.length + r.errors.length).toBe(rows.length - 1)
    const net = r.lines.reduce((a, l) => a + (l.direction === 'credit' ? l.amountPaise : -l.amountPaise), 0)
    expect(net).toBe(12345670 - 9999 + 1)
  })
  it('skipRows 0 makes the header an error row (row 1)', () => {
    const r = applyFormat([hdr, row('10', '')], F({ skipRows: 0 }))
    expect(r.errors.map(e => e.rowNo)).toEqual([1])
    expect(r.lines.map(l => l.rowNo)).toEqual([2])
  })
  it('end to end from a CSV with BOM, CRLF and a quoted newline in narration', () => {
    const csv = '\uFEFFDate,Narration,Ref,Debit,Credit\r\n31/03/2027,"NEFT\r\nFROM A",UTR1,,"1,00,000.00"\r\n01/04/2027,Cheque,,"2,500.00",\r\n\r\n'
    const r = applyFormat(parseCsv(csv), F())
    expect(r.errors).toEqual([])
    expect(r.lines).toEqual([
      { rowNo: 2, date: '2027-03-31', narration: 'NEFT\r\nFROM A', reference: 'UTR1', direction: 'credit', amountPaise: 10000000 },
      { rowNo: 3, date: '2027-04-01', narration: 'Cheque', reference: '', direction: 'debit', amountPaise: 250000 },
    ])
  })
})

describe('lineHash edges', () => {
  const l = { date: '2027-01-05', direction: 'credit' as const, amountPaise: 100, narration: 'NEFT A', reference: 'U1' }
  it('32 lowercase hex chars and deterministic', () => {
    const h = lineHash('acc', l)
    expect(h).toMatch(/^[0-9a-f]{32}$/)
    expect(lineHash('acc', { ...l })).toBe(h)
  })
  it('default seq equals seq 0', () => { expect(lineHash('acc', l)).toBe(lineHash('acc', l, 0)) })
  it('tabs and newlines in narration normalise like spaces (quoted CSV newline)', () => {
    expect(lineHash('acc', { ...l, narration: 'NEFT\r\nA' })).toBe(lineHash('acc', l))
    expect(lineHash('acc', { ...l, narration: 'NEFT\tA' })).toBe(lineHash('acc', l))
  })
  it('sensitive to date, direction and reference', () => {
    expect(lineHash('acc', { ...l, date: '2027-01-06' })).not.toBe(lineHash('acc', l))
    expect(lineHash('acc', { ...l, direction: 'debit' })).not.toBe(lineHash('acc', l))
    expect(lineHash('acc', { ...l, reference: 'U2' })).not.toBe(lineHash('acc', l))
  })
  it('a "|" in narration cannot make two different lines collide', () => {
    const a = lineHash('acc', { ...l, narration: 'upi|x', reference: '' })
    const b = lineHash('acc', { ...l, narration: 'upi', reference: 'x|' })
    expect(a).not.toBe(b)
  })
})

describe('suggestMatches edges', () => {
  it('empty lines or candidates give nothing', () => {
    expect(suggestMatches([], [C('a', '2027-01-01', 1)], 3)).toEqual([])
    expect(suggestMatches([L(1, '2027-01-01', 1)], [], 3)).toEqual([])
  })
  it('window boundary: gap == window included, window + 1 excluded', () => {
    expect(suggestMatches([L(1, '2027-01-10', 5)], [C('a', '2027-01-13', 5)], 3)).toHaveLength(1)
    expect(suggestMatches([L(1, '2027-01-10', 5)], [C('a', '2027-01-14', 5)], 3)).toEqual([])
    expect(suggestMatches([L(1, '2027-01-10', 5)], [C('a', '2027-01-07', 5)], 3)).toHaveLength(1)
  })
  it('window 0 matches same day only', () => {
    expect(suggestMatches([L(1, '2027-01-10', 5)], [C('a', '2027-01-11', 5), C('b', '2027-01-10', 5)], 0).map(s => s.candidateId)).toEqual(['b'])
  })
  it('day gap is calendar days across month, FY and year ends', () => {
    expect(suggestMatches([L(1, '2027-03-31', 5)], [C('a', '2027-04-02', 5)], 2)[0].daysApart).toBe(2)
    expect(suggestMatches([L(1, '2026-12-31', 5)], [C('a', '2027-01-01', 5)], 1)[0].daysApart).toBe(1)
    expect(suggestMatches([L(1, '2028-02-28', 5)], [C('a', '2028-03-01', 5)], 1)).toEqual([])
  })
  it('more candidates than lines: one-to-one, every line matched, no candidate twice', () => {
    const lines = [L(1, '2027-01-10', 500), L(2, '2027-01-10', 500), L(3, '2027-01-10', 500)]
    const cands = ['c1', 'c2', 'c3', 'c4', 'c5'].map((id, k) => C(id, `2027-01-${String(8 + k).padStart(2, '0')}`, 500))
    const s = suggestMatches(lines, cands, 5)
    expect(s).toHaveLength(3)
    expect(new Set(s.map(x => x.candidateId)).size).toBe(3)
    expect(s.map(x => x.rowNo)).toEqual([1, 2, 3])
  })
  it('more lines than candidates: each candidate at most once', () => {
    const lines = Array.from({ length: 6 }, (_, k) => L(k + 1, '2027-01-10', 100))
    const s = suggestMatches(lines, [C('a', '2027-01-10', 100), C('b', '2027-01-11', 100)], 3)
    expect(s.map(x => x.candidateId).sort()).toEqual(['a', 'b'])
    expect(new Set(s.map(x => x.rowNo)).size).toBe(2)
  })
  it('duplicate candidate ids in input are still suggested only once', () => {
    const s = suggestMatches([L(1, '2027-01-10', 100), L(2, '2027-01-10', 100)], [C('dup', '2027-01-10', 100), C('dup', '2027-01-10', 100)], 3)
    expect(s.map(x => x.candidateId)).toEqual(['dup'])
  })
  it('reference: case-insensitive, trimmed, ignored under 3 chars, matched in reference column too', () => {
    const line = L(1, '2027-01-10', 100, { narration: 'NEFT', reference: 'CHQ 000123' })
    expect(suggestMatches([line], [C('a', '2027-01-10', 100, { reference: '  chq 000123 ' })], 3)[0].referenceHit).toBe(true)
    expect(suggestMatches([L(1, '2027-01-10', 100, { narration: 'AB12' })], [C('a', '2027-01-10', 100, { reference: 'AB' })], 3)[0].referenceHit).toBe(false)
    expect(suggestMatches([L(1, '2027-01-10', 100, { narration: 'ABC' })], [C('a', '2027-01-10', 100, { reference: 'abc' })], 3)[0].referenceHit).toBe(true)
  })
  it('a reference hit at the window edge still beats an exact-date match without one', () => {
    const s = suggestMatches([L(1, '2027-01-10', 100, { narration: 'UTR777' })], [C('near', '2027-01-10', 100), C('ref', '2027-01-17', 100, { reference: 'UTR777' })], 7)
    expect(s[0].candidateId).toBe('ref')
    expect(s[0].score).toBe(100 - 7 + 50)
  })
  it('full ties break by row then candidate id; output sorted by row', () => {
    const s = suggestMatches([L(2, '2027-01-10', 100), L(1, '2027-01-10', 100)], [C('b', '2027-01-10', 100), C('a', '2027-01-10', 100)], 1)
    expect(s.map(x => [x.rowNo, x.candidateId])).toEqual([[1, 'a'], [2, 'b']])
  })
  it('debit line never matches a credit candidate of the same amount', () => {
    expect(suggestMatches([L(1, '2027-01-10', 100, { direction: 'debit' })], [C('a', '2027-01-10', 100)], 3)).toEqual([])
  })
})
