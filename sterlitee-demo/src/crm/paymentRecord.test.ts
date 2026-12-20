import { beforeEach, describe, expect, it, vi } from 'vitest'

const call = vi.fn()
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => call(name, data) }))
vi.mock('../firebase', () => ({ functions: {} }))

import { balanceOf, paymentProblem, receiptRequest, submitReceipt, TDS_MODE } from './paymentRecord'

const now = new Date('2026-12-20T10:00:00+05:30')
const row = { amount: 1000, paid: 0, status: 'Due', due: '2027-01-10T00:00:00.000Z', mode: 'upi', paidOn: '', bookingId: 'B1' }
const input = { amount: 400, mode: 'upi', reference: ' UTR123 ', date: '2026-12-19' }

beforeEach(() => call.mockReset())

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
  it('a milestone with no booking cannot take a receipt', () => expect(paymentProblem({ ...row, bookingId: '' }, input, now)).toMatch(/booking/))
  it('TDS (26QB) needs the challan number as the reference', () => {
    expect(paymentProblem(row, { ...input, mode: TDS_MODE, reference: ' ' }, now)).toMatch(/challan/)
    expect(paymentProblem(row, { ...input, mode: TDS_MODE, reference: 'CH-1' }, now)).toBe('')
  })
})

describe('receipts are issued by the server', () => {
  it('the request names the booking, amount, mode, trimmed reference and date', () => {
    expect(receiptRequest(row, input)).toEqual({ bookingId: 'B1', amount: 400, mode: 'upi', reference: 'UTR123', receivedOn: '2026-12-19' })
  })
  it('submitReceipt calls recordReceipt and returns the receipt number', async () => {
    call.mockResolvedValue({ data: { id: 'R1', number: 'RCT/26/0001' } })
    await expect(submitReceipt(row, input)).resolves.toEqual({ number: 'RCT/26/0001' })
    expect(call).toHaveBeenCalledWith('recordReceipt', { bookingId: 'B1', amount: 400, mode: 'upi', reference: 'UTR123', receivedOn: '2026-12-19' })
  })
})
