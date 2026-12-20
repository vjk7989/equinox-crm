import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ReceivablesView } from './Receivables'
import { settingsOf } from '../crm/receivablesClient'

const settings = settingsOf(undefined)
const payments = [{ id: 'p1', amount: 1000, paid: 0, due: '2026-01-01', needsCertification: true, projectId: 'pr', rowKey: 'slab', milestone: 'Slab' }]
const receipts = [{ id: 'r1', number: 'OPEN-1', opening: true, amountPaise: 500000, receivedOn: '2026-01-02', status: 'active' }]
const view = (initialTab: 'receipts' | 'milestones', role = 'admin') =>
  renderToStaticMarkup(h(ReceivablesView, { settings, role, payments, receipts, certs: [], initialTab, today: '2026-02-01', onCertify: async () => null }))

describe('Receivables page', () => {
  it('lists receipts with the opening label and an export button', () => {
    const html = view('receipts')
    expect(html).toContain('Opening balance')
    expect(html).toContain('Export CSV')
    expect(html).toContain('₹5,000')
  })
  it('offers Certify to permitted roles only', () => {
    expect(view('milestones')).toContain('Certify')
    expect(view('milestones', 'gre-desk')).not.toContain('>Certify<')
  })
})
