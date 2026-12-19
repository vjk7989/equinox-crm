import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPROVALS } from '../../functions/src/crm/approvalsLib'

const state = vi.hoisted(() => ({ rows: [] as unknown[], role: 'manager' }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('./context', () => ({ useCrm: () => ({ user: { email: 'm@x.com', name: 'M' }, role: { id: state.role } }) }))
vi.mock('./crmSettings', () => ({ useCrmSettings: () => ({ approvals: DEFAULT_APPROVALS }) }))
vi.mock('./approvalsClient', async importOriginal => ({ ...(await importOriginal<typeof import('./approvalsClient')>()), useApprovals: () => ({ rows: state.rows, failed: false }) }))

const { DiscountPanel } = await import('./DiscountPanel')
const { parseApproval } = await import('./approvalsClient')
const render = (deal: Record<string, unknown>, canRequest = true) => renderToStaticMarkup(createElement(DiscountPanel, { deal: { id: 'D1', value: 900000, ...deal }, canRequest }))

describe('DiscountPanel', () => {
  it('shows the caller limit and the request form', () => {
    state.rows = []
    const html = render({})
    expect(html).toContain('You can give ₹50,000 without approval.')
    expect(html).toContain('Request discount')
  })
  it('says any amount for an unlimited role and hides the form when read-only', () => {
    state.role = 'admin'
    expect(render({})).toContain('any amount')
    expect(render({}, false)).not.toContain('Request discount')
    state.role = 'manager'
  })
  it('shows the approved figure with approver, value after discount and a link', () => {
    const html = render({ approvedDiscount: 40000, discountApprovedBy: 'boss@x.com', discountApprovalId: 'a0' })
    expect(html).toContain('Approved discount ₹40,000 by boss@x.com')
    expect(html).toContain('Value after discount ₹8,60,000')
    expect(html).toContain('href="#/approvals"')
  })
  it('shows who it is waiting on and hides the form while a request is open', () => {
    state.rows = [parseApproval('a1', { type: 'discount', subjectId: 'D1', amount: 60000, requestedAmount: 60000, requestedBy: 'm@x.com', status: 'pending', approverRoles: ['admin'], log: [{ at: 1, by: 'm@x.com', action: 'submit' }] })]
    const html = render({})
    expect(html).toContain('Waiting for approval by admin for ₹60,000')
    expect(html).not.toContain('Request discount')
    state.rows = []
  })
})
