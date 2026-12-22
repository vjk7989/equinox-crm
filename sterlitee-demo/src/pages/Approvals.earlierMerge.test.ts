// R7: leads merged in before merges noted what they brought have to be accepted on the card before approving.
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

describe('an earlier merge on the card', () => {
  const TICK = ' I accept that their history is erased too'
  const merged = [{ id: 'old', name: 'Ravi Kumar', on: '2026-03-03T06:00:00.000Z' }, { id: 'older', name: '', on: '' }]

  it('says who was merged in, and approves only once that is ticked', async () => {
    answer({ privacyRequestGet: () => detail({ mergedBefore: merged, version: 'v1' }), crmApprovalDecide: () => ({ id: 'A1', status: 'approved' }) })
    const page = await show()
    expect(page.text()).toContain("2 leads were merged into this person's lead before merges noted what they brought: Ravi Kumar (3 Mar 2026), name not known (date not known). Their history will be erased too")
    expect(page.button('Approve')?.props.disabled).toBe(true)
    await page.change(TICK, true)
    await page.click('Approve')
    await page.click('Confirm: Approve')
    expect(sent('crmApprovalDecide')).toEqual([{ id: 'A1', decision: 'approve', listSeen: 'v1', historyAccepted: true }])
  })

  it('unticking takes Approve away again, and rejecting needs no tick', async () => {
    answer({ privacyRequestGet: () => detail({ mergedBefore: merged, version: 'v1' }), crmApprovalDecide: () => ({ id: 'A1', status: 'rejected' }) })
    const page = await show()
    await page.change(TICK, true)
    await page.change(TICK, false)
    expect(page.button('Approve')?.props.disabled).toBe(true)
    await page.click('Reject')
    await page.change('Reason (required)', 'Not the right person')
    await page.click('Confirm: Reject request')
    expect(sent('crmApprovalDecide')).toEqual([{ id: 'A1', decision: 'reject', note: 'Not the right person' }])
  })

  it('approves nothing while the list is loading or has failed to load, and offers to try again', async () => {
    let arrive: (value: unknown) => void = () => {}
    answer({ privacyRequestGet: () => new Promise(resolve => { arrive = resolve }) })
    const page = await show()
    expect(page.button('Approve')?.props.disabled).toBe(true)
    arrive(detail({ version: 'v1' }))
    await page.flush()
    expect(page.button('Approve')?.props.disabled).toBe(false)
    answer({ privacyRequestGet: () => { throw refusal('No connection') } })
    await page.click('Refresh')
    expect(page.button('Approve')?.props.disabled).toBe(true)
  })

  it('offers Retry on a failed list, and says who and how much before approving', async () => {
    answer({ privacyRequestGet: () => { throw refusal('No connection') } })
    const page = await show()
    expect(page.button('Approve')?.props.disabled).toBe(true)
    answer({ privacyRequestGet: () => detail({ version: 'v1' }), crmApprovalDecide: () => ({ id: 'A1', status: 'approved' }) })
    await page.click('Retry')
    await page.click('Approve')
    expect(page.text()).toContain('Asha Rao, 90xxxxxx01: 1 lead will be erased. 1 record is kept. This cannot be undone.')
    await page.click('Confirm: Approve')
    expect(sent('crmApprovalDecide')).toEqual([{ id: 'A1', decision: 'approve', listSeen: 'v1' }])
  })

  it('heads the card with who was asked about, not the request id', async () => {
    remote.approvals = [approval({ log: [{ at: 1, by: ASKED, action: 'submit', note: 'Erase personal details (phone ending 3210). Cannot be undone. leads: 1 (name)' }] })]
    const page = await show()
    expect(page.text()).toContain('phone ending 3210')
    expect(page.text()).not.toContain('E1')
  })
})
