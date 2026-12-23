import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_APPROVALS, sanitizeApprovals } from '../../../functions/src/crm/approvalsLib'

vi.mock('../../firebase', () => ({ db: {}, functions: {} }))
const { ApprovalsSection, draftErrors, draftOf, settingsOf } = await import('./ApprovalsSection')
const { APPROVAL_LABELS } = await import('../../crm/approvalsClient')

const step = [{ kind: 'role' as const, role: 'admin' }]

describe('bands naming a project, company or category', () => {
  it('keeps the names through a save and leaves other bands as they were', () => {
    const settings = sanitizeApprovals({ chains: { 'purchase-order': [
      { upTo: null, steps: step },
      { upTo: null, steps: step, projectId: 'Sterlitee Heights' },
      { upTo: 100_000, steps: step, entityId: 'e2', categoryId: 'civil' },
    ] } })
    expect(settingsOf(draftOf(settings, ['admin']))).toEqual(settings)
    expect(draftErrors(draftOf(settings, ['admin']))).toEqual([])
    expect(settingsOf(draftOf(DEFAULT_APPROVALS, ['admin'])).chains).toEqual(DEFAULT_APPROVALS.chains)
  })

  it('compares the names in the same-amount checks', () => {
    const draft = draftOf(DEFAULT_APPROVALS, ['admin'])
    const band = { upTo: '5', steps: [{ kind: 'role' as const, value: 'admin' }], projectId: 'P1' }
    draft.chains.requisition = [band, { ...band, projectId: 'P2' }, { ...band, projectId: undefined }]
    expect(draftErrors(draft)).toEqual([])
    draft.chains.requisition = [band, { ...band }]
    expect(draftErrors(draft).join()).toContain('same upper amount')
    expect(APPROVAL_LABELS.requisition).toBe('Purchase requisition')
  })

  it('says where the rest goes when every band of a type has a name', () => {
    const show = (chains: object) => renderToStaticMarkup(createElement(ApprovalsSection, { settings: { approvals: sanitizeApprovals({ chains }) } as never, save: () => {}, notify: () => {}, roles: [{ id: 'admin', label: 'Admin' }] }))
    expect(show({})).not.toContain('do not match')
    expect(show({ refund: [{ upTo: null, steps: step, projectId: 'P1' }] })).toContain('do not match goes to the built-in approvers: Admin.')
  })
})
