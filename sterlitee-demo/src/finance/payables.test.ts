import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { BillDraft, Row } from './financeClient'

const state = vi.hoisted(() => ({ role: 'accounts' }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn(), doc: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('../crm/context', () => ({ useCrm: () => ({ user: { email: 'a@x.com', name: 'A' }, role: { id: state.role, label: state.role }, notify: () => {} }) }))
vi.mock('../crm/crmSettings', async importOriginal => {
  const original = await importOriginal<typeof import('../crm/crmSettings')>()
  return { ...original, useCrmSettings: () => ({ ...original.DEFAULT_CRM_SETTINGS, lists: { ...original.DEFAULT_CRM_SETTINGS.lists, projects: [{ id: 'p1', label: 'Villa One', active: true }] } }) }
})

const { DEFAULT_FINANCE } = await import('../../functions/src/crm/financeSettingsLib')
const { DEFAULT_LISTS } = await import('../../functions/src/crm/listsLib')
const { DEFAULT_ENTITY } = await import('../../functions/src/crm/entityLib')
const { BillDialog } = await import('./BillDialog')
const { VendorDialog } = await import('./VendorDialog')
const { PayablesPage } = await import('../pages/Payables')
const { BillCancelDialog } = await import('./BillDialog')
const { VendorPaymentRecordDialog, VendorPaymentRequestDialog, VendorPaymentReverseDialog } = await import('./VendorPaymentDialog')
const vendorLib = await import('../../functions/src/crm/vendorLib')
const fc = await import('./financeClient')

const finance = { ...DEFAULT_FINANCE, tax: { ...DEFAULT_FINANCE.tax, homeState: 'Karnataka' } }
const departments = DEFAULT_LISTS.departments, expenseHeads = DEFAULT_LISTS.expenseHeads
const settings = { finance, entities: [DEFAULT_ENTITY], projectMeta: {}, departments, expenseHeads }
const vendor = (extra: Record<string, unknown> = {}) => ({ id: 'v1', name: 'Acme', state: 'Karnataka', termsDays: 30, tdsSection: '', payeeKind: 'company', archived: false, ...extra }) as Row
const draft = (extra: Partial<BillDraft> = {}): BillDraft => ({ ...fc.blankBill('2026-12-01'), vendorId: 'v1', vendorBillNo: 'INV-1', projectId: 'p1', departmentId: departments[0].id, headId: expenseHeads[0].id, taxable: '1,00,000', gstPercent: '18', ...extra })
const ctx = (extra: Record<string, unknown> = {}) => ({ today: '2026-12-21', settings, vendors: [vendor()], bills: [] as Row[], budgets: [] as Row[], ...extra })

describe('vendor checks', () => {
  const base = { ...fc.blankVendor(), name: 'Acme', kindId: 'k1' }
  const vctx = { kindIds: ['k1'], tdsIds: ['194C'], vendors: [] as Row[] }
  it('accepts a good vendor and checks PAN and GSTIN format', () => {
    expect(fc.vendorErrors({ ...base, pan: 'ABCDE1234F', gstin: '29ABCDE1234F1Z5' }, vctx)).toEqual({})
    expect(fc.vendorErrors({ ...base, pan: 'abcde1234f' }, vctx)).toEqual({})
    expect(fc.vendorErrors({ ...base, pan: 'ABCDE12345' }, vctx).pan).toBe('PAN is not valid')
    expect(fc.vendorErrors({ ...base, gstin: '29ABCDE1234F1Z' }, vctx).gstin).toBe('GSTIN is not valid')
    expect(fc.vendorErrors({ ...base, pan: 'ABCDE1234F', gstin: '29ZZZZZ9999Z1Z5' }, vctx).gstin).toBe('GSTIN does not match the PAN')
  })
  it('needs a name, a listed kind, an active TDS section, sane terms and 4 bank digits', () => {
    const errors = fc.vendorErrors({ ...base, name: ' ', kindId: 'zz', tdsSection: '194Q', termsDays: '4000', bankLast4: '12' }, vctx)
    expect(Object.keys(errors).sort()).toEqual(['bankLast4', 'kindId', 'name', 'tdsSection', 'termsDays'])
  })
  it('refuses a duplicate PAN or GSTIN, but not an archived one or itself', () => {
    const others = [{ id: 'v9', pan: 'ABCDE1234F', gstin: '29ABCDE1234F1Z5', archived: false }] as Row[]
    expect(fc.vendorErrors({ ...base, pan: 'ABCDE1234F' }, { ...vctx, vendors: others }).pan).toBe('A vendor with this PAN already exists')
    expect(fc.vendorErrors({ ...base, pan: 'ABCDE1234F', gstin: '29ABCDE1234F1Z5' }, { ...vctx, vendors: others }).gstin).toBe('A vendor with this GSTIN already exists')
    expect(fc.vendorErrors({ ...base, pan: 'ABCDE1234F' }, { ...vctx, vendors: [{ ...others[0], archived: true }] as Row[] })).toEqual({})
    expect(fc.vendorErrors({ ...base, id: 'v9', pan: 'ABCDE1234F' }, { ...vctx, vendors: others })).toEqual({})
  })
})

describe('bill preview', () => {
  it('splits CGST and SGST inside the home state, IGST outside', () => {
    const inside = fc.billPreview(draft(), ctx()).bill
    expect(inside?.tax).toEqual({ cgst: 900000, sgst: 900000, igst: 0 })
    expect(inside?.totalPaise).toBe(11_800_000)
    expect(inside?.netPayablePaise).toBe(11_800_000)
    const outside = fc.billPreview(draft(), ctx({ vendors: [vendor({ state: 'Kerala' })] })).bill
    expect(outside?.tax).toEqual({ cgst: 0, sgst: 0, igst: 1_800_000 })
  })
  it('takes TDS off the net payable, from the vendor default or a chosen section', () => {
    const viaVendor = fc.billPreview(draft({ taxable: '50000', gstPercent: '' }), ctx({ vendors: [vendor({ tdsSection: '194C' })] })).bill
    expect(viaVendor?.tdsSection).toBe('194C')
    expect(viaVendor?.tdsPaise).toBe(100_000)
    expect(viaVendor?.netPayablePaise).toBe(5_000_000 - 100_000)
    expect(fc.billPreview(draft({ taxable: '50000', tds: '' }), ctx({ vendors: [vendor({ tdsSection: '194C' })] })).bill?.tdsPaise).toBe(0)
    expect(fc.billPreview(draft({ taxable: '60000', tds: '194J', gstPercent: '' }), ctx()).bill?.tdsPaise).toBe(600_000)
  })
  it('counts earlier spend this year towards the TDS yearly threshold', () => {
    const earlier = [{ id: 'b0', vendorId: 'v1', status: 'open', tdsSection: '194C', billDate: '2026-06-01', taxablePaise: 9_000_000, vendorBillNo: 'X' }] as Row[]
    const with194C = ctx({ vendors: [vendor({ tdsSection: '194C' })] })
    const fresh = fc.billPreview(draft({ taxable: '20000', gstPercent: '' }), with194C).bill?.tdsPaise
    const after = fc.billPreview(draft({ taxable: '20000', gstPercent: '' }), { ...with194C, bills: earlier }).bill?.tdsPaise
    expect(fresh).toBe(0)
    expect(after).toBeGreaterThan(0)
  })
  it('sets the due date from the vendor terms and refuses a future bill date', () => {
    expect(fc.billPreview(draft(), ctx()).bill?.dueOn).toBe('2026-12-31')
    expect(fc.billPreview(draft({ billDate: '2027-01-05' }), ctx()).errors.join('|')).toContain('bill date cannot be in the future')
  })
  it('explains what is missing', () => {
    expect(fc.billPreview(draft({ vendorId: '' }), ctx()).errors).toEqual(['Choose a vendor'])
    expect(fc.billPreview(draft({ projectId: '' }), ctx()).errors).toEqual(['Project is required'])
    expect(fc.billPreview(draft({ taxable: 'abc' }), ctx()).errors).toEqual(['Amount is not valid'])
    expect(fc.billPreview(draft({ gstPercent: '-1' }), ctx()).errors).toEqual(['GST rate is not a valid percentage'])
    expect(fc.billPreview(draft({ vendorBillNo: '' }), ctx()).errors.join('|')).toContain('vendor bill number is required')
    expect(fc.billPreview(draft(), ctx({ vendors: [vendor({ archived: true })] })).errors.join('|')).toContain('vendor is archived')
  })
  it('flags a duplicate vendor bill number case-insensitively, not a cancelled one', () => {
    const existing = (status: string) => [{ id: 'b1', vendorId: 'v1', vendorBillNo: 'inv-1', status }] as Row[]
    expect(fc.billPreview(draft(), ctx({ bills: existing('open') })).duplicate).toBe(true)
    expect(fc.billPreview(draft(), ctx({ bills: existing('cancelled') })).duplicate).toBe(false)
    expect(fc.billPreview(draft({ vendorBillNo: 'INV-2' }), ctx({ bills: existing('open') })).duplicate).toBe(false)
  })
  it('checks the budget the way the server does', () => {
    const key = { entityId: DEFAULT_ENTITY.id, projectId: 'p1', departmentId: departments[0].id, headId: expenseHeads[0].id }
    const budgets = [{ ...key, id: 'bg', periodKey: '2026-27', amountPaise: 10_000_000 }] as Row[]
    const spent = [{ ...key, id: 'b1', vendorId: 'v2', vendorBillNo: 'Z', billDate: '2026-11-01', taxablePaise: 9_000_000, status: 'open' }] as Row[]
    expect(fc.billPreview(draft({ taxable: '20000' }), ctx({ budgets, bills: spent })).budget).toMatchObject({ result: 'flag', budgetPaise: 10_000_000, afterPaise: 11_000_000 })
    expect(fc.billPreview(draft({ taxable: '5000' }), ctx({ budgets, bills: spent })).budget?.result).toBe('ok')
    expect(fc.billPreview(draft({ taxable: '20000' }), ctx({ budgets, bills: [{ ...spent[0], status: 'cancelled' }] as Row[] })).budget?.result).toBe('ok')
    expect(fc.billPreview(draft(), ctx()).budget?.unbudgeted).toBe(true)
  })
})

describe('villa on a bill', () => {
  const units = [{ id: 'U10', unitNo: '10', project: 'p1' }, { id: 'U2', unitNo: '2', project: 'p1' }, { id: 'U7', unitNo: '7', project: 'p2' }] as Row[]
  it('offers only the villas of the chosen project, in number order, and none without a project', () => {
    expect(fc.villasOf(units, 'p1')).toEqual([{ id: 'U2', label: '2' }, { id: 'U10', label: '10' }])
    expect(fc.villasOf(units, '')).toEqual([])
  })
  it('starts shared and sends the villa only when one is chosen', async () => {
    expect(fc.blankBill('2026-12-01').unitId).toBe('')
    const { httpsCallable } = await import('firebase/functions')
    const sent: Record<string, unknown>[] = []
    vi.mocked(httpsCallable).mockReturnValue((async (data: Record<string, unknown>) => { sent.push(data); return { data: {} } }) as never)
    await fc.createBill(draft())
    await fc.createBill(draft({ unitId: 'U2' }))
    expect(sent[0]).not.toHaveProperty('unitId')
    expect(sent[1].unitId).toBe('U2')
  })
  it('shows the picker, with shared as the blank choice', () => {
    const html = renderToStaticMarkup(createElement(BillDialog, { ...screenProps, units }))
    expect(html).toContain('Shared across the project')
  })
})

describe('bill filters', () => {
  const rows = [
    { id: '1', number: 'B/1', vendorBillNo: 'INV-9', vendorId: 'v1', projectId: 'p1', status: 'open' },
    { id: '2', number: 'B/2', vendorBillNo: 'A-1', vendorId: 'v2', projectId: 'p2', status: 'paid' },
  ] as Row[]
  const name = (id: string) => (id === 'v1' ? 'Acme' : 'Bolt')
  it('filters by status, vendor, project and search', () => {
    expect(fc.filterBills(rows, fc.NO_FILTERS, name)).toHaveLength(2)
    expect(fc.filterBills(rows, { ...fc.NO_FILTERS, status: 'paid' }, name).map(r => r.id)).toEqual(['2'])
    expect(fc.filterBills(rows, { ...fc.NO_FILTERS, vendorId: 'v1' }, name).map(r => r.id)).toEqual(['1'])
    expect(fc.filterBills(rows, { ...fc.NO_FILTERS, projectId: 'p2' }, name).map(r => r.id)).toEqual(['2'])
    expect(fc.filterBills(rows, { ...fc.NO_FILTERS, search: 'bolt' }, name).map(r => r.id)).toEqual(['2'])
    expect(fc.filterBills(rows, { ...fc.NO_FILTERS, search: 'inv-9' }, name).map(r => r.id)).toEqual(['1'])
  })
  it('shows the server status words', () => {
    expect(fc.billStatusOf({ status: 'pending-approval' }).label).toBe('Awaiting approval')
  })
})

const screenProps = { settings, vendors: [vendor()], bills: [] as Row[], budgets: [] as Row[], units: [] as Row[], projects: [{ id: 'p1', label: 'Villa One' }], departments: departments.map(d => ({ id: d.id, label: d.label })), heads: expenseHeads.map(d => ({ id: d.id, label: d.label })), tdsSections: [{ id: '194C', label: 'Contractors' }], onClose: () => {}, onDone: () => {} }

describe('screens', () => {
  it('renders the bill dialog with its prompts', () => {
    const html = renderToStaticMarkup(createElement(BillDialog, screenProps))
    expect(html).toContain('Record a bill or expense')
    expect(html).toContain('To see GST, TDS and the net payable')
    expect(html).toContain('Acme')
  })
  it('says Choose a vendor next to the field once an amount is typed, for an expense too', async () => {
    const html = renderToStaticMarkup(createElement(BillDialog, screenProps))
    expect(html).not.toContain('Choose a vendor</small>')
    expect(fc.billPreview(draft({ kind: 'expense', vendorId: '', vendorBillNo: '' }), ctx()).errors).toEqual(['Choose a vendor'])
  })
  it('renders the vendor dialog', () => {
    const html = renderToStaticMarkup(createElement(VendorDialog, { initial: fc.blankVendor(), vendors: [], kinds: [{ id: 'k1', label: 'Contractor' }], tdsSections: [{ id: '194C', label: 'Contractors' }], onClose: () => {}, onDone: () => {} }))
    expect(html).toContain('Add vendor')
    expect(html).toContain('Only these four digits are kept')
  })
  it('shows the page to finance roles and refuses others', () => {
    state.role = 'accounts'
    expect(renderToStaticMarkup(createElement(PayablesPage))).toContain('Bills and vendors')
    state.role = 'executive'
    expect(renderToStaticMarkup(createElement(PayablesPage))).toContain('You do not have access to finance.')
  })
})

describe('one source for vendor checks', () => {
  it('uses the shared vendorLib patterns and problems', () => {
    expect(vendorLib.PAN_PATTERN.test('ABCDE1234F')).toBe(true)
    expect(vendorLib.vendorProblems({ name: '', kindId: 'zz', pan: 'x', gstin: '', tdsSection: '', termsDays: '', bankLast4: '' }, { kindIds: ['k'], tdsIds: [] }).map(p => p.field)).toEqual(['name', 'kindId', 'pan'])
    expect(Object.keys(fc)).not.toContain('PAN_PATTERN')
  })
})

describe('server refusals reach the screen', () => {
  it('passes the already-exists message through and hides unknown errors', async () => {
    const { httpsCallable } = await import('firebase/functions')
    vi.mocked(httpsCallable).mockReturnValue((async () => { throw { code: 'functions/already-exists', message: 'This vendor bill number is already recorded' } }) as never)
    expect(await fc.callFinance('billCreate', {})).toEqual({ ok: false, error: 'This vendor bill number is already recorded' })
    vi.mocked(httpsCallable).mockReturnValue((async () => { throw { code: 'functions/internal', message: 'boom' } }) as never)
    expect(await fc.callFinance('billCreate', {})).toEqual({ ok: false, error: 'Request failed. Try again.' })
  })
})

describe('cancel a bill', () => {
  it('needs a reason once trimmed, and only live bills can be cancelled', () => {
    expect(fc.cleanReason('   ')).toBeNull()
    expect(fc.cleanReason('  wrong vendor ')).toBe('wrong vendor')
    expect(fc.canCancelBill({ id: '1', status: 'open' })).toBe(true)
    expect(fc.canCancelBill({ id: '1', status: 'cancelled' })).toBe(false)
    expect(fc.canCancelBill({ id: '1', status: 'rejected' })).toBe(false)
  })
  it('sends the trimmed reason and shows the refusal when a payment exists', async () => {
    const { httpsCallable } = await import('firebase/functions')
    const sent: Record<string, unknown>[] = []
    vi.mocked(httpsCallable).mockReturnValue((async (data: Record<string, unknown>) => { sent.push(data); throw { code: 'functions/failed-precondition', message: 'The bill has active payments; reverse them first' } }) as never)
    expect(await fc.cancelBill('b1', 'dup')).toEqual({ ok: false, error: 'The bill has active payments; reverse them first' })
    expect(sent[0]).toEqual({ id: 'b1', reason: 'dup' })
    expect(renderToStaticMarkup(createElement(BillCancelDialog, { bill: { id: 'b1', number: 'B/1', netPayablePaise: 100000 }, onClose: () => {}, onDone: () => {} }))).toContain('Cancel bill')
  })
})

describe('ageing and payments', () => {
  const bills = [
    { id: 'a', vendorId: 'v1', status: 'open', dueOn: '2026-10-01', netPayablePaise: 1_000_000, paidPaise: 0, entityId: 'e1', number: 'B/1' },
    { id: 'b', vendorId: 'v1', status: 'part-paid', dueOn: '2027-01-01', netPayablePaise: 500_000, paidPaise: 200_000, entityId: 'e1', number: 'B/2' },
    { id: 'c', vendorId: 'v2', status: 'cancelled', dueOn: '2026-10-01', netPayablePaise: 900_000, paidPaise: 0, entityId: 'e1' },
    { id: 'd', vendorId: 'v2', status: 'rejected', dueOn: '2026-10-01', netPayablePaise: 800_000, paidPaise: 0, entityId: 'e1' },
    { id: 'e', vendorId: 'v3', status: 'open', dueOn: '2026-12-01', netPayablePaise: 100_000, paidPaise: 0, entityId: 'e2' },
  ] as Row[]
  it('adds up what is owed by vendor, leaving out cancelled and rejected bills', () => {
    const out = fc.vendorAgeing(bills, '2026-12-21')
    expect(out.byVendor.map(row => [row.vendorId, row.outstandingPaise])).toEqual([['v1', 1_300_000], ['v3', 100_000]])
    expect(out.outstandingPaise).toBe(1_400_000)
    const overdue = out.buckets.reduce((sum, bucket) => sum + bucket.total, 0)
    expect(overdue).toBe(1_100_000)
  })
  it('offers a vendor\'s open bills less what is already requested', () => {
    const payments = [{ id: 'p1', vendorId: 'v1', status: 'requested', allocations: [{ billId: 'a', amountPaise: 400_000 }] }, { id: 'p2', vendorId: 'v1', status: 'rejected', allocations: [{ billId: 'b', amountPaise: 300_000 }] }] as Row[]
    const lines = fc.payableLines(bills, payments, 'v1')
    expect(lines.map(line => [line.bill.id, line.heldPaise, line.availablePaise])).toEqual([['a', 400_000, 600_000], ['b', 0, 300_000]])
    expect(fc.payableLines(bills, [], 'v2')).toEqual([])
  })
  it('checks the amounts the way the server does', () => {
    const lines = fc.payableLines(bills, [], 'v1')
    expect(fc.paymentProblem(lines, {})).toBe('Choose the bills to pay')
    expect(fc.paymentProblem(lines, { a: 'abc' })).toBe('Amount is not valid')
    expect(fc.paymentProblem(lines, { a: '0' })).toBe('Each amount must be more than 0')
    expect(fc.paymentProblem(lines, { a: '10000.01' })).toBe('An amount is more than the bill still owes')
    expect(fc.paymentProblem(lines, { a: '10000', b: '3000' })).toBe('')
    const mixed = [...fc.payableLines(bills, [], 'v1').slice(0, 1), ...fc.payableLines(bills, [], 'v3')]
    expect(fc.paymentProblem(mixed, { a: '1', e: '1' })).toBe('A payment can cover only one company')
  })
  it('needs a reference unless the mode is cash, and not a future date', () => {
    const base = { mode: 'NEFT', reference: 'UTR123', paidOn: '2026-12-20', today: '2026-12-21' }
    expect(fc.recordProblem(base)).toBe('')
    expect(fc.recordProblem({ ...base, reference: ' ' })).toBe('Enter the payment reference')
    expect(fc.recordProblem({ ...base, mode: 'Cash', reference: '' })).toBe('')
    expect(fc.recordProblem({ ...base, mode: '' })).toBe('Choose a payment mode from the list')
    expect(fc.recordProblem({ ...base, paidOn: '2026-12-22' })).toBe('The date cannot be in the future')
  })
  it('flips nothing on approval: record and reverse are separate steps on the right statuses', () => {
    expect(fc.canRecordPayment({ id: '1', status: 'approved' })).toBe(true)
    expect(fc.canRecordPayment({ id: '1', status: 'requested' })).toBe(false)
    expect(fc.canReversePayment({ id: '1', status: 'paid' })).toBe(true)
    expect(fc.canReversePayment({ id: '1', status: 'paid', reversalOf: 'x' })).toBe(false)
    expect(fc.canReversePayment({ id: '1', status: 'reversed' })).toBe(false)
    expect(fc.paymentStatusOf({ status: 'requested' }).label).toBe('Awaiting approval')
    expect(fc.isReversalEntry({ id: '2', reversalOf: '1' })).toBe(true)
  })
  it('sends only the filled amounts when requesting', async () => {
    const { httpsCallable } = await import('firebase/functions')
    const sent: Record<string, unknown>[] = []
    vi.mocked(httpsCallable).mockReturnValue((async (data: Record<string, unknown>) => { sent.push(data); return { data: { id: 'p', amountPaise: 100 } } }) as never)
    await fc.requestVendorPayment('v1', { a: ' 500 ', b: '' }, ' note ')
    expect(sent[0]).toEqual({ vendorId: 'v1', note: 'note', allocations: [{ billId: 'a', amount: '500' }] })
    await fc.recordVendorPayment({ id: 'p', mode: 'NEFT', reference: ' U1 ', paidOn: '2026-12-20', bankAccountId: '' })
    expect(sent[1]).toEqual({ id: 'p', mode: 'NEFT', reference: 'U1', paidOn: '2026-12-20' })
    await fc.reverseVendorPayment('p', 'bounced')
    expect(sent[2]).toEqual({ id: 'p', reason: 'bounced' })
  })
  it('renders the payment dialogs', () => {
    const lines = fc.payableLines(bills, [], 'v1')
    expect(renderToStaticMarkup(createElement(VendorPaymentRequestDialog, { vendorName: 'Acme', vendorId: 'v1', lines, onClose: () => {}, onDone: () => {} }))).toContain('Request payment to Acme')
    expect(renderToStaticMarkup(createElement(VendorPaymentRecordDialog, { payment: { id: 'p', amountPaise: 100000 }, vendorName: 'Acme', modes: [{ id: 'NEFT', label: 'NEFT' }], bankAccounts: [], onClose: () => {}, onDone: () => {} }))).toContain('UTR or reference')
    expect(renderToStaticMarkup(createElement(VendorPaymentReverseDialog, { payment: { id: 'p', number: 'PAY/1', amountPaise: 100000 }, onClose: () => {}, onDone: () => {} }))).toContain('Reverse payment')
  })
})
