import { describe, expect, it } from 'vitest'
import { DOCUMENT_KINDS, PLACEHOLDERS, buildValues, fillDocument, formatDateIst, renderDocument } from './documentLib'

const ctx = {
  entity: { name: 'Sterlitee Homes', address: '1 Main Rd' },
  customer: { applicants: [{ name: 'Asha' }, { name: 'Ravi' }, { name: 'Meena' }] },
  unit: { no: 'V-12' },
  booking: { number: 'BK-001', bookedOn: '2026-12-20', agreedValuePaise: 12345650 },
  demand: { amountPaise: 5000000, dueOn: '2027-01-05' },
  receipt: { number: 'R-9', amountPaise: 12345650, mode: 'UPI', reference: 'UTR1', receivedOn: '2026-12-31T20:00:00.000Z' },
  now: new Date('2026-12-20T10:00:00.000Z'),
}

describe('documentLib', () => {
  it('formats IST dates', () => {
    expect(formatDateIst('2026-12-31T20:00:00.000Z')).toBe('1 Jan 2027')
    expect(formatDateIst('')).toBe('')
  })
  it('exports placeholders for all kinds', () => {
    expect(DOCUMENT_KINDS.sort()).toEqual(['allotment', 'booking-confirmation', 'demand', 'design-change-quote', 'possession', 'receipt'])
    expect(PLACEHOLDERS.receipt).toEqual(expect.arrayContaining(['receipt.number', 'receipt.mode', 'receipt.reference', 'amount']))
    expect(PLACEHOLDERS.demand).toEqual(expect.arrayContaining(['dueOn', 'amount']))
  })
  it('renders dotted placeholders and keeps unknown visible', () => {
    const out = renderDocument('receipt', 'Dear {{customer.name}} ({{applicants}}), {{receipt.number}} {{amount}} via {{receipt.mode}} {{receipt.reference}} on {{receipt.date}} unit {{unit.no}} {{nope.x}} {{plain}}', ctx)
    expect(out.text).toBe('Dear Asha (Asha, Ravi and Meena), R-9 Rs. 1,23,456.50 via UPI UTR1 on 1 Jan 2027 unit V-12 {{nope.x}} {{plain}}')
  })
  it('has the GST placeholders, blank until a tax snapshot exists', () => {
    expect(PLACEHOLDERS.receipt).toEqual(expect.arrayContaining(['receipt.taxable', 'receipt.cgst', 'receipt.sgst']))
    expect(PLACEHOLDERS.demand).toContain('demand.gst')
    expect(renderDocument('receipt', '{{receipt.taxable}}|{{receipt.cgst}}|{{receipt.sgst}}', { receipt: { taxablePaise: 10000000, cgstPaise: 250000, sgstPaise: 250000 } }).text).toBe('Rs. 1,00,000.00|Rs. 2,500.00|Rs. 2,500.00')
    expect(renderDocument('demand', 'GST {{demand.gst}}', { demand: { gstPaise: 500000 } }).text).toBe('GST Rs. 5,000.00')
    expect(renderDocument('demand', 'GST {{demand.gst}}', {}).text).toBe('GST {{demand.gst}}')
  })
  it('missing data stays visible', () => {
    expect(fillDocument('{{entity.name}} {{dueOn}}', buildValues('demand', { entity: { name: 'X' } }))).toBe('X {{dueOn}}')
  })
  it('splits paragraphs', () => {
    expect(renderDocument('allotment', 'A {{unit.no}}\n\nB', ctx).paragraphs).toEqual(['A V-12', 'B'])
  })
})
