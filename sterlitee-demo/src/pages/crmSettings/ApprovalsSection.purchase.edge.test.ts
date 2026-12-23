// R9: approval bands and labels for purchasing sit beside the live types without changing them.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../firebase', () => ({ db: {}, functions: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }))
const { draftErrors, draftOf, settingsOf } = await import('./ApprovalsSection')
const { APPROVAL_LABELS } = await import('../../crm/approvalsClient')
const { APPROVAL_TYPES, DEFAULT_APPROVALS, FINANCE_APPROVAL_TYPES, buildSteps, sanitizeApprovals } = await import('../../../functions/src/crm/approvalsLib')

const NEW = { requisition: 'Purchase requisition', 'purchase-order': 'Purchase order', 'bill-release': 'Release held bill', 'vendor-kyc': 'Vendor KYC' } as Record<string, string>
const LIVE = { discount: 'Discount', 'restriction-lift': 'Lift villa restriction', 'owner-transfer': 'Change villa owner', 'mkt-reallocation': 'Marketing budget move', 'meta-budget': 'Meta budget / spend', 'receipt-cancel': 'Cancel receipt', 'vendor-payment': 'Vendor payment', refund: 'Customer refund', 'commission-payout': 'Commission payout', 'over-budget': 'Over budget', partner: 'New partner', attribution: 'Customer partner change', 'task-close': 'Close task', 'workflow-step': 'Workflow step' } as Record<string, string>
const ROLES = ['admin', 'accounts', 'manager']
const role = (id: string) => ({ kind: 'role' as const, role: id })
const roundTrip = (raw: unknown) => { const stored = sanitizeApprovals(raw); const draft = draftOf(stored, ROLES); return { stored, draft, errors: draftErrors(draft, ROLES), next: sanitizeApprovals(JSON.parse(JSON.stringify(settingsOf(draft)))) } }

describe('labels', () => {
  it('are there for every type, live ones as they were, no two alike', () => {
    const labels = APPROVAL_LABELS as Record<string, string>
    expect(labels).toMatchObject({ ...LIVE, ...NEW })
    for (const type of APPROVAL_TYPES) expect(labels[type], type).toBeTruthy()
    expect(new Set(Object.values(labels)).size).toBe(Object.keys(labels).length)
  })
  it('amounts are rupees for a requisition, an order and a release, and not for KYC', () => {
    expect(Object.keys(NEW).map(type => FINANCE_APPROVAL_TYPES.includes(type as never))).toEqual([true, true, true, false])
  })
})

describe('bands', () => {
  it('settings saved before purchasing read as before and give the new types their built-in chain', () => {
    const live = { 'vendor-payment': [{ upTo: 5_000_000, steps: [role('accounts')] }, { upTo: null, steps: [role('admin')] }], 'over-budget': [{ upTo: null, steps: [{ kind: 'person', email: 'a@x.com' }] }] }
    const { stored, errors, next } = roundTrip({ selfApprove: true, chains: live })
    expect(errors).toEqual([])
    expect(stored.chains).toMatchObject(live)
    expect([next.chains, next.selfApprove]).toEqual([stored.chains, stored.selfApprove])
    for (const type of Object.keys(NEW)) expect(buildSteps(type as never, 100, stored, { email: 'z@x.com', role: 'x' })).toEqual(buildSteps(type as never, 100, sanitizeApprovals({}), { email: 'z@x.com', role: 'x' }))
    expect(DEFAULT_APPROVALS.chains['vendor-payment' as never]).toBeTruthy()
  })
  it('of a requisition and an order keep rupees, names and order through a save, and touch no live type', () => {
    const chain = [{ upTo: 5_000_050, steps: [role('manager')] }, { upTo: 5_000_050, steps: [role('accounts')], projectId: 'p1' }, { upTo: null, steps: [role('admin')], projectId: 'p1', categoryId: 'civil' }, { upTo: null, steps: [role('admin')] }]
    const { stored, draft, errors, next } = roundTrip({ chains: { requisition: chain, 'purchase-order': chain } })
    expect(errors).toEqual([])
    expect((draft.chains as any).requisition[0].upTo.replace(/,/g, '')).toBe('50000.50')
    expect([next.chains, next.selfApprove]).toEqual([stored.chains, stored.selfApprove])
    expect(next.chains['purchase-order' as never]).toEqual(chain)
    const plain = sanitizeApprovals({})
    for (const type of Object.keys(LIVE)) expect(next.chains[type as never], type).toEqual(plain.chains[type as never])
  })
  it('a band on orders does not reach a vendor payment of the same project and amount', () => {
    const settings = sanitizeApprovals({ chains: { 'purchase-order': [{ upTo: null, steps: [role('manager')], projectId: 'p1' }] } })
    const who = { email: 'z@x.com', role: 'x' }
    expect(buildSteps('vendor-payment' as never, 100, settings, who, { projectId: 'p1' })).toEqual(buildSteps('vendor-payment' as never, 100, sanitizeApprovals({}), who))
    expect(JSON.stringify(buildSteps('purchase-order' as never, 100, settings, who, { projectId: 'p1' }))).toContain('manager')
  })
})
