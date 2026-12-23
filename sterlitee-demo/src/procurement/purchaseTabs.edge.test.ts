import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ call: vi.fn(), upload: vi.fn(), url: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/storage', () => ({ ref: (_storage: unknown, path: string) => path, uploadBytes: remote.upload, getDownloadURL: remote.url }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
vi.mock('../ui/Dialog', async () => {
  const { createElement } = await import('react')
  return { Dialog: ({ title, children, footer, onClose, busy }: any) => createElement('dialog', { title }, title, createElement('button', { 'aria-label': 'Close', disabled: busy, onClick: onClose }), children, typeof footer === 'function' ? footer(onClose) : footer) }
})

const { PurchasePage } = await import('./PurchasePage')
const { orderPayload, quantity } = await import('./procClient')
const { payableLines } = await import('../finance/financeClient')
const { sanitizeProcSettings } = await import('../../functions/src/procurement/procLib')

type Row = Record<string, any>
type Host = { type: string; props: Row; children: (Host | string)[] }
type Instance = { hooks: any[]; effects: (() => void)[]; alive: boolean }

// No DOM library is installed, so this draws the real components with a small set of hooks. Only Dialog is replaced.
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
  const scope = () => { const dialog = all().filter(node => node.type === 'dialog').slice(-1)[0]; return all(dialog ? dialog.children : tree) }
  const fields = (label: string) => scope().filter(node => node.type === 'label' && text(node.children).replace(' (optional)', '').trim() === label)
    .map(node => scope().find(row => row.props.id === node.props.htmlFor && node.props.htmlFor) ?? all(node.children).find(row => row.type === 'input')!)
  const click = async (label: string) => {
    const found = button(label)
    if (!found || found.props.disabled) throw new Error(`No usable button "${label}"`)
    found.props.onClick({ preventDefault() {} })
    await flush()
  }
  const change = async (label: string, value: string | boolean, index = 0) => {
    const found = fields(label)[index]
    if (!found || found.props.disabled) throw new Error(`No usable field "${label}"`)
    found.props.onChange({ target: { value, checked: value } })
    await flush()
  }
  const openRow = async (words: string) => {
    const found = all().find(node => node.type === 'tr' && node.props.onClick && text(node.children).includes(words))
    if (!found) throw new Error(`No row "${words}"`)
    found.props.onClick()
    await flush()
  }
  const attributes = () => all().flatMap(node => ['title', 'aria-label', 'href', 'placeholder', 'value'].map(key => node.props[key]).filter(value => typeof value === 'string')).join('\n')
  draw()
  return { all, words: (node: Host) => text(node.children), within: (node: Host) => all(node.children), text: () => text(), button, fields, click, openRow, change, flush, attributes, update: async (next: React.ReactElement) => { root = next; draw(); await flush() } }
}

type Handler = (data: Row) => unknown
type Page = ReturnType<typeof mount>
const refusal = (message: string, code = 'functions/failed-precondition') => Object.assign(new Error(message), { code })
const CONFLICT = 'Someone else changed this record. Reload and try again.'
const conflict = () => refusal(CONFLICT, 'functions/aborted')
const later = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes }); return { promise, resolve } }

const choice = (id: string, label: string, active = true) => ({ id, label, active })
const settings = (extra: Row = {}): Row => ({
  units: [choice('bag', 'Bag')], categories: [choice('civil', 'Civil')], stores: [choice('main', 'Main'), choice('yard', 'Yard'), choice('shut', 'Shut', false)], kycDocs: [choice('pan', 'PAN card'), choice('old', 'Old paper', false)],
  requestRoles: ['sales'], buyRoles: ['removed-role'], viewRoles: [], storeRoles: [], poRequiredKinds: ['bill'], holdDuplicates: false, requireVendorKyc: true, qtyTolerancePct: 5, amountTolerancePct: 2.5, priceAlertPct: 5, ...extra,
})
const lists = (extra: Row = {}): Row => ({
  settings: settings(), projects: [choice('p', 'North Block'), choice('closed', 'Closed Block', false)], names: { 'me@x.com': 'Asha' }, me: 'me@x.com', isAdmin: true,
  can: { request: true, buy: true, store: true }, version: 7, roles: [], more: false, ...extra,
})
const cement = { id: 'cement', name: 'Cement', categoryId: 'civil', unitId: 'bag', gstRateBp: 1800, hsn: '2523', active: true, version: 4 }
const sand = { ...cement, id: 'sand', name: 'Sand' }
const requisition = (extra: Row = {}): Row => ({
  id: 'q', number: 'PR/1', projectId: 'p', neededBy: '2027-01-15', note: '', totalPaise: 0, status: 'approved', version: 1, createdBy: 'me@x.com', createdAt: '', history: [],
  lines: [{ itemId: 'cement', name: 'Cement', unitId: 'bag', qty: 10, estRatePaise: 40_000, amountPaise: 400_000 }, { itemId: 'sand', name: 'Sand', unitId: 'bag', qty: 3, estRatePaise: 1_050, amountPaise: 3_150 }], ...extra,
})
const orderLine = { itemId: 'cement', name: 'Cement', unitId: 'bag', qty: 10, ratePaise: 39_950, gstRateBp: 1800, amountPaise: 399_500 }
const order = (extra: Row = {}): Row => ({
  id: 'o', number: 'PO/1', requisitionId: 'q', vendorId: 'v1', vendorName: 'Vendor One', projectId: 'p', lines: [orderLine], taxablePaise: 399_500, tax: { cgst: 35_955, sgst: 35_955, igst: 0 }, totalPaise: 471_410,
  terms: 'Old terms', deliveryDate: '2027-01-10', status: 'approved', version: 5, revision: 2, history: [], createdBy: 'me@x.com', createdAt: '', ...extra,
})
const grn = (extra: Row = {}): Row => ({
  id: 'g', number: 'GRN/1', orderId: 'o', orderNumber: 'PO/1', vendorName: 'Vendor One', storeId: 'main', receivedOn: '2026-12-10', challanNo: 'C9', note: 'two torn',
  lines: [{ itemId: 'cement', name: 'Cement', unitId: 'bag', receivedQty: 4.5, acceptedQty: 0, reason: '' }], status: 'received', version: 3, history: [], ...extra,
})
const level = (extra: Row = {}): Row => ({ id: 'main_cement', storeId: 'main', itemId: 'cement', name: 'Cement', unitId: 'bag', qty: 40, reorderQty: 5, reorderVersion: 2, low: false, ...extra })
const move = (extra: Row = {}): Row => ({ id: 'm1', storeId: 'main', itemId: 'cement', name: 'Cement', unitId: 'bag', qty: -2, kind: 'issue', ref: '', note: '', date: '2026-12-10', by: 'left@x.com', ...extra })
const vendor = (extra: Row = {}): Row => ({
  id: 'v1', name: 'Vendor One', state: '', pan: 'ABCDE1234F', gstin: '', archived: false, kycState: 'draft', version: 2,
  bank: { holder: 'Vendor One', bankName: 'State Bank', account: '••••1234', ifsc: 'SBIN0001234' }, files: [], ...extra,
})
const heldBill = (extra: Row = {}): Row => ({
  id: 'b', number: 'BILL/1', vendorName: 'Vendor One', vendorBillNo: 'INV-7', billDate: '2026-12-12', totalPaise: 123_456, holdReason: 'Cement: 12 billed, 10 accepted', hasOrder: true,
  receipts: [{ id: 'g2', number: 'GRN/2', receivedOn: '2026-12-15', inspected: false }], ...extra,
})

let rows: Record<string, Row[]>
let shared: Row
let vendors: Row
let held: Row[]
let handlers: Record<string, Handler>
const notify = vi.fn()
const sent = (name: string) => remote.call.mock.calls.filter(call => call[0] === name).map(call => call[1] as Row)

beforeEach(() => {
  notify.mockReset()
  remote.upload.mockReset().mockResolvedValue({})
  remote.url.mockReset().mockResolvedValue('https://files.test/one')
  rows = { item: [cement, sand], requisition: [requisition()], rfq: [], order: [order()], grn: [grn()], level: [level()], move: [move()] }
  shared = lists()
  vendors = { rows: [vendor()], kycDocs: settings().kycDocs, required: true, canBuy: true }
  held = [heldBill()]
  handlers = {
    procList: ({ kind }) => ({ ...shared, rows: rows[kind] }), procVendorList: () => vendors, procVendorPerformance: () => ({ rows: [] }), billHeldList: () => ({ rows: held }),
  }
  remote.call.mockReset().mockImplementation(async (name: string, data: Row) => { if (!handlers[name]) throw refusal(`No answer for ${name}`); return { data: structuredClone(await handlers[name](data)) } })
})

const open = async (tab: string) => {
  const page = mount(createElement(PurchasePage, { notify }))
  await page.flush()
  const found = page.all().find(node => node.props.role === 'tab' && page.words(node) === tab)!
  found.props.onClick()
  await page.flush()
  return page
}
const dialogs = (page: Page) => page.all().filter(node => node.type === 'dialog')
const buttonsIn = (page: Page, label: string) => { const last = dialogs(page).slice(-1)[0]; return (last ? page.within(last) : page.all()).filter(node => node.type === 'button' && page.words(node).replace('Saving…', '') === label) }
// The button of the innermost dialog, as a person clicks it: a disabled one does nothing.
const press = async (page: Page, label: string, times = 1) => {
  const found = buttonsIn(page, label).slice(-1)[0]
  if (!found) throw new Error(`No button "${label}"`)
  for (let turn = 0; turn < times; turn += 1) { const now = buttonsIn(page, label).slice(-1)[0]; if (now && !now.props.disabled) now.props.onClick({ preventDefault() {} }); await page.flush() }
}
const usable = (page: Page, label: string) => buttonsIn(page, label).some(node => !node.props.disabled)
const value = (page: Page, label: string, index = 0) => page.fields(label)[index]?.props.value
const options = (page: Page, label: string, index = 0) => page.within(page.fields(label)[index]).filter(node => node.type === 'option').map(node => page.words(node))
const attach = async (page: Page, file: File) => { page.fields('File')[0].props.onChange({ target: { files: [file], value: 'x' } }); await page.flush() }

describe('order amounts and quantities', () => {
  const payload = (line: Row) => orderPayload({ requisitionId: 'q', vendorId: 'v', rfqId: '', deliveryDate: '2027-01-01', terms: ' t ', lines: [{ itemId: 'cement', name: 'Cement', unitId: 'bag', qty: '1', rate: '1', gst: '18', ...line }] } as any)
  it.each(['1.234', '0', '-5', '', '1e3', 'abc'])('refuse the rate %j', rate => expect(payload({ rate }).error).toBe('Give a rate in rupees for Cement'))
  it.each(['0', '0.000', '-1', '1.2345', '1e3', '1,000'])('refuse the quantity %j', qty => expect(payload({ qty }).error).toBe('Give a quantity above zero for Cement'))
  it.each(['-1', '100.01', '', 'x'])('refuse GST of %j', gst => expect(payload({ gst }).error).toBe('GST for Cement is 0 to 100 percent'))
  it('keep paise and basis points exact', () => expect(payload({ qty: '0.001', rate: '1234.56', gst: '2.5' }).data!.lines).toEqual([{ itemId: 'cement', qty: 0.001, ratePaise: 123_456, gstRateBp: 250 }]))
  it('need at least one line', () => expect(payload({ qty: ' ' }).error).toBe('Order at least one item'))
  it('allow zero only for a count or an acceptance', () => expect([quantity('0'), quantity('0', true), quantity('', true), quantity('-0', true), quantity('1.0005', true)]).toEqual([null, 0, null, null, null]))
})

describe('Orders', () => {
  const amend = async () => { const page = await open('Orders'); await page.openRow('PO/1'); await press(page, 'Amend'); return page }

  it('amend with the version shown, leaving out an item not ordered', async () => {
    handlers.procOrderSave = () => ({ id: 'o', priceAlerts: [] })
    const page = await amend()
    expect([value(page, 'Quantity'), value(page, 'Quantity', 1), value(page, 'Rate (₹)'), value(page, 'Terms')]).toEqual(['10', '', '399.5', 'Old terms'])
    expect(page.text()).toContain('needs approval again')
    await press(page, 'Save draft', 2)
    expect(sent('procOrderSave')).toEqual([{ id: 'o', version: 5, requisitionId: 'q', vendorId: 'v1', rfqId: '', deliveryDate: '2027-01-10', terms: 'Old terms', lines: [{ itemId: 'cement', qty: 10, ratePaise: 39_950, gstRateBp: 1800 }] }])
    expect(notify).toHaveBeenCalledWith('Order saved')
  })
  it('keep what was typed when a save fails', async () => {
    handlers.procOrderSave = () => { throw new Error('offline') }
    const page = await amend()
    await page.change('Terms', 'New terms')
    await press(page, 'Save draft')
    expect(page.text()).toContain('Request failed. Try again.')
    expect(value(page, 'Terms')).toBe('New terms')
    expect(usable(page, 'Save draft')).toBe(true)
  })
  it('show the newest order after a version conflict', async () => {
    handlers.procOrderSave = data => { if (data.version !== 6) throw conflict(); return { id: 'o', priceAlerts: [] } }
    const page = await amend()
    rows.order = [order({ version: 6, terms: 'Their terms' })]
    await page.change('Terms', 'Mine')
    await press(page, 'Save draft')
    expect(page.text()).toContain(CONFLICT)
    expect(value(page, 'Terms')).toBe('Mine')
    await press(page, 'Cancel')
    await press(page, 'Amend')
    expect(value(page, 'Terms')).toBe('Their terms')
  })
  it('fill a new order from the chosen quote', async () => {
    rows.rfq = [{ id: 'r', requisitionId: 'q', status: 'awarded', selection: { quoteId: 'r_v1' } }]
    handlers.procRfqGet = () => ({ quotes: [{ id: 'r_v1', vendorId: 'v1', lines: [{ itemId: 'cement', ratePaise: 38_000, gstRateBp: 2800 }] }] })
    handlers.procOrderSave = () => ({ id: 'n', priceAlerts: [{}] })
    const page = await open('Orders')
    await press(page, 'New order')
    await page.change('Requisition', 'q')
    expect([value(page, 'Vendor'), value(page, 'Rate (₹)'), value(page, 'GST (%)')]).toEqual(['v1', '380', '28'])
    await page.change('Delivery due', '2027-02-01')
    await press(page, 'Save draft')
    expect(sent('procOrderSave')[0]).toMatchObject({ rfqId: 'r', vendorId: 'v1' })
    expect(notify.mock.calls[0][0]).toContain('prices are up')
  })
  it('keep the requisition picked last when an earlier quote answers late', async () => {
    rows.requisition = [requisition(), requisition({ id: 'q2', number: 'PR/2' })]
    rows.rfq = [{ id: 'r', requisitionId: 'q', status: 'awarded', selection: { quoteId: 'r_v1' } }]
    const answer = later<Row>()
    handlers.procRfqGet = () => answer.promise
    const page = await open('Orders')
    await press(page, 'New order')
    await page.change('Requisition', 'q')
    await page.change('Requisition', 'q2')
    answer.resolve({ quotes: [{ id: 'r_v1', vendorId: 'v1', lines: [] }] })
    await page.flush()
    expect(value(page, 'Requisition')).toBe('q2')
  })
  it('say so when the chosen quote cannot be loaded', async () => {
    rows.rfq = [{ id: 'r', requisitionId: 'q', status: 'awarded', selection: { quoteId: 'r_v1' } }]
    handlers.procRfqGet = () => { throw new Error('offline') }
    const page = await open('Orders')
    await press(page, 'New order')
    await page.change('Requisition', 'q')
    expect(page.text()).toContain('Request failed. Try again.')
  })
  it('start GST at the catalogue rate when there is no quote', async () => {
    const page = await open('Orders')
    await press(page, 'New order')
    await page.change('Requisition', 'q')
    expect(value(page, 'GST (%)')).toBe('18')
  })
  it('keep the lines of an order whose requisition is no longer listed', async () => {
    rows.requisition = []
    const page = await amend()
    expect(value(page, 'Quantity')).toBe('10')
  })
  it('offer only approved requisitions and live vendors, keeping the archived one in use', async () => {
    rows.requisition = [requisition(), requisition({ id: 'd', number: 'PR/9', status: 'draft' })]
    vendors.rows = [vendor(), vendor({ id: 'v2', name: 'Gone', archived: true }), vendor({ id: 'v3', name: 'Old', archived: true, kycState: 'approved' })]
    rows.order = [order({ vendorId: 'v2' })]
    const page = await amend()
    expect(options(page, 'Vendor')).toEqual(['Choose…', 'Vendor One (KYC not checked)', 'Gone (KYC not checked)'])
    expect(options(page, 'Requisition').join()).not.toContain('PR/9')
  })
  it.each([['pending-approval', ['Cancel order']], ['cancelled', []], ['approved', ['Amend', 'Cancel order']], ['draft', ['Amend', 'Cancel order', 'Send for approval']], ['rejected', ['Amend', 'Cancel order']]])('offer the right actions when %s', async (status, expected) => {
    rows.order = [order({ status })]
    const page = await open('Orders')
    await page.openRow('PO/1')
    expect(['Amend', 'Cancel order', 'Send for approval'].filter(label => usable(page, label))).toEqual(expected)
  })
  it('send for approval once', async () => {
    rows.order = [order({ status: 'draft' })]
    handlers.procOrderSubmit = () => ({})
    const page = await open('Orders')
    await page.openRow('PO/1')
    const reload = later<Row>()
    handlers.procList = () => reload.promise
    await press(page, 'Send for approval', 2)
    expect(sent('procOrderSubmit')).toEqual([{ id: 'o', version: 5 }])
  })
  it('need a reason to cancel and keep it on error', async () => {
    handlers.procOrderCancel = () => { throw refusal('Goods have been received on it') }
    const page = await open('Orders')
    await page.openRow('PO/1')
    await press(page, 'Cancel order')
    await press(page, 'Cancel order')
    expect(page.text()).toContain('Give a reason')
    await page.change('Reason', ' Too late ')
    await press(page, 'Cancel order')
    expect(sent('procOrderCancel')).toEqual([{ id: 'o', version: 5, reason: 'Too late' }])
    expect(page.text()).toContain('Goods have been received on it')
    expect(value(page, 'Reason')).toBe(' Too late ')
  })
  it('show earlier revisions, or why not', async () => {
    handlers.procOrderVersions = () => { throw new Error('offline') }
    const page = await open('Orders')
    await page.openRow('PO/1')
    await press(page, 'Show earlier revisions')
    expect(page.text()).toContain('Request failed. Try again.')
    handlers.procOrderVersions = () => ({ rows: [{ ...order({ revision: 1 }), at: '' }] })
    await press(page, 'Show earlier revisions')
    expect(page.text()).toContain('Revision 1: Vendor One, Cement 10 Bag')
  })
  it('say why the form does not open when vendors fail, and recover', async () => {
    handlers.procVendorList = () => { throw new Error('offline') }
    const page = await open('Orders')
    await press(page, 'New order')
    expect(page.text()).toContain('Request failed. Try again.')
    handlers.procVendorList = () => vendors
    await press(page, 'Try again')
    expect(dialogs(page)).toHaveLength(1)
  })
})

describe('Receipts', () => {
  const receive = async () => { const page = await open('Receipts'); await press(page, 'Receive goods'); return page }
  const inspect = async () => { const page = await open('Receipts'); await page.openRow('GRN/1'); await press(page, 'Inspect'); return page }

  it('show what was ordered and the refusal for more, keeping what was typed', async () => {
    handlers.procGrnSave = () => { throw refusal('More Cement than was ordered') }
    const page = await receive()
    await page.change('Purchase order', 'o')
    await page.change('Store', 'main')
    expect(page.text()).toContain('Ordered 10 Bag')
    await page.change('Cement: how much arrived', '10.001')
    await page.change('Note', 'extra')
    await press(page, 'Save receipt')
    expect(sent('procGrnSave')[0]).toMatchObject({ orderId: 'o', storeId: 'main', lines: [{ itemId: 'cement', qty: 10.001 }] })
    expect(page.text()).toContain('More Cement than was ordered')
    expect([value(page, 'Cement: how much arrived'), value(page, 'Note')]).toEqual(['10.001', 'extra'])
    expect(notify).not.toHaveBeenCalled()
  })
  it.each(['0', '-1', '1.2345', '1,000', 'x'])('refuse an arrival of %j', async qty => {
    const page = await receive()
    await page.change('Purchase order', 'o')
    await page.change('Store', 'main')
    await page.change('Cement: how much arrived', qty)
    await press(page, 'Save receipt')
    expect(page.text()).toContain('Give a quantity above zero for Cement')
    expect(sent('procGrnSave')).toEqual([])
  })
  it('need an arrival, and drop quantities of the order picked before', async () => {
    rows.order = [order(), order({ id: 'o2', number: 'PO/2' }), order({ id: 'o3', number: 'PO/3', status: 'draft' })]
    const page = await receive()
    expect(options(page, 'Purchase order').join()).not.toContain('PO/3')
    await page.change('Purchase order', 'o')
    await page.change('Store', 'main')
    await page.change('Cement: how much arrived', '3')
    await page.change('Purchase order', 'o2')
    expect(value(page, 'Cement: how much arrived')).toBe('')
    await press(page, 'Save receipt')
    expect(page.text()).toContain('Enter what arrived')
  })
  it('offer open stores, and the closed one already used', async () => {
    rows.grn = [grn({ storeId: 'shut' })]
    const page = await open('Receipts')
    await press(page, 'Receive goods')
    expect(options(page, 'Store')).toEqual(['Choose…', 'Main', 'Yard'])
    await press(page, 'Cancel')
    await page.openRow('GRN/1')
    await press(page, 'Change')
    expect(options(page, 'Store')).toContain('Shut')
  })
  it('change a receipt without losing its challan and note', async () => {
    handlers.procGrnSave = () => ({ id: 'g' })
    const page = await open('Receipts')
    await page.openRow('GRN/1')
    await press(page, 'Change')
    await page.change('Cement: how much arrived', '5')
    await press(page, 'Save receipt', 2)
    expect(sent('procGrnSave')).toEqual([{ id: 'g', version: 3, orderId: 'o', storeId: 'main', receivedOn: '2026-12-10', challanNo: 'C9', note: 'two torn', lines: [{ itemId: 'cement', qty: 5 }] }])
  })
  it('name the order of a receipt when it waits for approval again', async () => {
    rows.order = [order({ status: 'pending-approval' })]
    const page = await open('Receipts')
    await page.openRow('GRN/1')
    await press(page, 'Change')
    expect(options(page, 'Purchase order').join()).toContain('PO/1')
  })
  it('show the newest receipt after a version conflict', async () => {
    handlers.procGrnSave = () => { throw conflict() }
    const page = await open('Receipts')
    await page.openRow('GRN/1')
    await press(page, 'Change')
    rows.grn = [grn({ version: 4, note: 'their note' })]
    await press(page, 'Save receipt')
    expect(page.text()).toContain(CONFLICT)
    await press(page, 'Cancel')
    await press(page, 'Change')
    expect(value(page, 'Note')).toBe('their note')
  })
  it.each(['4.501', '-1', '', '1.2345'])('refuse to accept %j of 4.5', async accepted => {
    const page = await inspect()
    await page.change('Accepted', accepted)
    await press(page, 'Save inspection')
    expect(page.text()).toContain('Accepted Cement is 0 to 4.5')
    expect(sent('procGrnInspect')).toEqual([])
  })
  it.each([['4.5', ''], ['4.499', 'Torn'], ['0', 'All wet']])('accept %s with the reason %j', async (accepted, reason) => {
    handlers.procGrnInspect = () => ({})
    const page = await inspect()
    await page.change('Accepted', accepted)
    if (reason) { await press(page, 'Save inspection'); expect(page.text()).toContain('Say why some Cement is rejected'); await page.change('Why any is rejected', ` ${reason} `) }
    await press(page, 'Save inspection')
    expect(sent('procGrnInspect')).toEqual([{ id: 'g', version: 3, lines: [{ itemId: 'cement', acceptedQty: Number(accepted), reason }] }])
  })
  it('send an inspection once while its list reloads', async () => {
    handlers.procGrnInspect = () => ({})
    const page = await inspect()
    const reload = later<Row>()
    handlers.procList = () => reload.promise
    await press(page, 'Save inspection')
    if (dialogs(page).length && usable(page, 'Inspect')) { await press(page, 'Inspect'); await press(page, 'Save inspection') }
    expect(sent('procGrnInspect')).toHaveLength(1)
  })
  it('survive a conflict in which the receipt gained a line', async () => {
    handlers.procGrnInspect = () => { throw conflict() }
    const page = await inspect()
    rows.grn = [grn({ version: 4, lines: [...grn().lines, { itemId: 'sand', name: 'Sand', unitId: 'bag', receivedQty: 2, acceptedQty: 0, reason: '' }] })]
    await press(page, 'Save inspection')
    expect(page.text()).toContain(CONFLICT)
    await press(page, 'Cancel')
    await press(page, 'Inspect')
    expect([value(page, 'Accepted'), value(page, 'Accepted', 1)]).toEqual(['4.5', '2'])
  })
  it.each([[{ billId: 'b' }, []], [{ status: 'cancelled' }, []], [{ status: 'inspected' }, ['Cancel receipt']]])('offer only what %j allows', async (extra, expected) => {
    rows.grn = [grn({ status: 'inspected', ...extra })]
    const page = await open('Receipts')
    await page.openRow('GRN/1')
    expect(['Change', 'Inspect', 'Cancel receipt'].filter(label => usable(page, label))).toEqual(expected)
  })
})

describe('Stores', () => {
  const start = async (action: string) => { const page = await open('Stores'); await press(page, action); return page }
  const count = async () => { const page = await start('Enter a count'); await page.change('Store', 'main'); await page.change('Item', 'cement'); await page.change('Counted', '38.5'); await page.change('Reason', ' Spilled '); return page }
  const issue = async () => { const page = await start('Issue material'); await page.change('Store', 'main'); await page.change('Project', 'p'); await page.change('Issued to', 'Site team'); await page.change('Item', 'cement'); await page.change('Quantity', '2'); return page }

  it('send the quantity the counter was shown', async () => {
    handlers.procStockAdjust = () => ({})
    const page = await count()
    expect(page.text()).toContain('System shows 40')
    await press(page, 'Save', 2)
    expect(sent('procStockAdjust')).toEqual([{ storeId: 'main', itemId: 'cement', countedQty: 38.5, expectedQty: 40, reason: 'Spilled', retryKey: expect.stringMatching(/.{10}/) }])
  })
  it('count an item never stocked from zero, and down to zero', async () => {
    handlers.procStockAdjust = () => ({})
    const page = await start('Enter a count')
    await page.change('Store', 'yard')
    await page.change('Item', 'sand')
    expect(page.text()).toContain('System shows 0')
    await page.change('Counted', '0')
    await press(page, 'Save')
    expect(page.text()).toContain('Give a reason')
    await page.change('Reason', 'x')
    await press(page, 'Save')
    expect(sent('procStockAdjust')[0]).toMatchObject({ storeId: 'yard', countedQty: 0, expectedQty: 0 })
  })
  it('show the new system quantity after stock moved during a count', async () => {
    handlers.procStockAdjust = () => { throw refusal('Stock changed since it was counted', 'functions/aborted') }
    const page = await count()
    rows.level = [level({ qty: 35 })]
    await press(page, 'Save')
    expect(value(page, 'Counted')).toBe('38.5')
    await press(page, 'Cancel')
    await press(page, 'Enter a count')
    await page.change('Store', 'main')
    await page.change('Item', 'cement')
    expect(page.text()).toContain('System shows 35')
  })
  it('repeat the same count when the answer to the first was lost', async () => {
    handlers.procStockAdjust = () => { rows.level = [level({ qty: 38.5 })]; throw new Error('offline') }
    const page = await count()
    await press(page, 'Save', 2)
    const [first, second] = sent('procStockAdjust')
    expect(second).toEqual(first)
  })
  it('claim no system quantity for an item outside the listed 500', async () => {
    shared.more = true
    const page = await start('Enter a count')
    await page.change('Store', 'main')
    await page.change('Item', 'sand')
    expect(page.text()).not.toContain('System shows 0')
  })
  it('keep the retry key for a retry and make a new one for a new action', async () => {
    handlers.procStockIssue = () => { throw new Error('offline') }
    const page = await issue()
    await press(page, 'Save')
    handlers.procStockIssue = () => ({})
    await press(page, 'Save')
    await press(page, 'Issue material')
    await page.change('Store', 'main'); await page.change('Project', 'p'); await page.change('Issued to', 'Site team'); await page.change('Item', 'cement'); await page.change('Quantity', '2')
    await press(page, 'Save')
    const keys = sent('procStockIssue').map(row => row.retryKey)
    expect(keys[0]).toBeTruthy()
    expect(keys[1]).toBe(keys[0])
    expect(keys[2]).not.toBe(keys[0])
  })
  it('make a new key when a form is closed and opened again', async () => {
    handlers.procStockIssue = () => { throw refusal('Not enough Cement in the store') }
    const page = await issue()
    await press(page, 'Save')
    expect(page.text()).toContain('Not enough Cement in the store')
    expect(value(page, 'Issued to')).toBe('Site team')
    await press(page, 'Cancel')
    await press(page, 'Issue material')
    await page.change('Store', 'main'); await page.change('Project', 'p'); await page.change('Issued to', 'x'); await page.change('Item', 'cement'); await page.change('Quantity', '1')
    await press(page, 'Save')
    expect(new Set(sent('procStockIssue').map(row => row.retryKey)).size).toBe(2)
  })
  it('issue once, to live projects only', async () => {
    const answer = later<Row>()
    handlers.procStockIssue = () => answer.promise
    const page = await issue()
    expect(options(page, 'Project')).toEqual(['Choose…', 'North Block'])
    await press(page, 'Save', 3)
    expect(sent('procStockIssue')).toHaveLength(1)
    expect(sent('procStockIssue')[0]).toMatchObject({ storeId: 'main', projectId: 'p', issuedTo: 'Site team', lines: [{ itemId: 'cement', qty: 2 }] })
    answer.resolve({})
    await page.flush()
    expect(notify).toHaveBeenCalledWith('Issued')
  })
  it('move stock out of a closed store but never into it or the same store', async () => {
    rows.level = [level({ storeId: 'shut' })]
    handlers.procStockTransfer = () => ({})
    const page = await start('Transfer')
    await page.change('From store', 'shut')
    expect(options(page, 'To store')).toEqual(['Choose…', 'Main', 'Yard'])
    await page.change('Item', 'cement'); await page.change('Quantity', '1')
    await press(page, 'Save')
    expect(page.text()).toContain('Choose where it goes')
    await page.change('To store', 'main')
    expect(options(page, 'From store')).toContain('Shut')
    await press(page, 'Save')
    expect(sent('procStockTransfer')[0]).toMatchObject({ fromStoreId: 'shut', toStoreId: 'main', lines: [{ itemId: 'cement', qty: 1 }] })
  })
  it('never send a transfer to the same store after the source is changed', async () => {
    rows.level = [level(), level({ id: 'yard_cement', storeId: 'yard' })]
    handlers.procStockTransfer = () => { throw refusal('Choose two different stores') }
    const page = await start('Transfer')
    await page.change('From store', 'main'); await page.change('To store', 'yard'); await page.change('From store', 'yard')
    await page.change('Item', 'cement'); await page.change('Quantity', '1')
    await press(page, 'Save')
    expect(sent('procStockTransfer').filter(row => row.fromStoreId === row.toStoreId)).toEqual([])
  })
  it('say why no form opens when the items fail to load', async () => {
    handlers.procList = ({ kind }) => { if (kind === 'item') throw new Error('offline'); return { ...shared, rows: rows[kind] } }
    const page = await start('Issue material')
    expect(dialogs(page).length > 0 || page.text().includes('Request failed')).toBe(true)
  })
  it('switch the reorder alert off with a blank and send the version read', async () => {
    handlers.procReorderSet = () => ({})
    const page = await open('Stores')
    await page.openRow('Cement')
    expect(value(page, 'Reorder at')).toBe('5')
    await page.change('Reorder at', '1.2345')
    await press(page, 'Save')
    expect(sent('procReorderSet')).toEqual([])
    await page.change('Reorder at', ' ')
    await press(page, 'Save', 2)
    expect(sent('procReorderSet')).toEqual([{ storeId: 'main', itemId: 'cement', reorderQty: 0, version: 2 }])
  })
  it('show the newest reorder level after a version conflict', async () => {
    handlers.procReorderSet = () => { throw conflict() }
    const page = await open('Stores')
    await page.openRow('Cement')
    rows.level = [level({ reorderQty: 9, reorderVersion: 3 })]
    await press(page, 'Save')
    await press(page, 'Cancel')
    await page.openRow('Cement')
    expect(value(page, 'Reorder at')).toBe('9')
  })
  it('reverse an issue once with a reason, and not one already reversed', async () => {
    rows.move = [move(), move({ id: 'm2', name: 'Sand' }), move({ id: 'rev-m2', name: 'Sand back', kind: 'reversal', qty: 2 })]
    handlers.procStockReverse = () => ({})
    const page = await open('Stores')
    await press(page, 'Movements')
    expect(page.text()).toContain('Someone no longer listed')
    expect(page.text()).not.toContain('left@x.com')
    for (const name of ['Sand back', 'Sand']) { await page.openRow(name).catch(() => {}); expect(dialogs(page)).toEqual([]) }
    await page.openRow('Cement')
    expect(page.text()).toContain('2 Bag goes back into stock')
    await press(page, 'Reverse issue')
    expect(sent('procStockReverse')).toEqual([])
    await page.change('Reason', 'Wrong site')
    await press(page, 'Reverse issue')
    expect(sent('procStockReverse')).toEqual([{ moveId: 'm1', reason: 'Wrong site' }])
  })
  it('offer no action without the store role', async () => {
    shared.can.store = false
    const page = await open('Stores')
    expect(['Issue material', 'Transfer', 'Enter a count'].filter(label => page.button(label))).toEqual([])
    await expect(page.openRow('Cement')).rejects.toThrow('No row')
  })
})

describe('Vendors', () => {
  const show = async () => { const page = await open('Vendors'); await page.openRow('Vendor One'); return page }
  const shown = (page: Page) => `${page.text()}\n${page.attributes()}`

  it('mask the account and never fill it in', async () => {
    handlers.procVendorKycSave = () => ({ version: 3 })
    const page = await show()
    expect(page.text()).toContain('account ••••1234')
    expect(value(page, 'Account number')).toBe('')
    await page.change('Bank', 'Other Bank')
    await press(page, 'Save bank details')
    expect(sent('procVendorKycSave')[0]).toEqual({ vendorId: 'v1', version: 2, bank: { holder: 'Vendor One', bankName: 'Other Bank', ifsc: 'SBIN0001234', account: '' } })
  })
  it('forget a typed account number once it is saved', async () => {
    handlers.procVendorKycSave = () => { vendors = { ...vendors, rows: [vendor({ version: 3, bank: { ...vendor().bank, account: '••••9999' } })] }; return { version: 3 } }
    const page = await show()
    await page.change('Account number', '000011119999')
    await press(page, 'Save bank details')
    expect(page.text()).toContain('••••9999')
    expect(shown(page)).not.toContain('000011119999')
  })
  it('keep the typed bank details when a save fails', async () => {
    handlers.procVendorKycSave = () => { throw refusal('IFSC is not valid') }
    const page = await show()
    await page.change('IFSC', 'bad')
    await press(page, 'Save bank details')
    expect(page.text()).toContain('IFSC is not valid')
    expect(value(page, 'IFSC')).toBe('BAD')
  })
  it('save bank details once on a double click', async () => {
    const answer = later<Row>()
    handlers.procVendorKycSave = () => answer.promise
    const page = await show()
    await press(page, 'Save bank details', 2)
    expect(sent('procVendorKycSave')).toHaveLength(1)
  })
  it('show the newest bank after a version conflict', async () => {
    handlers.procVendorKycSave = () => { throw conflict() }
    const page = await show()
    vendors = { ...vendors, rows: [vendor({ version: 3, bank: { ...vendor().bank, bankName: 'Their Bank' } })] }
    await press(page, 'Save bank details')
    await page.click('Close')
    await page.openRow('Vendor One')
    expect(value(page, 'Bank')).toBe('Their Bank')
  })
  it('not overwrite a newer bank with old figures on a second try', async () => {
    handlers.procVendorKycSave = data => { if (data.version !== 3) throw conflict(); return { version: 4 } }
    const page = await show()
    vendors = { ...vendors, rows: [vendor({ version: 3, bank: { ...vendor().bank, bankName: 'Their Bank' } })] }
    await press(page, 'Save bank details', 2)
    expect(sent('procVendorKycSave').filter(row => row.version === 3 && row.bank.bankName !== 'Their Bank')).toEqual([])
  })
  it('save twice in a row, each on the version the last one gave', async () => {
    handlers.procVendorKycSave = data => { vendors = { ...vendors, rows: [vendor({ version: data.version + 1 })] }; return { version: data.version + 1 } }
    const page = await show()
    await press(page, 'Save bank details', 2)
    expect(sent('procVendorKycSave').map(row => row.version)).toEqual([2, 3])
  })
  it('not send for approval while typed bank details are unsaved', async () => {
    handlers.procVendorKycSubmit = () => ({ version: 3 })
    const page = await show()
    await page.change('Account number', '000011119999')
    await press(page, 'Send for approval')
    expect(sent('procVendorKycSubmit')).toEqual([])
  })
  it.each([['pending-approval', true, false, false], ['approved', true, true, false], ['changed', true, true, true], ['rejected', true, true, true], ['draft', false, false, false]])('when %s and buyer is %s, editing is %s and sending %s', async (kycState, canBuy, edits, sends) => {
    vendors = { ...vendors, canBuy, rows: [vendor({ kycState })] }
    const page = await show()
    expect([usable(page, 'Save bank details'), usable(page, 'Send for approval'), page.fields('File').length > 0]).toEqual([edits, sends, edits])
    expect(page.text()).toContain('••••1234')
  })
  it('upload under the vendor with a new path each time, then add it with the version read', async () => {
    handlers.procVendorFileAdd = () => ({ version: 3 })
    const page = await show()
    expect(options(page, 'Document')).toEqual(['Choose…', 'PAN card'])
    await page.change('Document', 'pan')
    await attach(page, new File(['x'], '../../a b/pan.pdf', { type: 'application/pdf' }))
    const path = remote.upload.mock.calls[0][0]
    expect(path).toMatch(/^vendors\/v1\/pan-\d+-[\w.-]+$/)
    expect(sent('procVendorFileAdd')).toEqual([{ vendorId: 'v1', version: 2, docType: 'pan', name: '../../a b/pan.pdf', path }])
  })
  it.each([['no document type', '', 'application/pdf', 1, 'Choose what the document is first'], ['a wrong type', 'pan', 'text/html', 1, 'Upload a PDF, JPG or PNG'], ['an empty file', 'pan', 'application/pdf', 0, 'File must be 10 MB or smaller'], ['over 10 MB', 'pan', 'application/pdf', 10 * 1024 * 1024 + 1, 'File must be 10 MB or smaller']])('refuse %s before uploading', async (_name, docType, type, size, words) => {
    const page = await show()
    if (docType) await page.change('Document', docType)
    await attach(page, new File([new Uint8Array(size)], 'a', { type }))
    expect(page.text()).toContain(words)
    expect(remote.upload).not.toHaveBeenCalled()
  })
  it('take a file of exactly 10 MB', async () => {
    handlers.procVendorFileAdd = () => ({ version: 3 })
    const page = await show()
    await page.change('Document', 'pan')
    await attach(page, new File([new Uint8Array(10 * 1024 * 1024)], 'a.pdf', { type: 'application/pdf' }))
    expect(sent('procVendorFileAdd')).toHaveLength(1)
  })
  it('say so when an upload or an opening fails', async () => {
    vendors.rows = [vendor({ files: [{ docType: 'old', name: 'a.pdf', path: 'vendors/v1/a', at: '2026-12-01' }] })]
    remote.upload.mockRejectedValue(new Error('no'))
    remote.url.mockRejectedValue(new Error('no'))
    const page = await show()
    expect(page.text()).toContain('Old paper: a.pdf')
    await page.change('Document', 'pan')
    await attach(page, new File(['x'], 'a.pdf', { type: 'application/pdf' }))
    expect(page.text()).toContain('The upload failed. Try again.')
    expect(sent('procVendorFileAdd')).toEqual([])
    await press(page, 'Open')
    expect(page.text()).toContain("Couldn't open the file")
  })
  it('hide archived vendors, and still list vendors when the delivery record fails', async () => {
    vendors.rows = [vendor(), vendor({ id: 'v2', name: 'Gone Ltd', archived: true })]
    handlers.procVendorPerformance = () => { throw new Error('offline') }
    const page = await open('Vendors')
    expect(page.text()).toContain('Vendor One')
    expect(page.text()).not.toContain('Gone Ltd')
    expect(page.text()).toContain('Request failed. Try again.')
  })
  it('show the prices of the item picked last', async () => {
    const slow = later<Row>()
    const point = (vendorName: string) => ({ rows: [{ date: '2026-12-01', vendorName, orderNumber: 'PO/1', ratePaise: 100, qty: 1 }] })
    handlers.procPriceHistory = ({ itemId }) => (itemId === 'cement' ? slow.promise : point('Sand Seller'))
    const page = await open('Vendors')
    await page.change('Item', 'cement')
    await page.change('Item', 'sand')
    slow.resolve(point('Cement Seller'))
    await page.flush()
    expect(page.text()).toContain('Sand Seller')
    expect(page.text()).not.toContain('Cement Seller')
  })
})

describe('Held bills', () => {
  it('say in words why each is held and offer no payment', async () => {
    held = [heldBill(), heldBill({ id: 'b2', number: 'BILL/2', holdReason: '', hasOrder: false, vendorBillNo: '' })]
    const page = await open('Held bills')
    expect(page.text()).toContain('Cement: 12 billed, 10 accepted')
    expect(page.text()).toContain('On hold')
    expect(page.text()).toContain('1,234.56')
    expect(buttonsIn(page, 'Match again')).toHaveLength(1)
    expect(page.all().filter(node => node.type === 'button' && /pay/i.test(page.words(node)))).toEqual([])
  })
  it('are not offered for payment on Payables either', () => {
    const bill = (id: string, extra: Row = {}) => ({ id, vendorId: 'v1', status: 'open', netPayablePaise: 100, paidPaise: 0, dueOn: '2026-12-01', ...extra })
    expect(payableLines([bill('free'), bill('held', { hold: true }), bill('released', { hold: false })] as any, [], 'v1').map(line => line.bill.id).sort()).toEqual(['free', 'released'])
  })
  it('ask for a release once, with a reason', async () => {
    const answer = later<Row>()
    handlers.billReleaseRequest = () => answer.promise
    const page = await open('Held bills')
    await press(page, 'Ask for release')
    expect(page.words(dialogs(page)[0])).toContain('12 billed, 10 accepted')
    await press(page, 'Ask for release')
    expect(page.text()).toContain('Give a reason')
    await page.change('Reason', ' Agreed on site ')
    await press(page, 'Ask for release', 2)
    expect(sent('billReleaseRequest')).toEqual([{ id: 'b', reason: 'Agreed on site' }])
    answer.resolve({})
    await page.flush()
    expect(notify).toHaveBeenCalledWith('Release sent for approval')
    expect(dialogs(page)).toEqual([])
  })
  it('keep the reason when a release request is refused', async () => {
    handlers.billReleaseRequest = () => { throw refusal('A release is already waiting for approval') }
    const page = await open('Held bills')
    await press(page, 'Ask for release')
    await page.change('Reason', 'Again')
    await press(page, 'Ask for release')
    expect(page.text()).toContain('already waiting for approval')
    expect(value(page, 'Reason')).toBe('Again')
  })
  it('match again with only the ticked receipts', async () => {
    held = [heldBill({ receipts: [...heldBill().receipts, { id: 'g3', number: 'GRN/3', receivedOn: '2026-12-16', inspected: true }] })]
    handlers.billRematch = () => { held = []; return { hold: false } }
    const page = await open('Held bills')
    await press(page, 'Match again')
    expect(page.text()).toContain('(not inspected yet)')
    const boxes = () => page.within(dialogs(page)[0]).filter(node => node.type === 'input')
    for (const [index, checked] of [[0, true], [1, true], [0, false]] as const) { boxes()[index].props.onChange({ target: { checked } }); await page.flush() }
    await press(page, 'Match again', 2)
    expect(sent('billRematch')).toEqual([{ id: 'b', grnIds: ['g3'] }])
    expect(page.text()).toContain('No bills are on hold.')
  })
})

describe('Settings', () => {
  const box = (page: Page, label: string, index = 0) => page.fields(label)[index]
  const typed = 'Point out a price rise above (%)'

  it('send back keys and roles the screen does not know', async () => {
    shared.settings = settings({ futureKey: { keep: ['me'] } })
    handlers.procSettingsSave = () => ({ version: 8 })
    const page = await open('Settings')
    box(page, 'New orders need a checked vendor').props.onChange({ target: { checked: false } })
    await page.flush()
    const buyers = page.all().filter(node => node.type === 'section').find(node => page.words(node).startsWith('Who buys'))!
    page.within(buyers).find(node => node.type === 'input')!.props.onChange({ target: { checked: true } })
    await page.flush()
    await press(page, 'Save settings')
    const { version, buyRoles, ...rest } = sent('procSettingsSave')[0]
    const { buyRoles: _old, ...expected } = settings({ futureKey: { keep: ['me'] }, requireVendorKyc: false })
    expect(rest).toEqual(expected)
    expect(version).toBe(7)
    expect(buyRoles).toHaveLength(2)
    expect(buyRoles).toContain('removed-role')
  })
  it.each(['', ' ', '-0.1', '100.01', 'x', '5,5', 'NaN'])('refuse a limit of %j', async limit => {
    const page = await open('Settings')
    await page.change(typed, limit)
    await press(page, 'Save settings')
    expect(page.text()).toContain(`${typed}: 0 to 100`)
    expect(value(page, typed)).toBe(limit)
    expect(sent('procSettingsSave')).toEqual([])
  })
  it.each(['0', '100', '2.5'])('take a limit of %s', async limit => {
    handlers.procSettingsSave = () => ({ version: 8 })
    const page = await open('Settings')
    await page.change(typed, limit)
    await press(page, 'Save settings')
    expect(sent('procSettingsSave')[0].priceAlertPct).toBe(Number(limit))
  })
  it('keep ids when a list entry is renamed or put out of use, and refuse a blank name', async () => {
    handlers.procSettingsSave = () => ({ version: 8 })
    const page = await open('Settings')
    await page.change('Name 1', ' ', 2)
    await press(page, 'Save settings')
    expect(page.text()).toContain('Every list entry needs a name')
    await page.change('Name 1', 'Central', 2)
    await press(page, 'Save settings')
    expect(sent('procSettingsSave')[0].stores[0]).toEqual({ id: 'main', label: 'Central', active: true })
  })
  it('never report a new list entry as saved when it will be dropped as a duplicate', async () => {
    let kept: Row[] = []
    handlers.procSettingsSave = data => { kept = sanitizeProcSettings(data).units; return { version: 8 } }
    const page = await open('Settings')
    const unitsPanel = page.all().filter(node => node.type === 'section').find(node => page.words(node).startsWith('Units'))!
    page.within(unitsPanel).find(node => node.type === 'button')!.props.onClick()
    await page.flush()
    await page.change('Name 2', 'bag')
    await press(page, 'Save settings')
    expect(sent('procSettingsSave').length === 0 || kept.length === 2).toBe(true)
  })
  it('keep the text on a conflict, and Reload brings the newest', async () => {
    handlers.procSettingsSave = () => { throw refusal('Someone else changed these settings. Reload and try again.', 'functions/aborted') }
    const page = await open('Settings')
    await page.change(typed, '9')
    await press(page, 'Save settings')
    expect(value(page, typed)).toBe('9')
    shared = lists({ version: 8, settings: settings({ priceAlertPct: 12 }) })
    await press(page, 'Reload')
    expect(value(page, typed)).toBe('12')
    expect(page.text()).not.toContain('Someone else changed')
  })
  it('save once until the new version is loaded', async () => {
    handlers.procSettingsSave = () => ({ version: 8 })
    const page = await open('Settings')
    const reload = later<Row>()
    handlers.procList = () => reload.promise
    await press(page, 'Save settings', 2)
    expect(sent('procSettingsSave')).toHaveLength(1)
  })
  it('are for an admin only', async () => {
    shared.isAdmin = false
    const page = await open('Settings')
    expect(page.text()).toContain('Only an admin')
    expect(page.button('Save settings')).toBeUndefined()
  })
})

describe('every new tab', () => {
  const TABS: [string, string][] = [['Orders', 'procList'], ['Receipts', 'procList'], ['Stores', 'procList'], ['Vendors', 'procVendorList'], ['Held bills', 'billHeldList'], ['Settings', 'procList']]
  it.each(TABS)('%s says a refused read plainly', async (tab, name) => {
    handlers[name] = () => { throw refusal('secret detail', 'functions/permission-denied') }
    const page = await open(tab)
    expect(page.text()).toContain('Not permitted')
    expect(page.text()).not.toContain('secret detail')
  })
  it.each(TABS)('%s recovers from a failed first load', async (tab, name) => {
    const works = handlers[name]
    handlers[name] = () => { throw new Error('offline') }
    const page = await open(tab)
    expect(page.text()).toContain("Couldn't load")
    handlers[name] = works
    const retry = page.all().find(node => node.type === 'button' && /again|retry/i.test(page.words(node)))!
    retry.props.onClick()
    await page.flush()
    expect(page.text()).not.toContain("Couldn't load")
  })
  const CHANGES: [string, string, (page: Page) => Promise<void>][] = [
    ['Orders', 'procOrderSave', async page => { await page.openRow('PO/1'); await press(page, 'Amend') ; await press(page, 'Save draft') }],
    ['Receipts', 'procGrnSave', async page => { await page.openRow('GRN/1'); await press(page, 'Change'); await press(page, 'Save receipt') }],
    ['Stores', 'procReorderSet', async page => { await page.openRow('Cement'); await press(page, 'Save') }],
    ['Vendors', 'procVendorKycSave', async page => { await page.openRow('Vendor One'); await press(page, 'Save bank details') }],
    ['Held bills', 'billRematch', async page => { await press(page, 'Match again'); await press(page, 'Match again') }],
    ['Settings', 'procSettingsSave', async page => press(page, 'Save settings')],
  ]
  it.each(CHANGES)('%s says when the reload after a save fails', async (tab, name, change) => {
    handlers[name] = () => {
      for (const read of ['procList', 'procVendorList', 'billHeldList']) handlers[read] = () => { throw new Error('offline') }
      return { priceAlerts: [] }
    }
    const page = await open(tab)
    await change(page)
    expect(sent(name)).toHaveLength(1)
    expect(page.text()).toContain('Request failed. Try again.')
  })
})
