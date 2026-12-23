import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sanitizeProcSettings } from '../../functions/src/procurement/procLib'

vi.mock('../firebase', () => ({ db: {}, functions: {}, storage: {} }))
const { orderPayload, quantity, todayIst } = await import('./procClient')
const { orderDraftOf, OrderDialog } = await import('./OrdersTab')
const { ReceiptDialog, ReceiptForm } = await import('./ReceiptsTab')
const { HeldCard } = await import('./HeldBillsTab')
const { SettingsForm } = await import('./SettingsTab')

const list = {
  rows: [], more: false, settings: sanitizeProcSettings({}), projects: [{ id: 'p', label: 'Heights', active: true }], names: { 'buy@x.com': 'Meera' }, me: 'buy@x.com', isAdmin: true, version: 1, can: { request: true, buy: true, store: true },
}
const requisition = { id: 'q', number: 'PR/1', projectId: 'p', neededBy: '2027-01-15', note: '', totalPaise: 100_000, status: 'approved' as const, version: 2, createdBy: 'buy@x.com', createdAt: '', history: [], lines: [{ itemId: 'i', name: 'Cement', unitId: 'bag', qty: 10, estRatePaise: 10_000, amountPaise: 100_000 }] }
const order = {
  id: 'o', number: 'PO/1', requisitionId: 'q', vendorId: 'v', vendorName: 'Ace', projectId: 'p', taxablePaise: 100_000, tax: { cgst: 9000, sgst: 9000, igst: 0 }, totalPaise: 118_000, terms: '', deliveryDate: '2027-02-01',
  status: 'approved' as const, version: 3, revision: 2, createdBy: 'buy@x.com', createdAt: '', history: [{ at: '2026-12-01T00:00:00Z', by: 'buy@x.com', action: 'approve revision 2' }],
  lines: [{ itemId: 'i', name: 'Cement', unitId: 'bag', qty: 10, ratePaise: 10_000, gstRateBp: 1800, amountPaise: 100_000 }],
  priceAlerts: [{ itemId: 'i', name: 'Cement', ratePaise: 10_000, lastPaise: 9000, lastOrder: 'PO/0', vendorName: 'Old', upPct: 11.1 }],
}
const html = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element)
const noop = () => {}

describe('order, receipt, held bill and settings pages', () => {
  it('build an order from the requisition, leaving out blank lines', () => {
    const draft = { ...orderDraftOf(requisition), vendorId: 'v', deliveryDate: '2027-02-01' }
    expect(orderPayload(draft)).toMatchObject({ error: '', data: { lines: [{ itemId: 'i', qty: 10, ratePaise: 10_000, gstRateBp: 0 }] } })
    expect(orderPayload({ ...draft, lines: [{ ...draft.lines[0], qty: '' }] }).error).toBe('Order at least one item')
    expect(orderDraftOf(requisition, order).lines[0]).toMatchObject({ qty: '10', rate: '100', gst: '18' })
    expect([quantity('0'), quantity('0', true), quantity('1.2345'), quantity('2.5')]).toEqual([null, 0, null, 2.5])
    expect(todayIst(new Date('2026-12-31T20:00:00Z'))).toBe('2027-01-01')
  })

  it('warn about a price rise and name people', () => {
    const shown = html(createElement(OrderDialog, { order, list, onClose: noop, onEdit: noop, onDone: noop }))
    expect(shown).toContain('Price up')
    expect(shown).toContain('Approved by Meera')
    expect(shown).toContain('₹1,180')
    expect(shown).not.toContain('@x.com')
  })

  it('offer no change or cancel on a billed receipt', () => {
    const grn = { id: 'g', number: 'GRN/1', orderId: 'o', orderNumber: 'PO/1', vendorName: 'Ace', storeId: 'main', receivedOn: '2027-01-01', challanNo: '', note: '', status: 'inspected' as const, version: 2, history: [], lines: [{ itemId: 'i', name: 'Cement', unitId: 'bag', receivedQty: 10, acceptedQty: 8, reason: 'torn' }] }
    const shown = (billId?: string) => html(createElement(ReceiptDialog, { grn: { ...grn, billId }, list, onClose: noop, onEdit: noop, onDone: noop }))
    expect(shown()).toContain('Cancel receipt')
    expect(shown('b')).not.toContain('Cancel receipt')
    expect(shown()).toContain('8 Bag accepted')
  })

  it('show what is still to come on an order', () => {
    const found = { id: 'g', number: 'GRN/1', orderId: 'o', orderNumber: 'PO/1', vendorName: 'Ace', storeId: 'main', receivedOn: '2027-01-01', challanNo: '', note: '', status: 'received' as const, version: 1, history: [], lines: [{ itemId: 'i', name: 'Cement', unitId: 'bag', receivedQty: 7, acceptedQty: 0, reason: '' }] }
    const other = { ...found, id: 'h', lines: [{ ...found.lines[0], receivedQty: 4 }] }
    const shown = html(createElement(ReceiptForm, { found, list: { ...list, rows: [found, other] }, orders: [order], onClose: noop, onSaved: noop }))
    expect(shown).toContain('Ordered 10 Bag, already received 4 Bag, still to come 6 Bag')
    expect(shown).toContain('More than the order allows: Cement')
  })

  it('show why a bill is held, and no way to pay it', () => {
    const bill = { id: 'b', number: 'BILL/1', vendorName: 'Ace', vendorBillNo: 'A-9', billDate: '2027-01-01', totalPaise: 118_000, holdReason: 'The amount is less than the goods received', hasOrder: true, receipts: [] }
    const shown = html(createElement(HeldCard, { bill, onMatch: noop, onRelease: noop }))
    expect(shown).toContain('The amount is less than the goods received')
    expect(shown).toContain('Ask for release')
    expect(shown).not.toMatch(/>Pay/)
  })

  it('offer every admin-set list, role and limit', () => {
    const shown = html(createElement(SettingsForm, { list: { ...list, roles: [{ id: 'purchase', label: 'Purchase desk' }] }, onSaved: noop, onReload: noop }))
    for (const words of ['Units', 'Stores', 'Vendor documents', 'Purchase desk', 'price rise', 'needs a purchase order', 'checked vendor']) expect(shown).toContain(words)
  })
})
