import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

// The components are called as plain functions; state lives in slots so a second call sees the edit.
const state = vi.hoisted(() => ({ slots: [] as unknown[], at: 0, masked: true }))
vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useState: (initial: unknown) => {
    const at = state.at++
    if (!(at in state.slots)) state.slots[at] = (typeof initial === 'function' ? (initial as () => unknown)() : initial)
    return [state.slots[at], (next: unknown) => { state.slots[at] = typeof next === 'function' ? (next as (value: unknown) => unknown)(state.slots[at]) : next }]
  },
  useMemo: (make: () => unknown) => make(),
}))
vi.mock('../auth/activityLog', () => ({ logAudit: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {} }))
vi.mock('./mask', async original => ({ ...(await original<typeof import('./mask')>()), usePhoneMasked: () => state.masked }))
const updateApplicants = vi.hoisted(() => vi.fn(async () => ({ ok: true })))
vi.mock('./booking/bookingClient', () => ({ updateApplicants, verifyKyc: vi.fn(), waiveKyc: vi.fn() }))

const { ownNumbers } = await import('./mask')
const { CustomerKycPanel, PhoneField } = await import('./booking/CustomerKycPanel')
const { MergeLeadsDialog } = await import('./MergeLeadsDialog')
const { DEFAULT_CRM_SETTINGS } = await import('./crmSettings')

const walk = (node: ReactNode, out: ReactElement<any>[] = []) => {
  if (Array.isArray(node)) node.forEach(child => walk(child, out))
  else if (isValidElement<any>(node)) { out.push(node); walk(node.props.children, out); walk(node.props.actions, out) }
  return out
}
const text = (node: ReactNode): string => Array.isArray(node) ? node.map(text).join('') : isValidElement<any>(node) ? text(node.props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : ''

describe('ownNumbers', () => {
  const real = 'Call +91 98765 43210 or 9876543210 today'
  const own = ownNumbers(true, '9876543210')
  it('hides the record number on screen and restores the real text after an edit', () => {
    const shown = own.hide(real)
    expect(shown).toBe('Call 98xxxxxx10 or 98xxxxxx10 today')
    expect(own.restore(shown, real)).toBe(real)
    expect(own.restore(`${shown}, thanks`, real)).toBe(`${real}, thanks`)
    expect(own.restore(`${shown} 98xxxxxx10`, real)).not.toContain('xx')
  })
  it('changes nothing for unmasked roles or other numbers', () => {
    expect(ownNumbers(false, '9876543210').hide(real)).toBe(real)
    expect(own.hide('Office 9000000001')).toBe('Office 9000000001')
  })
})

describe('KYC applicant form', () => {
  const customer = { applicants: [{ applicantId: 'a', name: 'Asha', phone: '9876543210', buyerType: '' }], kyc: {}, data: {} }
  const render = () => { state.at = 0; return walk(CustomerKycPanel({ booking: { id: 'B-1' }, customer, settings: DEFAULT_CRM_SETTINGS, role: { id: 'admin' } } as never)) }
  // PhoneField keeps its own state: its slots follow the panel's.
  const phoneField = () => {
    const field = render().find(el => el.type === PhoneField)!
    state.at = 20
    return walk(PhoneField(field.props as never))
  }
  const phoneInput = () => phoneField().find(el => el.type === 'input')!
  const open = () => {
    state.slots = []
    render().find(el => el.props.children === 'Edit applicants')!.props.onClick()
  }

  it('shows the stored number masked and read only, and saves the real one', async () => {
    open()
    expect(phoneInput().props).toMatchObject({ value: '98xxxxxx10', readOnly: true })
    const dialog = render().find(el => el.props.title === 'Edit applicants')!
    walk(dialog.props.footer(() => {})).find(el => el.props.children === 'Save')!.props.onClick()
    expect(updateApplicants).toHaveBeenCalledWith('B-1', [expect.objectContaining({ phone: '9876543210' })])
  })
  it('Reveal makes it editable', () => {
    open()
    phoneField().find(el => el.props.children === 'Reveal')!.props.onClick()
    expect(phoneInput().props).toMatchObject({ value: '9876543210', readOnly: false })
  })
})

describe('merge dialog', () => {
  it('masks the lead labels and the field comparison', () => {
    const primary = { id: 'L-1', name: 'Asha', phone: '9876543210' }
    const other = { id: 'L-2', name: '9123456780', phone: '9123456780', altPhone: '9000000001' }
    state.slots = ['', other]
    state.at = 0
    const shown = text(MergeLeadsDialog({ primary, leads: [primary, other], notify: () => {}, onClose: () => {}, onMerged: () => {} }))
    expect(shown).toContain('98xxxxxx10')
    expect(shown).not.toMatch(/9876543210|9123456780|9000000001/)
  })
})
