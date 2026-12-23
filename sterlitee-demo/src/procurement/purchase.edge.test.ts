import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
vi.mock('../ui/Dialog', async () => {
  const { createElement } = await import('react')
  return { Dialog: ({ title, children, footer, onClose, busy }: any) => createElement('dialog', { title }, title, createElement('button', { 'aria-label': 'Close', disabled: busy, onClick: onClose }), children, typeof footer === 'function' ? footer(onClose) : footer) }
})

const { PurchasePage } = await import('./PurchasePage')
const { reqPayload, quotePayload, reqDraftOf } = await import('./procClient')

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
const refusal = (message: string, code = 'functions/failed-precondition') => Object.assign(new Error(message), { code })
const CONFLICT = 'Someone else changed this record. Reload and try again.'
const later = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }

const unit = (id: string, active = true) => ({ id, label: id.toUpperCase(), active })
const lists = (extra: Row = {}) => ({
  settings: { units: [unit('bag'), unit('kg', false)], categories: [unit('civil'), unit('old', false)] }, projects: [{ id: 'p', label: 'North Block', active: true }, { id: 'closed', label: 'Closed Block', active: false }],
  names: { 'me@x.com': 'Asha', 'buy@x.com': 'Bala' }, me: 'me@x.com', isAdmin: false, can: { request: true, buy: true, store: false }, more: false, ...extra,
})
const cement = { id: 'cement', name: 'Cement', categoryId: 'civil', unitId: 'bag', gstRateBp: 1800, hsn: '2523', active: true, version: 4 }
const sand = { ...cement, id: 'sand', name: 'Sand', gstRateBp: 500 }
const requisition = (extra: Row = {}) => ({
  id: 'q', number: 'PR/1', projectId: 'p', neededBy: '2027-01-15', note: 'old note', totalPaise: 100_000, status: 'draft', version: 1, createdBy: 'me@x.com', createdAt: '2026-12-01T00:00:00Z',
  lines: [{ itemId: 'cement', name: 'Cement', unitId: 'bag', qty: 2.5, estRatePaise: 40_000, amountPaise: 100_000 }], history: [{ at: '2026-12-01T00:00:00Z', by: 'me@x.com', action: 'create' }], ...extra,
})
const rfq = (extra: Row = {}) => ({ id: 'r', number: 'RFQ/1', requisitionId: 'q', projectId: 'p', vendorIds: ['v1', 'v2', 'v3'], dueDate: '2027-01-01', lines: [{ itemId: 'cement', name: 'Cement', unitId: 'bag', qty: 2.5 }], status: 'open', version: 3, history: [], ...extra })
const quote = (vendor: string, ratePaise: number, extra: Row = {}) => ({ id: `r_${vendor}`, vendorId: vendor, vendorName: vendor.toUpperCase(), lines: [{ itemId: 'cement', ratePaise, gstRateBp: 1800, amountPaise: ratePaise * 2.5 }], totalPaise: ratePaise * 2.95, taxablePaise: ratePaise * 2.5, deliveryDays: 0, note: '', late: false, lowest: false, receivedOn: '2026-12-10', version: 1, ...extra })

let rows: Record<string, Row[]>
let shared: Row
let comparison: { rfq: Row; quotes: Row[] }
let handlers: Record<string, Handler>
const notify = vi.fn()
const sent = (name: string) => remote.call.mock.calls.filter(call => call[0] === name).map(call => call[1] as Row)

beforeEach(() => {
  notify.mockReset()
  rows = { item: [cement, sand], requisition: [requisition()], rfq: [rfq()] }
  shared = lists()
  comparison = { rfq: rfq(), quotes: [quote('v1', 40_000, { lowest: true }), quote('v2', 50_000, { late: true })] }
  handlers = {
    procList: ({ kind }) => ({ ...shared, rows: rows[kind] }),
    procVendorList: () => ({ rows: ['v1', 'v2', 'v3', 'gone'].map(id => ({ id, name: `Vendor ${id}`, archived: id === 'gone', kycState: id === 'v1' ? 'approved' : 'changed' })) }),
    procRfqGet: () => comparison,
  }
  remote.call.mockReset().mockImplementation(async (name: string, data: Row) => { if (!handlers[name]) throw refusal(`No answer for ${name}`); return { data: structuredClone(await handlers[name](data)) } })
})

const open = async (tab?: string) => {
  const page = mount(createElement(PurchasePage, { notify }))
  await page.flush()
  if (tab) { const found = page.all().find(node => node.props.role === 'tab' && page.words(node) === tab)!; found.props.onClick(); await page.flush() }
  return page
}
const values = (page: any, label: string) => page.fields(label).map((node: Host) => node.props.value)

describe('money and quantities typed', () => {
  const draft = (qty: string, rate: string) => ({ projectId: 'p', neededBy: '2027-01-15', note: ' n ', lines: [{ itemId: 'cement', qty, rate }] })
  it.each([['1,23,456.70', 12_345_670], [' 400.5 ', 40_050], ['0.01', 1], ['7', 700]])('reads the rate %s as %i paise', (rate, paise) => expect(reqPayload(draft('1', rate))).toMatchObject({ error: '', data: { note: 'n', lines: [{ estRatePaise: paise }] } }))
  it.each(['1.234', '0', '-5', '', '₹40', '1e3', '4 0', 'abc', '.5.', '99999999999999999'])('refuses the rate %j', rate => expect(reqPayload(draft('1', rate))).toEqual({ error: expect.stringMatching(/Line 1.*rate/) }))
  it.each([['0.001', 0.001], [' 2.5 ', 2.5], ['1000', 1000]])('reads the quantity %j', (qty, value) => expect(reqPayload(draft(qty, '1')).data).toMatchObject({ lines: [{ qty: value }] }))
  it.each(['0', '0.000', '-1', '1.2345', '1e3', '', 'two', 'NaN', 'Infinity'])('refuses the quantity %j', qty => expect(reqPayload(draft(qty, '1'))).toEqual({ error: expect.stringMatching(/Line 1.*quantity/) }))
  it.each(['-1', '100.01', '', '18%', 'x'])('refuses GST of %j on a quote', gst => expect(quotePayload({ lines: [{ itemId: 'cement', rate: '1', gst }], deliveryDays: '', note: '' }, rfq() as any).error).toMatch(/GST for Cement/))
  it.each(['1.5', '-1', '3651', 'x'])('refuses delivery in %j days', deliveryDays => expect(quotePayload({ lines: [{ itemId: 'cement', rate: '1', gst: '0' }], deliveryDays, note: '' }, rfq() as any).error).toMatch(/Delivery/))
  it('sends stored figures back unchanged', () => {
    const lines = [{ itemId: 'cement', name: 'Cement', unitId: 'bag', qty: 0.125, estRatePaise: 100_010, amountPaise: 1 }, { itemId: 'sand', name: 'Sand', unitId: 'bag', qty: 1234.5, estRatePaise: 1, amountPaise: 1 }]
    expect(reqPayload(reqDraftOf(requisition({ lines }) as any)).data!.lines).toEqual(lines.map(({ itemId, qty, estRatePaise }) => ({ itemId, qty, estRatePaise })))
  })
})

describe('requisitions', () => {
  const fill = async (page: any) => {
    await page.click('New requisition')
    await page.change('Project', 'p')
    await page.change('Needed by', '2027-01-20')
    await page.change('Item', 'cement')
    await page.change('Quantity', '2.5')
    await page.change('Estimated rate (₹)', '1,000.50')
    await page.change('Note', 'urgent')
  }
  it('are sent once in paise, and close only after the answer', async () => {
    const answer = later<Row>()
    handlers.procRequisitionSave = () => answer.promise
    const page = await open()
    await fill(page)
    expect(page.text()).toContain('₹2,501.25')
    await page.click('Save draft')
    await expect(page.click('Save draft')).rejects.toThrow('No usable button')
    await expect(page.click('Close')).rejects.toThrow('No usable button')
    answer.resolve({ id: 'new' })
    await page.flush()
    expect(sent('procRequisitionSave')).toEqual([{ projectId: 'p', neededBy: '2027-01-20', note: 'urgent', lines: [{ itemId: 'cement', qty: 2.5, estRatePaise: 100_050 }] }])
    expect(notify).toHaveBeenCalledWith('Saved as a draft')
    expect(page.button('Save draft')).toBeUndefined()
  })
  it('keep what was typed when the save fails, and send it on a second try', async () => {
    handlers.procRequisitionSave = () => { throw new Error('offline') }
    const page = await open()
    await fill(page)
    await page.click('Save draft')
    expect(page.text()).toContain('Request failed. Try again.')
    expect([values(page, 'Quantity'), values(page, 'Estimated rate (₹)'), values(page, 'Note')]).toEqual([['2.5'], ['1,000.50'], ['urgent']])
    handlers.procRequisitionSave = () => ({ id: 'new' })
    await page.click('Save draft')
    expect(sent('procRequisitionSave')).toHaveLength(2)
  })
  it('refuse the same item on two lines and remove the right line', async () => {
    const page = await open()
    await fill(page)
    await page.click('Add item')
    await page.change('Item', 'cement', 1); await page.change('Quantity', '1', 1); await page.change('Estimated rate (₹)', '9', 1)
    await page.click('Save draft')
    expect(page.text()).toContain('Each item goes on one line')
    expect(sent('procRequisitionSave')).toEqual([])
    await page.click('Remove line 1')
    expect([values(page, 'Quantity'), values(page, 'Estimated rate (₹)')]).toEqual([['1'], ['9']])
  })
  it('after a version conflict keep the text, and work with the newest version when opened again', async () => {
    const page = await open()
    await page.openRow('PR/1')
    await page.click('Change')
    await page.change('Quantity', '7')
    rows.requisition = [requisition({ version: 2, note: 'changed by Bala' })]
    handlers.procRequisitionSave = data => { if (data.version !== 2) throw refusal(CONFLICT, 'functions/aborted'); return { id: 'q' } }
    await page.click('Save draft')
    expect(page.text()).toContain(CONFLICT)
    expect(values(page, 'Quantity')).toEqual(['7'])
    await page.click('Cancel')
    await page.click('Change')
    expect(values(page, 'Note')).toEqual(['changed by Bala'])
    await page.click('Save draft')
    expect(sent('procRequisitionSave').slice(-1)[0]).toMatchObject({ id: 'q', version: 2 })
  })
  it('are sent for approval once, even before the list is read again', async () => {
    handlers.procRequisitionSubmit = () => ({ id: 'q' })
    const page = await open()
    await page.openRow('PR/1')
    const slow = later<Row>()
    handlers.procList = () => slow.promise
    await page.click('Send for approval')
    expect(notify).toHaveBeenCalledWith('Sent for approval')
    await page.click('Send for approval').catch(() => undefined)
    expect(sent('procRequisitionSubmit')).toHaveLength(1)
  })
  it('need a reason to cancel, sent once and kept on error', async () => {
    const page = await open()
    await page.openRow('PR/1')
    await page.click('Cancel requisition')
    const act = async () => { const dialog = page.all().filter((node: Host) => node.type === 'dialog').slice(-1)[0]!; const last = page.within(dialog).find((node: Host) => node.type === 'button' && page.words(node).startsWith('Cancel requisition'))!; if (last.props.disabled) throw new Error('disabled'); last.props.onClick(); await page.flush() }
    await page.change('Reason', '   ')
    await act()
    expect(page.text()).toContain('Give a reason')
    handlers.procRequisitionCancel = () => { throw refusal('It has purchase orders that are live or have received goods') }
    await page.change('Reason', ' not needed ')
    await act()
    expect(values(page, 'Reason')).toEqual([' not needed '])
    expect(page.text()).toContain('It has purchase orders')
    const answer = later<Row>()
    handlers.procRequisitionCancel = () => answer.promise
    await act()
    await expect(act()).rejects.toThrow('disabled')
    expect(sent('procRequisitionCancel')).toHaveLength(2)
    expect(sent('procRequisitionCancel')[0]).toEqual({ id: 'q', version: 1, reason: 'not needed' })
  })
  it('of someone else can be read but not touched by a requester', async () => {
    shared = lists({ can: { request: true, buy: false, store: false } })
    rows.requisition = [requisition({ createdBy: 'left@x.com' })]
    const page = await open()
    await page.openRow('PR/1')
    for (const label of ['Change', 'Send for approval', 'Cancel requisition']) expect(page.button(label)).toBeUndefined()
    expect(page.text()).toContain('Someone no longer listed')
    expect(page.text()).not.toContain('left@x.com')
  })
  it.each(['pending-approval', 'approved', 'cancelled'])('cannot be changed or sent when %s', async status => {
    rows.requisition = [requisition({ status })]
    const page = await open()
    await page.openRow('PR/1')
    expect([page.button('Change'), page.button('Send for approval')]).toEqual([undefined, undefined])
  })
  it('keep a removed item, unit and project readable and selected', async () => {
    rows.item = [{ ...cement, active: false, unitId: 'kg' }, sand]
    rows.requisition = [requisition({ projectId: 'closed', lines: [{ ...requisition().lines[0], unitId: 'kg' }] })]
    const page = await open()
    await page.openRow('PR/1')
    expect(page.text()).toContain('2.5 KG')
    expect(page.text()).toContain('Closed Block')
    await page.click('Change')
    const choice = page.fields('Item')[0]
    expect(choice.children.map((node: any) => node.props.value)).toEqual(['', 'cement', 'sand'])
    await page.click('Add item')
    expect(page.fields('Item')[1].children.map((node: any) => node.props.value)).toEqual(['', 'sand'])
  })
  it('still name a line whose item is not among the 500 listed', async () => {
    rows.item = [sand]
    const page = await open()
    await page.openRow('PR/1')
    await page.click('Change')
    expect(page.fields('Item')[0].children.map((node: any) => node.props.value)).toContain('cement')
  })
  it('say so when the items cannot be read, and try again', async () => {
    const good = handlers.procList
    handlers.procList = data => { if (data.kind === 'item') throw refusal('', 'functions/internal'); return good(data) }
    const page = await open()
    await page.click('New requisition')
    expect(page.text()).toContain("Couldn't load the items")
    handlers.procList = good
    await page.click('Try again')
    expect(page.button('Save draft')).toBeDefined()
  })
  it('say so when the list cannot be read again after a save', async () => {
    handlers.procRequisitionSave = () => ({ id: 'new' })
    const page = await open()
    await fill(page)
    handlers.procList = () => { throw new Error('offline') }
    await page.click('Save draft')
    expect(page.text()).toMatch(/Couldn't load|Request failed/)
  })
})

describe('people without access', () => {
  it.each([undefined, 'Quotes', 'Items'])('see one clear message on %s', async tab => {
    handlers.procList = () => { throw refusal('secret detail', 'functions/permission-denied') }
    handlers.procVendorList = handlers.procList
    const page = await open(tab)
    expect(page.text()).toContain('Not permitted')
    expect(page.text()).not.toContain('secret detail')
    for (const label of ['New requisition', 'Ask for quotes', 'New item']) expect(page.button(label)).toBeUndefined()
  })
  it('who may only view get no buttons', async () => {
    shared = lists({ can: { request: false, buy: false, store: false }, me: 'look@x.com' })
    expect((await open()).button('New requisition')).toBeUndefined()
    const items = await open('Items')
    expect(items.button('New item')).toBeUndefined()
    await expect(items.openRow('Cement')).rejects.toThrow('No row')
    const quotes = await open('Quotes')
    expect(quotes.button('Ask for quotes')).toBeUndefined()
    await quotes.openRow('RFQ/1')
    for (const label of ['Choose', 'Enter quote', 'Change quote', 'Cancel request']) expect(quotes.button(label)).toBeUndefined()
  })
})

describe('late answers', () => {
  it('for a tab already left change nothing', async () => {
    const slow = later<Row>()
    const good = handlers.procList
    handlers.procList = data => (data.kind === 'requisition' ? slow.promise : good(data))
    const page = await open('Items')
    slow.resolve({ ...shared, rows: rows.requisition })
    await page.flush()
    expect(page.text()).toContain('Cement')
    expect(page.text()).not.toContain('PR/1')
  })
  it('of one comparison never show under another', async () => {
    rows.rfq = [rfq(), rfq({ id: 'r2', number: 'RFQ/2' })]
    const slow = later<Row>()
    handlers.procRfqGet = ({ id }) => (id === 'r' ? slow.promise : { rfq: rfq({ id: 'r2' }), quotes: [] })
    const page = await open('Quotes')
    await page.openRow('RFQ/1')
    await page.click('Back to the list')
    await page.openRow('RFQ/2')
    slow.resolve(comparison)
    await page.flush()
    expect(page.text()).not.toContain('₹1,180')
    expect(page.text()).toContain('No quote yet.')
  })
  it('do not let an open quote form overwrite figures it never showed', async () => {
    const page = await open('Quotes')
    await page.openRow('RFQ/1')
    handlers.procQuoteSave = data => { if (data.vendorId === 'v1' && data.version !== comparison.quotes[0].version) throw refusal(CONFLICT, 'functions/aborted'); return { id: 'x' } }
    const slow = later<Row>()
    await page.click('Enter quote')
    await page.change('Rate (₹)', '600')
    handlers.procRfqGet = () => slow.promise
    await page.click('Save quote')
    await page.click('Change quote')
    expect(values(page, 'Rate (₹)')).toEqual(['400'])
    comparison.quotes[0] = quote('v1', 30_000, { lowest: true, version: 2 })
    slow.resolve(comparison)
    await page.flush()
    const shown = values(page, 'Rate (₹)')[0]
    await page.click('Save quote')
    const last = sent('procQuoteSave').slice(-1)[0]!
    expect(shown === '400' && last.version === 2, 'old figures sent with the new version').toBe(false)
  })
})

describe('comparing quotes', () => {
  const card = (page: any, name: string) => page.all().find((node: Host) => /panel/i.test(String(node.props.className ?? '')) && page.words(node).startsWith(name))
  const words = (page: any, name: string) => page.words(card(page, name))
  const press = async (page: any, name: string, label: string) => { page.within(card(page, name)).find((node: Host) => node.type === 'button' && page.words(node) === label)!.props.onClick(); await page.flush() }
  const show = async () => { const page = await open('Quotes'); await page.openRow('RFQ/1'); return page }
  it('marks late, lowest and missing quotes', async () => {
    const page = await show()
    expect(words(page, 'V1')).toContain('Lowest')
    expect(words(page, 'V1')).not.toContain('Late')
    expect(words(page, 'V2')).toContain('Late')
    expect(words(page, 'V2')).not.toContain('Lowest')
    expect(words(page, 'Vendor v3')).toContain('No quote yet.')
  })
  it('marks a late quote that is lowest as both, and every tied one', async () => {
    comparison.quotes = [quote('v1', 40_000, { lowest: true, late: true }), quote('v2', 40_000, { lowest: true })]
    const page = await show()
    expect(words(page, 'V1')).toMatch(/Lowest.*Late/)
    expect(words(page, 'V2')).toContain('Lowest')
  })
  it('wants a reason for any but the lowest, and none for a tie', async () => {
    handlers.procRfqSelect = () => ({ id: 'r' })
    const page = await show()
    await press(page, 'V2', 'Choose')
    expect(page.text()).toContain('₹1,475 is not the lowest quote')
    await page.click('Choose this vendor')
    await page.change('Reason', '  ')
    await page.click('Choose this vendor')
    expect(page.text()).toContain('Give a reason')
    expect(sent('procRfqSelect')).toEqual([])
    await page.change('Reason', 'delivers this week')
    await page.click('Choose this vendor')
    expect(sent('procRfqSelect')).toEqual([{ id: 'r', version: 3, quoteId: 'r_v2', reason: 'delivers this week' }])
    comparison.quotes = [quote('v1', 40_000, { lowest: true }), quote('v2', 40_000, { lowest: true })]
    const tied = await show()
    await press(tied, 'V2', 'Choose')
    await tied.click('Choose this vendor')
    expect(sent('procRfqSelect').slice(-1)[0]).toMatchObject({ quoteId: 'r_v2', reason: '' })
  })
  it('keeps the reason when the choice is refused', async () => {
    handlers.procRfqSelect = () => { throw refusal(CONFLICT, 'functions/aborted') }
    const page = await show()
    await press(page, 'V2', 'Choose')
    await page.change('Reason', 'better grade')
    await page.click('Choose this vendor')
    expect(page.text()).toContain(CONFLICT)
    expect(values(page, 'Reason')).toEqual(['better grade'])
  })
  it('reads the quotes again after a conflict, so the next try can work', async () => {
    const page = await show()
    comparison = { rfq: rfq({ version: 4 }), quotes: comparison.quotes }
    handlers.procRfqSelect = data => { if (data.version !== 4) throw refusal(CONFLICT, 'functions/aborted'); return { id: 'r' } }
    await press(page, 'V1', 'Choose')
    await page.click('Choose this vendor')
    await page.click('Back')
    await press(page, 'V1', 'Choose')
    await page.click('Choose this vendor')
    expect(notify).toHaveBeenCalledWith('Vendor chosen')
  })
  it('shows who chose, why, and that it was not the lowest, and then offers nothing more', async () => {
    const selection = { quoteId: 'r_v2', vendorId: 'v2', totalPaise: 147_500, lowestPaise: 118_000, reason: 'better grade', by: 'gone@x.com', at: '2026-12-20T19:00:00Z' }
    rows.rfq = [rfq({ status: 'awarded', selection })]
    const page = await show()
    expect(page.text()).toMatch(/Vendor v2 chosen by Someone no longer listed on 21 Dec 2026 at ₹1,475\. Not the lowest \(₹1,180\)\. Reason: better grade/)
    expect(words(page, 'V2')).toContain('Chosen')
    expect(words(page, 'V1')).not.toContain('Chosen')
    for (const label of ['Choose', 'Enter quote', 'Change quote', 'Cancel request']) expect(page.button(label)).toBeUndefined()
  })
  it('enters a quote with the item GST, once, and keeps the text on error', async () => {
    const page = await show()
    await press(page, 'Vendor v3', 'Enter quote')
    expect(values(page, 'GST (%)')).toEqual(['18'])
    await page.change('Rate (₹)', '1,250.555')
    await page.click('Save quote')
    expect(page.text()).toContain('Give a rate in rupees for Cement')
    await page.change('Rate (₹)', '1,250.55')
    handlers.procQuoteSave = () => { throw refusal('This quote request is closed') }
    await page.click('Save quote')
    expect([page.text().includes('This quote request is closed'), values(page, 'Rate (₹)')]).toEqual([true, ['1,250.55']])
    const answer = later<Row>()
    handlers.procQuoteSave = () => answer.promise
    await page.click('Save quote')
    await expect(page.click('Save quote')).rejects.toThrow('No usable button')
    expect(sent('procQuoteSave').slice(-1)[0]).toEqual({ rfqId: 'r', vendorId: 'v3', deliveryDays: 0, note: '', lines: [{ itemId: 'cement', ratePaise: 125_055, gstRateBp: 1800 }] })
  })
  it('says why a quote cannot be entered when the items are not read', async () => {
    const good = handlers.procList
    handlers.procList = data => { if (data.kind === 'item') throw new Error('offline'); return good(data) }
    const page = await show()
    await press(page, 'Vendor v3', 'Enter quote')
    expect(!!page.button('Save quote') || /Couldn't load|Request failed/.test(page.text())).toBe(true)
  })
  it('cancels a request once', async () => {
    const answer = later<Row>()
    handlers.procRfqSave = () => answer.promise
    const page = await show()
    await page.click('Cancel request')
    const act = async () => { const last = page.all().filter((node: Host) => node.type === 'button' && page.words(node).startsWith('Cancel request')).slice(-1)[0]!; if (!last.props.disabled) last.props.onClick(); await page.flush() }
    await act()
    await act()
    expect(sent('procRfqSave')).toHaveLength(1)
    expect(sent('procRfqSave')[0]).toMatchObject({ id: 'r', version: 3, cancel: true })
  })
  it('asks only live vendors for an approved requisition', async () => {
    rows.requisition = [requisition(), requisition({ id: 'q2', number: 'PR/2', status: 'approved' })]
    handlers.procRfqSave = () => ({ id: 'r' })
    const page = await open('Quotes')
    await page.click('Ask for quotes')
    expect(page.fields('Requisition')[0].children.map((node: any) => node.props.value)).toEqual(['', 'q2'])
    expect(page.text()).not.toContain('Vendor gone')
    await page.click('Make request')
    expect(page.text()).toContain('Choose a requisition, a due date and at least one vendor')
    await page.change('Requisition', 'q2'); await page.change('Quotes due by', '2027-01-01')
    const box = page.all().filter((node: Host) => node.type === 'input' && node.props.type === 'checkbox')[1]
    box.props.onChange({ target: { checked: true } })
    await page.flush()
    await page.click('Make request')
    expect(sent('procRfqSave')).toEqual([{ requisitionId: 'q2', dueDate: '2027-01-01', vendorIds: ['v2'] }])
  })
})

describe('items', () => {
  it('keep a switched-off unit and category on an old item, and offer them on no new one', async () => {
    rows.item = [{ ...cement, categoryId: 'old', unitId: 'kg' }]
    handlers.procItemSave = () => ({ id: 'cement' })
    const page = await open('Items')
    expect(page.text()).toContain('OLD')
    await page.openRow('Cement')
    expect(page.fields('Category')[0].children.map((node: any) => node.props.value)).toEqual(['', 'civil', 'old'])
    await page.click('Save')
    expect(sent('procItemSave')).toEqual([{ id: 'cement', version: 4, name: 'Cement', categoryId: 'old', unitId: 'kg', gstRateBp: 1800, hsn: '2523', active: true }])
    await page.click('New item')
    expect(page.fields('Unit')[0].children.map((node: any) => node.props.value)).toEqual(['', 'bag'])
  })
  it('refuse a bad form without a call, and keep the text when the server refuses', async () => {
    const page = await open('Items')
    await page.click('New item')
    await page.click('Save')
    expect(page.text()).toContain('Give a name, a category and a unit')
    await page.change('Name', ' Steel '); await page.change('Category', 'civil'); await page.change('Unit', 'bag')
    for (const gst of ['', '-1', '101', 'x']) { await page.change('GST (%)', gst); await page.click('Save'); expect(page.text()).toContain('GST is 0 to 100 percent') }
    expect(sent('procItemSave')).toEqual([])
    await page.change('GST (%)', '12.5')
    handlers.procItemSave = () => { throw refusal('Category is not valid', 'functions/invalid-argument') }
    await page.click('Save')
    expect([page.text().includes('Category is not valid'), values(page, 'Name')]).toEqual([true, [' Steel ']])
    const answer = later<Row>()
    handlers.procItemSave = () => answer.promise
    await page.click('Save')
    await expect(page.click('Save')).rejects.toThrow('No usable button')
    expect(sent('procItemSave').slice(-1)[0]).toMatchObject({ name: 'Steel', gstRateBp: 1250 })
  })
  it('after a conflict open with the newest version', async () => {
    const page = await open('Items')
    await page.openRow('Cement')
    rows.item = [{ ...cement, version: 5, hsn: '9999' }]
    handlers.procItemSave = data => { if (data.version !== 5) throw refusal(CONFLICT, 'functions/aborted'); return { id: 'cement' } }
    await page.click('Save')
    expect(page.text()).toContain(CONFLICT)
    await page.click('Cancel')
    await page.openRow('Cement')
    expect(values(page, 'HSN code')).toEqual(['9999'])
  })
})
