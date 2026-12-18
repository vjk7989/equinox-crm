import { describe, expect, it } from 'vitest'
import { TEMPERATURES } from '../data'
import { LEAD_CONFIG, type DetailField } from './recordConfig'

const field = (key: string) => LEAD_CONFIG.details.find(item => 'key' in item && item.key === key) as Extract<DetailField, { key: string }> | undefined

describe('lead details (A8)', () => {
  it('temperature is a select over TEMPERATURES', () => {
    expect(field('temperature')).toMatchObject({ kind: 'select', options: TEMPERATURES })
  })

  it.each(['followUpDate', 'revisitDate'])('%s is a date field', key => {
    expect(field(key)?.kind).toBe('date')
  })

  it.each(['altPhone', 'calledBy', 'visitHandledBy', 'cpName', 'cpPhone'])('%s is present', key => {
    expect(field(key)).toBeDefined()
  })

  it('relabels city to Location and partner to CP company', () => {
    expect(field('city')?.label).toBe('Location')
    expect(field('partner')?.label).toBe('CP company')
  })

  it('has no duplicate keys', () => {
    const keys = LEAD_CONFIG.details.flatMap(item => ('key' in item ? [item.key] : []))
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('phone and blank helpers (#22-26)', async () => {
  const { digitsOnly, phoneProblem, findDuplicatePhone, isBlank } = await import('./recordConfig')

  it('keeps digits only, up to the configured length', () => {
    expect(digitsOnly('+91 98765-43210', 10)).toBe('9198765432')
    expect(digitsOnly('98a7', 10)).toBe('987')
  })

  it('reports a wrong length with the configured number', () => {
    expect(phoneProblem('12345', 10)).toBe('Phone must be 10 digits')
    expect(phoneProblem('9876543210', 10)).toBe('')
    expect(phoneProblem('', 10)).toBe('')
    expect(phoneProblem('123456789012', 12)).toBe('')
  })

  it('finds another lead with the same number but not the lead itself', () => {
    const leads = [{ id: 'L1', name: 'A', phone: '98765 43210' }, { id: 'L2', name: 'B', phone: '9000000000' }]
    expect(findDuplicatePhone('9876543210', leads)?.id).toBe('L1')
    expect(findDuplicatePhone('9876543210', leads, 'L1')).toBeUndefined()
    expect(findDuplicatePhone('', leads)).toBeUndefined()
  })

  it('blank covers empty, undefined, null and their legacy strings', () => {
    for (const value of [undefined, null, '', 'undefined', 'null']) expect(isBlank(value)).toBe(true)
    expect(isBlank('2BHK')).toBe(false)
  })

  it('city is a dropdown over the admin list', () => {
    expect(field('city')).toMatchObject({ kind: 'select' })
  })
})

describe('original source block (OA1.6)', () => {
  it('shows the locked source fields read-only on leads', () => {
    for (const key of ['firstSource', 'firstSourceAt', 'medium', 'campaign', 'adName', 'term', 'landingPage', 'referrer']) expect(field(key)?.kind).toBe('readonly')
  })
})
