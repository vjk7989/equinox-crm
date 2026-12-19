import { describe, expect, it } from 'vitest'
import { formatBytes, formatInr, moduleFromSearch, moduleLink, moneyInputText, parseMoney, parseResume, resumeLink } from './helpers'

describe('formatInr edges', () => {
  it('rounds to paise and carries into the next group', () => {
    expect(formatInr(99999.999)).toBe('1,00,000')
    expect(formatInr(0.5)).toBe('0.50')
    expect(formatInr(100000000)).toBe('10,00,00,000')
  })
  it('a tiny negative that rounds to zero shows as 0, not -0', () => {
    expect(formatInr(-0.001)).toBe('0')
    expect(formatInr(-0)).toBe('0')
  })
})

describe('moneyInputText edges', () => {
  it('keeps one decimal point and at most two places', () => {
    expect(moneyInputText('1..25')).toBe('1.25')
    expect(moneyInputText('1.2.3.4')).toBe('1.23')
    expect(moneyInputText('12.')).toBe('12.')
    expect(moneyInputText('.5')).toBe('.5')
  })
  it('strips signs, letters and leading zeros', () => {
    expect(moneyInputText('-500')).toBe('500')
    expect(moneyInputText('1e5')).toBe('15')
    expect(moneyInputText('000')).toBe('0')
    expect(moneyInputText('0.05')).toBe('0.05')
    expect(moneyInputText('')).toBe('')
  })
  it('round-trips through parseMoney', () => {
    for (const raw of ['1234567.89', '0.5', '100000', '.5']) expect(parseMoney(moneyInputText(raw))).toBe(Number(raw))
  })
})

describe('parseMoney edges', () => {
  it('zero is a value, blank and junk are not', () => {
    expect(parseMoney('0')).toBe(0)
    expect(parseMoney(' 1,000 ')).toBe(1000)
    for (const text of ['   ', ',', 'abc', '-5', 'Infinity', '1,2a']) expect(parseMoney(text), text).toBeNull()
  })
})

describe('parseResume boundaries', () => {
  const key = 'a'.repeat(64)
  it('id length 10 and 40 pass, 9 and 41 fail', () => {
    expect(parseResume(`?r=${'A'.repeat(10)}&k=${key}`)).not.toBeNull()
    expect(parseResume(`?r=${'A'.repeat(40)}&k=${key}`)).not.toBeNull()
    expect(parseResume(`?r=${'A'.repeat(9)}&k=${key}`)).toBeNull()
    expect(parseResume(`?r=${'A'.repeat(41)}&k=${key}`)).toBeNull()
  })
  it('key length 20 and 128 pass, 19 and 129 fail', () => {
    const id = 'AbCdEfGh1234'
    expect(parseResume(`?r=${id}&k=${'b'.repeat(20)}`)).not.toBeNull()
    expect(parseResume(`?r=${id}&k=${'b'.repeat(128)}`)).not.toBeNull()
    expect(parseResume(`?r=${id}&k=${'b'.repeat(19)}`)).toBeNull()
    expect(parseResume(`?r=${id}&k=${'b'.repeat(129)}`)).toBeNull()
  })
  it('accepts the server key format (64 hex) and any parameter order, refuses encoded junk', () => {
    const hex = '0123456789abcdef'.repeat(4)
    expect(parseResume(`?k=${hex}&m=sales&r=AbCdEfGh1234`)).toEqual({ id: 'AbCdEfGh1234', key: hex })
    expect(parseResume(`r=AbCdEfGh1234&k=${hex}`)).toEqual({ id: 'AbCdEfGh1234', key: hex })
    expect(parseResume(`?r=..%2F..%2Fadmin12&k=${hex}`)).toBeNull()
    expect(parseResume(`?r=AbCdEfGh1234&k=${hex}%20`)).toBeNull()
  })
})

describe('links', () => {
  it('resumeLink drops an existing query and hash in either order', () => {
    expect(resumeLink('https://x.app/path#frag?r=1', 'AbCdEfGh1234', 'k'.repeat(20))).toBe(`https://x.app/path?r=AbCdEfGh1234&k=${'k'.repeat(20)}`)
  })
  it('module ids are encoded and decoded', () => {
    expect(moduleLink('https://x.app/', 'a b&c')).toBe('https://x.app/?m=a%20b%26c')
    expect(moduleFromSearch('?m=a%20b%26c')).toBe('a b&c')
  })
})

describe('formatBytes boundaries', () => {
  it('switches to MB at exactly 1 MiB and shows 25 MB', () => {
    expect(formatBytes(0)).toBe('1 KB')
    expect(formatBytes(1048575)).toBe('1024 KB')
    expect(formatBytes(1048576)).toBe('1.0 MB')
    expect(formatBytes(25 * 1048576)).toBe('25.0 MB')
  })
})
