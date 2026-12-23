import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sanitizeProcSettings } from '../../functions/src/procurement/procLib'

vi.mock('../firebase', () => ({ db: {}, functions: {}, storage: {} }))
const { money, personName, quoteDraftOf, quotePayload, reqDraftOf, reqPayload } = await import('./procClient')
const { RequisitionDialog } = await import('./RequisitionsTab')
const { QuoteCard } = await import('./QuotesTab')
const { PurchasePage } = await import('./PurchasePage')

const draft = { projectId: 'p', neededBy: '2027-01-01', note: '', lines: [{ itemId: 'i', qty: '2.5', rate: '400.50' }] }
const rfq = { id: 'r', number: 'RFQ/1', requisitionId: 'q', projectId: 'p', vendorIds: ['v'], dueDate: '2027-01-01', status: 'open' as const, version: 1, history: [], lines: [{ itemId: 'i', name: 'Cement', unitId: 'bag', qty: 2 }] }
const requisition = {
  id: 'q', number: 'PR/1', projectId: 'p', neededBy: '2027-01-15', note: '', totalPaise: 10_000_000, status: 'draft' as const, version: 1, createdBy: 'site@x.com', createdAt: '2026-12-01T00:00:00Z',
  lines: [{ itemId: 'i', name: 'Cement', unitId: 'bag', qty: 250, estRatePaise: 40_000, amountPaise: 10_000_000 }], history: [{ at: '2026-12-01T00:00:00Z', by: 'site@x.com', action: 'create' }],
}
const list = {
  rows: [requisition], more: false, settings: sanitizeProcSettings({}), projects: [{ id: 'p', label: 'Heights', active: true }], names: { 'site@x.com': 'Ravi' }, me: 'site@x.com', isAdmin: false, can: { request: true, buy: false, store: false },
}

describe('purchase pages', () => {
  it('send quantities and rupees as numbers and paise, and say what is wrong first', () => {
    expect(reqPayload(draft)).toMatchObject({ error: '', data: { lines: [{ itemId: 'i', qty: 2.5, estRatePaise: 40_050 }] } })
    expect(reqPayload(reqDraftOf()).error).toBe('Choose a project')
    expect(reqPayload({ ...draft, lines: [{ itemId: 'i', qty: '1.2345', rate: '1' }] }).error).toMatch(/Line 1/)
    expect(reqPayload({ ...draft, lines: [draft.lines[0], draft.lines[0]] }).error).toMatch(/one line/)
    const quote = quoteDraftOf(rfq, [{ id: 'i', gstRateBp: 1800 } as never])
    expect(quote.lines[0].gst).toBe('18')
    expect(quotePayload(quote, rfq).error).toMatch(/rate in rupees for Cement/)
    expect(quotePayload({ ...quote, lines: [{ itemId: 'i', rate: '10', gst: '18' }] }, rfq)).toMatchObject({ data: { lines: [{ ratePaise: 1000, gstRateBp: 1800 }] } })
  })

  it('show money with Indian grouping and people by name', () => {
    expect(money(123_456_789)).toBe('₹12,34,567.89')
    expect(personName({ 'a@x.com': 'Asha' }, 'A@x.com')).toBe('Asha')
    expect(personName({}, 'gone@x.com')).not.toContain('@')
    const html = renderToStaticMarkup(createElement(RequisitionDialog, { requisition, list, onClose: () => {}, onEdit: () => {}, onDone: () => {} }))
    expect(html).toContain('Ravi')
    expect(html).not.toContain('@x.com')
    expect(html).toContain('₹1,00,000')
    expect(html).toContain('Send for approval')
  })

  it('mark the lowest and late quotes and offer choosing only when allowed', () => {
    const quote = { id: 'r_v', vendorId: 'v', vendorName: 'Ace', lines: [], totalPaise: 1000, taxablePaise: 1000, deliveryDays: 0, note: '', late: true, lowest: true, receivedOn: '2027-01-02', version: 1 }
    const html = renderToStaticMarkup(createElement(QuoteCard, { quote, rfq, chosen: false }))
    expect(html).toContain('Lowest')
    expect(html).toContain('Late')
    expect(html).not.toContain('>Choose<')
    expect(renderToStaticMarkup(createElement(PurchasePage, { notify: () => {} }))).toContain('Requisitions')
  })
})
