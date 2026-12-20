import { describe, expect, it } from 'vitest'
import { formatRupees, fyOf, istDate, pdfRupees, rupeesToPaise, splitProRata, sumPaise, toPaise } from './moneyLib'

describe('toPaise', () => {
  it('parses Indian grouped strings exactly', () => {
    expect(toPaise('1,23,456.50')).toBe(12345650)
    expect(toPaise('0.1')).toBe(10)
    expect(toPaise('19.99')).toBe(1999)
    expect(toPaise('500')).toBe(50000)
    expect(toPaise('Rs. 1,000')).toBe(100000)
    expect(toPaise(1.15)).toBe(115)
  })
  it('rejects more than 2 decimals, negatives, NaN and junk', () => {
    for (const bad of ['1.234', '-5', 'abc', '', '1e5', '1.2.3', NaN, Infinity]) expect(() => toPaise(bad as string)).toThrow()
  })
})

describe('sums and splits', () => {
  it('rupeesToPaise rounds to the paisa', () => {
    expect(rupeesToPaise(1.005)).toBe(101)
    expect(rupeesToPaise(0.29)).toBe(29)
    expect(() => rupeesToPaise(-1)).toThrow()
  })
  it('sumPaise is exact', () => expect(sumPaise([10, 20, 1])).toBe(31))
  it('splitProRata always adds up to the total', () => {
    const parts = splitProRata(10000, [1, 1, 1])
    expect(parts).toEqual([3333, 3334, 3333])
    expect(sumPaise(parts)).toBe(10000)
    expect(sumPaise(splitProRata(12345679, [15, 15, 20, 20, 30]))).toBe(12345679)
    expect(splitProRata(100, [0, 1])).toEqual([0, 100])
    expect(splitProRata(5, [])).toEqual([])
    expect(() => splitProRata(5, [0, 0])).toThrow()
  })
})

describe('formatting and dates', () => {
  it('pdfRupees', () => {
    expect(pdfRupees(12345650)).toBe('Rs. 1,23,456.50')
    expect(pdfRupees(5)).toBe('Rs. 0.05')
    expect(formatRupees(100000000)).toBe('10,00,000.00')
  })
  it('istDate rolls over at 18:30 UTC', () => {
    expect(istDate(new Date('2026-12-19T18:29:00Z'))).toBe('2026-12-19')
    expect(istDate(new Date('2026-12-19T18:30:00Z'))).toBe('2026-12-20')
    expect(istDate('2026-01-05')).toBe('2026-01-05')
  })
  it('fyOf starts on 1 April IST', () => {
    expect(fyOf('2026-04-01')).toBe('2026-27')
    expect(fyOf('2027-03-31')).toBe('2026-27')
    expect(fyOf(new Date('2027-03-31T18:30:00Z'))).toBe('2027-28')
    expect(fyOf('2099-05-01')).toBe('2099-00')
  })
})
