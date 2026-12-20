import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ rows: [] as unknown[], failed: false }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('../crm/context', () => ({ useCrm: () => ({ user: { email: 'mgr@x.com', name: 'M' }, role: { id: 'manager', label: 'Sales Manager' }, notify: () => {} }) }))
vi.mock('../crm/crmSettings', () => ({ useCrmSettings: () => ({ lists: { ownerParties: [{ id: 'Landowner', label: 'Land owner' }] } }) }))
vi.mock('../crm/approvalsClient', async importOriginal => ({ ...(await importOriginal<typeof import('../crm/approvalsClient')>()), useApprovals: () => ({ rows: state.rows, failed: state.failed }) }))

const { ApprovalsPage } = await import('./Approvals')
const { parseApproval } = await import('../crm/approvalsClient')
const render = () => renderToStaticMarkup(createElement(ApprovalsPage))
const mk = (id: string, extra: Record<string, unknown>) => parseApproval(id, { type: 'discount', subjectId: 'D9', amount: 120000, requestedAmount: 150000, requestedBy: 'exec@x.com', status: 'pending', approverRoles: ['manager'], steps: [{ approver: { kind: 'role', role: 'manager' }, status: 'pending' }, { approver: { kind: 'role', role: 'admin' }, status: 'pending' }], log: [{ at: 1000, by: 'exec@x.com', action: 'submit', note: 'client asked' }], ...extra })

describe('ApprovalsPage', () => {
  it('shows an empty inbox', () => {
    state.rows = []
    const html = render()
    expect(html).toContain('Waiting for me (0)')
    expect(html).toContain('My requests (0)')
    expect(html).toContain('Nothing is waiting for you.')
  })
  it('lists an approval waiting for me with its chain, log and decision controls', () => {
    state.rows = [mk('a1', {})]
    const html = render()
    expect(html).toContain('Waiting for me (1)')
    expect(html).toContain('D9')
    expect(html).toContain('admin: pending')
    expect(html).toContain('Requested ₹1,50,000')
    expect(html).toContain('Sales Manager: pending')
    expect(html).toContain('Log (1)')
    expect(html).toContain('client asked')
    expect(html).not.toContain('Lower amount (₹)')
    for (const label of ['Approve', 'Approve a lower amount', 'Reject']) expect(html).toContain(`>${label}</button>`)
  })
  it('shows an owner-change payload in words', () => {
    state.rows = [mk('a3', { type: 'owner-transfer', amount: 0, requestedAmount: 0, payload: { ownerParty: 'Landowner', ownerSharePct: 40 } })]
    expect(render()).toContain('New owner: Land owner (40%)')
  })
  it('does not list approvals aimed at someone else, and shows a load failure', () => {
    state.rows = [mk('a2', { approverRoles: ['admin'] })]
    state.failed = true
    const html = render()
    expect(html).toContain('Waiting for me (0)')
    expect(html).toContain("Couldn&#x27;t load approvals.")
    state.failed = false
  })
})
