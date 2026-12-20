import { describe, expect, it } from 'vitest'
import { DEFAULT_FORMS, missingVisitFields, sanitizeForms } from './formSettings'

describe('RR-E6 visitDoneRequires', () => {
  it('defaults to config and budget', () => {
    expect(sanitizeForms(undefined).visitDoneRequires).toEqual(['config', 'budgetRange'])
    expect(sanitizeForms({}).visitDoneRequires).toEqual(['config', 'budgetRange'])
    expect(DEFAULT_FORMS.visitDoneRequires).toEqual(['config', 'budgetRange'])
  })
  it('the admin list wins, including an empty one; junk keys are dropped', () => {
    expect(sanitizeForms({ visitDoneRequires: ['email', 'email', 'bad key', 3, '1x'] }).visitDoneRequires).toEqual(['email'])
    expect(sanitizeForms({ visitDoneRequires: [] }).visitDoneRequires).toEqual([])
    expect(sanitizeForms({ visitDoneRequires: 'config' }).visitDoneRequires).toEqual(['config', 'budgetRange'])
  })
  it('missingVisitFields lists only the blank required fields', () => {
    expect(missingVisitFields(['config', 'budgetRange'], { config: '3bhk', budgetRange: '' })).toEqual(['budgetRange'])
    expect(missingVisitFields(['config', 'budgetRange'], { config: '3bhk', budgetRange: 'b1' })).toEqual([])
    expect(missingVisitFields([], {})).toEqual([])
    expect(missingVisitFields(['config'], undefined)).toEqual(['config'])
  })
})
