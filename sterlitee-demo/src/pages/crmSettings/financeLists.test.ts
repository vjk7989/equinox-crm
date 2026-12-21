import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ rows: [] as unknown[] }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../../firebase', () => ({ db: {}, functions: {} }))
vi.mock('../../crm/context', () => ({ useCrm: () => ({ user: { email: 'acc@x.com', name: 'A' }, role: { id: 'admin', label: 'Admin' }, notify: () => {} }) }))
vi.mock('../../crm/crmSettings', async importOriginal => ({ ...(await importOriginal<typeof import('../../crm/crmSettings')>()), useCrmSettings: () => ({ lists: {} }) }))
vi.mock('../../crm/approvalsClient', async importOriginal => ({ ...(await importOriginal<typeof import('../../crm/approvalsClient')>()), useApprovals: () => ({ rows: state.rows, failed: false }) }))

const { DEFAULT_APPROVALS, sanitizeApprovals } = await import('../../../functions/src/crm/approvalsLib')
const { DEFAULT_LISTS, sanitizeLists } = await import('../../../functions/src/crm/listsLib')
const { DEFAULT_CRM_SETTINGS } = await import('../../crm/crmSettings')
const { parseApproval } = await import('../../crm/approvalsClient')
const { ApprovalsPage } = await import('../Approvals')
const { ApprovalsSection, draftErrors, draftOf, settingsOf } = await import('./ApprovalsSection')
const { FinanceListsSection } = await import('./FinanceListsSection')

const roles = ['admin', 'manager', 'executive', 'accounts'].map(id => ({ id, label: id }))
const ids = roles.map(role => role.id)
const props = { settings: DEFAULT_CRM_SETTINGS, save: () => {}, notify: () => {}, roles }

describe('finance lists section', () => {
  it('shows the three lists with their built-in items', () => {
    const html = renderToStaticMarkup(createElement(FinanceListsSection, props))
    for (const text of ['Departments', 'Expense heads', 'Vendor kinds', 'Procurement', 'Labour', 'Material supplier']) expect(html).toContain(text)
  })
  it('keeps hidden items when the lists are sanitized', () => {
    const lists = { ...DEFAULT_LISTS, vendorKinds: DEFAULT_LISTS.vendorKinds.map((item, index) => (index === 0 ? { ...item, active: false } : item)) }
    const saved = sanitizeLists(lists)
    expect(saved.vendorKinds).toHaveLength(DEFAULT_LISTS.vendorKinds.length)
    expect(saved.vendorKinds[0].active).toBe(false)
  })
})

describe('money approval bands', () => {
  it('shows finance bands in rupees and stores paise', () => {
    const draft = draftOf(DEFAULT_APPROVALS, ids)
    expect(draft.chains['vendor-payment'][0].upTo).toBe('100000')
    expect(draft.chains.discount[0].upTo).toBe('100000')
    draft.chains['vendor-payment'][0].upTo = '1,234.56'
    draft.chains.discount[0].upTo = '2000'
    const out = settingsOf(draft)
    expect(out.chains['vendor-payment'][0].upTo).toBe(123456)
    expect(out.chains.discount[0].upTo).toBe(2000)
  })
  it('round-trips the defaults unchanged', () => {
    expect(settingsOf(draftOf(DEFAULT_APPROVALS, ['admin', 'manager', 'executive']))).toEqual(sanitizeApprovals(DEFAULT_APPROVALS))
  })
  it('flags a bad rupee amount or a duplicate band', () => {
    const draft = draftOf(DEFAULT_APPROVALS, ids)
    draft.chains.refund = [{ upTo: '1.234', steps: [{ kind: 'role', value: 'admin' }] }, { upTo: '', steps: [{ kind: 'role', value: 'admin' }] }]
    expect(draftErrors(draft, ids).join('|')).toContain('Customer refund, band 1: the upper amount must be an amount in rupees')
    draft.chains.refund[0].upTo = '-5'
    expect(draftErrors(draft, ids).join('|')).toContain('amount in rupees')
    draft.chains.refund = [{ upTo: '10', steps: [{ kind: 'role', value: 'admin' }] }, { upTo: '10.00', steps: [{ kind: 'role', value: 'admin' }] }]
    expect(draftErrors(draft, ids).join('|')).toContain('two bands have the same upper amount')
  })
  it('keeps discount band errors as they were', () => {
    const draft = draftOf(DEFAULT_APPROVALS, ids)
    draft.chains.discount[0].upTo = 'abc'
    expect(draftErrors(draft, ids).join('|')).toContain('Discount, band 1: the upper amount must be a number, zero or more')
  })
  it('renders', () => {
    expect(renderToStaticMarkup(createElement(ApprovalsSection, { ...props, settings: { ...DEFAULT_CRM_SETTINGS, approvals: DEFAULT_APPROVALS } }))).toContain('Vendor payment')
  })
})

describe('Approvals page money', () => {
  const mk = (type: string, amount: number) => parseApproval('f1', { type, subjectId: 'V9', amount, requestedAmount: amount, requestedBy: 'x@x.com', status: 'pending', approverRoles: ['admin'], steps: [{ approver: { kind: 'role', role: 'admin' }, status: 'pending' }], log: [] })
  it('shows finance amounts as rupees from paise, with no lower-amount option', () => {
    state.rows = [mk('vendor-payment', 12345600)]
    const html = renderToStaticMarkup(createElement(ApprovalsPage))
    expect(html).toContain('₹1,23,456')
    expect(html).not.toContain('Approve a lower amount')
  })
  it('keeps the discount amount and its lower-amount option', () => {
    state.rows = [mk('discount', 120000)]
    const html = renderToStaticMarkup(createElement(ApprovalsPage))
    expect(html).toContain('₹1,20,000')
    expect(html).toContain('Approve a lower amount')
  })
})
