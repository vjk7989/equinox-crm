import { describe, expect, it } from 'vitest'
import { leadDisplay } from './waInbox'

describe('leadDisplay', () => {
  it('uses the name when known, else Unknown lead with the id', () => {
    expect(leadDisplay('L1', { L1: 'Asha' })).toEqual({ name: 'Asha', id: 'L1' })
    expect(leadDisplay('L2', { L1: 'Asha' })).toEqual({ name: 'Unknown lead', id: 'L2' })
    expect(leadDisplay('L3', { L3: '  ' }).name).toBe('Unknown lead')
    expect(leadDisplay('toString', {}).name).toBe('Unknown lead')
    expect(leadDisplay('L4').name).toBe('Unknown lead')
  })
})
