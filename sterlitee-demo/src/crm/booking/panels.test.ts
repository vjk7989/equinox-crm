import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Role } from '../../auth/roles'
import { DEFAULT_CRM_SETTINGS } from '../crmSettings'
import { CollectionsView } from './CollectionsPanel'
import { CustomerKycPanel } from './CustomerKycPanel'
import type { BookingRow, CustomerRow } from './bookingClient'

const settings = DEFAULT_CRM_SETTINGS
const booking = { id: 'B-1' } as BookingRow
const as = (id: string) => ({ id }) as Role
const customer = { id: 'c', applicants: [{ applicantId: 'a', name: 'Asha', buyerType: 'individual' }], kyc: {}, data: {} } as unknown as CustomerRow
const view = (role: string, payments: object[], receipts: object[]) =>
  renderToStaticMarkup(h(CollectionsView, { booking, customer: null, settings, role: as(role), payments, receipts } as never))

describe('CustomerKycPanel', () => {
  it('warns about missing KYC without blocking', () => {
    const html = renderToStaticMarkup(h(CustomerKycPanel, { booking, customer, settings, role: as('admin') }))
    expect(html).toContain('KYC is incomplete')
    expect(html).toContain('Asha')
    expect(html).toContain('Edit applicants')
  })
})
describe('CollectionsPanel', () => {
  it('shows balances, opening label and request button', () => {
    const html = view('admin', [{ id: 'p', amount: 1000, paid: 200, due: '2026-01-01' }], [{ id: 'r', number: 'OPEN-1', opening: true, amountPaise: 20000, status: 'active', receivedOn: '2026-01-01' }])
    expect(html).toContain('₹800')
    expect(html).toContain('Opening balance')
    expect(html).toContain('Request cancellation')
  })
  it('hides recording from roles without permission', () => {
    expect(view('gre-desk', [], [])).not.toContain('Record receipt')
  })
})
