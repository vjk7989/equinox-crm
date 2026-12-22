import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ call: vi.fn(), approvals: [] as any[], listeners: [] as ((rows: any[]) => void)[] }))
vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: { uid: 'u1' } }, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
vi.mock('firebase/firestore', async original => ({
  ...(await original<object>()),
  collection: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  query: (source: any) => source, where: () => ({}), orderBy: () => ({}), limit: () => ({}), doc: () => ({}),
  onSnapshot: (_target: any, next: any) => {
    const tell = (rows: any[]) => next({ docs: rows.map(({ id, ...row }) => ({ id, data: () => row })), data: () => undefined })
    remote.listeners.push(tell)
    queueMicrotask(() => tell(remote.approvals))
    return () => { remote.listeners = remote.listeners.filter(other => other !== tell) }
  },
}))
vi.mock('../ui/Dialog', async () => {
  const { createElement } = await import('react')
  return {
    Dialog: ({ title, children, footer, onClose }: any) => createElement('dialog', { title }, title, children, typeof footer === 'function' ? footer(onClose) : footer),
    ConfirmDialog: ({ title, body, confirmLabel, onConfirm, onCancel }: any) => createElement('dialog', { title }, title, body, createElement('button', { onClick: onCancel }, 'Keep'), createElement('button', { onClick: onConfirm }, `Confirm: ${confirmLabel}`)),
  }
})

const { Privacy } = await import('./Privacy')
const { ErasePanel } = await import('./ErasePanel')
const { EraseDetail } = await import('./EraseDetail')
const { ConsentPanel } = await import('./ConsentPanel')
const { RetentionPanel } = await import('./RetentionPanel')
const { PrivacySettingsPanel } = await import('./PrivacySettingsPanel')
const { PermissionsSection } = await import('../pages/crmSettings/PermissionsSection')
const { sanitizePrivacy } = await import('../../functions/src/privacy/privacyLib')
const { DEFAULT_STATUSES } = await import('../crm/leadStatuses')
const { ROLES } = await import('../auth/roles')
const { CrmContext } = await import('../crm/context')
const { CrmSettingsContext, DEFAULT_CRM_SETTINGS } = await import('../crm/crmSettings')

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
const asha = 'asha@example.com'
const PHONE = '+91 90000 12345'
const HIDDEN_PHONE = '90000 12345'
const roles = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }, { id: 'executive', label: 'Executive' }]

type World = { role?: any; masked?: boolean }
const show = async (node: React.ReactElement, { role = admin, masked = false }: World = {}) => {
  const page = mount(createElement(CrmContext.Provider, { value: { role, statuses: DEFAULT_STATUSES } as any },
    createElement(CrmSettingsContext.Provider, { value: { ...DEFAULT_CRM_SETTINGS, security: { ...DEFAULT_CRM_SETTINGS.security, maskedRoles: masked ? [role.id] : [] } } as any }, node)))
  await page.flush()
  return page
}
const defer = <TValue,>() => {
  let resolve!: (value: TValue) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<TValue>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const refusal = (message: string, code = 'functions/failed-precondition', details?: Row) => Object.assign(new Error(message), { code, details })
const sent = (name: string) => remote.call.mock.calls.filter(([called]) => called === name).map(([, data]) => data)
const answer = (answers: Record<string, (data: any) => any>) => remote.call.mockImplementation(async (name: string, data: any) => ({ data: (await answers[name]?.(data)) ?? {} }))

beforeEach(() => {
  vi.stubGlobal('location', { hash: '' })
  remote.call.mockReset().mockResolvedValue({ data: {} })
  remote.approvals = []
  remote.listeners = []
})

const detail = (extra: Row = {}) => ({ id: 'E1', status: 'pending', looked: '90xxxxxx45', reason: 'Asked by letter', requestedBy: asha, leftOut: [], kept: [], records: [{ collection: 'crm_leads', id: 'L1', fields: ['name', 'phone'], name: 'Meena' }], ...extra })
const several = (people: string[]) => refusal(`Several people share this number or email. Choose who to include: ${people.join('; ')}`, 'functions/failed-precondition', { people })

describe('R7.1 find a person and ask to erase', () => {
  const open = async (answers: Record<string, (data: any) => any> = {}, world: World = {}) => {
    answer({ privacyFind: () => ({ records: [], more: false }), privacyRequestGet: () => detail(), privacyEraseRequest: () => ({ id: 'E1' }), ...answers })
    return show(createElement(ErasePanel, { email: asha, roleId: (world.role ?? admin).id }), world)
  }
  const ticks = (page: Awaited<ReturnType<typeof open>>) => page.all().filter(host => host.type === 'input' && host.props.type === 'checkbox')

  it('needs a phone or email and a reason; a name alone only searches', async () => {
    const page = await open()
    expect(page.button('Find')!.props.disabled).toBe(true)
    await page.change('Name', 'Meena')
    await page.change('Reason', 'Letter')
    expect(page.button('Find')!.props.disabled).toBe(false)
    expect(page.button('Ask for approval')!.props.disabled).toBe(true)
    await page.change('Phone', '9000012345')
    await page.change('Reason', '  ')
    expect(page.button('Ask for approval')!.props.disabled).toBe(true)
  })
  it('sends one request, erases nothing, and opens the exact list', async () => {
    const saving = defer<Row>()
    const page = await open({ privacyEraseRequest: () => saving.promise })
    await page.change('Phone', '9000012345')
    await page.change('Reason', 'Letter')
    await page.click('Ask for approval')
    await expect(page.click('Ask for approval')).rejects.toThrow()
    saving.resolve({ id: 'E1' })
    await page.flush()
    expect(sent('privacyEraseRequest')).toEqual([{ phone: '9000012345', email: '', reason: 'Letter' }])
    expect(sent('privacyEraseRun')).toEqual([])
    expect(page.text()).toContain('Waiting for approval')
    expect(page.button('Erase now')).toBeUndefined()
    expect(page.field('Phone')!.props.value).toBe('')
  })
  it('several people: nobody is ticked for you, and only the ticked ones are sent', async () => {
    const page = await open({ privacyEraseRequest: data => { if (!data.people) throw several(['Meena', 'Ravi']); return { id: 'E1' } } })
    await page.change('Phone', '9000012345')
    await page.change('Reason', 'Letter')
    await page.click('Ask for approval')
    expect(page.text()).toContain('Tick each person to erase')
    expect(ticks(page).map(tick => tick.props.checked)).toEqual([false, false])
    expect(page.button('Ask for approval')!.props.disabled).toBe(true)
    await page.change('Meena', true)
    await page.change('Meena', false)
    expect(page.button('Ask for approval')!.props.disabled).toBe(true)
    await page.change('Ravi', true)
    await page.click('Ask for approval')
    expect(sent('privacyEraseRequest')[1]).toEqual({ phone: '9000012345', email: '', reason: 'Letter', people: ['Ravi'] })
  })
  it('another number drops the people and ticks of the first', async () => {
    const page = await open({ privacyEraseRequest: data => { if (!data.people) throw several(['Meena', 'Ravi']); return { id: 'E1' } } })
    await page.change('Phone', '9000012345')
    await page.change('Reason', 'Letter')
    await page.click('Ask for approval')
    await page.change('Ravi', true)
    await page.change('Phone', '9000099999')
    expect(ticks(page)).toHaveLength(0)
    await page.click('Ask for approval')
    expect(sent('privacyEraseRequest')[1].people).toBeUndefined()
    expect(ticks(page).map(tick => tick.props.checked)).toEqual([false, false])
  })
  it('a late search answer is not shown under another number', async () => {
    const slow = defer<Row>()
    const page = await open({ privacyFind: () => slow.promise })
    await page.change('Phone', '9000012345')
    await page.click('Find')
    if (page.field('Phone')!.props.disabled) return
    await page.change('Phone', '9000099999')
    slow.resolve({ records: [{ collection: 'crm_leads', id: 'L1', name: 'Meena' }], more: false })
    await page.flush()
    expect(page.text()).not.toContain('Meena')
  })
  it('people who share the first number are not offered for the second', async () => {
    const slow = defer<Row>()
    const page = await open({ privacyEraseRequest: () => slow.promise })
    await page.change('Phone', '9000012345')
    await page.change('Reason', 'Letter')
    await page.click('Ask for approval')
    if (page.field('Phone')!.props.disabled) return
    await page.change('Phone', '9000099999')
    slow.reject(several(['Meena', 'Ravi']))
    await page.flush()
    expect(ticks(page)).toHaveLength(0)
  })
  it.each([
    'Cannot erase: there is an open booking; money is still due; there is an open legal case', 'Give the full phone number', 'No record with personal details to erase was found',
  ])('says why it is refused and keeps what was typed: %s', async message => {
    const page = await open({ privacyEraseRequest: () => { throw refusal(message) } })
    await page.change('Phone', '9000012345')
    await page.change('Reason', 'Letter')
    await page.click('Ask for approval')
    expect(page.text()).toContain(message)
    expect([page.field('Phone')!.props.value, page.field('Reason')!.props.value]).toEqual(['9000012345', 'Letter'])
    expect(sent('privacyRequestGet')).toEqual([])
  })
  it('shows nothing found, a cut list and a failed search in words', async () => {
    const page = await open()
    await page.change('Phone', '9000012345')
    await page.click('Find')
    expect(page.text()).toContain('No records found.')
    const more = await open({ privacyFind: () => ({ records: [{ collection: 'crm_visits', id: 'V1', name: '' }], more: true }) })
    await more.change('Phone', '9000012345')
    await more.click('Find')
    expect(more.text()).toMatch(/No name Site visits.*Only the first records are shown/)
    const failed = await open({ privacyFind: () => { throw refusal('internal', 'functions/internal') } })
    await failed.change('Phone', '9000012345')
    await failed.click('Find')
    expect(failed.text()).toContain('Request failed. Try again.')
    expect(failed.text()).not.toContain('No records found')
  })
  it('masks numbers in results, in the people to tick, and in a refusal that names them', async () => {
    const page = await open({
      privacyFind: () => ({ records: [{ collection: 'crm_leads', id: 'L1', name: PHONE }], more: false }),
      privacyEraseRequest: data => { throw data.people ? refusal(`Choose from: ${PHONE}; Ravi K`, 'functions/invalid-argument') : several([PHONE, 'Ravi']) },
    }, { role: manager, masked: true })
    await page.change('Email', 'shared@example.com')
    await page.change('Reason', 'Letter')
    await page.click('Find')
    await page.click('Ask for approval')
    expect(ticks(page)).toHaveLength(2)
    expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
    await page.change('Ravi', true)
    await page.click('Ask for approval')
    expect(page.text()).toContain('Choose from')
    expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
  })
  it('two people who look the same once masked can still be told apart', async () => {
    const page = await open({ privacyEraseRequest: () => { throw several(['+91 90000 12345', '+91 90011 77745']) } }, { role: manager, masked: true })
    await page.change('Email', 'shared@example.com')
    await page.change('Reason', 'Letter')
    await page.click('Ask for approval')
    const labels = page.all().filter(host => host.type === 'label' && host.props.className === 'hr-check').map(host => host.children.filter(child => typeof child === 'string').join(''))
    expect(labels).toHaveLength(2)
    expect(new Set(labels).size).toBe(2)
  })
  it('a request approved while it is open can be carried out without leaving the page', async () => {
    let status = 'pending'
    const row = { id: 'A1', type: 'privacy-erase', subjectId: 'E1', requestedBy: asha, status, steps: [{ approver: { kind: 'role', role: 'admin' }, status }], approverEmails: [], approverRoles: ['admin'], log: [{ at: 1_790_000_000_000, by: asha, action: 'submit' }] }
    remote.approvals = [row]
    const page = await open({ privacyRequestGet: () => detail({ status }), privacyRequestList: () => ({ requests: [{ id: 'E1', status, looked: '90xxxxxx45', requestedBy: asha, requestedAt: '2026-12-22T04:00:00.000Z' }] }) })
    await page.click('Open')
    expect(page.text()).toContain('Waiting for approval')
    status = 'approved'
    remote.listeners.forEach(tell => tell([{ ...row, status, steps: [{ ...row.steps[0], status }] }]))
    await page.flush()
    await page.click('Open')
    expect(page.text()).toContain('Approved, not yet erased')
    expect(page.button('Erase now')).toBeDefined()
  })
})

describe('R7.1 what an erase request shows', () => {
  const open = async (get: () => any, { canRun = true, run, close, ...world }: World & { canRun?: boolean; run?: () => any; close?: () => any } = {}) => {
    answer({ privacyRequestGet: get, privacyEraseRun: () => run?.(), privacyEraseClose: () => close?.() })
    return show(createElement(EraseDetail, { id: 'E1', canRun }), world)
  }

  it('lists what goes, what stays and why, who is left out, and what is not covered', async () => {
    const text = (await open(() => detail({ leftOut: ['Ravi'], kept: ['crm_bookings/B1'], keptReasons: { 'crm_bookings/B1': 'A booking is a finance record and is kept.' }, records: [...detail().records, { collection: 'crm_leads', id: 'L2', fields: ['altPhone'], name: 'Sita', numberOnly: true }] }))).text()
    expect(text).toContain('Leads: 2')
    expect(text).toMatch(/Sita.*only the phone number/)
    expect(text).toMatch(/Bookings: 1 .*finance record/)
    expect(text).toMatch(/Left alone.*Ravi/)
    for (const missing of ['files', 'call recordings', 'Google Calendar', 'Telegram', 'mail already sent', 'providers']) expect(text).toContain(missing)
  })
  it('names the fields in words, not in codes', async () => {
    const text = (await open(() => detail({ records: [{ collection: 'crm_leads', id: 'L1', fields: ['name', 'altPhoneKey', 'lossReason'], name: 'Meena' }, { collection: 'crm_calls', id: 'C1', fields: ['customerNumber', 'recordingUrl'], name: 'Meena' }] }))).text()
    expect(text).not.toMatch(/altPhoneKey|lossReason|customerNumber|recordingUrl/)
  })
  it.each([['pending', false, false], ['approved', true, true], ['running', true, false], ['done', false, false], ['rejected', false, false], ['stale', false, false], ['closed', false, false]])('%s: erase offered %s, close offered %s', async (status, run, close) => {
    const page = await open(() => detail({ status }))
    expect([Boolean(page.button('Erase now')), Boolean(page.button('Close without erasing'))]).toEqual([run, close])
    expect(page.text().includes('Will be erased')).toBe(['pending', 'approved', 'running'].includes(status))
    const inApprovals = await open(() => detail({ status }), { canRun: false })
    expect(inApprovals.button('Erase now')).toBeUndefined()
  })
  it('erases only after a second yes, and only once', async () => {
    let status = 'approved'
    const slow = defer<Row>()
    const page = await open(() => detail({ status, records: status === 'done' ? [] : detail().records }), { run: () => slow.promise })
    await page.click('Erase now')
    expect(page.text()).toContain('This cannot be undone.')
    await page.click('Keep')
    expect(sent('privacyEraseRun')).toEqual([])
    await page.click('Erase now')
    await page.click('Confirm: Erase')
    await expect(page.click('Erase now')).rejects.toThrow()
    status = 'done'
    slow.resolve({ status })
    await page.flush()
    expect(sent('privacyEraseRun')).toEqual([{ id: 'E1' }])
    expect(page.text()).toContain('The details are erased.')
    expect(page.text()).not.toContain('Meena')
  })
  it('records changed after approval: nothing is erased and it says to ask again', async () => {
    let status = 'approved'
    const page = await open(() => detail({ status, records: status === 'stale' ? [] : detail().records }), { run: () => { status = 'stale'; throw refusal('The records have changed since the approval. Ask again.') } })
    await page.click('Erase now')
    await page.click('Confirm: Erase')
    expect(page.text()).toContain('The records have changed since the approval. Ask again.')
    expect(page.text()).toContain('Records changed, ask again')
    expect(page.text()).not.toContain('The details are erased')
    expect(page.button('Erase now')).toBeUndefined()
  })
  it('booked after approval: the blocker is shown and the request can be closed', async () => {
    let status = 'approved'
    const page = await open(() => detail({ status }), { run: () => { throw refusal('Cannot erase: there is an open booking') }, close: () => { status = 'closed'; return { ok: true } } })
    await page.click('Erase now')
    await page.click('Confirm: Erase')
    expect(page.text()).toContain('Cannot erase: there is an open booking')
    await page.click('Close without erasing')
    expect(page.text()).toContain('Nothing is erased.')
    await page.click('Confirm: Close request')
    expect(page.text()).toContain('Closed without erasing')
    expect(page.text()).not.toContain('Cannot erase')
  })
  it('new records found while erasing go for approval again, and that is not called finished', async () => {
    let status = 'approved'
    const page = await open(() => detail({ status }), { run: () => { status = 'pending'; return { status, approvalId: 'A2' } } })
    await page.click('Erase now')
    await page.click('Confirm: Erase')
    expect(page.text()).toContain('sent for approval again')
    expect(page.text()).toContain('Waiting for approval')
    expect(page.text()).not.toContain('The details are erased')
  })
  it('a request that took too long is told in words', async () => {
    const page = await open(() => detail({ status: 'running' }), { run: () => { throw refusal('deadline-exceeded', 'functions/deadline-exceeded') } })
    await page.click('Erase now')
    await page.click('Confirm: Erase')
    expect(page.text()).not.toContain('deadline-exceeded')
    expect(page.button('Erase now')).toBeDefined()
  })
  it('masks names, people left out, and ids that hold a number', async () => {
    const page = await open(() => detail({ leftOut: [PHONE], kept: ['partner_keys/phone-9000012345', 'wa_bot_sessions/9000012345'], records: [{ collection: 'crm_leads', id: 'L1', fields: ['name'], name: PHONE }, { collection: 'wa_bot_sessions', id: '9000012345', fields: ['all'], name: '' }] }), { role: manager, masked: true })
    expect(page.text() + page.attributes()).not.toMatch(/90000 ?12345/)
    expect(page.text()).toContain('90xxxxxx45')
  })
  it('loading and failure are told in words', async () => {
    expect((await open(() => new Promise(() => {}))).text()).toContain('Loading')
    const failed = (await open(() => { throw refusal('Request not found', 'functions/not-found') })).text()
    expect(failed).toContain('Request not found')
    expect(failed).not.toContain('Loading')
  })
})

describe('R7.1 consent', () => {
  const consent = (id: string, extra: Row = {}) => ({ id, purpose: 'Offers and marketing', channel: 'WhatsApp', source: 'Front desk', proof: 'Said yes', givenAt: '2026-12-01T05:00:00.000Z', withdrawnAt: null, recordedBy: asha, ...extra })
  const lists = { purposes: ['Sales follow-up'], channels: ['Phone'] }
  const open = async (answers: Record<string, (data: any) => any> = {}, world: World = {}) => {
    answer({ privacyConsentList: () => ({ consents: [], ...lists }), ...answers })
    const page = await show(createElement(ConsentPanel), world)
    const find = async (phone = '9000012345') => { await page.change('Phone', phone); await page.click('Show consent') }
    const fill = async () => { await page.change('Purpose', 'Sales follow-up'); await page.change('Channel', 'Phone'); await page.change('Source', 'Front desk'); await page.change('Proof', 'Said yes') }
    return { ...page, find, fill }
  }

  it('records one consent for the person shown, then shows it', async () => {
    const stored: Row[] = []
    const page = await open({ privacyConsentList: () => ({ consents: stored, ...lists }), privacyConsentAdd: data => { stored.push(consent('C1', data)) } })
    await page.find()
    expect(page.text()).toContain('No consent recorded.')
    expect(page.button('Save consent')!.props.disabled).toBe(true)
    await page.fill()
    await page.click('Save consent')
    expect(sent('privacyConsentAdd')).toEqual([{ phone: '9000012345', email: '', purpose: 'Sales follow-up', channel: 'Phone', source: 'Front desk', proof: 'Said yes' }])
    expect(page.text()).toContain('Sales follow-up by Phone')
    expect(page.field('Proof')!.props.value).toBe('')
  })
  it('a refused save keeps the form; a save on its way is not repeated', async () => {
    const slow = defer<Row>()
    const page = await open({ privacyConsentAdd: () => slow.promise })
    await page.find()
    await page.fill()
    await page.click('Save consent')
    await expect(page.click('Save consent')).rejects.toThrow()
    slow.reject(refusal('Choose the purpose and channel from the lists', 'functions/invalid-argument'))
    await page.flush()
    expect(page.text()).toContain('Choose the purpose and channel from the lists')
    expect(page.field('Proof')!.props.value).toBe('Said yes')
    expect(sent('privacyConsentAdd')).toHaveLength(1)
  })
  it('a consent whose purpose the admin removed is still shown and can be withdrawn', async () => {
    let withdrawnAt: string | null = null
    const page = await open({ privacyConsentList: () => ({ consents: [consent('C1', { purpose: 'Old purpose', withdrawnAt })], ...lists }), privacyConsentWithdraw: () => { withdrawnAt = '2026-12-22T05:00:00.000Z' } })
    await page.find()
    expect(page.text()).toContain('Old purpose')
    await page.click('Withdraw'); await page.click('Confirm: Withdraw consent')
    expect(sent('privacyConsentWithdraw')).toEqual([{ id: 'C1' }])
    expect(page.text()).toContain('withdrawn')
    expect(page.button('Withdraw')).toBeUndefined()
  })
  it('a failed withdrawal is told and stays open', async () => {
    const page = await open({ privacyConsentList: () => ({ consents: [consent('C1')], ...lists }), privacyConsentWithdraw: () => { throw refusal('x', 'functions/unavailable') } })
    await page.find()
    await page.click('Withdraw'); await page.click('Confirm: Withdraw consent')
    expect(page.text()).toContain('Request failed. Try again.')
    expect(page.button('Withdraw')).toBeDefined()
  })
  it('a late answer for one person is not shown under another number', async () => {
    const slow = defer<Row>()
    const page = await open({ privacyConsentList: () => slow.promise })
    await page.find()
    if (page.field('Phone')!.props.disabled) return
    await page.change('Phone', '9000099999')
    slow.resolve({ consents: [consent('C1', { proof: 'Proof of the first person' })], ...lists })
    await page.flush()
    expect(page.text()).not.toContain('Proof of the first person')
    expect(page.button('Withdraw')).toBeUndefined()
  })
  it('masks numbers written into the proof and the source', async () => {
    const page = await open({ privacyConsentList: () => ({ consents: [consent('C1', { proof: `Rang ${PHONE}` , source: 'Call' }), consent('C2', { source: `Call from ${PHONE}` })], ...lists }) }, { role: manager, masked: true })
    await page.change('Email', 'meena@example.com')
    await page.click('Show consent')
    expect(page.text()).toContain('Rang 90xxxxxx45')
    expect(page.text()).not.toContain(HIDDEN_PHONE)
  })
})

describe('R7.1 retention report', () => {
  const open = async (due: () => any, world: World = {}) => { answer({ privacyRetentionDue: due }); return show(createElement(RetentionPanel), world) }
  it('is a report only, and says how many are not shown', async () => {
    const page = await open(() => ({ rules: [{ id: 'r', label: 'Quiet leads', count: 300, leads: [{ id: 'L1', name: PHONE }, { id: 'L2', name: '' }] }, { id: 's', label: 'None due', count: 0, leads: [] }] }), { role: manager, masked: true })
    expect(page.text()).toMatch(/Nothing is changed.*Quiet leads: 300.*No name.*Only the first 2 are shown.*None due: 0/)
    expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
    expect(page.all().some(host => host.type === 'button')).toBe(false)
  })
  it('loading, no rule and failure are told in words', async () => {
    expect((await open(() => new Promise(() => {}))).text()).toContain('Loading')
    expect((await open(() => ({ rules: [] }))).text()).toContain('No rule is switched on.')
    const failed = (await open(() => { throw refusal('internal', 'functions/internal') })).text()
    expect(failed).toContain('Request failed. Try again.')
    expect(failed).not.toMatch(/Loading|No rule/)
  })
})

describe('R7.1 privacy settings and page', () => {
  const settings = (extra: Row = {}) => ({ ...sanitizePrivacy({}), ...extra }) as any
  const open = async (given: Row = {}, save: (data: any) => any = () => ({ version: 5 })) => {
    answer({ privacySettingsSave: save })
    const saved = vi.fn()
    return { ...(await show(createElement(PrivacySettingsPanel, { settings: settings(given), version: 4, roles, onSaved: saved }))), saved }
  }

  it('saves roles, own approval, purposes and rules with the version that was read', async () => {
    const page = await open()
    expect(page.field('A person may approve')!.props.checked).toBe(false)
    await page.change('A person may approve', true)
    await page.change('Manager', true)
    await page.change('Consent purposes', ' Follow-up \n\nOffers\n')
    await page.change('Months without contact', '12')
    await page.click('Save settings')
    expect(sent('privacySettingsSave')).toEqual([expect.objectContaining({ version: 4, selfApprove: true, roles: ['manager'], purposes: ['Follow-up', 'Offers'], retention: [expect.objectContaining({ months: 12, enabled: false })] })])
    expect(page.saved).toHaveBeenCalledTimes(1)
  })
  it('somebody else saved first: it says so and keeps what was typed', async () => {
    const page = await open({}, () => { throw refusal('Someone else changed these settings. Reload and try again.', 'functions/aborted') })
    await page.change('Consent purposes', 'Mine')
    await page.click('Save settings')
    expect(page.text()).toContain('Someone else changed these settings')
    expect(page.field('Consent purposes')!.props.value).toBe('Mine')
    expect(page.saved).not.toHaveBeenCalled()
  })
  it.each(['', '0', '601', '1.5', '-3'])('"%s" months is refused, not quietly turned into another number', async months => {
    const page = await open()
    await page.change('Months without contact', months)
    if (page.button('Save settings')!.props.disabled) return
    await page.click('Save settings')
    for (const { retention } of sent('privacySettingsSave')) expect(sanitizePrivacy({ retention }).retention[0].months).toBe(Number(months))
  })
  it('a role that was removed can still be seen and taken off', async () => {
    const page = await open({ roles: ['surveyor'] })
    expect(page.text()).toMatch(/surveyor/i)
  })
  it('a rule on a lead status that was removed shows that status instead of looking like "all"', async () => {
    const page = await open({ retention: [{ id: 'r', label: 'Old', months: 12, statuses: ['c-gone01'], enabled: true }] })
    expect(page.all().filter(host => host.type === 'input' && host.props.type === 'checkbox' && host.props.checked).length).toBe(2)
  })
  it('rules can be removed down to none and stop at 20', async () => {
    const none = await open()
    await none.click('Remove rule')
    await none.click('Save settings')
    expect(sent('privacySettingsSave')[0].retention).toEqual([])
    const full = await open({ retention: Array.from({ length: 19 }, (_, index) => ({ id: `r${index}`, label: 'x', months: 12, statuses: [], enabled: false })) })
    await full.click('Add rule')
    expect(full.button('Add rule')!.props.disabled).toBe(true)
  })
  it('someone without access sees only the refusal; only an admin gets the settings', async () => {
    const page = async (roleId: string, get: () => any) => { answer({ privacySettingsGet: get, privacyRequestList: () => ({ requests: [] }) }); return show(createElement(Privacy, { email: asha, roleId, roles }), { role: roleId === 'admin' ? admin : manager }) }
    const refused = await page('executive', () => { throw refusal('Not permitted', 'functions/permission-denied') })
    expect(refused.text()).toContain('Not permitted')
    expect(refused.all().some(host => host.props.role === 'tab')).toBe(false)
    const tabs = async (roleId: string) => (await page(roleId, () => ({ settings: settings(), version: 1 }))).all().filter(host => host.props.role === 'tab').length
    expect([await tabs('manager'), await tabs('admin')]).toEqual([3, 4])
  })
})

describe('R7.1 stopped and unfinished erases, and two people of one name', () => {
  const open = async (answers: Record<string, (data: any) => any>) => {
    answer(answers)
    return show(createElement(EraseDetail, { id: 'E1', canRun: true }))
  }
  it('a stopped request says why, is not called done, and can be checked again', async () => {
    const page = await open({ privacyRequestGet: () => detail({ status: 'stopped', stoppedWhy: 'A booking was made while the erase was running' }) })
    expect(page.text()).toContain('Stopped, not finished')
    expect(page.text()).toContain('A booking was made')
    expect(page.button('Check again')).toBeDefined()
    expect(page.button('Close without erasing')).toBeDefined()
  })
  it('an unfinished request lists what to check, in the server’s words', async () => {
    const page = await open({ privacyRequestGet: () => detail({ status: 'incomplete', records: [], kept: ['crm_leads/L9'], keptReasons: { 'crm_leads/L9': 'This cannot be told apart.' } }) })
    expect(page.text()).toContain('Still to check by hand')
    expect(page.text()).toContain('This cannot be told apart.')
    expect(page.button('Erase now')).toBeUndefined()
  })
  it('sends the server’s own wording for the person ticked', async () => {
    const people = ['Asha (email a@y.com)', 'Asha (email b@y.com)']
    answer({ privacyFind: () => ({ records: [], more: false }), privacyRequestList: () => ({ requests: [] }), privacyRequestGet: () => detail(), privacyEraseRequest: data => { if (!data.people) throw several(people); return { id: 'E1' } } })
    const page = await show(createElement(ErasePanel, { email: asha, roleId: admin.id }))
    await page.change('Phone', '9000012345')
    await page.change('Reason', 'Letter')
    await page.click('Ask for approval')
    await page.change(people[1], true)
    await page.click('Ask for approval')
    expect(sent('privacyEraseRequest')[1].people).toEqual([people[1]])
  })
})

describe('a request saved for an admin to check', () => {
  const said = 'Cannot erase yet. An admin needs to check this request first.'
  it('is told as information, and the list is read again and the request opened', async () => {
    let saved = false
    answer({
      privacyFind: () => ({ records: [], more: false }),
      privacyRequestList: () => ({ requests: saved ? [{ id: 'E9', status: 'check', looked: '90xxxxxx45', requestedBy: asha, requestedAt: '' }] : [] }),
      privacyRequestGet: () => detail({ id: 'E9', status: 'check' }),
      privacyEraseRequest: () => { saved = true; throw refusal(said, 'functions/failed-precondition', { check: 'E9' }) },
    })
    const page = await show(createElement(ErasePanel, { email: asha, roleId: admin.id }))
    await page.change('Phone', '9000012345')
    await page.change('Reason', 'Letter')
    await page.click('Ask for approval')
    expect(page.text()).toContain(said)
    expect(page.all().some(host => host.props.role === 'alert')).toBe(false)
    expect(page.text()).toContain('Waiting for an admin check')
    expect(sent('privacyRequestGet')[0]).toMatchObject({ id: 'E9' })
  })
  it('opens the request a notification links to', async () => {
    vi.stubGlobal('location', { hash: '#/privacy/E9' })
    answer({ privacyRequestList: () => ({ requests: [] }), privacyRequestGet: () => detail({ id: 'E9', status: 'check' }) })
    await show(createElement(ErasePanel, { email: asha, roleId: admin.id }))
    expect(sent('privacyRequestGet')[0]).toMatchObject({ id: 'E9' })
  })
})

describe('R7.1 the page for a role the admin adds', () => {
  it('says plainly that the role is not on the privacy list yet, without an error', async () => {
    answer({ privacySettingsGet: () => { throw refusal('Not permitted', 'functions/permission-denied') } })
    const page = await show(createElement(Privacy, { email: asha, roleId: 'manager', roles }), { role: manager })
    expect(page.text()).toContain('Not permitted to use privacy tools yet')
    expect(page.all().some(host => host.props.role === 'alert')).toBe(false)
  })
  it('says beside the role list that it also gives the page', async () => {
    const page = await show(createElement(PrivacySettingsPanel, { settings: sanitizePrivacy({}), version: 0, roles, onSaved: () => {} }))
    expect(page.text()).toContain('Roles ticked here also get the Privacy page in their menu.')
  })
  it('keeps the page list when CRM permissions are saved from an older draft', async () => {
    const save = vi.fn()
    const page = await show(createElement(PermissionsSection, { settings: DEFAULT_CRM_SETTINGS, save, notify: () => {}, roles: ROLES } as any))
    page.all().find(host => host.type === 'input' && host.props.type === 'checkbox')!.props.onChange({ target: { checked: true } })
    await page.flush()
    await page.click(page.all().filter(host => host.type === 'button').map(host => String(host.children.filter(child => typeof child === 'string').join(''))).find(label => label.startsWith('Save'))!)
    const now = { ...DEFAULT_CRM_SETTINGS, permissions: { ...DEFAULT_CRM_SETTINGS.permissions, privacyRoles: ['manager'] } }
    expect(save.mock.calls[0][0](now).permissions.privacyRoles).toEqual(['manager'])
  })
})
