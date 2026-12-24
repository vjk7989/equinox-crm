import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ call: vi.fn(), docs: {} as Record<string, any>, rows: {} as Record<string, any[]>, broken: [] as string[], asked: [] as { path: string; filters: any[] }[], write: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: { uid: 'u1' } }, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
vi.mock('firebase/firestore', async original => ({
  ...(await original<object>()),
  collection: (_db: unknown, ...path: string[]) => ({ path: path.join('/'), filters: [] }),
  doc: (_db: unknown, ...path: string[]) => ({ path: path.join('/'), one: true }),
  query: (source: any, ...filters: any[]) => ({ ...source, filters }),
  where: (...filter: any[]) => filter,
  getDoc: async (target: any) => { if (remote.broken.includes(target.path)) throw new Error('offline'); return { data: () => remote.docs[target.path] } },
  setDoc: (target: any, data: any) => remote.write(target.path, data),
  onSnapshot: (target: any, next: any, fail: any) => {
    remote.asked.push({ path: target.path, filters: target.filters ?? [] })
    let on = true
    queueMicrotask(() => {
      if (!on) return
      if (remote.broken.includes(target.path)) fail(new Error('permission-denied'))
      else next(target.one ? { data: () => remote.docs[target.path] } : { docs: (remote.rows[target.path] ?? []).map(({ id, ...row }) => ({ id, data: () => row })) })
    })
    return () => { on = false }
  },
}))
vi.mock('../ui/Dialog', async () => {
  const { createElement } = await import('react')
  return {
    Dialog: ({ title, children, footer, onClose }: any) => createElement('dialog', { title }, title, children, typeof footer === 'function' ? footer(onClose) : footer),
    ConfirmDialog: ({ title, body, confirmLabel, onConfirm, onCancel }: any) => createElement('dialog', { title }, title, body, createElement('button', { onClick: onCancel }, 'Keep'), createElement('button', { onClick: onConfirm }, `Confirm: ${confirmLabel}`)),
  }
})

const { CommandCentre } = await import('./CommandCentre')
const { dueItems, groupItems, receiptItems, salesItems } = await import('./commandDrill')
// With its extension: on Windows the bare name finds myTiles.ts instead (see the first test of my tiles).
// The paths are variables so that the type check does not trip over the same clash.
const TILES = '../views/MyTiles'
const { MyTiles } = await import(/* @vite-ignore */ `${TILES}.tsx`)
const { SavedViews } = await import('../views/SavedViews')
const { parseUserViews, takePendingView } = await import('../views/userViews')
const { GlobalSearch } = await import('../search/GlobalSearch')
const { CommandSection } = await import('../pages/crmSettings/CommandSection')
const { ReportsSection } = await import('../pages/crmSettings/ReportsSection')
const { addDays, collectionTotals, DEFAULT_COMMAND, salesTotals } = await import('../../functions/src/command/commandLib')
const { taxContextOf } = await import('../crm/receivablesClient')
const { DEFAULT_STATUSES } = await import('../crm/leadStatuses')
const { ROLES } = await import('../auth/roles')
const { CrmContext } = await import('../crm/context')
const { CrmSettingsContext, DEFAULT_CRM_SETTINGS } = await import('../crm/crmSettings')
const { RECORD_STORES } = await import('../data/records')

type Row = Record<string, any>
type Host = { type: string; props: Row; children: (Host | string)[] }
type Instance = { hooks: any[]; effects: (() => void)[]; alive: boolean }

// The same small hook runner as src/pages/taskScreens.edge.test.ts, which cannot be imported without running its tests.
const internals = (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED
const { createElement } = React
function mount(first: React.ReactElement) {
  let root = first
  let tree: (Host | string)[] = []
  let dirty = false
  let instances = new Map<string, Instance>()
  const draw = () => {
    const live = new Map<string, Instance>()
    const effects: (() => void)[] = []
    const walk = (node: any, path: string, contexts: Map<any, any>): (Host | string)[] => {
      if (node === null || node === undefined || typeof node === 'boolean') return []
      if (Array.isArray(node)) return node.flatMap((item, index) => walk(item, `${path}/${item?.key ?? index}`, contexts))
      if (typeof node !== 'object') return [String(node)]
      const { type, props } = node
      if (type === React.Fragment) return walk(props.children, path + '/f', contexts)
      if (typeof type === 'string') return [{ type, props, children: walk(props.children, `${path}/${type}`, contexts) }]
      if (type._context && 'value' in props) return walk(props.children, path + '/p', new Map(contexts).set(type._context, props.value))
      const render = type.$$typeof === Symbol.for('react.memo') ? type.type : type.render ? (given: any) => type.render(given, null) : type
      const key = `${path}/<${render.name || 'x'}>`
      const instance = instances.get(key) ?? { hooks: [], effects: [], alive: true }
      live.set(key, instance)
      let at = 0
      const slot = (make: () => any) => { const index = at++; if (index >= instance.hooks.length) instance.hooks.push(make()); return instance.hooks[index] }
      const state = (initial: any) => {
        const cell = slot(() => {
          const made: any = { value: typeof initial === 'function' ? initial() : initial }
          made.set = (next: any) => { if (!instance.alive) return; made.value = typeof next === 'function' ? next(made.value) : next; dirty = true }
          return made
        })
        return [cell.value, cell.set]
      }
      const memo = (make: () => any, deps?: any[]) => {
        const cell = slot(() => ({}))
        if (!cell.deps || !deps || deps.some((dep, index) => !Object.is(dep, cell.deps[index]))) { cell.value = make(); cell.deps = deps }
        return cell.value
      }
      const effect = (run: () => any, deps?: any[]) => {
        const cell = slot(() => ({}))
        if (cell.deps && deps && !deps.some((dep, index) => !Object.is(dep, cell.deps[index]))) return
        cell.deps = deps ?? []
        effects.push(() => { cell.stop?.(); cell.stop = run(); instance.effects.push(() => cell.stop?.()) })
      }
      const previous = internals.ReactCurrentDispatcher.current
      internals.ReactCurrentDispatcher.current = { useState: state, useRef: (value: any) => slot(() => ({ current: value })), useMemo: memo, useCallback: (fn: any, deps: any) => memo(() => fn, deps), useEffect: effect, useLayoutEffect: effect, useId: () => key, useContext: (context: any) => (contexts.has(context) ? contexts.get(context) : context._currentValue) }
      let output
      try { output = render(props) } finally { internals.ReactCurrentDispatcher.current = previous }
      return walk(output, key, contexts)
    }
    tree = walk(root, '', new Map())
    for (const [key, instance] of instances) if (!live.has(key)) { instance.alive = false; instance.effects.forEach(stop => stop()) }
    instances = live
    effects.forEach(run => run())
  }
  const flush = async () => {
    for (let turn = 0; turn < 8; turn += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      if (dirty) { dirty = false; draw() }
    }
  }
  const all = (nodes = tree): Host[] => nodes.flatMap(node => (typeof node === 'string' ? [] : [node, ...all(node.children)]))
  const text = (nodes: (Host | string)[] = tree): string => nodes.map(node => (typeof node === 'string' ? node : text(node.children))).join('')
  const button = (label: string) => all().find(node => node.type === 'button' && (node.props['aria-label'] ?? text(node.children)) === label)
  // An open dialog covers the page, so its fields win.
  const field = (label: string) => {
    const dialog = all().filter(node => node.type === 'dialog').slice(-1)[0]
    const scope = all(dialog ? dialog.children : tree)
    const box = scope.filter(node => node.type === 'label' && text(node.children).startsWith(label)).slice(-1)[0]
    return scope.filter(node => ['select', 'input', 'textarea'].includes(node.type) && node.props['aria-label'] === label).slice(-1)[0] ?? (box && all(box.children).find(node => ['select', 'input', 'textarea'].includes(node.type)))
  }
  const click = async (label: string) => {
    const found = button(label)
    if (!found || found.props.disabled) throw new Error(`No usable button "${label}"`)
    found.props.onClick({ preventDefault() {} })
    await flush()
  }
  const change = async (label: string, value: string | boolean) => {
    const found = field(label)
    if (!found || found.props.disabled) throw new Error(`No usable field "${label}"`)
    found.props.onChange({ target: { value, checked: value } })
    await flush()
  }
  const attributes = () => all().flatMap(node => ['title', 'aria-label', 'href', 'placeholder', 'value'].map(key => node.props[key]).filter(value => typeof value === 'string')).join('\n')
  draw()
  return { all, text: () => text(), button, field, click, change, flush, attributes, update: async (next: React.ReactElement) => { root = next; draw(); await flush() } }
}

const admin = ROLES.find(role => role.id === 'admin')!
const manager = ROLES.find(role => role.id === 'manager')!
const asha = { email: 'asha@example.com', name: 'Asha' }
const bala = { email: 'bala@example.com', name: 'Bala' }
const PHONE = '+91 90000 12345'
const HIDDEN_PHONE = '90000 12345'
const TODAY = '2026-12-22'
const PROJECT = DEFAULT_CRM_SETTINGS.lists.projects[0].id
const { lists, dashboard, finance } = DEFAULT_CRM_SETTINGS
const roles = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }, { id: 'executive', label: 'Executive' }]

type World = { role?: any; settings?: Row; masked?: boolean }
const inApp = (node: React.ReactElement, { role = admin, settings = {}, masked = false }: World = {}) => createElement(CrmContext.Provider, { value: { role, statuses: DEFAULT_STATUSES } as any },
  createElement(CrmSettingsContext.Provider, { value: { ...DEFAULT_CRM_SETTINGS, ...settings, security: { ...DEFAULT_CRM_SETTINGS.security, maskedRoles: masked ? [role.id] : [] } } as any }, node))
const show = async (node: React.ReactElement, world?: World) => {
  const page = mount(inApp(node, world))
  await page.flush()
  const words = (host: Host): string => host.children.map(child => (typeof child === 'string' ? child : words(child))).join('')
  // Tiles and table rows carry more text than their label.
  const press = async (label: string, type = 'button') => {
    const found = page.all().find(host => host.type === type && words(host).startsWith(label) && host.props.onClick)
    if (!found) throw new Error(`Nothing to press: "${label}"`)
    found.props.onClick({ preventDefault() {} })
    await page.flush()
  }
  const records = () => Number(/(\d+) records?/.exec(page.text())?.[1] ?? NaN)
  return { ...page, words, press, records }
}
const defer = <TValue,>() => {
  let resolve!: (value: TValue) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<TValue>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const refusal = (message: string, code = 'functions/invalid-argument') => Object.assign(new Error(message), { code })
const sent = (name: string) => remote.call.mock.calls.filter(([called]) => called === name).map(([, data]) => data)
const answer = (answers: Record<string, (data: any) => any>) => remote.call.mockImplementation(async (name: string, data: any) => ({ data: (await answers[name]?.(data)) ?? {} }))
// Rows as the pages receive them: through the record stores, which keep only the fields they know.
const stored = (name: 'deals' | 'tasks' | 'leads' | 'visits', rows: Row[]): Row[] => { const store = RECORD_STORES[name] as any; return store.merge(store.fromRemote({ added: rows })) }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00.000Z`) })
  vi.stubGlobal('location', { hash: '' })
  remote.call.mockReset().mockResolvedValue({ data: {} })
  remote.write.mockReset().mockImplementation(async (path: string, data: any) => { remote.docs[path] = data })
  remote.docs = {}
  remote.rows = {}
  remote.broken = []
  remote.asked = []
})

const deal = (id: string, extra: Row = {}) => ({ id, unit: 'A-1', customer: `Buyer ${id}`, phone: '9000000000', email: 'buyer@example.com', value: 1000, exec: 'Asha', execEmail: asha.email, stage: 'Token Paid', project: PROJECT, created: `${TODAY}T05:00:00.000Z`, ...extra })
const payment = (id: string, due: string, extra: Row = {}) => ({ id, bookingId: 'B-D1', due, amount: 500, paid: 0, needsCertification: false, execEmail: asha.email, customer: 'Buyer D1', ...extra })
const tax = taxContextOf({ finance, lists } as any)

describe('R6.2 a figure and the list it opens', () => {
  // Server figures over the raw records, against the list over the same records as the page holds them.
  it.each([['not verified yet', { needsVerification: true }], ['a placeholder', { placeholder: true }], ['archived', { archived: true }], ['cancelled', { status: 'cancelled' }]])('a deal that is %s is in neither the sales figure nor its list', (_what, extra) => {
    expect(salesItems(stored('deals', [deal('D1', extra)]), [], lists, dashboard, TODAY, 30)).toEqual([])
  })
  it.each(['2026-03-31', '2026-04-01', '2026-01-01', '2028-02-29', '2028-03-01'])('bookings on %s fall in the same periods in the figure and in the list', today => {
    const start = Date.parse(`${today}T00:00:00+05:30`)
    const rows = [-32, -31, -30, -29, -2, -1, 0, 1].flatMap(day => [0, 86_399_999].map((ms, part) => deal(`D${day}-${part}`, { created: new Date(start + day * 86_400_000 + ms).toISOString() })))
    for (const [index, figure] of salesTotals(rows, today, [1, 2, 30, 31]).entries()) {
      const items = salesItems(stored('deals', rows), [], lists, dashboard, today, figure.days, new Date(start))
      expect([figure.days, items.length, items.reduce((sum, item) => sum + item.paise!, 0)]).toEqual([figure.days, figure.bookings, figure.valuePaise])
      expect(items.length).toBe([2, 4, 8, 10][index])
    }
  })
  it.each(['2026-03-31', '2026-04-01', '2028-02-29'])('money received and falling due around %s adds up to the figures', today => {
    const days = [-31, -30, -29, -1, 0, 1, 29, 30, 31].map(offset => addDays(today, offset))
    const payments = [...days.map((due, index) => payment(`P${index}`, due, { amount: 100 + index, needsCertification: index % 2 === 0, projectId: PROJECT, rowKey: `r${index % 3}` })), payment('old', days[0], { archived: true }), payment('paid', days[4], { paid: 500 }), payment('undated', '')]
    const receipts = days.map((receivedOn, index) => ({ id: `R${index}`, bookingId: 'B-D1', receivedOn, amountPaise: 10 ** (index % 5), status: index === 3 ? 'cancelled' : 'active', ...(index === 2 ? { reversalOf: 'R1' } : {}) }))
    const certs = [{ id: 'c', projectId: PROJECT, rowKey: 'r0' }]
    const total = (items: { paise?: number }[]) => items.reduce((sum, item) => sum + item.paise!, 0)
    const list = (range: any, certified?: boolean) => dueItems(payments, [], lists, tax, certs, range, certified)
    const all = [...list({ overdueBefore: '9999-01-01' }, true).map(item => ({ item, certified: true })), ...list({ overdueBefore: '9999-01-01' }, false).map(item => ({ item, certified: false }))]
    expect(all.map(({ item }) => item.id).sort()).toEqual(days.map((_, index) => `P${index}`))
    const figures = collectionTotals(all.map(({ item, certified }) => ({ id: item.id, dueOn: item.date, balancePaise: item.paise!, needsCertification: !certified, certified: false, ownerEmail: '' })), receipts, today, [1, 30])
    expect([total(list({ overdueBefore: today })), list({ overdueBefore: today }).length]).toEqual([figures.overduePaise, figures.overdueCount])
    for (const window of figures.windows) {
      const range = { from: today, to: addDays(today, window.days - 1) }
      expect([total(receiptItems(receipts, [], lists, today, window.days)), total(list(range)), total(list(range, false))]).toEqual([window.collectedPaise, window.duePaise, window.uncertifiedPaise])
    }
  })
  it('two people with the same name are kept apart', () => {
    const items = salesItems(stored('deals', [deal('D1'), deal('D2', { execEmail: 'asha.two@example.com' })]), [], lists, dashboard, TODAY, 30)
    expect(groupItems(items, 'person').map(group => group.count)).toEqual([1, 1])
  })
})

describe('R6.2 command centre page', () => {
  const summary = (extra: Row = {}) => ({ generatedAt: `${TODAY}T05:55:00.000Z`, today: TODAY, capped: false, ...extra })
  const money = { overduePaise: 50000, overdueCount: 1, windows: [{ days: 30, collectedPaise: 700, duePaise: 60000, certifiedPaise: 60000, uncertifiedPaise: 0 }] }
  const open = (data: Row | (() => any), store: Row = {}, world: World & { roleId?: string } = {}) => {
    answer({ commandSummary: () => (typeof data === 'function' ? data() : data) })
    const role = world.role ?? admin
    return show(createElement(CommandCentre, { store: { leads: [], deals: [], visits: [], tasks: [], ...store }, staff: [asha, bala] as any, email: asha.email, roleId: world.roleId ?? role.id }), world)
  }

  it('shows only the parts the server sent, and says so when there are none', async () => {
    const sales = await open(summary({ sales: [{ days: 30, bookings: 0, valuePaise: 0 }] }), {}, { role: { ...manager, id: 'executive' } })
    expect(sales.text()).toContain('Bookings, last 30 days')
    expect(sales.text()).not.toMatch(/Overdue now|People|Marketing|Exceptions/)
    expect((await open(summary())).text()).toContain('There are no figures for your role.')
    expect((await open(summary({ exceptions: [{ id: 'overdue-tasks', count: 0 }] }))).text()).toContain('Tasks overdue')
  })
  it('says so on a drill-down when the settings could not be read', async () => {
    const said = async (broken: string[]) => {
      remote.broken = broken
      const page = await open(summary({ collections: money }))
      await page.press('Overdue now')
      return page.text().includes('Could not load the settings')
    }
    expect([await said(['shared_documents/crm_settings']), await said([])]).toEqual([true, false])
  })
  it('says when totals are partial, and not when they are whole', async () => {
    expect((await open(summary({ capped: true, sales: [] }))).text()).toContain('Partial totals')
    expect((await open(summary({ sales: [] }))).text()).not.toContain('Partial totals')
  })
  it('an unreachable server gives a sentence, not a code word', async () => {
    const page = await open(() => { throw refusal('internal', 'functions/internal') })
    expect(page.button('Refresh')).toBeDefined()
    expect(page.all().some(host => host.props.role === 'alert' || /ban/i.test(host.props.className ?? ''))).toBe(true)
    expect(page.text()).not.toMatch(/internal/i)
  })
  it('keeps the last figures when a refresh fails, and the error goes once it works', async () => {
    let failing = false
    const page = await open(() => { if (failing) throw refusal('Too many requests', 'functions/resource-exhausted'); return summary({ sales: [{ days: 30, bookings: 4, valuePaise: 0 }] }) })
    failing = true
    await page.click('Refresh')
    expect(page.text()).toMatch(/Too many requests|again/i)
    expect(page.text()).toContain('Bookings, last 30 days4')
    failing = false
    await page.click('Refresh')
    expect(page.text()).not.toContain('Too many requests')
  })
  it('a late answer to an earlier refresh does not replace the newer one', async () => {
    const slow = defer<Row>()
    let count = 0
    const page = await open(() => (++count === 1 ? slow.promise : summary({ sales: [{ days: 30, bookings: 2, valuePaise: 0 }] })))
    await page.click('Refresh')
    slow.resolve(summary({ sales: [{ days: 30, bookings: 9, valuePaise: 0 }] }))
    await page.flush()
    expect(page.text()).toContain('Bookings, last 30 days2')
  })
  it('goes from a sales figure through project, person and customer to the record', async () => {
    remote.rows.crm_bookings = [{ id: 'B-D2', status: 'cancelled' }]
    const page = await open(summary({ sales: [{ days: 30, bookings: 1, valuePaise: 100000 }] }), { deals: stored('deals', [deal('D1'), deal('D2')]) })
    await page.press('Bookings, last 30 days')
    expect(page.records()).toBe(1)
    for (const step of [lists.projects[0].label, 'Asha', 'Buyer D1', 'Booking A-1']) await page.press(step, 'tr')
    expect(location.hash).toBe('#/deals/D1')
    await page.click('Company')
    expect(page.text()).toContain(lists.projects[0].label)
    await page.click('Back to figures')
    expect(page.text()).toContain('Bookings, last 30 days')
  })
  it('opens overdue payments and money received with the same count and amount', async () => {
    remote.rows.crm_payments = [payment('P1', '2026-12-21'), payment('P2', TODAY)]
    remote.rows.crm_receipts = [{ id: 'R1', status: 'active', receivedOn: TODAY, amountPaise: 700, bookingId: 'B-D1' }]
    const page = await open(summary({ collections: money }), { deals: stored('deals', [deal('D1')]) })
    await page.press('Overdue now')
    expect(page.records()).toBe(1)
    await page.click('Back to figures')
    await page.press('Collected, last 30 days')
    expect(page.records()).toBe(1)
    expect(page.text()).toMatch(/1 record · ₹7/)
  })
  it('a list that could not be read says so instead of showing nothing', async () => {
    remote.broken = ['crm_payments']
    const page = await open(summary({ collections: money }))
    await page.press('Overdue now')
    expect(page.text()).toContain('Could not load the records.')
    expect(page.text()).not.toMatch(/Nothing here|0 records/)
  })
  // The rules let a role that is neither manager nor accounts read only its own payments; an unfiltered query is refused.
  it('a role the admin added opens the payments it may read', async () => {
    const page = await open(summary({ collections: money }), {}, { role: { ...manager, id: 'c-desk01', label: 'Front desk' } })
    await page.press('Overdue now')
    expect(remote.asked.find(({ path }) => path === 'crm_payments')?.filters).toEqual([['execEmail', '==', asha.email]])
  })
  it('people figures open that person only, whatever the case of the address', async () => {
    const tasks = stored('tasks', [{ id: 'T1', title: 'Call', kind: 'task', exec: 'Bala', execEmail: 'bala@example.com', start: '2026-12-01T05:00:00.000Z', status: 'Open' }, { id: 'T2', title: 'Other', kind: 'task', exec: 'Asha', execEmail: asha.email, start: '2026-12-01T05:00:00.000Z', status: 'Open' }])
    const page = await open(summary({ people: { days: 30, headcount: 2, rows: [{ email: bala.email, bookings: 0, visitsDone: 0, openTasks: 1, overdueTasks: 1 }, { email: 'gone@example.com', bookings: 0, visitsDone: 0, openTasks: 0, overdueTasks: 0 }] } }), { tasks })
    expect(page.text()).toContain('gone@example.com')
    const buttons = page.all().filter(host => host.type === 'button' && page.words(host) === '1')
    buttons[0].props.onClick({})
    await page.flush()
    expect(page.text()).toContain('Open tasks: Bala')
    expect(page.records()).toBe(1)
  })
  it('exceptions open the records they count; unknown ones and zeroes still show', async () => {
    const lead = (id: string, extra: Row = {}) => ({ id, name: `Lead ${id}`, phone: '9000000000', email: '', source: lists.sources[0].id, budget: 0, project: PROJECT, status: DEFAULT_STATUSES[0].id, exec: 'Asha', execEmail: asha.email, created: '2026-12-01T00:00:00.000Z', ...extra })
    const leads = stored('leads', [lead('L1'), lead('L2', { lastContactAt: '2026-12-21T00:00:00.000Z' }), lead('L3', { exec: '', execEmail: '', created: '2026-12-22T00:00:00.000Z' }), lead('L4', { archived: true, execEmail: '' })])
    const page = await open(summary({ exceptions: [{ id: 'stale-leads', count: 1 }, { id: 'unassigned-leads', count: 1 }, { id: 'waiting-approvals', count: 0 }, { id: 'something-new', count: 3 }] }), { leads })
    expect(page.text()).toContain('something-new')
    for (const label of ['Leads not contacted', 'Leads with no owner']) {
      await page.press(label)
      expect([label, page.records()]).toEqual([label, 1])
      await page.click('Back to figures')
    }
  })
  it('masks a customer named by a phone number on every level', async () => {
    const page = await open(summary({ sales: [{ days: 30, bookings: 1, valuePaise: 100000 }] }), { deals: stored('deals', [deal('D1', { customer: PHONE, unit: PHONE })]) }, { role: manager, masked: true })
    await page.press('Bookings, last 30 days')
    for (const step of [lists.projects[0].label, 'Asha', '90xxx', 'Booking']) {
      expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
      if (step !== 'Booking') await page.press(step === '90xxx' ? page.words(page.all().find(host => host.type === 'tbody')!).slice(0, 4) : step, 'tr')
    }
    expect(page.text()).toContain('Booking')
  })
})

describe('R6.5 my tiles', () => {
  const key = 'user_views/u1'
  const task = (id: string, extra: Row = {}) => ({ id, title: `Job ${id}`, kind: 'task', exec: 'Asha', execEmail: asha.email, start: '2026-12-01T05:00:00.000Z', status: 'Open', ...extra })
  const open = (tiles: string[], store: Row = {}, world: World = {}, views: Row[] = []) => {
    remote.docs[key] = { views, tiles }
    return show(createElement(MyTiles, { store: { leads: [], visits: [], tasks: [], ...store } }), world)
  }
  it('is found under its own name on Windows too', async () => {
    const byName: Record<string, unknown> = await import(/* @vite-ignore */ TILES)
    expect(typeof byName.MyTiles).toBe('function')
  })
  it('each tile opens exactly the records it counts', async () => {
    const page = await open(['open-tasks', 'overdue-tasks'], { tasks: stored('tasks', [task('T1'), task('T2', { start: `${TODAY}T12:00:00.000Z` }), task('T3', { status: 'Done' }), task('T4', { archived: true })]) })
    expect(page.text()).toMatch(/Open tasks2.*Overdue tasks1/)
    await page.press('Open tasks')
    expect(page.records()).toBe(2)
    await page.click('Back to figures')
    await page.press('Overdue tasks')
    expect(page.records()).toBe(1)
  })
  it('a task in a status the admin added is still an open task, as on the Tasks page', async () => {
    const taskStatuses = [...lists.taskStatuses, { id: 'c-parked', label: 'Parked', active: true }]
    const page = await open(['open-tasks'], { tasks: stored('tasks', [task('T1', { status: 'c-parked' })]) }, { settings: { lists: { ...lists, taskStatuses } } })
    expect(page.text()).toContain('Open tasks1')
  })
  it('visits today are those of the India day and leave out every status that means cancelled', async () => {
    const visit = (id: string, when: string, status = 'Scheduled') => ({ id, when, status, lead: id, project: PROJECT, exec: 'Asha', execEmail: asha.email })
    const visitStatuses = [...lists.visitStatuses, { id: 'c-called', label: 'Called off', active: true, state: 'cancelled', removeEvent: true }]
    const visits = [visit('V1', '2026-12-21T18:30:00.000Z'), visit('V2', '2026-12-22T18:29:59.000Z'), visit('V3', '2026-12-21T18:29:59.000Z'), visit('V4', '2026-12-22T18:30:00.000Z'), visit('V5', `${TODAY}T05:00:00.000Z`, 'c-called')]
    const page = await open(['visits-today'], { visits: stored('visits', visits) }, { settings: { lists: { ...lists, visitStatuses } } })
    expect(page.text()).toContain('Visits today2')
  })
  it('a tile whose saved view or figure is gone is left out; the rest open', async () => {
    const page = await open(['view:gone', 'no-such-figure', 'view:v1'], {}, {}, [{ id: 'v1', name: 'Hot ones', page: 'leads', filters: { q: 'x', status: 'removed', view: '', custom: { oldField: 'y' } } }])
    expect(page.all().filter(host => String(host.props.className).includes('stat-tile'))).toHaveLength(1)
    await page.press('Hot ones')
    expect(location.hash).toBe('#/leads')
    expect(takePendingView('deals')).toBeNull()
    expect(takePendingView('leads')?.filters).toEqual({ q: 'x', status: 'removed', view: '', custom: { oldField: 'y' } })
    expect(takePendingView('leads')).toBeNull()
  })
  it('choosing is closed until the stored tiles are known, and a failed save puts the old ones back', async () => {
    remote.broken = [key]
    const failed = await open(['open-tasks'])
    expect(failed.text()).toContain('could not be loaded')
    expect(failed.button('Choose tiles')!.props.disabled).toBe(true)
    remote.broken = []
    remote.write.mockRejectedValueOnce(new Error('offline'))
    const page = await open(['open-tasks'])
    await page.click('Choose tiles')
    await page.change('Live leads', true)
    await page.click('Save')
    expect(page.text()).toContain('Not saved. Try again.')
    expect(page.text()).not.toContain('Live leads')
  })
  it('masks numbers in the records behind a tile', async () => {
    const page = await open(['open-tasks'], { tasks: stored('tasks', [task('T1', { lead: PHONE, title: `Call ${PHONE}` })]) }, { role: manager, masked: true })
    await page.press('Open tasks')
    await page.press('No project', 'tr')
    await page.press('Asha', 'tr')
    expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
  })
})

describe('R6.5 saved views', () => {
  const key = 'user_views/u1'
  const filters = { q: 'flat', status: 'new', view: '', custom: {} }
  const view = (id: string, extra: Row = {}) => ({ id, name: `View ${id}`, page: 'leads', filters, ...extra })
  const open = async (current = filters) => {
    const applied = vi.fn()
    const page = await show(createElement(SavedViews, { page: 'leads', current, onApply: applied }))
    const add = async (name: string) => { await page.click('Save view'); await page.change('Name', name); await page.click('Save') }
    return { ...page, applied, add }
  }
  const names = () => remote.docs[key].views.map((item: Row) => item.name)

  it('saves the filters of now, lists only this page, and deleting takes its tile along', async () => {
    remote.docs[key] = { views: [view('d', { page: 'deals' })], tiles: ['open-tasks'] }
    const page = await open()
    expect(page.field('Saved views')).toBeUndefined()
    await page.click('Save view')
    await page.change('Name', '   ')
    expect(page.button('Save')!.props.disabled).toBe(true)
    await page.change('Name', ' Mine ')
    await page.click('Save')
    expect(remote.docs[key].views[1]).toMatchObject({ name: 'Mine', page: 'leads', filters })
    remote.docs[key].tiles.push(`view:${remote.docs[key].views[1].id}`)
    const again = await open()
    await again.change('Saved views', remote.docs[key].views[1].id)
    expect(again.applied).toHaveBeenCalledWith(filters)
    await again.click('Delete view')
    await again.click('Confirm: Delete view')
    expect(remote.docs[key]).toEqual({ views: [view('d', { page: 'deals' })], tiles: ['open-tasks'] })
  })
  it('damaged stored data is read as far as it goes', () => {
    expect(parseUserViews(undefined)).toEqual({ views: [], tiles: [] })
    expect(parseUserViews({ views: 'x', tiles: [1, null, 'open-tasks'] })).toEqual({ views: [], tiles: ['open-tasks'] })
    expect(parseUserViews({ views: [null, {}, { id: 'a', name: 'A', page: 'leads', filters: { q: 5, custom: { a: 1, b: 'x' } } }] }).views).toEqual([{ id: 'a', name: 'A', page: 'leads', filters: { q: '', status: '', view: '', custom: { b: 'x' } } }])
  })
  it('a view saved on another device meanwhile is not wiped out', async () => {
    remote.docs[key] = { views: [], tiles: [] }
    const page = await open()
    remote.docs[key] = { views: [view('phone', { name: 'From the phone' })], tiles: ['open-tasks'] }
    await page.add('From the desk')
    expect(names().sort()).toEqual(['From the desk', 'From the phone'])
    expect(remote.docs[key].tiles).toEqual(['open-tasks'])
  })
  it('an earlier save that fails late does not undo a later one', async () => {
    remote.docs[key] = { views: [], tiles: [] }
    const slow = defer<void>()
    remote.write.mockImplementationOnce(() => slow.promise)
    const page = await open()
    await page.add('First')
    await page.add('Second')
    slow.reject(new Error('offline'))
    await page.flush()
    expect(page.text()).toContain('Second')
  })
  it('a view that was not saved keeps its name for another try', async () => {
    remote.docs[key] = { views: [], tiles: [] }
    remote.write.mockRejectedValueOnce(new Error('offline'))
    const page = await open()
    await page.add('Hot buyers in Hosur')
    expect(page.text()).toContain('Not saved. Try again.')
    expect(page.field('Name')?.props.value).toBe('Hot buyers in Hosur')
  })
})

describe('R6.4 search', () => {
  const hit = (extra: Row = {}) => ({ kind: 'lead', id: 'L1', title: 'Meena', subtitle: 'Asha', ...extra })
  const open = async (reply: (data: any) => any, world: World = {}) => {
    answer({ globalSearch: reply })
    const page = await show(createElement(GlobalSearch), world)
    const ask = async (q: string) => {
      const box = page.all().find(host => host.props['aria-label'] === 'Search everything')!
      box.props.onChange({ target: { value: q } })
      await page.flush()
      page.all().find(host => host.type === 'form')!.props.onSubmit({ preventDefault() {} })
      await page.flush()
    }
    return { ...page, ask }
  }
  const found = (results: Row[], extra: Row = {}) => ({ results, capped: false, phoneSearchOff: false, ...extra })

  it('asks for two letters or more, trimmed, and never for blanks', async () => {
    const page = await open(() => found([]))
    for (const text of ['', '   ', ' m ']) await page.ask(text)
    expect(sent('globalSearch')).toEqual([])
    await page.ask('  me ')
    expect(sent('globalSearch')).toEqual([{ q: 'me' }])
    expect(page.text()).toContain('Nothing found')
  })
  it('a late answer or a late failure for an earlier search is ignored', async () => {
    const slow: Record<string, ReturnType<typeof defer<Row>>> = { one: defer<Row>(), two: defer<Row>() }
    const page = await open(data => slow[data.q]?.promise ?? found([hit({ title: 'Third' })]))
    await page.ask('one')
    expect(page.text()).toContain('Searching')
    await page.ask('two')
    await page.ask('three')
    slow.one.resolve(found([hit({ title: 'First' })]))
    slow.two.reject(refusal('x'))
    await page.flush()
    expect(page.text()).toContain('Third')
    expect(page.text()).not.toMatch(/First|Search failed/)
  })
  it('an answer after leaving does not open the results again', async () => {
    const slow = defer<Row>()
    let count = 0
    const page = await open(() => (++count === 1 ? found([hit()]) : slow.promise))
    await page.ask('meena')
    const link = page.all().find(host => host.type === 'a')!
    expect(link.props.href).toBe('#/leads/L1')
    await page.ask('again')
    link.props.onClick()
    slow.resolve(found([hit({ title: 'Late' })]))
    await page.flush()
    expect(page.all().some(host => host.type === 'dialog')).toBe(false)
  })
  it('says why a masked role finds no number, when more was found, and when it failed', async () => {
    const masked = await open(() => found([], { phoneSearchOff: true }))
    await masked.ask('9000012345')
    expect(masked.text()).toContain('cannot search by phone number')
    expect(masked.text()).not.toContain('Nothing found')
    const more = await open(() => found([hit({ phone: '90xxxxxx45' }), hit({ kind: 'deal', id: 'L1', title: '' })], { capped: true }))
    await more.ask('meena')
    expect(more.text()).toMatch(/Not everything is shown.*90xxxxxx45.*No name/s)
    const failed = await open(() => { throw refusal('internal', 'functions/internal') })
    await failed.ask('meena')
    expect(failed.text()).toContain('Search failed. Try again.')
  })
  it('an admin-named deal stage is shown by its name, not its id', async () => {
    const settings = { lists: { ...lists, dealStages: [...lists.dealStages, { ...lists.dealStages[0], id: 'c-loan01', label: 'Loan stage', system: false }] } }
    const page = await open(() => found([hit({ kind: 'deal', id: 'D1', subtitle: 'c-loan01' })]), { settings })
    await page.ask('meena')
    expect(page.text()).not.toContain('c-loan01')
  })
})

describe('R6.1 command centre settings', () => {
  const open = async (command: Row = {}) => {
    const settings: any = { ...DEFAULT_CRM_SETTINGS, other: 1, command: { ...DEFAULT_COMMAND, later: 'kept', ...command } }
    let next = settings
    const page = await show(createElement(CommandSection, { settings, roles, notify: () => {}, save: (change: any) => { next = change(next) } } as any))
    return { ...page, saved: () => next }
  }
  it.each([['1', true], ['365', true], ['30, 60, 90, 120', true], ['0', false], ['366', false], ['', false], ['30,', false], ['1.5', false], ['30 60', false], ['1,2,3,4,5', false]])('periods "%s" can be saved: %s', async (typed, valid) => {
    const page = await open()
    await page.change('Periods in days', typed)
    expect(!page.button('Save')!.props.disabled).toBe(valid)
  })
  it('saves its own keys and keeps the rest', async () => {
    const page = await open()
    await page.change('Periods in days', '7, 30')
    await page.change('Days without contact', '14')
    await page.click('Save')
    expect(page.saved()).toMatchObject({ other: 1, command: { later: 'kept', windows: [7, 30], staleLeadDays: 14, blocks: DEFAULT_COMMAND.blocks } })
  })
  it('a role that was removed can still be seen and taken off', async () => {
    const page = await open({ blocks: { ...DEFAULT_COMMAND.blocks, sales: ['surveyor'] } })
    const sales = page.all().find(host => host.type === 'fieldset' && page.words(host).startsWith('Sales'))!
    expect(page.words(sales)).toMatch(/surveyor/i)
  })
})

describe('R6.3 scheduled reports', () => {
  const schedule = (extra: Row = {}) => ({ id: 'S1', name: 'Weekly', blocks: ['sales'], format: 'pdf', frequency: 'weekly', weekday: 1, monthDay: 1, time: '09:00', recipients: [asha.email], enabled: true, ...extra })
  const open = async (list: (() => any) | Row[], save: (data: any) => any = () => ({})) => {
    answer({ reportScheduleList: () => (typeof list === 'function' ? list() : { schedules: list }), reportScheduleSave: save })
    const notify = vi.fn()
    return { ...(await show(createElement(ReportsSection, { settings: DEFAULT_CRM_SETTINGS, notify, roles, save: () => {}, people: [asha, bala] } as any))), notify }
  }
  const saves = () => sent('reportScheduleSave')

  it('shows loading, none, and a stopped one; nothing can be deleted', async () => {
    expect((await open(() => new Promise(() => {}))).text()).toContain('Loading')
    expect((await open([])).text()).toContain('No scheduled reports.')
    const page = await open([schedule({ enabled: false, frequency: 'monthly', monthDay: 28 })])
    expect(page.text()).toContain('Day 28 of every month at 09:00 · PDF · 1 person · Stopped')
    expect(page.button('Start')).toBeDefined()
    expect(page.all().filter(host => host.type === 'button').some(host => /delete|remove/i.test(page.words(host)))).toBe(false)
  })
  it('a list that failed to load gives a sentence and does not offer a new report', async () => {
    const page = await open(() => { throw refusal('internal', 'functions/internal') })
    expect(page.button('New report')!.props.disabled).toBe(true)
    expect(page.text()).not.toMatch(/No scheduled reports|internal/i)
  })
  it.each(['', '   ', ' , ; '])('recipients "%s" are never reported as saved', async typed => {
    const page = await open([], data => { if (!data.recipients.length) throw refusal('Recipient list is not valid') })
    await page.click('New report')
    await page.change('Name', 'Daily')
    await page.change('Send to', typed)
    if (!page.button('Save')!.props.disabled) await page.click('Save')
    expect(page.notify).not.toHaveBeenCalled()
    expect(page.field('Name')!.props.value).toBe('Daily')
  })
  it('splits addresses typed with commas, spaces and new lines; one save at a time', async () => {
    const saving = defer<Row>()
    const page = await open([], () => saving.promise)
    await page.click('New report')
    await page.change('Name', 'Daily')
    await page.change('Send to', ` ${asha.email},\n${bala.email}; `)
    await page.click('Save')
    await expect(page.click('Save')).rejects.toThrow()
    saving.resolve({})
    await page.flush()
    expect(saves()).toHaveLength(1)
    expect(saves()[0]).toMatchObject({ recipients: [asha.email, bala.email], enabled: true })
    expect(page.all().some(host => host.type === 'dialog')).toBe(false)
  })
  it('a save refused because it is out of date reads again and keeps what was typed', async () => {
    let version = 1
    const page = await open(() => ({ schedules: [schedule({ version })] }), data => { if (data.version !== version) throw refusal('This report was changed by someone else. Reload and try again.', 'functions/aborted') })
    await page.click('Edit')
    await page.change('Name', 'Mine')
    version = 2
    await page.click('Save')
    expect(page.text()).toContain('What you typed is kept')
    expect(page.field('Name')!.props.value).toBe('Mine')
    await page.click('Save')
    expect(saves().map(data => [data.version, data.name])).toEqual([[1, 'Mine'], [2, 'Mine']])
    expect(page.notify).toHaveBeenCalledWith('Report schedule saved')
  })
  it('day 31 is refused with the reason and the form stays as typed', async () => {
    const page = await open([], data => { if (data.frequency === 'monthly' && data.monthDay > 28) throw refusal('Day of the month is not valid') })
    await page.click('New report')
    await page.change('Name', 'Monthly')
    await page.change('Send to', asha.email)
    await page.change('How often', 'monthly')
    await page.change('Day of the month', '31')
    if (!page.button('Save')!.props.disabled) await page.click('Save')
    expect(page.notify).not.toHaveBeenCalled()
    expect(page.field('Day of the month')!.props.value).toBe(31)
    expect(page.text()).toMatch(/Day of the month is not valid|1 to 28/)
  })
  it('a day of the month that is no longer shown cannot block a weekly report', async () => {
    const page = await open([])
    await page.click('New report')
    await page.change('Name', 'Weekly')
    await page.change('Send to', asha.email)
    await page.change('How often', 'monthly')
    await page.change('Day of the month', '31')
    await page.change('How often', 'weekly')
    await page.click('Save')
    // The server checks the day even when the report is weekly.
    expect(saves()[0].monthDay ?? 1).toBeLessThanOrEqual(28)
  })
  it('a refused stop is shown and the report stays as it was', async () => {
    const page = await open([schedule()], () => { throw refusal('Recipient list is not valid') })
    await page.click('Stop')
    expect(page.text()).toContain('Recipient list is not valid')
    expect(page.text()).not.toContain('Stopped')
    expect(page.button('Stop')!.props.disabled).toBeFalsy()
  })
})
