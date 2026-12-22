// Marketing screens. No jsdom: `mount` runs one component with a small hook dispatcher, so clicks, effects and late answers are real.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import React, { createElement, isValidElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Obj = Record<string, any>
const net = vi.hoisted(() => ({ calls: [] as { name: string; data: any }[], answer: (_name: string, _data: any): Promise<any> => Promise.resolve({}) }))
vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => async (data: unknown) => { net.calls.push({ name, data }); return { data: await net.answer(name, data) } },
}))

const { addMonths, buildReport, DEFAULT_MARKETING } = await import('../../functions/src/marketing/mktLib')
const { parseOrigin } = await import('../../functions/src/websiteLib')
const { DEFAULT_CRM_SETTINGS, CrmSettingsContext } = await import('../crm/crmSettings')
const { canOpenMarketing, ROLES, sanitizePermissions } = await import('../auth/roles')
const { pageNeeds } = await import('../data/pageNeeds')
const { notificationHash, notificationLabel } = await import('../crm/notifications')
const { buildUtmUrl, money, percentChange, thisMonth, UTM_FIELDS } = await import('./marketingClient')
const { MarketingPage, ReportView } = await import('./MarketingPage')
const { BudgetDialog, CampaignDialog, ReallocationDialog, SpendDialog } = await import('./MarketingDialogs')
const { UtmPanel } = await import('./UtmPanel')
const { CashFlowPanel, companyOf } = await import('../finance/CashFlowPanel')
const { formOf, MarketingSection, marketingErrors, settingsOf } = await import('../pages/crmSettings/MarketingSection')

const internals = (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentDispatcher
function mount(component: any, props: Obj) {
  const cells: any[] = []
  const queued: (() => void)[] = []
  let tree: any
  let rendering = false
  let dirty = false
  const changed = (deps: unknown[] | undefined, old: unknown[] | undefined) => !deps || !old || deps.some((item, index) => !Object.is(item, old[index]))
  const render = () => {
    do {
      dirty = false
      let at = 0
      const cell = (make: () => any) => { const index = at++; if (!(index in cells)) cells[index] = make(); return cells[index] }
      const memo = (make: () => unknown, deps?: unknown[]) => { const own = cell(() => ({})); if (changed(deps, own.deps)) Object.assign(own, { value: make(), deps }); return own.value }
      const effect = (run: () => any, deps?: unknown[]) => {
        const own = cell(() => ({ fresh: true }))
        if (own.fresh || changed(deps, own.deps)) queued.push(() => { own.stop?.(); own.stop = run() })
        Object.assign(own, { deps, fresh: false })
      }
      const before = internals.current
      rendering = true
      internals.current = {
        useState: (initial: any) => {
          const own = cell(() => ({ value: typeof initial === 'function' ? initial() : initial }))
          own.set ??= (next: any) => { const value = typeof next === 'function' ? next(own.value) : next; if (!Object.is(value, own.value)) { own.value = value; dirty = true; if (!rendering) render() } }
          return [own.value, own.set]
        },
        useRef: (initial: any) => cell(() => ({ current: initial })),
        useMemo: memo, useCallback: (run: any, deps: unknown[]) => memo(() => run, deps),
        useEffect: effect, useLayoutEffect: effect, useId: () => 'id', useContext: (context: any) => context._currentValue,
      }
      try { tree = component(props) } finally { internals.current = before }
      for (const run of queued.splice(0)) run()
      rendering = false
    } while (dirty)
  }
  render()
  return {
    get tree() { return tree },
    all: (test: (element: ReactElement<any>) => boolean) => walk(tree).filter(test),
    unmount: () => cells.forEach(own => own.stop?.()),
  }
}
// Every element of a rendered tree, including those passed as props and those made by list columns.
function walk(node: any, found: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(node)) node.forEach(item => walk(item, found))
  else if (isValidElement<any>(node)) {
    found.push(node)
    walk(node.props.children, found)
    walk(node.props.actions, found)
    if (node.props.columns && node.props.rows) for (const row of node.props.rows) for (const column of node.props.columns) walk(column.render(row), found)
  }
  return found
}
type Mounted = ReturnType<typeof mount>
const textOf = (node: any): string => (Array.isArray(node) ? node.map(textOf).join('') : isValidElement<any>(node) ? textOf(node.props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '')
const nameOf = (element: ReactElement<any>) => (typeof element.type === 'function' ? (element.type as any).name : String(element.type))
const byName = (view: Mounted, name: string) => view.all(element => nameOf(element) === name)
const button = (view: Mounted, label: string) => byName(view, 'Button').find(element => textOf(element.props.children) === label)!
const select = (view: Mounted, label: string) => byName(view, 'Select').find(element => element.props.label === label)!
const field = (view: Mounted, label: string) => byName(view, 'Field').find(element => element.props.label === label)!
const type = (view: Mounted, label: string, value: string) => field(view, label).props.children.props.onChange({ target: { value } })
const dialog = (view: Mounted) => byName(view, 'FormDialog')[0]
const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve() }
const html = (node: ReactElement) => renderToStaticMarkup(node)

const reportOf = (over: Obj = {}, input: Obj = {}): any => ({
  ...buildReport({ from: '2026-12', to: '2026-12', projectId: '', settings: DEFAULT_MARKETING, qualify: { bands: [], visitDone: false }, doneStates: [], visits: [], leads: [], bookings: [], cancelledDealIds: new Set(), spend: [], synced: {}, ...input }),
  agencies: [], agencyOptions: [], channelOptions: DEFAULT_MARKETING.channels, sourceGroups: DEFAULT_MARKETING.sourceGroups, campaigns: [], spendRows: [], budgets: [], bills: [], may: { setBudget: true, linkBill: true }, ...over,
})
const budget = (over: Obj = {}) => ({ id: '2026-12_google', month: '2026-12', channelId: 'google', paise: 100_000, version: 3, spentPaise: 0, ...over })
const held = () => { const waiting: { data: any; ok: (data: any) => void; fail: (error: any) => void }[] = []; net.answer = (_name, data) => new Promise((ok, fail) => waiting.push({ data, ok, fail })); return waiting }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-22T06:00:00Z'))
  net.calls = []
  net.answer = async () => reportOf()
})
afterEach(() => { vi.useRealTimers(); (CrmSettingsContext as any)._currentValue = DEFAULT_CRM_SETTINGS })

describe('who can open Marketing', () => {
  const role = (id: string) => ({ ...ROLES[0], id })
  it('admin always, listed roles, nobody else, and junk settings open nothing', () => {
    const permissions = sanitizePermissions({ marketingRoles: ['manager', 'custom-role', '', 5] })
    expect(['admin', 'manager', 'custom-role', 'executive', 'accounts', ''].filter(id => canOpenMarketing(role(id), permissions))).toEqual(['admin', 'manager', 'custom-role'])
    for (const raw of [undefined, null, 'manager', { marketingRoles: 'manager' }]) expect(canOpenMarketing(role('manager'), sanitizePermissions(raw))).toBe(false)
    expect(canOpenMarketing(role('manager'), undefined as never)).toBe(false)
  })
  it('a typed address goes through the same check as the menu', () => {
    const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
    expect(app).toMatch(/\['meta', 'whatsapp', 'marketing'\]\.includes\(page\.split\('\/'\)\[0\]\) \? canOpenMarketing\(role/)
    expect(app).toMatch(/allowed && page === 'marketing' && <MarketingPage/)
  })
  it('needs no CRM records, and an alert opens the page', () => {
    expect(pageNeeds('marketing')).toEqual([])
    const alert = { kind: 'marketing_alert', leadId: '' } as never
    expect([notificationHash(alert), notificationLabel(alert)]).toEqual(['#/marketing', 'Marketing alert'])
  })
  it('settings show a marketing role nothing to edit', () => {
    const out = html(createElement(MarketingSection, { settings: DEFAULT_CRM_SETTINGS, save: () => undefined, notify: () => undefined, roles: [], isAdmin: false, canManageMarketing: true }))
    expect(out).not.toMatch(/<(input|button|select)/)
  })
})

describe('the page', () => {
  const page = () => mount(MarketingPage, { notify: () => undefined })
  const shown = (view: Mounted) => byName(view, 'ReportView')[0]
  it('shows loading first, then the report', async () => {
    const waiting = held()
    const view = page()
    expect(byName(view, 'SkeletonRows')).toHaveLength(1)
    waiting[0].ok(reportOf())
    await settle()
    expect(byName(view, 'SkeletonRows')).toHaveLength(0)
    expect(shown(view)).toBeDefined()
  })
  it('drops a late answer for a month the user has left', async () => {
    const waiting = held()
    const view = page()
    type(view, 'From month', '2026-11')
    expect(waiting.map(item => item.data.from)).toEqual(['2026-07', '2026-11'])
    const late = reportOf()
    const right = reportOf()
    waiting[1].ok(right)
    await settle()
    waiting[0].ok(late)
    await settle()
    expect(shown(view).props.report).toBe(right)
  })
  it('a late failure does not replace the right report', async () => {
    const waiting = held()
    const view = page()
    type(view, 'From month', '2026-11')
    waiting[1].ok(reportOf())
    await settle()
    waiting[0].fail({ code: 'functions/internal' })
    await settle()
    expect(byName(view, 'LoadError')).toHaveLength(0)
  })
  it('a failure is shown and Retry loads again', async () => {
    net.answer = async () => { throw { code: 'functions/unavailable', message: 'x' } }
    const view = page()
    await settle()
    const error = byName(view, 'LoadError')[0]
    expect(error.props.message).toBe('Request failed. Try again.')
    net.answer = async () => reportOf()
    error.props.onRetry()
    await settle()
    expect(shown(view)).toBeDefined()
  })
  it('while a project is loading, does not present the previous figures as that project’s', async () => {
    const view = page()
    await settle()
    const all = shown(view).props.report
    held()
    select(view, 'Project').props.onChange('Sterlitee Heights')
    const now = shown(view)
    expect(now && now.props.report === all ? now.props.projectId : '').toBe('')
  })
  it('clearing a month keeps the old one, and a refused range can be corrected', async () => {
    const view = page()
    await settle()
    type(view, 'From month', '')
    expect(net.calls).toHaveLength(1)
    net.answer = async () => { throw { code: 'functions/invalid-argument', message: 'Choose a range of 1 to 24 months' } }
    type(view, 'From month', '2027-05')
    await settle()
    expect(byName(view, 'LoadError')[0].props.message).toContain('1 to 24 months')
    expect(field(view, 'From month')).toBeDefined()
  })
  it('shows every tab for an empty report', async () => {
    const view = page()
    await settle()
    for (const tab of ['spend', 'budgets', 'links', 'report']) {
      byName(view, 'Tabs')[0].props.onChange(tab)
      expect(byName(view, tab === 'links' ? 'UtmPanel' : tab === 'report' ? 'ReportView' : 'DataList').length).toBeGreaterThan(0)
    }
  })
  it('hides Set and Change budget from a role that may not, but keeps Move', async () => {
    net.answer = async () => reportOf({ may: { setBudget: false, linkBill: false }, budgets: [budget()] })
    const view = page()
    await settle()
    byName(view, 'Tabs')[0].props.onChange('budgets')
    expect([button(view, 'Set budget'), button(view, 'Change')]).toEqual([undefined, undefined])
    expect(button(view, 'Move to another channel').props.disabled).toBe(false)
  })
  it.each([[99_999, false], [100_000, true], [100_001, true]])('spent %i of 100000 paise: Move disabled %s', async (spentPaise, disabled) => {
    net.answer = async () => reportOf({ budgets: [budget({ spentPaise })] })
    const view = page()
    await settle()
    byName(view, 'Tabs')[0].props.onChange('budgets')
    expect(button(view, 'Move to another channel').props.disabled).toBe(disabled)
  })
  it('an overspend below one rupee is not shown as over by ₹0', async () => {
    net.answer = async () => reportOf({ budgets: [budget({ spentPaise: 100_040 })] })
    const view = page()
    await settle()
    byName(view, 'Tabs')[0].props.onChange('budgets')
    const badge = byName(view, 'Badge').find(element => textOf(element).startsWith('Over by'))!
    expect(textOf(badge)).toBe('Over by ₹0.40')
  })
})

describe('months in India', () => {
  it.each([['2026-12-31T18:29:59Z', '2026-12'], ['2026-12-31T18:30:00Z', '2027-01'], ['2028-02-29T18:30:00Z', '2028-03']])('%s is %s', (at, month) => {
    vi.setSystemTime(new Date(at))
    expect(thisMonth()).toBe(month)
    mount(MarketingPage, { notify: () => undefined })
    expect(net.calls[0].data).toEqual({ from: addMonths(month, -5), to: month, projectId: '' })
  })
})

describe('figures', () => {
  it('has a dash, never NaN or Infinity, when nothing divides', () => {
    const out = html(createElement(ReportView, { report: reportOf({}, { spend: [{ month: '2026-12', channelId: 'google', projectId: '', agencyId: '', paise: 5000 }] }), projectId: '' }))
    expect(out).not.toMatch(/NaN|Infinity|undefined|null/)
    expect(out).toContain('Cost per lead –')
    expect(money(NaN)).toBe('–')
  })
  it('percent changes keep their sign', () => {
    expect([percentChange(0), percentChange(-1), percentChange(-0.5), percentChange(12.345)]).toEqual(['0%', '-100%', '-50%', '+1235%'])
  })
  it('shows a long name whole', () => {
    const name = 'अ'.repeat(120)
    expect(html(createElement(ReportView, { report: reportOf({ agencies: [{ agencyId: 'a', name, spendPaise: 1 }] }), projectId: '' }))).toContain(name)
  })
})

describe('dialogs', () => {
  const props = (over: Obj = {}) => ({ report: reportOf(), projects: [{ id: 'P1', label: 'P1' }], onClose: () => undefined, onSaved: vi.fn(), ...over })
  it('sends rupees as whole paise', async () => {
    const own = props()
    const view = mount(ReallocationDialog, { ...own, budget: budget() })
    select(view, 'To channel').props.onChange('website')
    type(view, 'Amount (₹)', '1,234.56')
    type(view, 'Reason', 'r')
    await dialog(view).props.onSave()
    expect(net.calls[0]).toEqual({ name: 'mktReallocationRequest', data: { month: '2026-12', fromChannelId: 'google', toChannelId: 'website', paise: 123_456, reason: 'r' } })
    expect(own.onSaved).toHaveBeenCalledWith('Sent for approval')
  })
  it.each(['0', '-5', '1.234', 'abc', '1e5'])('refuses to move %s', async amount => {
    const view = mount(ReallocationDialog, { ...props(), budget: budget() })
    type(view, 'Amount (₹)', amount)
    await dialog(view).props.onSave()
    expect(net.calls).toHaveLength(0)
    expect(dialog(view).props.error).toBe('Enter a valid amount')
  })
  it('the amount said to be free to move can be moved', () => {
    const view = mount(ReallocationDialog, { ...props(), budget: budget({ paise: 10_050 }) })
    expect(field(view, 'Amount (₹)').props.hint).toBe('Not yet spent: ₹100.50')
  })
  it('is busy, with its button off, until the answer comes; a refusal keeps what was typed', async () => {
    const waiting = held()
    const own = props()
    const view = mount(CampaignDialog, own)
    type(view, 'Name', 'Diwali')
    select(view, 'Channel').props.onChange('google')
    const sent = dialog(view).props.onSave()
    expect(dialog(view).props.busy).toBe(true)
    const frame = dialog(view)
    const save = (frame.type as any)(frame.props).props.footer(() => undefined).props.children[1]
    expect(html(save)).toMatch(/<button[^>]*disabled=""/)
    await settle()
    waiting[0].fail({ code: 'functions/failed-precondition', message: 'No' })
    await sent
    expect(dialog(view).props).toMatchObject({ busy: false, error: 'No' })
    expect(field(view, 'Name').props.children.props.value).toBe('Diwali')
    expect(own.onSaved).not.toHaveBeenCalled()
  })
  it('a billed row sends no amount or project of its own', async () => {
    const view = mount(SpendDialog, { ...props({ report: reportOf({ bills: [] }) }), row: { id: 's', month: '2026-12', channelId: 'google', projectId: 'P1', agencyId: '', campaignId: '', billId: 'b', paise: 555, note: '', version: 2, billCancelled: false } })
    await dialog(view).props.onSave()
    expect(net.calls[0].data).toEqual({ id: 's', version: 2, month: '2026-12', channelId: 'google', agencyId: '', campaignId: '', billId: 'b', note: '' })
  })
  it('shows the retired project, agency and campaign a row already has', () => {
    const view = mount(SpendDialog, { ...props(), row: { id: 's', month: '2026-12', channelId: 'google', projectId: 'Old', agencyId: 'gone', campaignId: '', paise: 555, note: '', version: 2, billCancelled: false } })
    const misleading = byName(view, 'Select').filter(item => !item.props.options.some((option: Obj) => option.value === item.props.value)).map(item => item.props.label)
    expect(misleading).toEqual([])
  })
  it('changing a budget sends its version and tells of a warning', async () => {
    net.answer = async () => ({ warning: 'Below what is spent' })
    const own = props({ report: reportOf({ budgets: [budget()] }) })
    const view = mount(BudgetDialog, { ...own, budget: budget() })
    type(view, 'Budget (₹)', '0')
    await dialog(view).props.onSave()
    expect(net.calls[0].data).toMatchObject({ paise: 0, version: 3 })
    expect(own.onSaved).toHaveBeenCalledWith('Budget saved. Below what is spent.')
  })
})

describe('links', () => {
  it('special characters come back as typed, in the lead the website makes', () => {
    const typed = { utm_source: 'Google & Co', utm_medium: 'cpc=1', utm_campaign: '50% off #1 + दिवाली', utm_content: 'a/b?c', utm_term: 'villa "best"' }
    const url = new URL(buildUtmUrl('https://a.in/p', typed)!)
    const query = Object.fromEntries(url.searchParams)
    expect(query).toEqual(typed)
    expect(parseOrigin(query, '')).toMatchObject({ firstSource: typed.utm_source, medium: typed.utm_medium, campaign: typed.utm_campaign, adName: typed.utm_content })
  })
  it('keeps the query and the fragment, and never doubles a utm value', () => {
    const url = new URL(buildUtmUrl(' https://a.in/p?q=a%20b%26c&n=1&n=2&utm_source=old&utm_source=older#plans?x=1 ', { utm_source: 'new' })!)
    expect(url.hash).toBe('#plans?x=1')
    expect([url.searchParams.get('q'), url.searchParams.getAll('n'), url.searchParams.getAll('utm_source')]).toEqual(['a b&c', ['1', '2'], ['new']])
  })
  it.each(['', '   ', '/villas', 'ftp://a.in', 'data:text/html,x', 'https://'])('makes no link for %j', page => { expect(buildUtmUrl(page, { utm_source: 'x' })).toBeNull() })
  it('blank values make no empty parameter', () => {
    expect(buildUtmUrl('https://a.in/', { ...Object.fromEntries(UTM_FIELDS.map(item => [item.key, '  '])), utm_source: 'x' })).toBe('https://a.in/?utm_source=x')
  })
  it('warns of a source in no group, whatever its case, and says when copying fails', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('no')) } })
    const view = mount(UtmPanel, { sourceGroups: DEFAULT_MARKETING.sourceGroups, campaignNames: [] })
    expect(button(view, 'Copy link').props.disabled).toBe(true)
    type(view, 'Source (utm_source)', ' google ads ')
    expect(byName(view, 'Banner')).toHaveLength(0)
    type(view, 'Source (utm_source)', 'Billboard')
    expect(byName(view, 'Banner')).toHaveLength(1)
    await button(view, 'Copy link').props.onClick()
    expect(byName(view, 'Banner').map(item => item.props.tone)).toEqual(['warn', 'bad'])
    vi.unstubAllGlobals()
  })
})

describe('marketing settings', () => {
  const base = formOf(DEFAULT_MARKETING)
  it.each([['1', true], ['1000', true], ['0', false], ['1001', false], ['1.5', false], ['-1', false], ['1,2,3,4,5,6,7,8,9,10', true], ['1,2,3,4,5,6,7,8,9,10,11', false]])('percents %s allowed: %s', (percents, ok) => {
    expect(marketingErrors({ ...base, percents }).length === 0).toBe(ok)
  })
  it('keeps a half rupee limit, and says when an amount is not one', () => {
    expect(settingsOf({ ...base, cpl: '0.5' }).alerts.cplPaise).toBe(50)
    for (const cpl of ['-1', '1.234', '1e3']) expect(marketingErrors({ ...base, cpl })).toHaveLength(1)
  })
  it('a source with a comma in its name survives a save', () => {
    const stored = { ...DEFAULT_MARKETING, sourceGroups: [{ id: 'fair', label: 'Fairs', channelId: 'offline', sources: ['Property fair, Pune'] }] }
    expect(settingsOf(formOf(stored)).sourceGroups[0].sources).toEqual(['Property fair, Pune'])
  })
  it('a name too long to keep is refused, not cut without saying', () => {
    const label = 'x'.repeat(81)
    const form = { ...base, channels: [{ ...base.channels[0], label }, ...base.channels.slice(1)] }
    const kept = settingsOf(form).channels[0].label === label
    expect(kept || marketingErrors(form).length > 0).toBe(true)
  })
  it('a new channel after Reset does not take the id, and so the old spend, of a removed one', () => {
    const settings = { ...DEFAULT_CRM_SETTINGS, marketing: { ...DEFAULT_MARKETING, channels: [...DEFAULT_MARKETING.channels, { id: 'custom-1', label: 'Radio', active: true, metaSynced: false }] } }
    const save = vi.fn()
    const element: any = MarketingSection({ settings, save, notify: () => undefined, roles: [], isAdmin: true })
    const view = mount(element.type, element.props)
    const frame = () => byName(view, 'SectionFrame')[0].props
    frame().onReset()
    button(view, 'Add channel').props.onClick()
    const inputs = view.all(item => item.type === 'input' && item.props.value === '' && !item.props.inputMode)
    inputs[0].props.onChange({ target: { value: 'Newspaper' } })
    frame().onSave()
    const after = save.mock.calls[0][0](settings).marketing.channels
    expect(after.find((item: Obj) => item.label === 'Newspaper')?.id).toBeDefined()
    expect(after.find((item: Obj) => item.id === 'custom-1')?.label ?? 'Radio').toBe('Radio')
  })
})

describe('cash flow by company', () => {
  const settings = { ...DEFAULT_CRM_SETTINGS, entities: [{ ...DEFAULT_CRM_SETTINGS.entities[0], id: 'a', name: 'A' }, { ...DEFAULT_CRM_SETTINGS.entities[0], id: 'b', name: 'B' }], projectMeta: { P: { entityId: 'b' } } } as any
  const input = {
    payments: [{ id: 'p', projectId: 'P', due: '2026-12-28', amount: 10 }], certs: [], bills: [{ id: 'x', entityId: 'a', dueOn: '2026-12-28', netPayablePaise: 500 }], loans: [], items: [{ id: 'i', entityId: 'b', dueOn: '2026-12-28', amountPaise: 700 }],
    accounts: [{ archived: false, entityId: 'a', openingBalancePaise: 1000, openingAsOf: '2026-12-01' }, { archived: false, entityId: 'b', openingBalancePaise: -2050, openingAsOf: '2026-12-01' }], entities: settings.entities, today: '2026-12-22',
  }
  const open = (over: Obj = {}) => { (CrmSettingsContext as any)._currentValue = settings; return mount(CashFlowPanel, { ...input, ...over }) }
  const first = (view: Mounted) => byName(view, 'DataList').find(item => item.props.label === 'Cash flow by month')!.props.rows[0]
  it('the companies add up to the whole', () => {
    const view = open()
    const all = first(view)
    const each = ['a', 'b'].map(id => { select(view, 'Company').props.onChange(id); return first(view) })
    expect(each.map(month => month.outflowPaise)).toEqual([500, 700])
    expect(each.map(month => month.inflowPaise)).toEqual([0, 1000])
    expect(all.closingPaise).toBe(each[0].closingPaise + each[1].closingPaise)
  })
  it('a typed opening balance does not follow to another company', () => {
    const view = open()
    const opening = () => view.all(item => nameOf(item) === 'Field' && String(item.props.label).startsWith('Opening balance'))[0].props.children.props
    opening().onChange({ target: { value: '99' } })
    expect(opening().value).toBe('99')
    select(view, 'Company').props.onChange('b')
    expect(opening().value).toBe('-20.5')
  })
  it('one company needs no filter, and a row of no known project falls to the first company', () => {
    expect(select(open({ entities: [settings.entities[0]] }), 'Company')).toBeUndefined()
    expect(companyOf({ id: 'z' }, settings)).toBe('a')
  })
})
