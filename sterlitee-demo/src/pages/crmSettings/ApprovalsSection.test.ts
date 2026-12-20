import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_APPROVALS, sanitizeApprovals } from '../../../functions/src/crm/approvalsLib'
import { ApprovalsSection, draftErrors, draftOf, settingsOf } from './ApprovalsSection'
import { approvalSections } from './approvalSections'

const roles = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Sales Manager' }, { id: 'executive', label: 'Sales Executive' }]
const ids = roles.map(role => role.id)

describe('ApprovalsSection', () => {
  it('is registered as an Approvals section', () => {
    expect(approvalSections.map(section => section.id)).toEqual(['approvals'])
  })
  it('shows the defaults with their meaning', () => {
    const html = renderToStaticMarkup(createElement(ApprovalsSection, { settings: { approvals: DEFAULT_APPROVALS } as never, save: () => {}, notify: () => {}, roles }))
    expect(html).toContain('Discount')
    expect(html).toContain('Lift villa restriction')
    expect(html).toContain('Sales Manager')
    expect(html).toContain('Default: executive ₹0, manager ₹50,000, admin unlimited')
    expect(html).toContain('(default: off)')
    expect(html).toContain('(default: on)')
  })
  it('round-trips the defaults unchanged', () => {
    expect(settingsOf(draftOf(DEFAULT_APPROVALS, ids))).toEqual(DEFAULT_APPROVALS)
    expect(draftErrors(draftOf(DEFAULT_APPROVALS, ids))).toEqual([])
  })
  it('turns admin edits into settings', () => {
    const draft = draftOf(DEFAULT_APPROVALS, ids)
    draft.chains.discount = [{ upTo: '25000', steps: [{ kind: 'person', value: ' Lead@X.com ' }] }, { upTo: '', steps: [{ kind: 'role', value: 'admin' }] }]
    draft.limits = draft.limits.map(limit => (limit.role === 'executive' ? { ...limit, amount: '2000' } : limit.role === 'manager' ? { ...limit, unlimited: true, amount: '' } : limit))
    draft.selfApprove = true
    draft.adminOverride = false
    expect(settingsOf(draft)).toEqual({
      chains: { ...DEFAULT_APPROVALS.chains, discount: [{ upTo: 25000, steps: [{ kind: 'person', email: 'lead@x.com' }] }, { upTo: null, steps: [{ kind: 'role', role: 'admin' }] }] },
      discountLimits: { executive: 2000, manager: null, admin: null }, selfApprove: true, adminOverride: false,
    })
  })
  it('lists roles that have a stored limit but are no longer on the roles list', () => {
    const settings = sanitizeApprovals({ discountLimits: { intern: 100 } })
    expect(draftOf(settings, ids).limits.map(limit => limit.role)).toContain('intern')
  })
  it('reports bad bands, steps, emails and limits', () => {
    const draft = draftOf(DEFAULT_APPROVALS, ids)
    draft.chains.discount = [{ upTo: 'x', steps: [] }, { upTo: '', steps: [{ kind: 'person', value: 'nope' }] }, { upTo: '', steps: [{ kind: 'role', value: '' }] }]
    draft.chains['owner-transfer'] = []
    draft.limits = [{ role: 'manager', amount: '-5', unlimited: false }]
    const errors = draftErrors(draft).join('|')
    expect(errors).toContain('Discount, band 1: the upper amount must be a number')
    expect(errors).toContain('band 1: add at least one approver')
    expect(errors).toContain('"nope" is not an email address')
    expect(errors).toContain('only one band can have no upper amount')
    expect(errors).toContain('choose a role for every step')
    expect(errors).toContain('Change villa owner: add at least one approval band')
    expect(errors).toContain('Discount limit for manager')
  })
  it('flags repeated upper amounts', () => {
    const draft = draftOf(DEFAULT_APPROVALS, ids)
    draft.chains.discount = [{ upTo: '5', steps: [{ kind: 'role', value: 'manager' }] }, { upTo: '5', steps: [{ kind: 'role', value: 'admin' }] }]
    expect(draftErrors(draft).join('|')).toContain('same upper amount')
  })
  it('a role step for a removed role is shown as removed and blocks saving', () => {
    const draft = draftOf(sanitizeApprovals({ chains: { discount: [{ upTo: null, steps: [{ kind: 'role', role: 'intern' }] }] } }), ids)
    // The default finance chains name accounts, so it is in the valid list here; a list without it would (correctly) block saving too.
    const valid = [...ids, 'accounts']
    expect(draftErrors(draft, valid).join('|')).toContain('Choose an existing role')
    expect(draftErrors(draft, [...valid, 'intern'])).toEqual([])
    const html = renderToStaticMarkup(createElement(ApprovalsSection, { settings: { approvals: sanitizeApprovals({ chains: { discount: [{ upTo: null, steps: [{ kind: 'role', role: 'intern' }] }] } }) } as never, save: () => {}, notify: () => {}, roles }))
    expect(html).toContain('intern (role removed)')
  })
})
