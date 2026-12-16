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
