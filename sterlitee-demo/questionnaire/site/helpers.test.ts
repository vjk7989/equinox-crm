import { describe, expect, it } from 'vitest'
import { autoAdvances, parseIntro, rowSummary, formatBytes, formatInr, moduleFromSearch, moduleLink, moneyInputText, parseMoney, parseResume, resumeLink } from './helpers'

describe('Indian money formatting', () => {
  it('groups as 3 then 2 digits', () => {
    expect(formatInr(0)).toBe('0')
    expect(formatInr(999)).toBe('999')
    expect(formatInr(1000)).toBe('1,000')
    expect(formatInr(123456)).toBe('1,23,456')
    expect(formatInr(12345678)).toBe('1,23,45,678')
    expect(formatInr(1234.5)).toBe('1,234.50')
    expect(formatInr(-100000)).toBe('-1,00,000')
  })
  it('formats while typing and parses back', () => {
    expect(moneyInputText('1234567')).toBe('12,34,567')
    expect(moneyInputText('₹ 12,34,5678')).toBe('1,23,45,678')
    expect(moneyInputText('1234.567')).toBe('1,234.56')
    expect(moneyInputText('007')).toBe('7')
    expect(moneyInputText('abc')).toBe('')
    expect(parseMoney('12,34,567.50')).toBe(1234567.5)
    expect(parseMoney('')).toBeNull()
    expect(parseMoney('.')).toBeNull()
  })
})

describe('resume link', () => {
  const id = 'AbCdEfGh12345678'
  const key = 'a'.repeat(64)
  it('round-trips', () => {
    const link = resumeLink('https://sterlitee-questionnaire.web.app/?m=sales#x', id, key)
    expect(link).toBe(`https://sterlitee-questionnaire.web.app/?r=${id}&k=${key}`)
    expect(parseResume(new URL(link).search)).toEqual({ id, key })
  })
  it('rejects missing or malformed values', () => {
    expect(parseResume('')).toBeNull()
    expect(parseResume(`?r=${id}`)).toBeNull()
    expect(parseResume(`?r=short&k=${key}`)).toBeNull()
    expect(parseResume(`?r=${id}&k=<script>`)).toBeNull()
  })
  it('module links', () => {
    expect(moduleLink('https://x.app/?r=1', 'sales')).toBe('https://x.app/?m=sales')
    expect(moduleFromSearch('?m=hr')).toBe('hr')
    expect(moduleFromSearch('')).toBe('')
  })
  it('formats file sizes', () => {
    expect(formatBytes(500)).toBe('1 KB')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(5 * 1048576)).toBe('5.0 MB')
  })
})

describe('auto-advance rule', () => {
  it('advances on a new single, yes/no or scale pick', () => {
    expect(autoAdvances('single', undefined, 'Hot')).toBe(true)
    expect(autoAdvances('yesno', 'yes', 'no')).toBe(true)
    expect(autoAdvances('scale', 2, 4)).toBe(true)
  })
  it('does not advance for multi, Other, cleared or unchanged values', () => {
    expect(autoAdvances('multi', undefined, ['a'])).toBe(false)
    expect(autoAdvances('single', undefined, 'Other: ')).toBe(false)
    expect(autoAdvances('single', 'Hot', undefined)).toBe(false)
    expect(autoAdvances('scale', 3, 3)).toBe(false)
    expect(autoAdvances('text', undefined, 'x')).toBe(false)
  })
})

describe('table row summary', () => {
  it('names empty rows and lists the first filled cells', () => {
    expect(rowSummary(1, ['', ' '])).toBe('Row 2 · empty — tap to fill')
    expect(rowSummary(0, ['Acme', '', 'Pune', 'x', 'y'])).toBe('Row 1 · Acme, Pune, x')
  })
})

describe('intro parsing', () => {
  it('splits the lead sentence from the bullets', () => {
    expect(parseIntro('Hello.\n- One\n- Two')).toEqual({ lead: 'Hello.', bullets: ['One', 'Two'] })
    expect(parseIntro('Only a sentence.')).toEqual({ lead: 'Only a sentence.', bullets: [] })
  })
})
