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
  it('names each row, offers Certify only while something is owed, and matches a certificate as it is stored', () => {
    const base = { ...payments[0], customer: 'Asha', booking: 'V-7' }
    const list = (rows: (typeof base & { status?: string })[], certs: { id: string; projectId: string; rowKey: string }[] = []) =>
      renderToStaticMarkup(h(ReceivablesView, { settings, role: 'admin', payments: rows, receipts, certs, initialTab: 'milestones', today: '2026-02-01', onCertify: async () => null }))
    expect(list([base])).toContain('aria-label="Certify Slab, Asha · V-7"')
    for (const status of ['Paid', 'Cancelled']) {
      expect(list([{ ...base, status }])).toContain(`>${status}<`)
      expect(list([{ ...base, status }])).not.toContain('>Certify<')
    }
    expect(list([{ ...base, rowKey: ' slab ' }], [{ id: 'pr_slab', projectId: 'pr', rowKey: 'slab' }])).toContain('>Certified<')
    expect(list([base])).toContain('<span>Certificate</span>')
  })
  it('says when the settings could not be read', () => {
    const page = renderToStaticMarkup(h(ReceivablesView, { settings: { ...settings, failed: true }, role: 'admin', payments, receipts, certs: [], today: '2026-02-01' }))
    expect(page).toContain('Could not load the settings')
    expect(view('receipts')).not.toContain('Could not load the settings')
  })
  it('lists an unstamped row to certify when the admin setting gates its key, and shows it certified after', () => {
    const gated = settingsOf({ bookings: { rowNeedsCertification: { slab: true } } })
    const unstamped = [{ ...payments[0], needsCertification: false }]
    const list = (using: typeof gated, certs: { id: string; projectId: string; rowKey: string }[] = []) =>
      renderToStaticMarkup(h(ReceivablesView, { settings: using, role: 'admin', payments: unstamped, receipts, certs, initialTab: 'milestones', today: '2026-02-01', onCertify: async () => null }))
    expect(list(settings)).toContain('No milestone needs certification.')
    expect(list(gated)).toContain('>Certify<')
    expect(list(gated, [{ id: 'pr_slab', projectId: 'pr', rowKey: 'slab' }])).toContain('>Certified<')
  })
})
