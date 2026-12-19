import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// A1.2 edge cases for the inbox page: markup in stored fields renders as text, junk types and roles render as strings,
// and the approval notifications open this page.
const state = vi.hoisted(() => ({ rows: [] as unknown[], role: { id: 'manager', label: 'Sales Manager' }, email: 'mgr@x.com' }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), doc: vi.fn(), limit: vi.fn(), onSnapshot: vi.fn(), orderBy: vi.fn(), query: vi.fn(), updateDoc: vi.fn(), where: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('../crm/context', () => ({ useCrm: () => ({ user: { email: state.email, name: 'M' }, role: state.role, notify: () => {} }) }))
vi.mock('../crm/approvalsClient', async importOriginal => ({ ...(await importOriginal<typeof import('../crm/approvalsClient')>()), useApprovals: () => ({ rows: state.rows, failed: false }) }))

const { ApprovalsPage } = await import('./Approvals')
const { parseApproval } = await import('../crm/approvalsClient')
const { notificationHash, notificationLabel, parseNotification } = await import('../crm/notifications')
const render = () => renderToStaticMarkup(createElement(ApprovalsPage))
const EVIL = '<img src=x onerror=alert(1)>'
const mk = (id: string, extra: Record<string, unknown>) => parseApproval(id, { type: 'discount', subjectId: 'D9', amount: 1000, requestedAmount: 1000, requestedBy: 'exec@x.com', status: 'pending', approverRoles: ['manager'], steps: [{ approver: { kind: 'role', role: 'manager' }, status: 'pending' }], log: [{ at: 1, by: 'exec@x.com', action: 'submit' }], ...extra })

describe('ApprovalsPage renders stored text as text', () => {
  it('markup in a note, subject id, requester and approver email is escaped', () => {
    state.rows = [mk('a1', {
      subjectId: EVIL,
      requestedBy: `${EVIL}@x.com`,
      steps: [{ approver: { kind: 'person', email: `${EVIL}@y.com` }, status: 'pending' }],
      log: [{ at: 1, by: `${EVIL}@x.com`, action: 'submit', note: `<script>alert(1)</script>` }],
    })]
    const html = render()
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })
  it('a prototype-named type renders as its own name, not as a function body', () => {
    state.rows = [mk('a2', { type: 'constructor' })]
    const html = render()
    expect(html).not.toContain('[native code]')
    expect(html).toContain('<b>constructor</b>')
  })
  it('a step for a prototype-named role renders the role name', () => {
    state.rows = [mk('a3', { steps: [{ approver: { kind: 'role', role: 'toString' }, status: 'pending' }] })]
    const html = render()
    expect(html).not.toContain('[native code]')
    expect(html).toContain('Chain: toString (pending)')
  })
  it('an unknown status does not offer decision buttons', () => {
    state.rows = [mk('a4', { status: 'cancelled' })]
    expect(render()).not.toContain('>Approve</button>')
  })
  it('a zero amount hides the reduce control', () => {
    state.rows = [mk('a5', { type: 'restriction-lift', amount: 0, requestedAmount: 0 })]
    const html = render()
    expect(html).toContain('>Approve</button>')
    expect(html).not.toContain('Approve lower amount')
  })
  it('the owner (role admin, not on the allowlist) sees steps for role admin as waiting', () => {
    state.role = { id: 'admin', label: 'Admin' }
    state.email = 'info@sterlitee.com'
    state.rows = [mk('a6', { approverRoles: ['admin'] })]
    expect(render()).toContain('Waiting for me (1)')
    state.role = { id: 'manager', label: 'Sales Manager' }
    state.email = 'mgr@x.com'
  })
  it('a user with no role sees nothing waiting for a role step', () => {
    state.role = { id: '', label: '' }
    state.rows = [mk('a7', { approverRoles: [''] })]
    expect(render()).toContain('Waiting for me (0)')
    state.role = { id: 'manager', label: 'Sales Manager' }
  })
})

describe('approval notifications', () => {
  it.each(['approval_pending', 'approval_decided'])('%s opens Approvals even when it carries a lead id', kind => {
    expect(notificationHash(parseNotification('n', { kind, leadId: 'L1' }))).toBe('#/approvals')
  })
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'])('kind %j has no label and does not open Approvals', kind => {
    const item = parseNotification('n', { kind, leadId: '' })
    expect(notificationLabel(item)).toBe('')
    expect(notificationHash(item)).toBe('#/tasks')
  })
  it('case variants of the approval kinds are not treated as approval kinds', () => {
    expect(notificationHash(parseNotification('n', { kind: 'Approval_Pending', leadId: '' }))).toBe('#/tasks')
    expect(notificationLabel(parseNotification('n', { kind: 'APPROVAL_DECIDED' }))).toBe('')
  })
})
