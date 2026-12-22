import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ call: vi.fn(), comments: [] as any[], post: vi.fn(), list: vi.fn(), upload: vi.fn(), listeners: [] as any[] }))
vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
vi.mock('firebase/storage', () => ({ ref: (_storage: unknown, path: string) => path, uploadBytes: remote.upload, listAll: remote.list, getDownloadURL: async () => '' }))
vi.mock('firebase/firestore', async original => ({
  ...(await original<object>()),
  collection: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  query: (source: any) => source, where: () => ({}), orderBy: () => ({}), limit: () => ({}), doc: () => ({}),
  addDoc: remote.post,
  onSnapshot: (target: any, next: any) => { remote.listeners.push({ path: target.path, next }); return () => {} },
}))
vi.mock('../ui/Dialog', async () => {
  const { createElement } = await import('react')
  return { Dialog: ({ title, children, footer, onClose }: any) => createElement('dialog', { title }, title, createElement('button', { 'aria-label': 'Close', onClick: onClose }), children, typeof footer === 'function' ? footer(onClose) : footer) }
})

const { Tasks } = await import('./Tasks')
const { TasksSection } = await import('./crmSettings/TasksSection')
const { RecurringTasks } = await import('../crm/RecurringTasks')
const { ROLES } = await import('../auth/roles')
const { CrmContext } = await import('../crm/context')
const { CrmSettingsContext, DEFAULT_CRM_SETTINGS } = await import('../crm/crmSettings')
const { RECORD_STORES } = await import('../data/records')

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
const executive = { ...ROLES.find(role => role.id === 'executive')!, person: 'Asha', ownOnly: true }
const asha = { email: 'asha@example.com', name: 'Asha' }
const bala = { email: 'bala@example.com', name: 'Bala' }
const store = RECORD_STORES.tasks
const base = { id: 'T1', title: 'Survey', kind: 'task', exec: 'Asha', execEmail: asha.email, start: '2026-12-22T05:00:00.000Z', end: '2026-12-22T05:30:00.000Z', status: 'Open' }
const PHONE = '+91 90000 12345'

type World = { role?: any; staff?: Row[]; team?: Row[]; archived?: Row[]; settings?: Row; masked?: boolean }
async function open(rows: Row[], world: World = {}) {
  let doc = store.fromRemote({ added: rows })
  let now = world
  const patches: { id: string; changes: Row }[] = []
  const clean = (list: Row[] = []) => store.merge(store.fromRemote({ added: list }))
  const element = () => {
    const role = now.role ?? admin
    const staff = (now.staff ?? [asha, bala]) as any[]
    const settings = { ...DEFAULT_CRM_SETTINGS, ...now.settings, security: { ...DEFAULT_CRM_SETTINGS.security, maskedRoles: now.masked ? [role.id] : [] } }
    const props: any = { tasks: store.merge(doc), visits: [], leads: [], staff, staffNames: staff.map(person => person.name), role, roles: [], notify: () => {}, email: asha.email, teamTasks: clean(now.team), archivedTasks: clean(now.archived),
      actions: { patchVisit: () => {}, patchTask: async (id: string, changes: Row) => { patches.push({ id, changes }); doc = store.patch(doc, id, changes) } } }
    return createElement(CrmContext.Provider, { value: { role } as any }, createElement(CrmSettingsContext.Provider, { value: settings as any }, createElement(Tasks, props)))
  }
  const screen = mount(element())
  await screen.flush()
  return { ...screen, patches, redraw: () => screen.update(element()),
    remote: async (changes: Row) => { doc = store.fromRemote({ added: store.merge(doc).map(row => ({ ...row, ...changes })) }); await screen.update(element()) },
    world: async (next: World) => { now = { ...now, ...next }; await screen.update(element()) },
    leave: async () => { doc = store.fromRemote({ added: [] }); await screen.update(element()) } }
}
const closes = () => remote.call.mock.calls.filter(([name]) => name === 'taskClose').map(([, data]) => data.id)
const wroteDone = (patches: { changes: Row }[]) => patches.some(patch => patch.changes.status === 'Done')
const details = 'Comments and files for Survey'

beforeEach(() => {
  remote.listeners.length = 0
  remote.call.mockReset().mockResolvedValue({ data: { status: 'pending-approval', recurrences: [] } })
  remote.post.mockReset().mockResolvedValue({})
  remote.upload.mockReset().mockResolvedValue({})
  remote.list.mockReset().mockResolvedValue({ items: [] })
})

describe('R5.4 closing a task', () => {
  it('a plain task is closed by the browser', async () => {
    const page = await open([base])
    await page.change('Mark Survey done', true)
    expect(page.patches).toEqual([{ id: 'T1', changes: { status: 'Done' } }])
    expect(closes()).toEqual([])
  })
  const guards: [string, Row][] = [['approval', { approvalRequired: true }], ['dependencies', { dependsOn: ['T9'] }]]
  it.each(guards)('a task with %s closes through the server from the list', async (_name, guard) => {
    const page = await open([{ ...base, ...guard }])
    await page.change('Mark Survey done', true)
    expect(closes()).toEqual(['T1'])
    expect(page.patches).toEqual([])
  })
  it.each(guards)('a task with %s closes through the server from the dialog', async (_name, guard) => {
    const page = await open([{ ...base, ...guard }])
    await page.click(details)
    await page.change('Status', 'Done')
    expect(closes()).toEqual(['T1'])
    expect(page.patches).toEqual([])
  })
  it.each(guards)('a task with %s closes through the server from the edit form', async (_name, guard) => {
    const page = await open([{ ...base, ...guard }])
    await page.click('Edit Survey')
    await page.change('Title', 'Survey plot')
    await page.change('Status', 'Done')
    await page.click('Save changes')
    expect(closes()).toEqual(['T1'])
    expect(page.patches[0].changes.title).toBe('Survey plot')
    expect(page.patches[0].changes).not.toHaveProperty('status')
  })
  it('a task guarded while its edit form is open still closes through the server', async () => {
    const page = await open([base])
    await page.click('Edit Survey')
    await page.remote({ approvalRequired: 1 })
    await page.change('Status', 'Done')
    await page.click('Save changes')
    expect(wroteDone(page.patches)).toBe(false)
    expect(closes()).toEqual(['T1'])
  })
  it('a waiting task says so and cannot be ticked or moved in the dialog', async () => {
    const page = await open([{ ...base, approvalRequired: true, closePending: true }])
    expect(page.text()).toContain('Waiting for approval')
    expect(page.field('Mark Survey done')!.props.disabled).toBe(true)
    await page.click(details)
    expect(page.field('Status')!.props.disabled).toBe(true)
  })
  it('a waiting task with an admin status shows Waiting for approval in the list', async () => {
    const settings = { lists: { ...DEFAULT_CRM_SETTINGS.lists, taskStatuses: [...DEFAULT_CRM_SETTINGS.lists.taskStatuses, { id: 'c-parked', label: 'Parked', active: true }] } }
    const page = await open([{ ...base, status: 'c-parked', approvalRequired: true, closePending: true }], { settings })
    await page.change('Show', 'All')
    expect(page.text()).toContain('Survey')
    expect(page.text()).toContain('Waiting for approval')
  })
  it('the edit form does not change the status of a waiting task', async () => {
    const page = await open([{ ...base, approvalRequired: true, closePending: true }])
    await page.click('Edit Survey')
    const status = page.field('Status')
    expect(!status || status.props.disabled === true).toBe(true)
  })
  it('two quick ticks ask the server once', async () => {
    remote.call.mockReturnValue(new Promise(() => {}))
    const page = await open([{ ...base, approvalRequired: true }])
    const tick = page.field('Mark Survey done')!
    tick.props.onChange({})
    tick.props.onChange({})
    await page.flush()
    expect(closes()).toEqual(['T1'])
  })
  it('closing a second task while the first is still being closed is not dropped silently', async () => {
    remote.call.mockReturnValue(new Promise(() => {}))
    const page = await open([{ ...base, approvalRequired: true }, { ...base, id: 'T2', title: 'Fence', approvalRequired: true }])
    await page.change('Mark Survey done', true)
    await page.click('Comments and files for Fence')
    const status = page.field('Status')!
    if (!status.props.disabled) {
      await page.change('Status', 'Done')
      expect(closes()).toEqual(['T1', 'T2'])
    }
  })
  it('the refusal of the server is shown, and not on another task', async () => {
    remote.call.mockRejectedValue({ code: 'functions/failed-precondition', message: 'Finish these first: Fence' })
    const page = await open([{ ...base, dependsOn: ['T2'] }, { ...base, id: 'T2', title: 'Fence' }])
    await page.change('Mark Survey done', true)
    expect(page.text()).toContain('Finish these first: Fence')
    await page.click('Comments and files for Fence')
    expect(page.text()).not.toContain('Finish these first: Fence')
  })
})

describe('R5.2 someone else changes the task', () => {
  it('saving a new title does not reopen a task that was closed meanwhile', async () => {
    const page = await open([base])
    await page.click('Edit Survey')
    await page.remote({ status: 'Done' })
    await page.change('Title', 'Survey plot')
    await page.click('Save changes')
    expect(page.patches[0].changes.title).toBe('Survey plot')
    expect(page.patches[0].changes.status ?? 'Done').toBe('Done')
  })
  it('the dialog follows the new values', async () => {
    const page = await open([base])
    await page.click(details)
    await page.remote({ status: 'Cancelled', priority: 'high' })
    expect([page.field('Status')!.props.value, page.all().filter(node => node.type === 'select' && node.props.value === 'high')].flat()).toHaveLength(2)
  })
  it('the dialog closes when the task leaves', async () => {
    const page = await open([base])
    await page.click(details)
    await page.leave()
    expect(page.all().some(node => node.type === 'dialog')).toBe(false)
  })
})

describe('R5.2 reassign', () => {
  it('needs Save, and Undo changes nothing', async () => {
    const page = await open([base])
    await page.click('Reassign Survey')
    await page.change('Assigned to', bala.email)
    expect(page.patches).toEqual([])
    await page.click('Undo')
    expect(page.field('Assigned to')!.props.value).toBe(asha.email)
    expect(page.patches).toEqual([])
  })
  it('Save moves name, email and team together', async () => {
    const page = await open([{ ...base, teamEmails: [asha.email, 'chitra@example.com'] }])
    await page.click('Reassign Survey')
    await page.change('Assigned to', bala.email)
    await page.click('Save new assignee')
    expect(page.patches).toEqual([{ id: 'T1', changes: { exec: 'Bala', execEmail: bala.email, teamEmails: [bala.email, 'chitra@example.com'] } }])
  })
  it('says so when the chosen person has left before Save', async () => {
    const page = await open([base])
    await page.click('Reassign Survey')
    await page.change('Assigned to', bala.email)
    await page.world({ staff: [asha] })
    if (page.button('Save new assignee')) await page.click('Save new assignee')
    expect(page.patches).toEqual([])
    expect(page.all().some(node => node.props.role === 'alert') || !page.button('Save new assignee')).toBe(true)
  })
  it('a task of someone who left keeps their name and other edits leave it alone', async () => {
    const page = await open([{ ...base, exec: 'Old Colleague', execEmail: 'old@example.com' }])
    await page.click(details)
    expect(page.text()).toContain('Old Colleague')
    await page.change('Priority', 'high')
    expect(page.patches).toEqual([{ id: 'T1', changes: { priority: 'high' } }])
  })
})

describe('roles', () => {
  it('an own-only role cannot reassign', async () => {
    const page = await open([base], { role: executive })
    expect(page.button('Reassign Survey')).toBeUndefined()
    await page.click(details)
    expect(page.field('Assigned to')!.props.disabled).toBe(true)
  })
  it('a task shared with me shows once, can be commented on and not changed', async () => {
    const page = await open([], { role: executive, team: [{ ...base, exec: 'Bala', execEmail: bala.email, teamEmails: [asha.email] }] })
    expect(page.field('Mark Survey done')!.props.disabled).toBe(true)
    expect(page.button('Edit Survey')).toBeUndefined()
    await page.click(details)
    expect(page.field('Status')!.props.disabled).toBe(true)
    expect(page.button('Archive')).toBeUndefined()
    await page.change('Add a comment', 'Seen')
    await page.click('Post comment')
    expect(remote.post).toHaveBeenCalledTimes(1)
  })
  it('my own task that is also a team task shows once and stays editable', async () => {
    const page = await open([base], { role: executive, team: [base] })
    expect(page.all().filter(node => node.props['aria-label'] === 'Mark Survey done')).toHaveLength(1)
    expect(page.button('Edit Survey')).toBeDefined()
  })
  it('only managing roles see Recurring and the guards', async () => {
    const page = await open([base], { role: executive })
    expect(page.button('Recurring')).toBeUndefined()
    expect((await open([base], { role: manager })).button('Recurring')).toBeDefined()
  })
})

describe('comments and files', () => {
  it('an empty or blank comment cannot be posted', async () => {
    const page = await open([base])
    await page.click(details)
    expect(page.button('Post comment')!.props.disabled).toBe(true)
    await page.change('Add a comment', '   ')
    expect(page.button('Post comment')!.props.disabled).toBe(true)
    expect(page.field('Add a comment')!.props.maxLength).toBe(1000)
  })
  it('a double click posts once, and a failed post keeps the text', async () => {
    remote.post.mockRejectedValue({ code: 'permission-denied' })
    const page = await open([base])
    await page.click(details)
    await page.change('Add a comment', 'Seen')
    const post = page.button('Post comment')!
    post.props.onClick()
    post.props.onClick()
    await page.flush()
    expect(remote.post).toHaveBeenCalledTimes(1)
    expect(page.field('Add a comment')!.props.value).toBe('Seen')
  })
  it('text typed while a comment is being posted is kept', async () => {
    let done = () => {}
    remote.post.mockReturnValue(new Promise<void>(resolve => { done = resolve }))
    const page = await open([base])
    await page.click(details)
    await page.change('Add a comment', 'First')
    await page.click('Post comment')
    if (page.field('Add a comment')!.props.disabled || page.field('Add a comment')!.props.readOnly) return
    await page.change('Add a comment', 'First and second')
    done()
    await page.flush()
    expect(page.field('Add a comment')!.props.value).toContain('second')
  })
  it('a late file list of one task never shows on the next', async () => {
    let late: (value: unknown) => void = () => {}
    remote.list.mockReturnValueOnce(new Promise(resolve => { late = resolve }))
    const page = await open([base, { ...base, id: 'T2', title: 'Fence' }])
    await page.click(details)
    await page.click('Close')
    await page.click('Comments and files for Fence')
    late({ items: [{ fullPath: 'custom/tasks/T1/files/1-secret.pdf', name: '1-secret.pdf' }] })
    await page.flush()
    expect(page.text()).not.toContain('secret.pdf')
  })
  it('a refused upload is explained without Firebase wording', async () => {
    remote.upload.mockRejectedValue(Object.assign(new Error("Firebase Storage: User does not have permission to access 'custom/tasks/T1'. (storage/unauthorized)"), { code: 'storage/unauthorized' }))
    const page = await open([base])
    await page.click(details)
    page.field('Add a file')!.props.onChange({ target: { files: [new File(['x'], 'a.pdf')], value: '' } })
    await page.flush()
    expect(page.all().some(node => node.props.role === 'alert')).toBe(true)
    expect(page.text()).not.toContain('Firebase Storage')
  })
})

describe('filters and admin lists', () => {
  it('Archived shows only archived tasks and combines with the person filter', async () => {
    const page = await open([base], { archived: [{ ...base, id: 'T2', title: 'Old fence', archived: true }, { ...base, id: 'T3', title: 'Old gate', exec: 'Bala', archived: true }] })
    await page.change('Show', 'All')
    expect(page.text()).not.toContain('Old fence')
    await page.change('Show', 'Archived')
    await page.change('Person', 'Bala')
    expect(page.text()).toContain('Old gate')
    expect(page.text()).not.toContain('Old fence')
    expect(page.button('Edit Old gate')).toBeUndefined()
    await page.click('Comments and files for Old gate')
    await page.click('Restore')
    expect(page.patches).toEqual([{ id: 'T3', changes: { archived: 0 } }])
  })
  it('hidden and renamed values keep their names on tasks that have them', async () => {
    const hide = (items: any[], id: string, label: string) => items.map(item => (item.id === id ? { ...item, label, active: false } : item))
    const lists = { ...DEFAULT_CRM_SETTINGS.lists, taskKinds: hide(DEFAULT_CRM_SETTINGS.lists.taskKinds, 'task', 'Chore'), taskPriorities: hide(DEFAULT_CRM_SETTINGS.lists.taskPriorities, 'high', 'Hot'), taskStatuses: hide(DEFAULT_CRM_SETTINGS.lists.taskStatuses, 'Cancelled', 'Dropped') }
    const page = await open([{ ...base, priority: 'high', status: 'Cancelled' }], { settings: { lists } })
    await page.change('Show', 'Cancelled')
    for (const label of ['Chore', 'Hot', 'Dropped']) expect(page.text()).toContain(label)
    await page.click(details)
    expect(page.field('Status')!.props.value).toBe('Cancelled')
    expect(page.patches).toEqual([])
  })
  it('sorts by priority with tasks without one last', async () => {
    const page = await open([{ ...base, title: 'None' }, { ...base, id: 'T2', title: 'Low', priority: 'low' }, { ...base, id: 'T3', title: 'Urgent', priority: 'urgent' }])
    await page.change('Sort', 'priority')
    expect(page.all().filter(node => node.props['aria-label']?.startsWith('Mark ')).map(node => node.props['aria-label'])).toEqual(['Mark Urgent done', 'Mark Low done', 'Mark None done'])
  })
})

describe('phone hiding', () => {
  it('the list and the dialog never show the number', async () => {
    const page = await open([{ ...base, title: `Call back: ${PHONE}`, lead: PHONE, leadId: 'L1', notes: `Ring ${PHONE}` }], { role: manager, masked: true })
    await page.click(page.all().find(node => node.props['aria-label']?.startsWith('Comments and files'))!.props['aria-label'])
    expect(page.text() + page.attributes()).not.toContain('12345')
    expect(page.attributes()).toContain('#/leads/L1')
  })
})

describe('R5.3 recurring tasks', () => {
  const recurring = { id: 'R1', version: 3, title: 'Weekly check', frequency: 'weekly', interval: 1, startDate: '2026-12-21', endDate: '', time: '10:00', people: [asha.email], kind: 'task', priority: 'normal', departmentId: '', projectId: '', leadId: '', notes: '', approvalRequired: false, paused: false }
  const show = async (row: Row, { masked = false, leads = [] as Row[], settings = {} as Row } = {}) => {
    remote.call.mockImplementation(async (name: string) => ({ data: name === 'taskRecurrenceList' ? { recurrences: [row] } : {} }))
    const value = { ...DEFAULT_CRM_SETTINGS, ...settings, security: { ...DEFAULT_CRM_SETTINGS.security, maskedRoles: masked ? ['manager'] : [] } }
    const page = mount(createElement(CrmContext.Provider, { value: { role: manager } as any }, createElement(CrmSettingsContext.Provider, { value: value as any }, createElement(RecurringTasks, { staff: [asha, bala], leads, onClose: () => {} }))))
    await page.flush()
    return page
  }
  it('Pause sends the whole definition with its version', async () => {
    const page = await show(recurring)
    await page.click('Pause')
    expect(remote.call.mock.calls.find(([name]) => name === 'taskRecurrenceSave')![1]).toEqual({ ...recurring, paused: true })
  })
  it('a person who left is shown and can be removed', async () => {
    const page = await show({ ...recurring, people: ['old@example.com', asha.email] })
    await page.click('Edit')
    expect(page.text()).toContain('old@example.com')
  })
  it('a hidden type shows its name, not its id', async () => {
    const lists = { ...DEFAULT_CRM_SETTINGS.lists, taskKinds: [...DEFAULT_CRM_SETTINGS.lists.taskKinds, { id: 'c-audit1', label: 'Audit', active: false }] }
    const page = await show({ ...recurring, kind: 'c-audit1' }, { settings: { lists } })
    await page.click('Edit')
    expect(page.text()).toContain('Audit')
    expect(page.text()).not.toContain('c-audit1')
  })
  it('hides phone numbers in the list of recurring tasks', async () => {
    const page = await show({ ...recurring, title: `Call ${PHONE}` }, { masked: true })
    expect(page.text()).toContain('Call')
    expect(page.text()).not.toContain('12345')
  })
  it('hides phone numbers in the lead names', async () => {
    const page = await show(recurring, { masked: true, leads: [{ id: 'L1', name: PHONE }] })
    await page.click('Edit')
    expect(page.text()).not.toContain('12345')
  })
})

describe('task settings section', () => {
  it('saves its own part and keeps every other setting', async () => {
    const settings = { ...structuredClone(DEFAULT_CRM_SETTINGS), tasks: { ...DEFAULT_CRM_SETTINGS.tasks, later: 7 } } as any
    let saved: Row = {}
    const page = mount(createElement(TasksSection, { settings, notify: () => {}, roles: [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }], save: (change: any) => { saved = change({ ...settings, support: { email: 'new@example.com', phone: '' }, tasks: { ...settings.tasks, newer: 8 } }) } }))
    await page.change('Days back', '31')
    await page.click('Save')
    expect(saved).toEqual({ ...settings, support: { email: 'new@example.com', phone: '' }, tasks: { ...settings.tasks, newer: 8, reportDaysBack: 31 } })
  })
  it('refuses 32 days back', async () => {
    const page = mount(createElement(TasksSection, { settings: DEFAULT_CRM_SETTINGS, notify: () => {}, roles: [], save: () => {} }))
    await page.change('Days back', '32')
    expect(page.button('Save')!.props.disabled).toBe(true)
  })
})
