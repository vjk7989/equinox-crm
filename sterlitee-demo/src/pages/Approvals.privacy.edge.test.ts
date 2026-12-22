// R7: the erase request in the Approvals inbox: who is offered it, what they see before deciding, and deciding twice.
import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ call: vi.fn(), approvals: [] as any[], listeners: [] as { filter: any[]; tell: () => void }[] }))
vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: { uid: 'u1' } }, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
// The inbox queries are answered by their own filter, as Firestore does.
vi.mock('firebase/firestore', async original => ({
  ...(await original<object>()),
  collection: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  query: (source: any, filter: any) => ({ ...source, filter }), where: (...filter: any[]) => filter, orderBy: () => ({}), limit: () => ({}), doc: () => ({}),
  onSnapshot: (target: any, next: any) => {
    const [field, op, value] = target.filter ?? []
    const tell = () => next({ docs: remote.approvals.filter(row => (op === 'array-contains' ? row[field]?.includes(value) : row[field] === value)).map(({ id, ...row }) => ({ id, data: () => row })), data: () => undefined })
    const entry = { filter: target.filter, tell }
    remote.listeners.push(entry)
    queueMicrotask(tell)
    return () => { remote.listeners = remote.listeners.filter(other => other !== entry) }
  },
}))
vi.mock('../ui/Dialog', async () => {
  const { createElement } = await import('react')
  return {
    Dialog: ({ title, children, footer, onClose }: any) => createElement('dialog', { title }, title, children, typeof footer === 'function' ? footer(onClose) : footer),
    ConfirmDialog: ({ title, body, confirmLabel, busy, onConfirm, onCancel }: any) => createElement('dialog', { title }, title, body, createElement('button', { onClick: onCancel }, 'Keep'), createElement('button', { onClick: onConfirm, disabled: busy }, `Confirm: ${confirmLabel}`)),
  }
})

const { ApprovalsPage } = await import('./Approvals')
const { DEFAULT_STATUSES } = await import('../crm/leadStatuses')
const { ROLES } = await import('../auth/roles')
const { CrmContext } = await import('../crm/context')
const { CrmSettingsContext, DEFAULT_CRM_SETTINGS } = await import('../crm/crmSettings')

type Row = Record<string, any>
type Host = { type: string; props: Row; children: (Host | string)[] }
type Instance = { hooks: any[]; effects: (() => void)[]; alive: boolean }

// The same small hook runner as src/privacy/privacyScreens.edge.test.ts, which cannot be imported without running its tests.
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

const ADMIN = 'two@x.com'
const ASKED = 'adm@x.com'
const roleOf = (id: string) => ROLES.find(role => role.id === id) ?? { ...ROLES[0], id, label: id }
const notify = vi.fn()
const show = async (email = ADMIN, roleId = 'admin', masked = false) => {
  const page = mount(createElement(CrmContext.Provider, { value: { role: roleOf(roleId), user: { email, name: email }, notify, statuses: DEFAULT_STATUSES } as any },
    createElement(CrmSettingsContext.Provider, { value: { ...DEFAULT_CRM_SETTINGS, security: { ...DEFAULT_CRM_SETTINGS.security, maskedRoles: masked ? [roleId] : [] } } as any }, createElement(ApprovalsPage))))
  await page.flush()
  return page
}
const approval = (extra: Row = {}) => ({
  id: 'A1', type: 'privacy-erase', subjectId: 'E1', amount: 0, requestedAmount: 0, requestedBy: ASKED, status: 'pending', approverEmails: [], approverRoles: ['admin'],
  steps: [{ approver: { kind: 'role', role: 'admin' }, status: 'pending' }], log: [{ at: 1, by: ASKED, action: 'submit', note: 'Erase personal details (90xxxxxx01). Cannot be undone.' }], ...extra,
})
const detail = (extra: Row = {}) => ({ id: 'E1', status: 'pending', looked: '90xxxxxx01', reason: 'Asked by letter', requestedBy: ASKED, leftOut: ['Ravi Kumar'], kept: ['crm_bookings/B1'], keptReasons: { 'crm_bookings/B1': 'A booking is a finance record, even when cancelled.' }, records: [{ collection: 'crm_leads', id: 'L1', fields: ['name', 'phone'], name: 'Asha Rao' }], ...extra })
const sent = (name: string) => remote.call.mock.calls.filter(([called]) => called === name).map(([, data]) => data)
const answer = (answers: Record<string, (data: any) => any>) => remote.call.mockImplementation(async (name: string, data: any) => ({ data: (await answers[name]?.(data)) ?? {} }))
const refusal = (message: string, code = 'functions/failed-precondition') => Object.assign(new Error(message), { code })
const push = async (page: Awaited<ReturnType<typeof show>>, rows: Row[]) => { remote.approvals = rows; remote.listeners.forEach(({ tell }) => tell()); await page.flush() }

beforeEach(() => {
  vi.stubGlobal('location', { hash: '' })
  notify.mockReset()
  remote.call.mockReset()
  remote.listeners = []
  remote.approvals = [approval()]
  answer({ privacyRequestGet: () => detail(), crmApprovalDecide: () => ({ id: 'A1', status: 'approved' }) })
})

describe('who is offered an erase request', () => {
  it('another admin sees the exact list, who is left alone and what is kept, before the buttons', async () => {
    const page = await show()
    expect(sent('privacyRequestGet')).toEqual([{ id: 'E1' }])
    const text = page.text()
    for (const shown of ['Erase personal details', 'Asha Rao', 'Ravi Kumar', 'A booking is a finance record', 'Asked by letter']) expect(text).toContain(shown)
    expect(text.indexOf('Asha Rao')).toBeLessThan(text.lastIndexOf('Approve'))
    expect(page.button('Approve a lower amount')).toBeUndefined()
    expect(page.button('Erase now')).toBeUndefined()
  })
  it.each(['manager', 'executive', 'hr', 'accounts'])('a %s who did not ask is shown nothing and asks the server for nothing', async role => {
    const page = await show('m@x.com', role)
    expect(page.text()).toContain('Waiting for me (0)')
    expect(sent('privacyRequestGet')).toEqual([])
    expect(page.button('Approve')).toBeUndefined()
  })
  it('the person who asked follows it under My requests, without decision buttons', async () => {
    const page = await show(ASKED, 'privacy')
    expect(page.text()).toContain('Waiting for me (0)')
    await page.click('My requests (1)')
    expect(page.text()).toContain('Asha Rao')
    expect(page.button('Approve')).toBeUndefined()
    expect(page.button('Reject')).toBeUndefined()
  })
  it('a role an admin put in the chain is offered it; an admin outside that chain is not', async () => {
    remote.approvals = [approval({ approverRoles: ['manager'] })]
    expect((await show('m@x.com', 'manager')).button('Approve')).toBeDefined()
    expect((await show()).text()).toContain('Waiting for me (0)')
  })
  it('a refused detail says so and never shows a name', async () => {
    answer({ privacyRequestGet: () => { throw refusal('Not permitted', 'functions/permission-denied') } })
    const page = await show()
    expect(page.text()).not.toContain('Asha')
    expect(page.text()).not.toContain('Loading')
  })
  it('other kinds of approval do not ask for an erase list', async () => {
    remote.approvals = [approval({ type: 'discount', amount: 100, requestedAmount: 100 }), approval({ id: 'A2', type: 'partner' })]
    await show()
    expect(sent('privacyRequestGet')).toEqual([])
  })
})

describe('deciding it', () => {
  it('approves once, with a confirmation, and leaves the inbox when the server says so', async () => {
    const page = await show()
    await page.click('Approve')
    expect(sent('crmApprovalDecide')).toEqual([])
    await page.click('Confirm: Approve')
    expect(sent('crmApprovalDecide')).toEqual([{ id: 'A1', decision: 'approve' }])
    expect(sent('privacyEraseRun')).toEqual([])
    await push(page, [approval({ status: 'approved', approverRoles: [] })])
    expect(page.text()).toContain('Waiting for me (0)')
    expect(page.button('Approve')).toBeUndefined()
  })
  it('two presses send one decision', async () => {
    let finish!: (value: Row) => void
    answer({ privacyRequestGet: () => detail(), crmApprovalDecide: () => new Promise(resolve => { finish = resolve }) })
    const page = await show()
    await page.click('Approve')
    const confirm = page.button('Confirm: Approve')!
    confirm.props.onClick(); confirm.props.onClick()
    await page.flush()
    expect(sent('crmApprovalDecide')).toHaveLength(1)
    expect(page.button('Approve')!.props.disabled).toBe(true)
    expect(page.button('Reject')!.props.disabled).toBe(true)
    finish({ id: 'A1' })
    await page.flush()
    expect(notify).toHaveBeenCalledTimes(1)
  })
  it.each(['This approval is already closed', 'Someone else must approve an erase request', 'The records have changed since the request. Reject it and ask again.'])('a refusal is shown in the server\'s words and not reported as approved: %s', async message => {
    answer({ privacyRequestGet: () => detail(), crmApprovalDecide: () => { throw refusal(message) } })
    const page = await show()
    await page.click('Approve')
    await page.click('Confirm: Approve')
    expect(page.text()).toContain(message)
    expect(notify).not.toHaveBeenCalled()
  })
  it('rejecting needs a reason', async () => {
    const page = await show()
    await page.click('Reject')
    await page.click('Confirm: Reject request')
    expect(sent('crmApprovalDecide')).toEqual([])
    await page.change('Reason (required)', 'Not the right person')
    await page.click('Confirm: Reject request')
    expect(sent('crmApprovalDecide')).toEqual([{ id: 'A1', decision: 'reject', note: 'Not the right person' }])
  })
  it('two requests waiting are decided one by one, each with its own list', async () => {
    remote.approvals = [approval(), approval({ id: 'A2', subjectId: 'E2' })]
    answer({ privacyRequestGet: ({ id }) => detail({ id, records: [{ collection: 'crm_leads', id: `lead-${id}`, fields: ['name'], name: `Person ${id}` }] }), crmApprovalDecide: () => ({}) })
    const page = await show()
    expect(page.text()).toContain('Person E1')
    expect(page.text()).toContain('Person E2')
    await push(page, [approval({ status: 'rejected', approverRoles: [] }), approval({ id: 'A2', subjectId: 'E2' })])
    expect(page.text()).not.toContain('Person E1')
    await page.click('Approve')
    await page.click('Confirm: Approve')
    expect(sent('crmApprovalDecide')).toEqual([{ id: 'A2', decision: 'approve' }])
  })
  it('once decided, the requester\'s open card does not go on saying it waits for approval', async () => {
    const page = await show(ASKED, 'privacy')
    await page.click('My requests (1)')
    expect(page.text()).toContain('Waiting for approval')
    answer({ privacyRequestGet: () => detail({ status: 'approved' }) })
    await push(page, [approval({ status: 'approved', approverRoles: [] })])
    expect(page.text()).not.toContain('Waiting for approval')
  })
  it('hides numbers inside names from a role that may not see them', async () => {
    answer({ privacyRequestGet: () => detail({ records: [{ collection: 'crm_leads', id: 'L1', fields: ['name'], name: 'Caller 9000000001' }], leftOut: ['Caller 9000000002'] }) })
    remote.approvals = [approval({ approverRoles: ['manager'] })]
    const page = await show('m@x.com', 'manager', true)
    expect(page.text()).toContain('Left alone')
    expect(page.text()).not.toMatch(/900000000[12]/)
  })
})

describe('approving only what is on screen', () => {
  const TICK = ' I accept'
  const merged = [{ id: 'm1', name: 'Ravi Kumar', on: '2026-03-03T06:00:00.000Z' }]
  const later = () => { let arrive!: (value: Row) => void; let fail!: (error: Error) => void; const promise = new Promise<Row>((yes, no) => { arrive = yes; fail = no }); return { promise, arrive, fail } }
  const usable = (page: Awaited<ReturnType<typeof show>>) => page.button('Approve')!.props.disabled !== true

  it('a slow list: Approve waits for it, Reject does not', async () => {
    const slow = later()
    answer({ privacyRequestGet: () => slow.promise, crmApprovalDecide: () => ({}) })
    const page = await show()
    expect(usable(page)).toBe(false)
    expect(page.button('Reject')!.props.disabled).toBeFalsy()
    slow.arrive(detail({ version: 'v1' }))
    await page.flush()
    expect(usable(page)).toBe(true)
  })
  it('a failed list: Approve stays off until Retry brings it', async () => {
    answer({ privacyRequestGet: () => { throw refusal('No connection') } })
    const page = await show()
    expect(usable(page)).toBe(false)
    await page.click('Retry')
    expect(usable(page)).toBe(false)
    answer({ privacyRequestGet: () => detail({ version: 'v1' }) })
    await page.click('Retry')
    expect(usable(page)).toBe(true)
    expect(page.text()).not.toContain('No connection')
  })
  it('an older answer that arrives after a newer one is ignored', async () => {
    const [first, second] = [later(), later()]
    answer({ privacyRequestGet: () => detail({ version: 'v0' }), crmApprovalDecide: () => ({}) })
    const page = await show()
    const waiting = [first, second]
    answer({ privacyRequestGet: () => waiting.shift()!.promise, crmApprovalDecide: () => ({}) })
    await page.click('Refresh'); await page.click('Refresh')
    second.arrive(detail({ version: 'v2', records: [{ collection: 'crm_leads', id: 'L1', fields: ['name'], name: 'Newest' }] }))
    await page.flush()
    first.arrive(detail({ version: 'v1', records: [{ collection: 'crm_leads', id: 'L1', fields: ['name'], name: 'Older' }] }))
    await page.flush()
    expect(page.text()).toContain('Newest')
    expect(page.text()).not.toContain('Older')
    await page.click('Approve'); await page.click('Confirm: Approve')
    expect(sent('crmApprovalDecide')).toEqual([{ id: 'A1', decision: 'approve', listSeen: 'v2' }])
  })
  it('the list changes while the card is open: refused, then Refresh shows the new one and asks for the tick again', async () => {
    let version = 'v1'
    const stale = 'Approve from the card, with the list to be erased on screen. If it is, press Refresh and read it again.'
    answer({ privacyRequestGet: () => detail({ version, mergedBefore: merged }), crmApprovalDecide: ({ listSeen }) => { if (listSeen !== version) throw refusal(stale); return {} } })
    const page = await show()
    await page.change(TICK, true)
    version = 'v2'
    await page.click('Approve'); await page.click('Confirm: Approve')
    expect(page.text()).toContain(stale)
    expect(notify).not.toHaveBeenCalled()
    await page.click('Keep')
    await page.click('Refresh')
    expect(page.field(TICK)!.props.checked).toBe(false)
    expect(usable(page)).toBe(false)
    await page.change(TICK, true)
    await page.click('Approve'); await page.click('Confirm: Approve')
    expect(sent('crmApprovalDecide').map(({ listSeen }: Row) => listSeen)).toEqual(['v1', 'v2'])
    expect(notify).toHaveBeenCalledTimes(1)
  })
  it('a list that failed to refresh cannot be approved, though the old one still shows', async () => {
    answer({ privacyRequestGet: () => detail({ version: 'v1', mergedBefore: merged }) })
    const page = await show()
    await page.change(TICK, true)
    answer({ privacyRequestGet: () => { throw refusal('No connection') } })
    await page.click('Refresh')
    expect(page.text()).toContain('No connection')
    expect(usable(page)).toBe(false)
    await page.change(TICK, true)
    expect(usable(page)).toBe(false)
  })
  it('two cards: the tick and the list of one do nothing for the other', async () => {
    remote.approvals = [approval(), approval({ id: 'A2', subjectId: 'E2' })]
    const slow = later()
    answer({ privacyRequestGet: ({ id }) => (id === 'E1' ? detail({ version: 'v1', mergedBefore: merged }) : slow.promise), crmApprovalDecide: () => ({}) })
    const page = await show()
    const states = () => page.all().filter(host => host.type === 'button' && host.children[0] === 'Approve').map(host => host.props.disabled === true)
    expect(states()).toEqual([true, true])
    await page.change(TICK, true)
    expect(states()).toEqual([false, true])
    slow.arrive(detail({ id: 'E2', version: 'v9', mergedBefore: merged }))
    await page.flush()
    expect(states()).toEqual([false, true])
  })
  it('the requester sees the warning but no tick; a settled request shows neither', async () => {
    answer({ privacyRequestGet: () => detail({ version: 'v1', mergedBefore: merged }) })
    const page = await show(ASKED, 'privacy')
    await page.click('My requests (1)')
    expect(page.text()).toContain('Ravi Kumar')
    expect(page.field(TICK)).toBeUndefined()
    answer({ privacyRequestGet: () => detail({ status: 'rejected', mergedBefore: merged, records: [] }) })
    await push(page, [approval({ status: 'rejected', approverRoles: [] })])
    expect(page.text()).not.toContain('merged into')
  })
  it('hides a number inside a merged person\'s name from a role that may not see it', async () => {
    remote.approvals = [approval({ approverRoles: ['manager'] })]
    answer({ privacyRequestGet: () => detail({ version: 'v1', mergedBefore: [{ id: 'm1', name: 'Caller 9000000002', on: '' }] }) })
    expect((await show('m@x.com', 'manager', true)).text()).not.toContain('9000000002')
  })
})
