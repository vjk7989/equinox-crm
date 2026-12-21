import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))
const { quoteRefund, refundedOf, receiptRegisterCsv, receiptRegister, TDS_MODE } = await import('../receivablesClient')
const { refundProblems, RefundView } = await import('./RefundPanel')
const { bookingsCsv } = await import('../../pages/Bookings')
const { DEFAULT_CRM_SETTINGS } = await import('../crmSettings')
const { DEFAULT_FINANCE } = await import('../../../functions/src/crm/financeSettingsLib')

const finance = (refund: Partial<typeof DEFAULT_FINANCE.refund>) => ({ ...DEFAULT_FINANCE, refund: { ...DEFAULT_FINANCE.refund, ...refund } })
const receipts = [{ id: 'r1', amountPaise: 1000000, mode: 'NEFT', status: 'active' }, { id: 'r2', amountPaise: 10000, mode: TDS_MODE, status: 'active' }]

describe('refund quote', () => {
  it('never counts buyer TDS as refundable cash and reports it separately', () => {
    const result = quoteRefund(5000000, receipts, [], finance({ kind: 'fixed', value: 100000 }), '')
    expect(result).toMatchObject({ ok: true, quote: { receivedPaise: 1000000, tdsPaise: 10000, chargePaise: 100000, refundablePaise: 900000 } })
  })
  it('a by-stage chargeBp becomes a fixed charge of the amount received', () => {
    const settings = finance({ kind: 'by-stage', byStage: [{ stageKey: 'slab', chargeBp: 2500 }] })
    expect(quoteRefund(5000000, receipts, [], settings, 'slab')).toMatchObject({ ok: true, quote: { chargePaise: 250000, refundablePaise: 750000 } })
  })
  it('an unknown stage gives an error, not a throw', () => {
    expect(quoteRefund(5000000, receipts, [], finance({ kind: 'by-stage', byStage: [] }), 'x')).toMatchObject({ ok: false })
  })
  it('open and paid refunds hold money back; cancelled ones do not', () => {
    const refunds = [{ id: 'a', status: 'paid', amountPaise: 100000 }, { id: 'b', status: 'requested', amountPaise: 50000 }, { id: 'c', status: 'cancelled', amountPaise: 999999 }]
    expect(quoteRefund(5000000, receipts, refunds, finance({ kind: 'fixed', value: 0 }), '')).toMatchObject({ quote: { refundedPaise: 150000, refundablePaise: 850000 } })
  })
  it('a cancelled receipt is not refundable', () => {
    expect(quoteRefund(0, [{ ...receipts[0], status: 'cancelled' }], [], finance({ kind: 'fixed', value: 0 }), '')).toMatchObject({ quote: { receivedPaise: 0 } })
  })
})

describe('refund request form', () => {
  it('asks for a reason, a stage when by-stage, and keeps the amount within what is refundable', () => {
    expect(refundProblems({ reason: ' ', amount: '', stageKey: '' }, true, 100).reason).toBe('Give a reason')
    expect(refundProblems({ reason: 'x', amount: '', stageKey: '' }, true, 100).stageKey).toBeTruthy()
    expect(refundProblems({ reason: 'x', amount: '', stageKey: '' }, false, 100)).toEqual({})
    expect(refundProblems({ reason: 'x', amount: '2', stageKey: '' }, false, 100).amount).toMatch(/At most/)
    expect(refundProblems({ reason: 'x', amount: '1', stageKey: '' }, false, 100)).toEqual({})
    expect(refundProblems({ reason: 'x', amount: '-1', stageKey: '' }, false, 100).amount).toBeTruthy()
  })
})

describe('refund panel', () => {
  const base = { id: 'B1', status: 'cancelled', agreedValuePaise: 5000000 }
  const render = (booking: object, rows: object[] = receipts, refunds: object[] = [], role = 'admin') =>
    renderToStaticMarkup(h(RefundView, { booking, customer: null, settings: { ...DEFAULT_CRM_SETTINGS, finance: finance({ kind: 'fixed', value: 0 }) }, role: { id: role }, receipts: rows, refunds } as never))
  it('shows the TDS line apart from the refundable amount', () => {
    const out = render(base)
    expect(out).toContain('TDS deposited by buyer: ₹100, not refunded.')
    expect(out).toContain('Request refund')
    expect(out).toContain('Reason')
  })
  it('only a cancelled booking can be refunded', () => expect(render({ ...base, status: 'confirmed' })).toContain('Only a cancelled booking'))
  it('shows approval status and a Record payment action for an approved refund', () => {
    const out = render(base, receipts, [{ id: 'f', status: 'approved', amountPaise: 1000, reason: 'Cancelled' }])
    expect(out).toContain('Approved, not paid')
    expect(out).toContain('Record payment')
  })
  it('a role without finance access sees no refund data', () => expect(render(base, receipts, [], 'executive')).not.toContain('Refundable'))
})

describe('register columns and CSV', () => {
  const receipt = { id: 'r', number: '=cmd', amountPaise: 105000, status: 'active', trackSplit: { ats: 0, atb: 105000, none: 0 }, tax: { taxable: 100000, cgst: 2500, sgst: 2500, igst: 0 } }
  it('reads ATS, ATB, taxable and GST from the stored receipt', () => {
    expect(receiptRegister(receipt)).toEqual({ ats: 0, atb: 105000, taxable: 100000, gst: 5000 })
    expect(receiptRegister({ id: 'old' })).toEqual({ ats: 0, atb: 0, taxable: 0, gst: 0 })
  })
  it('exports the new columns and escapes formula cells', () => {
    const csv = receiptRegisterCsv([receipt])
    expect(csv.split('\r\n')[0]).toContain('Status,ATS (INR),ATB (INR),Taxable (INR),GST (INR)')
    expect(csv).toContain("'=cmd")
    expect(csv).toContain(',active,0.00,1050.00,1000.00,50.00')
  })
  it('the bookings export carries refund status and the amount refunded', () => {
    const rows = [{ id: 'B1', number: 'BK-1', unitId: 'U1', agreedValuePaise: 5000000, bookedOn: '2026-01-01', status: 'cancelled' }]
    const refunds = [{ id: 'f', bookingId: 'B1', status: 'paid', amountPaise: 90000, paidOn: '2026-02-01' }]
    expect(refundedOf(refunds, 'B1')).toBe(90000)
    expect(bookingsCsv(rows as never, refunds)).toContain('BK-1,U1,50000.00,2026-01-01,Cancelled,paid,900.00')
  })
})
