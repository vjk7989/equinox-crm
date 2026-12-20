import { describe, expect, it } from 'vitest'
import { balanceOf, paymentChanges, paymentProblem, paymentUndo } from './paymentRecord'

const now = new Date('2026-12-20T10:00:00+05:30')
const row = { amount: 1000, paid: 0, status: 'Due', due: '2027-01-10T00:00:00.000Z', mode: 'upi', paidOn: '' }
const input = { amount: 400, mode: 'upi', reference: ' UTR123 ', date: '2026-12-19' }

describe('payment recording', () => {
  it('balance is amount minus paid, never negative', () => { expect(balanceOf(row)).toBe(1000); expect(balanceOf({ ...row, paid: 1500 })).toBe(0) })
  it('accepts a part payment', () => expect(paymentProblem(row, input, now)).toBe(''))
  it('rejects amount 0, over balance, no mode, bad or future date', () => {
    expect(paymentProblem(row, { ...input, amount: 0 }, now)).toMatch(/amount/i)
    expect(paymentProblem(row, { ...input, amount: 1001 }, now)).toMatch(/balance/)
    expect(paymentProblem(row, { ...input, mode: '' }, now)).toMatch(/mode/)
    expect(paymentProblem(row, { ...input, date: '' }, now)).toMatch(/date/i)
    expect(paymentProblem(row, { ...input, date: '2026-12-21' }, now)).toMatch(/future/)
  })
  it('today is allowed', () => expect(paymentProblem(row, { ...input, date: '2026-12-20' }, now)).toBe(''))
  it('part payment adds to paid and keeps the milestone due', () => {
    expect(paymentChanges(row, input, now)).toMatchObject({ paid: 400, status: 'Due', mode: 'upi', reference: 'UTR123' })
  })
  it('a part payment on a past-due milestone stays Overdue', () => expect(paymentChanges({ ...row, due: '2026-12-01T00:00:00.000Z' }, input, now).status).toBe('Overdue'))
  it('paying the balance marks Paid', () => expect(paymentChanges({ ...row, paid: 400 }, { ...input, amount: 600 }, now)).toMatchObject({ paid: 1000, status: 'Paid' }))
  it('stores the received date as that day in India time', () => expect(paymentChanges(row, input, now).paidOn).toBe('2026-12-19T06:30:00.000Z'))
  it('undo restores the earlier values', () => expect(paymentUndo({ ...row, paid: 200, paidOn: 'x' })).toEqual({ paid: 200, status: 'Due', mode: 'upi', reference: '', paidOn: 'x' }))
})
