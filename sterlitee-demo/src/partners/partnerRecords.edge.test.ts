import { createElement as h, type ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, textOf, type Host } from '../auth/miniRender.testutil'

const api = vi.hoisted(() => ({ call: vi.fn(), collections: {} as Record<string, unknown[]>, live: {} as Record<string, unknown> }))
vi.mock('react', async original => (await import('../auth/miniRender.testutil')).miniHooks(await original<typeof import('react')>()))
vi.mock('../firebase', () => ({ auth: {}, db: {}, functions: {}, storage: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_: unknown, name: string) => (data: unknown) => api.call(name, data) }))
vi.mock('../crm/receivablesClient', () => ({ useCollection: (name: string) => ({ rows: api.collections[name] ?? [], loading: false, failed: false, retry: vi.fn(), ...api.live }) }))
vi.mock('./partnersClient', async original => {
  const { partnerSettings } = await import('../../functions/src/partners/partnerSettingsLib')
  return { ...(await original<typeof import('./partnersClient')>()), usePartnerSettings: () => ({ settings: partnerSettings(undefined), failed: false, retry: vi.fn() }) }
})
const settings = vi.hoisted(() => ({ current: null as any }))
vi.mock('../crm/crmSettings', async original => ({ ...(await original<typeof import('../crm/crmSettings')>()), useCrmSettings: () => settings.current }))

import { CrmContext, type CrmValue } from '../crm/context'
import { sanitizeCrmSettings } from '../crm/crmSettings'
import { partnerSettings } from '../../functions/src/partners/partnerSettingsLib'
import { PartnerDetail } from './PartnerDetail'
import { AttributionDialog } from './PartnerDialogs'
import { PartnerRecords } from './PartnerRecords'
import { PartnersPage } from './PartnersPage'
import { RankingPanel } from './RankingPanel'
import type { Partner } from './partnersClient'

const PHONE = '9000000001'
const partner = (over: Partial<Partner> = {}): Partner => ({ id: 'p1', kind: 'agency', name: 'First Agency', pan: '', gstin: '', state: '', reraNo: '', reraExpiry: '', vendorId: '', listItemId: '', status: 'active', version: 1, archived: false, kyc: [], agreements: [], staff: [], ...over })
const claim = (over: object = {}) => ({ id: 'c1', kind: 'invoice', invoiceNo: 'INV-1', invoiceDate: '2026-12-31', amountPaise: 123405, description: '', status: 'submitted', ...over })
const records = (over: object = {}) => ({ logins: [{ uid: 'u1', username: 'first.agency', name: 'Test Person', active: true }], contracts: [], targets: [], claims: [], ...over })
const ranking = (over: object = {}) => ({ totals: { leads: 3, visits: 2, bookings: 1, commissionPaise: 10050 }, months: [], partners: [], ...over })
const refuse = (code: string, message = '') => Promise.reject({ code: `functions/${code}`, message })
const calls = (name: string) => api.call.mock.calls.filter(call => call[0] === name).map(call => call[1])
let answers: Record<string, (data: any) => Promise<unknown>>
let notify: ReturnType<typeof vi.fn>

type View = ReturnType<typeof mount>
const inRole = (role: string, element: ReactElement) => h(CrmContext.Provider, { value: { role: { id: role } } as unknown as CrmValue }, element)
const inDialog = (view: View, label: string): Host | undefined => view.find(host => String(host.props.className ?? '').startsWith('mo-f'))[0]?.children.flatMap(node => (typeof node === 'string' ? [] : [node])).find(host => textOf(host).startsWith(label))
const change = (view: View, host: Host, value: string) => { (host.props.onChange as (event: unknown) => void)({ target: { value } }); view.refresh() }
const control = (view: View, label: string): Host => {
  const field = view.find(host => String(host.props.className ?? '').startsWith('ds-field') && textOf(host.children[0]).startsWith(label))[0]
  return field.children.find((node): node is Host => typeof node !== 'string' && ['input', 'select', 'textarea'].includes(node.type))!
}
const open = async (who = partner()) => { const view = mount(() => h(PartnerRecords, { partner: who, notify })); await view.settle(); return view }

beforeEach(() => {
  settings.current = sanitizeCrmSettings({})
  notify = vi.fn()
  api.collections = {}
  api.live = {}
  answers = { partnerRecords: async () => ({ data: records() }), partnerRanking: async () => ({ data: ranking() }), partnerTaxCheck: async () => ({ data: { registry: { pan: '', gstin: '' }, commission: null, mismatch: [] } }) }
  api.call.mockReset().mockImplementation((name: string, data: unknown) => (answers[name] ? answers[name](data) : Promise.resolve({ data: {} })))
})

describe('logins and agency records', () => {
  it('loading, then empty lists', async () => {
    answers.partnerRecords = async () => ({ data: records({ logins: [] }) })
    const view = mount(() => h(PartnerRecords, { partner: partner(), notify }))
    expect(view.text()).not.toContain('Nobody can sign in')
    await view.settle()
    for (const text of ['Nobody can sign in for this partner yet.', 'No contracts recorded.', 'No targets set.', 'Nothing has been sent.']) expect(view.text()).toContain(text)
  })
  it('a failed load says so and Retry works', async () => {
    answers.partnerRecords = () => refuse('permission-denied')
    const view = await open()
    expect(view.text()).toContain('Not permitted')
    answers.partnerRecords = async () => ({ data: records() })
    view.click(view.button('Retry'))
    await view.settle()
    expect(view.text()).toContain('first.agency')
  })
  it('the access log shows only when the server sent it', async () => {
    expect((await open()).text()).not.toContain('Portal access log')
    answers.partnerRecords = async () => ({ data: records({ accessLog: [] }) })
    expect((await open()).text()).toContain('Nobody has used the portal.')
  })
  it('access log times are India time on any computer', async () => {
    const format = vi.spyOn(Date.prototype, 'toLocaleString')
    answers.partnerRecords = async () => ({ data: records({ accessLog: [{ at: '2026-12-31T18:30:00Z', username: 'first.agency', action: 'view' }] }) })
    await open()
    const zones = format.mock.calls.map(call => (call[1] as Intl.DateTimeFormatOptions | undefined)?.timeZone)
    format.mockRestore()
    expect(zones.every(zone => zone === 'Asia/Kolkata')).toBe(true)
  })
  it('a slow answer for the previous partner never shows under the next one', async () => {
    const finish: Record<string, (value: unknown) => void> = {}
    answers.partnerRecords = ({ partnerId }) => new Promise(resolve => { finish[partnerId] = resolve })
    let who = partner()
    const view = mount(() => h(PartnerRecords, { partner: who, notify }))
    who = partner({ id: 'p2', name: 'Second Agency' })
    view.refresh()
    finish.p2({ data: records({ logins: [{ uid: 'u2', username: 'second.agency', name: 'Other', active: true }] }) })
    finish.p1({ data: records() })
    await view.settle()
    expect(view.text()).toContain('second.agency')
    expect(view.text()).not.toContain('first.agency')
  })
  it('an archived partner gets no new login, contract or terminate, and its closed login cannot be switched on', async () => {
    answers.partnerRecords = async () => ({ data: records({ logins: [{ uid: 'u1', username: 'x', name: 'X', active: false }] }) })
    const view = await open(partner({ archived: true }))
    for (const label of ['Add login', 'Add contract', 'Set target', 'Edit people', 'Terminate agency']) expect(view.button(label)).toBeUndefined()
    expect(view.button('Enable')!.props.disabled).toBe(true)
  })
  it('a paid or billed claim offers neither a second bill nor a rejection; a cancelled bill can be made again', async () => {
    const buttons = async (over: object) => { answers.partnerRecords = async () => ({ data: records({ claims: [claim(over)] }) }); const view = await open(); return [Boolean(view.button('Create bill')), Boolean(view.button('Reject'))] }
    expect(await buttons({ status: 'billed', billStatus: 'approved' })).toEqual([false, false])
    expect(await buttons({ status: 'billed', billStatus: 'cancelled' })).toEqual([true, false])
    expect(await buttons({ status: 'rejected' })).toEqual([false, false])
    expect(await buttons({})).toEqual([true, true])
  })
})

describe('submitting once', () => {
  it('confirming Disable twice sends one call', async () => {
    let finish: (value: unknown) => void = () => {}
    answers.partnerLoginSetActive = () => new Promise(resolve => { finish = resolve })
    const view = await open()
    view.click(view.button('Disable'))
    view.click(inDialog(view, 'Disable login'))
    const again = inDialog(view, 'Disable login')
    if (again) view.click(again)
    finish({ data: {} })
    await view.settle()
    expect(calls('partnerLoginSetActive')).toHaveLength(1)
  })
  it('terminating needs a reason and is sent once', async () => {
    let finish: (value: unknown) => void = () => {}
    answers.agencyTerminate = () => new Promise(resolve => { finish = resolve })
    const view = await open()
    view.click(view.button('Terminate agency'))
    change(view, control(view, 'Reason'), '   ')
    view.click(inDialog(view, 'Terminate agency'))
    expect(calls('agencyTerminate')).toEqual([])
    change(view, control(view, 'Reason'), ' Contract over ')
    view.click(inDialog(view, 'Terminate agency'))
    view.click(inDialog(view, 'Terminate agency'))
    finish({ data: {} })
    await view.settle()
    expect(calls('agencyTerminate')).toEqual([{ id: 'p1', reason: 'Contract over' }])
    expect(notify).toHaveBeenCalledWith('Agency terminated')
  })
  it('a temporary password under 12 characters cannot be sent', async () => {
    const view = await open()
    view.click(view.button('Reset password'))
    const input = () => view.find(host => host.type === 'input')[0]
    change(view, input(), 'x'.repeat(11))
    expect(inDialog(view, 'Reset password')!.props.disabled).toBe(true)
    change(view, input(), 'x'.repeat(12))
    expect(inDialog(view, 'Reset password')!.props.disabled).toBe(false)
  })
  it('editing a contract and saving it unchanged keeps the exact paise', async () => {
    const contract = { id: 'k1', title: 'Retainer', from: '2026-12-31', to: '', amountPaise: 999_999_999_999, terms: '', status: 'active' }
    answers.partnerRecords = async () => ({ data: records({ contracts: [contract] }) })
    const view = await open()
    view.click(view.button('Edit'))
    view.click(inDialog(view, 'Save'))
    await view.settle()
    expect(calls('agencyContractSave')).toEqual([{ partnerId: 'p1', ...contract }])
  })
})

describe('making a bill from a claim', () => {
  it('tells the user the bill number and that it is over budget', async () => {
    const item = (id: string) => [{ id, label: id, active: true }]
    settings.current = { ...settings.current, lists: { ...settings.current.lists, projects: item('project'), departments: item('department'), expenseHeads: item('head') }, projectMeta: {} }
    answers.partnerRecords = async () => ({ data: records({ claims: [claim()] }) })
    answers.agencyClaimBill = async () => ({ data: { number: 'BILL-7', billStatus: 'pending-approval' } })
    const view = await open()
    view.click(view.button('Create bill'))
    expect(view.text()).toContain('₹1,234.05 dated 31 Dec 2026')
    change(view, control(view, 'Project'), 'project')
    change(view, control(view, 'Department'), 'department')
    change(view, control(view, 'Expense head'), 'head')
    change(view, control(view, 'GST'), '18')
    view.click(inDialog(view, 'Create bill'))
    await view.settle()
    expect(calls('agencyClaimBill')).toEqual([{ id: 'c1', projectId: 'project', departmentId: 'department', headId: 'head', gstRateBp: 1800 }])
    expect(notify).toHaveBeenCalledWith('Bill BILL-7 recorded. It is over budget and waits for approval.')
  })
})

describe('phone numbers for roles the admin hides them from', () => {
  // A lead with no profile name is named by its number.
  const leads = [{ id: 'l1', name: PHONE, phone: PHONE }]
  const cp = partner({ kind: 'cp', name: 'First Realty' })
  const detail = async (role: string) => {
    api.collections = { attribution_log: [{ id: 'a1', leadId: 'l1', from: '', to: 'First Realty', reason: 'Came first', requestedBy: 'staff', at: '2026-12-22T10:00:00Z', status: 'requested' }] }
    const view = mount(() => inRole(role, h(PartnerDetail, { partner: cp, settings: partnerSettings(undefined), leads, notify, onBack: () => {} })))
    await view.settle()
    return view.text()
  }
  it('nobody is masked by default', async () => {
    expect(settings.current.security.maskedRoles).toEqual([])
    expect(settings.current.partners.maskPortalPhones).toBe(false)
    expect(await detail('executive')).toContain(PHONE)
  })
  it('the attribution list hides the number in a customer name for a masked role', async () => {
    settings.current.security.maskedRoles = ['executive']
    expect(await detail('executive')).not.toContain(PHONE)
  })
  it('the customer search hides it in results and in the picked customer; admin sees it', async () => {
    answers.attributionCheck = async () => ({ data: { current: '', entries: [], suggested: {}, commission: 'none', note: '' } })
    settings.current.security.maskedRoles = ['executive', 'admin']
    const search = async (role: string) => {
      const view = mount(() => inRole(role, h(AttributionDialog, { partner: cp, leads, onClose: () => {}, onSaved: () => {} })))
      change(view, control(view, 'Customer'), '9000')
      const results = view.text()
      view.click(view.find(host => host.type === 'button' && /ds-link/.test(String(host.props.className)))[0])
      await view.settle()
      return results + String(control(view, 'Customer').props.value)
    }
    expect(await search('executive')).not.toContain(PHONE)
    expect(await search('admin')).toContain(PHONE)
  })
})

describe('changing a customer\'s partner', () => {
  it('a slow check for the first customer never shows under the second', async () => {
    const finish: Record<string, (value: unknown) => void> = {}
    answers.attributionCheck = ({ leadId }) => new Promise(resolve => { finish[leadId] = resolve })
    const result = (current: string) => ({ data: { current, entries: [], suggested: {}, commission: 'none', note: '' } })
    const leads = [{ id: 'l1', name: 'Test Buyer One', phone: '9000000001' }, { id: 'l2', name: 'Test Buyer Two', phone: '9000000002' }]
    const view = mount(() => h(AttributionDialog, { partner: partner({ kind: 'cp' }), leads, onClose: () => {}, onSaved: () => {} }))
    for (const name of ['Test Buyer One', 'Test Buyer Two']) {
      change(view, control(view, 'Customer'), name)
      view.click(view.button(name))
    }
    finish.l2(result('Partner of Two'))
    await view.settle()
    finish.l1(result('Partner of One'))
    await view.settle()
    expect(view.text()).toContain('Partner of Two')
    expect(view.text()).not.toContain('Partner of One')
  })
})

describe('partners page and commission amounts', () => {
  const people = [partner({ id: 'p1', name: 'First Agency' }), partner({ id: 'p2', name: 'Second Agency' })]
  it('opening another partner shows only that partner while its records load', async () => {
    api.collections = { crm_partners: people }
    const view = mount(() => inRole('admin', h(PartnersPage, { roleId: 'admin', leads: [], notify })))
    const pick = async (name: string) => { (view.find(host => host.type === 'tr' && textOf(host).includes(name))[0].props.onClick as () => void)(); view.refresh(); await view.settle() }
    await pick('First Agency')
    expect(view.text()).toContain('first.agency')
    view.click(view.button('Back to partners'))
    answers.partnerRecords = () => new Promise(() => {})
    await pick('Second Agency')
    expect(view.text()).toContain('Second Agency')
    expect(view.text()).not.toMatch(/first\.agency|First Agency/)
  })
  it('a partner removed while open falls back to the list', async () => {
    api.collections = { crm_partners: people }
    const view = mount(() => inRole('admin', h(PartnersPage, { roleId: 'admin', leads: [], notify })));
    (view.find(host => host.type === 'tr' && textOf(host).includes('First Agency'))[0].props.onClick as () => void)()
    api.collections = { crm_partners: [people[1]] }
    view.refresh()
    expect(view.text()).toContain('Show archived')
  })
  it('a disputed commission shows its exact paise', async () => {
    api.collections = { crm_commissions: [{ id: 'c1', bookingId: 'B-1', kind: 'accrual', accruedPaise: 100050 }] }
    const view = mount(() => inRole('admin', h(PartnerDetail, { partner: partner({ kind: 'cp', listItemId: 'cp-1' }), settings: partnerSettings(undefined), leads: [], notify, onBack: () => {} })))
    await view.settle()
    expect(view.text()).toContain('₹1,000.50')
  })
  it('archiving, never deleting: the page offers no delete', async () => {
    const view = mount(() => inRole('admin', h(PartnerDetail, { partner: partner(), settings: partnerSettings(undefined), leads: [], notify, onBack: () => {} })))
    await view.settle()
    expect(view.text()).toContain('Archive partner')
    expect(view.text()).not.toMatch(/delete/i)
  })
})

describe('ranking', () => {
  const months = (view: View) => view.find(host => host.type === 'input' && host.props.type === 'month')
  it('opens on the India month at a year end, three months in all', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-31T18:30:00Z'), toFake: ['Date'] })
    try {
      mount(() => h(RankingPanel))
      expect(calls('partnerRanking')).toEqual([{ from: '2026-11', to: '2027-01', projectId: '' }])
    } finally { vi.useRealTimers() }
  })
  it('a failure shows Retry and no old figures', async () => {
    const view = mount(() => h(RankingPanel))
    await view.settle()
    expect(view.text()).toContain('₹100.50')
    answers.partnerRanking = () => refuse('invalid-argument', 'Choose at most 24 months')
    change(view, months(view)[0], '2020-01')
    await view.settle()
    expect(view.text()).toContain('Choose at most 24 months')
    expect(view.text()).not.toContain('₹100.50')
  })
  it('clearing a month while loading does not load for ever', async () => {
    let finish: (value: unknown) => void = () => {}
    answers.partnerRanking = () => new Promise(resolve => { finish = resolve })
    const view = mount(() => h(RankingPanel))
    const loading = view.text()
    change(view, months(view)[0], '')
    finish({ data: ranking() })
    await view.settle()
    expect(view.find(host => /sk|skeleton/i.test(String(host.props.className ?? '')))).toEqual([])
    expect(view.text()).not.toBe(loading)
  })
})
