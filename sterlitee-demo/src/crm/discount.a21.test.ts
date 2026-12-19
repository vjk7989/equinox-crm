import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPROVALS } from '../../functions/src/crm/approvalsLib'
import type { ApprovalRow } from './approvalsClient'

// A2.1 edge cases: limits, amounts, several approvals per deal, net value, escaping, role change, the RecordPage mount.
const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  role: 'manager',
  limits: null as Record<string, number | null> | null,
  // Values handed to the panel's string useState calls in order (amount, note); empty = real initial value.
  seeds: [] as string[],
  submit: vi.fn(async () => ({ ok: true, status: 'approved' }) as { ok: boolean; status?: string; error?: string }),
}))
vi.mock('react', async importOriginal => {
  const real = await importOriginal<typeof import('react')>()
  const useState = ((initial: unknown) => real.useState(initial === '' && state.seeds.length ? state.seeds.shift() : initial)) as typeof real.useState
  return { ...real, default: { ...real, useState }, useState }
})
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('./context', () => ({ useCrm: () => ({ user: { email: 'm@x.com', name: 'M' }, role: { id: state.role } }) }))
vi.mock('./crmSettings', () => ({ useCrmSettings: () => ({ approvals: { ...DEFAULT_APPROVALS, discountLimits: state.limits ?? DEFAULT_APPROVALS.discountLimits } }) }))
vi.mock('./useSubmit', () => ({ useSubmit: () => ({ busy: false, error: '', submit: async (action: () => Promise<void>) => { await action(); return true } }) }))
vi.mock('./approvalsClient', async importOriginal => ({ ...(await importOriginal<typeof import('./approvalsClient')>()), useApprovals: () => ({ rows: state.rows, failed: false }), submitApproval: state.submit }))

const { DiscountPanel } = await import('./DiscountPanel')
const { checkDiscount, discountState, limitFor, netValue } = await import('./discount')
const { parseApproval } = await import('./approvalsClient')

const limits = DEFAULT_APPROVALS.discountLimits
const render = (deal: Record<string, unknown> = {}, canRequest = true) => renderToStaticMarkup(createElement(DiscountPanel, { deal: { id: 'D1', value: 900000, ...deal }, canRequest }))
const tree = (deal: Record<string, unknown> = {}, canRequest = true): ReactNode => {
  let out: ReactNode = null
  renderToStaticMarkup(createElement(() => { out = DiscountPanel({ deal: { id: 'D1', value: 900000, ...deal }, canRequest }); return null }))
  return out
}
const findAll = (node: ReactNode, test: (el: ReactElement<any>) => boolean, acc: ReactElement<any>[] = []): ReactElement<any>[] => {
  if (Array.isArray(node)) node.forEach(child => findAll(child, test, acc))
  else if (isValidElement(node)) {
    const el = node as ReactElement<any>
    if (test(el)) acc.push(el)
    findAll(el.props.children, test, acc)
  }
  return acc
}
const textOf = (node: ReactNode): string => (Array.isArray(node) ? node.map(textOf).join('') : isValidElement(node) ? textOf((node as ReactElement<any>).props.children) : node === null || node === undefined || typeof node === 'boolean' ? '' : String(node))
const button = (node: ReactNode) => findAll(node, el => el.type === 'button')[0]
const pending = (id: string, at: number, extra: Record<string, unknown> = {}) => parseApproval(id, { type: 'discount', subjectId: 'D1', amount: 60000, requestedBy: 'm@x.com', status: 'pending', approverRoles: ['admin'], log: [{ at, by: 'm@x.com', action: 'submit' }], ...extra })
const row = (extra: Partial<ApprovalRow> = {}): ApprovalRow => ({ id: 'a1', type: 'discount', subjectId: 'D1', amount: 60000, requestedAmount: 60000, steps: [], approverEmails: [], approverRoles: ['manager'], requestedBy: 'e@x.com', status: 'pending', log: [{ at: 1, by: 'e@x.com', action: 'submit' }], ...extra })

beforeEach(() => {
  state.rows = []
  state.role = 'manager'
  state.limits = null
  state.seeds = []
  state.submit.mockClear()
})

describe('AC1: the panel shows the caller limit', () => {
  it('a numeric limit is shown in rupees', () => {
    expect(render()).toContain('You can give ₹50,000 without approval.')
  })
  it('limit 0 shows ₹0, not "any amount"', () => {
    state.role = 'executive'
    const html = render()
    expect(html).toContain('You can give ₹0 without approval.')
    expect(html).not.toContain('any amount')
  })
  it('unlimited (null) shows "any amount"', () => {
    state.role = 'admin'
    expect(render()).toContain('You can give any amount without approval.')
  })
  it('a role with no entry reads as 0', () => {
    state.role = 'intern'
    expect(render()).toContain('You can give ₹0 without approval.')
    expect(limitFor('', limits)).toBe(0)
    expect(limitFor('__proto__', limits)).toBe(0)
    expect(limitFor('hasOwnProperty', limits)).toBe(0)
  })
  it('role ids are matched case- and space-insensitively', () => {
    expect(limitFor('  MANAGER ', limits)).toBe(50000)
    expect(checkDiscount('50000', 900000, ' Manager', limits)).toMatchObject({ ok: true, needsApproval: false })
  })
  it('an admin-set limit (custom role, decimal limit) is honoured', () => {
    state.limits = { ...limits, sales: 12345 }
    state.role = 'sales'
    expect(render()).toContain('You can give ₹12,345 without approval.')
    expect(checkDiscount('12345', 900000, 'sales', state.limits)).toMatchObject({ needsApproval: false })
    expect(checkDiscount('12346', 900000, 'sales', state.limits)).toMatchObject({ needsApproval: true })
  })
  it('the user role changing changes the limit and the button on the next render', () => {
    state.role = 'manager'
    expect(render()).toContain('₹50,000')
    state.role = 'executive'
    expect(render()).toContain('₹0 without approval')
    state.role = 'admin'
    expect(render()).toContain('any amount')
  })
})

describe('AC2: Apply within the limit, Request above it, both through submitApproval', () => {
  it('at the limit the button says Apply and submits the amount and note', async () => {
    state.seeds = ['50000', 'loyal buyer']
    const node = tree()
    expect(textOf(button(node))).toBe('Apply discount')
    await button(node).props.onClick()
    expect(state.submit).toHaveBeenCalledWith('discount', 'D1', 50000, 'loyal buyer')
  })
  it('one rupee above the limit the button says Request and still goes through submitApproval', async () => {
    state.seeds = ['50001']
    const node = tree()
    expect(textOf(button(node))).toBe('Request discount')
    await button(node).props.onClick()
    expect(state.submit).toHaveBeenCalledWith('discount', 'D1', 50001, '')
  })
  it('limit 0: even ₹1 is a request', () => {
    state.role = 'executive'
    state.seeds = ['1']
    expect(textOf(button(tree()))).toBe('Request discount')
  })
  it('unlimited: the whole deal value is applied directly', () => {
    state.role = 'admin'
    state.seeds = ['900000']
    expect(textOf(button(tree()))).toBe('Apply discount')
  })
  it('a role with no entry: ₹1 is a request', () => {
    state.role = 'intern'
    state.seeds = ['1']
    expect(textOf(button(tree()))).toBe('Request discount')
  })
  for (const raw of ['0', '-5', '-0', '10.5', 'abc', '', '   ', 'Infinity', 'NaN', '900001'])
    it(`rejected amount ${JSON.stringify(raw)} never calls submitApproval`, async () => {
      state.role = 'admin'
      state.seeds = raw === '' ? [] : [raw]
      const node = tree()
      await button(node).props.onClick()
      expect(state.submit).not.toHaveBeenCalled()
    })
  it('a server refusal does not throw out of the click', async () => {
    state.submit.mockResolvedValueOnce({ ok: false, error: 'Not allowed' })
    state.seeds = ['100']
    const node = tree()
    expect(() => button(node).props.onClick()).not.toThrow()
    await Promise.resolve()
    expect(state.submit).toHaveBeenCalledTimes(1)
  })
})

describe('checkDiscount amounts', () => {
  it('equal to the deal value is allowed, one above is not', () => {
    expect(checkDiscount('1000', 1000, 'admin', limits)).toMatchObject({ ok: true, amount: 1000 })
    expect(checkDiscount('1001', 1000, 'admin', limits)).toMatchObject({ ok: false })
  })
  it('zero, negative, decimal and text are refused with a message', () => {
    for (const raw of ['0', '-1', '0.5', '10.5', 'abc', '12abc', '₹500', '1,000']) {
      const result = checkDiscount(raw, 1000, 'admin', limits)
      expect(result.ok, raw).toBe(false)
      if (!result.ok) expect(result.error).toBeTruthy()
    }
  })
  it('surrounding spaces are tolerated', () => {
    expect(checkDiscount(' 500 ', 1000, 'admin', limits)).toMatchObject({ ok: true, amount: 500 })
  })
  it('hex and exponent text are not rupee amounts', () => {
    // Number('0x10') is 16 and Number('1e3') is 1000; a rupee field should not read them as amounts.
    expect(checkDiscount('0x10', 1000, 'admin', limits).ok).toBe(false)
    expect(checkDiscount('1e3', 5000, 'admin', limits).ok).toBe(false)
  })
  it('a deal with no value (0, missing, junk) does not cap the amount and does not crash', () => {
    expect(checkDiscount('5000', 0, 'admin', limits)).toMatchObject({ ok: true, amount: 5000 })
    expect(checkDiscount('5000', Number.NaN, 'admin', limits)).toMatchObject({ ok: true })
    expect(() => render({ value: undefined })).not.toThrow()
    expect(() => render({ value: 'abc' })).not.toThrow()
  })
})

describe('AC3: an open request shows "Waiting for approval by …" and hides the form', () => {
  it('names the approvers, hides the form even for an editor, and links the approval', () => {
    state.rows = [pending('a1', 1, { approverEmails: ['boss@x.com'], approverRoles: ['admin'] })]
    const html = render()
    expect(html).toContain('Waiting for approval by boss@x.com, admin for ₹60,000')
    expect(html).toContain('href="#/approvals"')
    expect(html).not.toContain('<input')
    expect(html).not.toContain('Request discount')
    expect(html).not.toContain('Apply discount')
  })
  it('no named approver falls back to "an approver"', () => {
    state.rows = [pending('a1', 1, { approverRoles: [] })]
    expect(render()).toContain('Waiting for approval by an approver')
  })
  it('a read-only viewer still sees the waiting line', () => {
    state.rows = [pending('a1', 1)]
    expect(render({}, false)).toContain('Waiting for approval by admin')
  })
  it('pending plus an older approved discount: the open request wins', () => {
    state.rows = [pending('a2', 5)]
    const html = render({ approvedDiscount: 40000, discountApprovedBy: 'boss@x.com', discountApprovalId: 'a0' })
    expect(html).toContain('Waiting for approval')
    expect(html).not.toContain('Approved discount')
  })
  it('two open requests: the newest submitted one is shown, whatever the row order', () => {
    const older = row({ id: 'old', amount: 10000, log: [{ at: 1, by: 'e@x.com', action: 'submit' }] })
    const newer = row({ id: 'new', amount: 20000, log: [{ at: 9, by: 'e@x.com', action: 'submit' }] })
    expect(discountState({}, [older, newer], 'D1')).toMatchObject({ kind: 'waiting', approvalId: 'new' })
    expect(discountState({}, [newer, older], 'D1')).toMatchObject({ kind: 'waiting', approvalId: 'new' })
  })
  it('two open requests where one has an empty log: still deterministic and still waiting', () => {
    const noLog = row({ id: 'nolog', log: [] })
    const dated = row({ id: 'dated', log: [{ at: 9, by: 'e@x.com', action: 'submit' }] })
    const first = discountState({}, [noLog, dated], 'D1')
    const second = discountState({}, [dated, noLog], 'D1')
    expect(first.kind).toBe('waiting')
    expect(first).toEqual(second)
  })
  it('a superseded or rejected request does not block the form', () => {
    state.rows = [parseApproval('s1', { type: 'discount', subjectId: 'D1', amount: 60000, status: 'superseded', log: [{ at: 1, by: 'm@x.com', action: 'submit' }] }), pending('r1', 2, { status: 'rejected' })]
    const html = render()
    expect(html).not.toContain('Waiting for approval')
    expect(html).toContain('<input')
  })
  it('the same request seen twice (approver and requester queries) is still one waiting line', () => {
    const one = pending('a1', 1)
    state.rows = [one, one]
    expect(render().match(/Waiting for approval/g)).toHaveLength(1)
  })
})

describe('AC4: approved shows amount, approver, net value and a View approval link', () => {
  it('all four parts are there', () => {
    const html = render({ approvedDiscount: 40000, discountApprovedBy: 'boss@x.com', discountApprovalId: 'a0' })
    expect(html).toContain('Approved discount ₹40,000')
    expect(html).toContain('by boss@x.com')
    expect(html).toContain('Value after discount ₹8,60,000')
    expect(html).toContain('>View approval</a>')
  })
  it('discount equal to the deal value: net value ₹0', () => {
    expect(render({ value: 40000, approvedDiscount: 40000, discountApprovalId: 'a0' })).toContain('Value after discount ₹0')
  })
  it('discount above the deal value: net value clamps at ₹0, never negative', () => {
    const html = render({ value: 1000, approvedDiscount: 5000, discountApprovalId: 'a0' })
    expect(html).toContain('Value after discount ₹0')
    expect(html).not.toContain('₹-')
  })
  it('a deal with no value shows ₹0, never NaN', () => {
    for (const value of [undefined, null, '', 'abc', Number.NaN]) {
      const html = render({ value, approvedDiscount: 5000, discountApprovalId: 'a0' })
      expect(html).not.toContain('NaN')
      expect(html).toContain('Value after discount ₹0')
    }
  })
  it('a zero, negative, NaN or string approvedDiscount is not shown as approved', () => {
    for (const approvedDiscount of [0, -10, Number.NaN, '40000', null]) {
      const html = render({ approvedDiscount, discountApprovedBy: 'boss@x.com', discountApprovalId: 'a0' })
      expect(html, String(approvedDiscount)).not.toContain('Approved discount')
      expect(html).not.toContain('NaN')
    }
  })
  it('HTML in the approver email renders as text', () => {
    const html = render({ approvedDiscount: 100, discountApprovedBy: '<img src=x onerror=alert(1)>@x.com', discountApprovalId: 'a0' })
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;@x.com')
  })
  it('HTML in a waiting approver email renders as text', () => {
    state.rows = [pending('a1', 1, { approverEmails: ['<b>x</b>@x.com'], approverRoles: [] })]
    const html = render()
    expect(html).not.toContain('<b>')
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;@x.com')
  })
  it('without an approver the "by" part is left out, not "by undefined"', () => {
    const html = render({ approvedDiscount: 100, discountApprovalId: 'a0' })
    expect(html).not.toContain('by undefined')
    expect(html).not.toContain('by null')
  })
  it('an editor can still request another discount after approval', () => {
    expect(render({ approvedDiscount: 100, discountApprovalId: 'a0' })).toContain('<input')
  })
})

describe('AC5: the stored deal value is unchanged', () => {
  it('rendering an approved discount does not touch deal.value or the approved fields', () => {
    const deal = { id: 'D1', value: 900000, approvedDiscount: 40000, discountApprovedBy: 'boss@x.com', discountApprovalId: 'a0' }
    const before = JSON.stringify(deal)
    renderToStaticMarkup(createElement(DiscountPanel, { deal, canRequest: true }))
    expect(JSON.stringify(deal)).toBe(before)
  })
  it('submitting a discount sends only the approval, not a deal write with a reduced value', async () => {
    state.seeds = ['40000']
    await button(tree()).props.onClick()
    expect(state.submit).toHaveBeenCalledTimes(1)
    expect(state.submit.mock.calls[0]).toEqual(['discount', 'D1', 40000, ''])
  })
})

describe('netValue', () => {
  it('never negative', () => {
    expect(netValue(100, 500)).toBe(0)
    expect(netValue(-100, 0)).toBe(0)
    expect(netValue(0, 1)).toBe(0)
  })
  it('never NaN, whatever the inputs', () => {
    for (const [value, discount] of [[Number.NaN, 10], [Number.NaN, undefined], [100, Number.NaN], [100, '50'], [100, null], [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]] as Array<[number, unknown]>)
      expect(Number.isNaN(netValue(value, discount)), `${value} - ${String(discount)}`).toBe(false)
  })
  it('a string discount is ignored, not subtracted', () => {
    expect(netValue(1000, '400')).toBe(1000)
  })
})

describe('RecordPage mount', () => {
  const page = readFileSync(fileURLToPath(new URL('../pages/RecordPage.tsx', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
  it('mounts DiscountPanel on deals only, editable only when the user can write and the record is not archived', () => {
    expect(page).toContain("import { DiscountPanel } from '../crm/DiscountPanel'")
    expect(page).toContain('{deal && <DiscountPanel deal={record} canRequest={edit && !archived} />}')
  })
})
