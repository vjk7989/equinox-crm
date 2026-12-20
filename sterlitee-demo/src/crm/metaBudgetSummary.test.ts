import { describe, expect, it } from 'vitest'
import { budgetSummary } from './metaCreateClient'

describe('budgetSummary', () => {
  it('daily with grouping and no end date', () => {
    expect(budgetSummary({ budgetKind: 'daily', budget: '5000', startTime: '2026-12-20T10:00', endTime: '' })).toEqual({ amount: '₹5,000 per day', maxSpend: '' })
  })
  it('daily with an end date gives the maximum spend', () => {
    expect(budgetSummary({ budgetKind: 'daily', budget: '5000', startTime: '2026-12-20T10:00', endTime: '2026-12-30T10:00' }).maxSpend).toBe('Most it can spend: ₹50,000 over 10 days')
  })
  it('lifetime reads in total with Indian grouping', () => {
    expect(budgetSummary({ budgetKind: 'lifetime', budget: '150000', startTime: '', endTime: '' })).toEqual({ amount: '₹1,50,000 in total', maxSpend: 'Most it can spend: ₹1,50,000' })
  })
  it('blank or invalid budget shows a dash', () => {
    expect(budgetSummary({ budgetKind: 'daily', budget: '', startTime: '', endTime: '' }).amount).toBe('—')
    expect(budgetSummary({ budgetKind: 'daily', budget: 'abc', startTime: '', endTime: '' }).amount).toBe('—')
  })
})
