import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: () => ({}), where: () => ({}), query: () => ({}), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }))
vi.mock('../../firebase', () => ({ db: {}, functions: {} }))

const client = await import('./documentsClient')
const { DocumentsPanel } = await import('./DocumentsPanel')
const { AgreementsPanel } = await import('./AgreementsPanel')
const { ChecklistsPanel } = await import('./ChecklistsPanel')
const { HandoverPanel } = await import('./HandoverPanel')
const { DesignChangePanel } = await import('./DesignChangePanel')
const { DEFAULT_CRM_SETTINGS } = await import('../crmSettings')
const { ROLES } = await import('../../auth/roles')

const admin = ROLES.find(role => role.id === 'admin')!
const props = (booking: Record<string, unknown>, role = admin) => ({ booking: { id: 'B-1', number: 'BKG/1', status: 'confirmed', ...booking }, customer: null, settings: DEFAULT_CRM_SETTINGS, role })

describe('documents helpers', () => {
  it('builds the token link and groups versions under one number', () => {
    expect(client.pdfUrl({ pdfPath: 'a b/x.pdf', pdfToken: 't' }, 'bkt')).toBe('https://firebasestorage.googleapis.com/v0/b/bkt/o/a%20b%2Fx.pdf?alt=media&token=t')
    expect(client.pdfUrl({ pdfPath: '', pdfToken: 't' })).toBe('')
    const rows = [1, 2, 3].map(version => client.parseDocument(`d${version}`, { number: 'ALT/1', version, archived: version < 3, issuedAt: version }))
    const groups = client.groupDocuments(rows)
    expect(groups).toHaveLength(1)
    expect(groups[0].current.version).toBe(3)
    expect(groups[0].older.map(row => row.version)).toEqual([2, 1])
  })
  it('offers the next agreement step or a re-issue of the current one', () => {
    const statuses = DEFAULT_CRM_SETTINGS.lists.agreementStatuses
    expect(client.agreementView(statuses, undefined)).toMatchObject({ current: '', canReissue: false, next: { id: statuses[0].id } })
    const mid = client.agreementView(statuses, { status: statuses[1].id, version: 2 })
    expect(mid).toMatchObject({ canReissue: true, version: 2, next: { id: statuses[2].id } })
    expect(client.agreementView(statuses, { status: statuses[2].id }).next).toBeNull()
  })
  it('reads who and when from the ticks and hides switched-off items', () => {
    const items = [{ id: 'a', label: 'A', active: true }, { id: 'b', label: 'B', active: false }, { id: 'c', label: 'C', active: true }]
    const rows = client.stepViews(items, { items: { a: { done: true, by: 'x@y.com', at: '2026-01-02T00:00:00Z' } } })
    expect(rows).toEqual([{ id: 'a', label: 'A', done: true, by: 'x@y.com', at: '2026-01-02T00:00:00Z' }, { id: 'c', label: 'C', done: false, by: '', at: '' }])
    expect(client.progressOf(rows)).toEqual({ done: 1, total: 2 })
  })
  it('checks roles like the server and tells DLP from today', () => {
    expect(client.can(admin, DEFAULT_CRM_SETTINGS, 'handover')).toBe(true)
    expect(client.can({ ...admin, id: 'sales' }, DEFAULT_CRM_SETTINGS, 'handover')).toBe(false)
    expect(client.underDlp('2026-06-01', '2026-06-01')).toBe(true)
    expect(client.underDlp('2026-06-01', '2026-06-02')).toBe(false)
    expect(client.underDlp('', '2026-06-02')).toBe(false)
  })
})

describe('panels', () => {
  it('documents: issue control for permitted roles only', () => {
    expect(renderToStaticMarkup(h(DocumentsPanel, props({})))).toContain('Issue document')
    expect(renderToStaticMarkup(h(DocumentsPanel, props({}, { ...admin, id: 'sales' })))).not.toContain('Issue document')
  })
  it('agreements: shows both tracks, the next step and a disabled e-sign button', () => {
    const html = renderToStaticMarkup(h(AgreementsPanel, props({ ats: { status: DEFAULT_CRM_SETTINGS.lists.agreementStatuses[0].id, version: 1 } })))
    expect(html).toContain('Agreement to Sell')
    expect(html).toContain('Agreement to Build')
    expect(html).toContain('Re-issue')
    expect(html).toMatch(/<button[^>]*disabled[^>]*>.*E-sign \(not set up\)/)
  })
  it('checklists: shows loan and registration steps with who and when', () => {
    const loan = DEFAULT_CRM_SETTINGS.lists.loanSteps[0]
    const html = renderToStaticMarkup(h(ChecklistsPanel, props({ loan: { items: { [loan.id]: { done: true, by: 'pat@x.com', at: '2026-03-04T05:00:00Z' } } } })))
    expect(html).toContain('Home loan (1 of')
    expect(html).toContain('Registration (0 of')
    expect(html).toContain('pat@x.com')
  })
  it('handover: blocks possession until the checklist is ticked, and shows DLP afterwards', () => {
    expect(renderToStaticMarkup(h(HandoverPanel, props({})))).toMatch(/<button[^>]*disabled[^>]*>.*Record possession/)
    const html = renderToStaticMarkup(h(HandoverPanel, props({ handover: { possessionOn: '2026-01-10', possessionBy: 'a@x.com', dlpEndsOn: '2099-01-10', skippedItems: [DEFAULT_CRM_SETTINGS.lists.handoverItems[0].id] } })))
    expect(html).toContain('Under DLP')
    expect(html).toContain('not ticked')
  })
  it('design changes: renders the request form', () => {
    expect(renderToStaticMarkup(h(DesignChangePanel, props({})))).toContain('Log request')
  })
})
