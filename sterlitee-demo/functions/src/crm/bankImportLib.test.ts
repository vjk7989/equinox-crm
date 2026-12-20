import { describe, expect, it } from 'vitest'
import { applyFormat, lineHash, parseBankDate, parseCsv, suggestMatches, type BankLine } from './bankImportLib'
import type { BankFormat } from './financeSettingsLib'

const F = (o: Partial<BankFormat> = {}): BankFormat => ({ id: 'f', label: 'F', skipRows: 1, dateCol: 0, dateFormat: 'DD/MM/YYYY', narrationCol: 1, refCol: 2, debitCol: 3, creditCol: 4, balanceCol: null, archived: false, ...o })

describe('parseCsv', () => {
  it('handles quotes, embedded commas/newlines, escaped quotes', () => {
    expect(parseCsv('a,"b,c","d\ne","f""g"\n1,2,3,4')).toEqual([['a', 'b,c', 'd\ne', 'f"g'], ['1', '2', '3', '4']])
  })
  it('CRLF, BOM, trailing newline, blank lines, empty fields', () => {
    expect(parseCsv('\uFEFFa,b\r\n\r\n,x,\r\nc,d\r\n')).toEqual([['a', 'b'], ['', 'x', ''], ['c', 'd']])
  })
  it('no trailing newline; unterminated quote throws', () => {
    expect(parseCsv('a,b')).toEqual([['a', 'b']])
    expect(() => parseCsv('a,"b')).toThrow()
  })
})

describe('parseBankDate', () => {
  it('formats', () => {
    expect(parseBankDate('05/01/2027', 'DD/MM/YYYY')).toBe('2027-01-05')
    expect(parseBankDate('05-01-2027', 'DD-MM-YYYY')).toBe('2027-01-05')
    expect(parseBankDate('01/05/2027', 'MM/DD/YYYY')).toBe('2027-01-05')
    expect(parseBankDate('5-Jan-2027', 'DD-MMM-YYYY')).toBe('2027-01-05')
    expect(parseBankDate('2027-01-05', 'YYYY-MM-DD')).toBe('2027-01-05')
  })
  it('rejects impossible dates', () => {
    expect(parseBankDate('31/02/2027', 'DD/MM/YYYY')).toBeNull()
    expect(parseBankDate('x', 'DD/MM/YYYY')).toBeNull()
  })
})

describe('applyFormat', () => {
  const hdr = ['Date', 'Narration', 'Ref', 'Debit', 'Credit']
  it('maps debit and credit with Indian amounts', () => {
    const r = applyFormat([hdr, ['05/01/2027', ' NEFT from A ', 'UTR1', '', '1,23,456.50'], ['06/01/2027', 'Cheque', '', '2,000', '']], F())
    expect(r.errors).toEqual([])
    expect(r.lines).toEqual([
      { rowNo: 2, date: '2027-01-05', narration: 'NEFT from A', reference: 'UTR1', direction: 'credit', amountPaise: 12345650 },
      { rowNo: 3, date: '2027-01-06', narration: 'Cheque', reference: '', direction: 'debit', amountPaise: 200000 },
    ])
  })
  it('both or neither amount is an error row, never silent', () => {
    const r = applyFormat([hdr, ['05/01/2027', 'x', '', '10', '20'], ['05/01/2027', 'y', '', '', ''], ['05/01/2027', 'z', '', '0.00', ''], ['05/01/2027', 'ok', '', '5', '']], F())
    expect(r.lines).toHaveLength(1)
    expect(r.errors.map(e => e.rowNo)).toEqual([2, 3, 4])
  })
  it('bad date and bad amount are error rows', () => {
    const r = applyFormat([hdr, ['99/99/2027', 'x', '', '10', ''], ['05/01/2027', 'x', '', 'abc', '']], F())
    expect(r.lines).toEqual([])
    expect(r.errors).toHaveLength(2)
  })
  it('single amount column with Dr/Cr suffix', () => {
    const f = F({ debitCol: 3, creditCol: 3, balanceCol: 4 })
    const r = applyFormat([hdr, ['05/01/2027', 'a', '', '1,000.00 Dr', '9,000.00 Cr'], ['05/01/2027', 'b', '', '50Cr', ''], ['05/01/2027', 'c', '', '70', '']], f)
    expect(r.lines.map(l => [l.direction, l.amountPaise])).toEqual([['debit', 100000], ['credit', 5000]])
    expect(r.lines[0].balancePaise).toBe(900000)
    expect(r.errors).toHaveLength(1)
  })
  it('suffix contradicting its column is an error', () => {
    const r = applyFormat([hdr, ['05/01/2027', 'x', '', '10 Cr', '']], F())
    expect(r.errors).toHaveLength(1)
  })
})

describe('lineHash', () => {
  const l = { date: '2027-01-05', direction: 'credit' as const, amountPaise: 100, narration: 'NEFT  A', reference: 'U1' }
  it('stable, whitespace/case insensitive, sensitive to fields', () => {
    expect(lineHash('acc', l)).toBe(lineHash('acc', { ...l, narration: ' neft a ' }))
    expect(lineHash('acc', l)).not.toBe(lineHash('acc', { ...l, amountPaise: 101 }))
    expect(lineHash('acc', l)).not.toBe(lineHash('acc2', l))
    expect(lineHash('acc', l, 0)).not.toBe(lineHash('acc', l, 1))
  })
})

describe('suggestMatches', () => {
  const L = (rowNo: number, date: string, amountPaise: number, o: Partial<BankLine> = {}): BankLine => ({ rowNo, date, narration: '', reference: '', direction: 'credit', amountPaise, ...o })
  it('exact amount, direction and window only', () => {
    const s = suggestMatches([L(1, '2027-01-10', 500)], [
      { id: 'wrongAmt', direction: 'credit', amountPaise: 501, date: '2027-01-10' },
      { id: 'wrongDir', direction: 'debit', amountPaise: 500, date: '2027-01-10' },
      { id: 'far', direction: 'credit', amountPaise: 500, date: '2027-01-20' },
      { id: 'ok', direction: 'credit', amountPaise: 500, date: '2027-01-08' },
    ], 3)
    expect(s.map(x => x.candidateId)).toEqual(['ok'])
    expect(s[0].daysApart).toBe(2)
  })
  it('reference boosts over a closer date', () => {
    const s = suggestMatches([L(1, '2027-01-10', 500, { narration: 'NEFT UTR998877' })], [
      { id: 'near', direction: 'credit', amountPaise: 500, date: '2027-01-10' },
      { id: 'ref', direction: 'credit', amountPaise: 500, date: '2027-01-12', reference: 'utr998877' },
    ], 3)
    expect(s[0]).toMatchObject({ candidateId: 'ref', referenceHit: true })
  })
  it('one candidate is never suggested twice', () => {
    const s = suggestMatches([L(1, '2027-01-10', 500), L(2, '2027-01-11', 500)], [{ id: 'only', direction: 'credit', amountPaise: 500, date: '2027-01-10' }], 3)
    expect(s).toHaveLength(1)
    expect(s[0].rowNo).toBe(1)
  })
  it('two lines, two candidates pair best-first', () => {
    const s = suggestMatches([L(1, '2027-01-10', 500), L(2, '2027-01-14', 500)], [
      { id: 'a', direction: 'credit', amountPaise: 500, date: '2027-01-14' },
      { id: 'b', direction: 'credit', amountPaise: 500, date: '2027-01-10' },
    ], 5)
    expect(s.map(x => [x.rowNo, x.candidateId])).toEqual([[1, 'b'], [2, 'a']])
  })
})
