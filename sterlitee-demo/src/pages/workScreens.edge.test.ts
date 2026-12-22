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

const { WorkReport } = await import('../crm/WorkReport')
const { Workflows } = await import('../crm/Workflows')
const { WorkflowEditor } = await import('../crm/WorkflowEditor')
const { ageOf, pendingGroups } = await import('../crm/PendingWork')

const admin = ROLES.find(role => role.id === 'admin')!
const manager = ROLES.find(role => role.id === 'manager')!
const executive = { ...ROLES.find(role => role.id === 'executive')!, person: 'Asha', ownOnly: true }
const asha = { email: 'asha@example.com', name: 'Asha' }
const bala = { email: 'bala@example.com', name: 'Bala' }
const PHONE = '+91 90000 12345'
const HIDDEN_PHONE = '90000 12345'
const TODAY = '2026-12-22'
const store = RECORD_STORES.tasks

type World = { role?: any; settings?: Row; masked?: boolean }
const inApp = (node: React.ReactElement, { role = admin, settings = {}, masked = false }: World = {}) => createElement(CrmContext.Provider, { value: { role } as any },
  createElement(CrmSettingsContext.Provider, { value: { ...DEFAULT_CRM_SETTINGS, ...settings, security: { ...DEFAULT_CRM_SETTINGS.security, maskedRoles: masked ? [role.id] : [] } } as any }, node))
const defer = <TValue,>() => {
  let resolve!: (value: TValue) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<TValue>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const refusal = (message: string, code = 'functions/failed-precondition') => Object.assign(new Error(message), { code })
const sent = (name: string) => remote.call.mock.calls.filter(([called]) => called === name).map(([, data]) => data)
const answer = (answers: Record<string, (data: any) => any>) => remote.call.mockImplementation(async (name: string, data: any) => ({ data: (await answers[name]?.(data)) ?? {} }))
// The options a select offers for the value it holds; none means the browser shows something else than what is stored.
const shownChoice = (select: Host): string | undefined => {
  const nodes = (list: (Host | string)[]): Host[] => list.flatMap(node => (typeof node === 'string' ? [] : [node, ...nodes(node.children)]))
  return nodes(select.children).filter(node => node.type === 'option' && (node.props.value ?? node.children.join('')) === select.props.value).map(node => node.children.join(''))[0]
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00.000Z`) })
  remote.call.mockReset()
  answer({ workReportList: () => ({ reports: [], team: [] }) })
  remote.post.mockReset().mockResolvedValue({})
  remote.list.mockReset().mockResolvedValue({ items: [] })
  remote.upload.mockReset().mockResolvedValue({})
  remote.listeners.length = 0
})

describe('R5.5 my daily report', () => {
  const report = (email: string, date: string, extra: Row = {}) => ({ id: `${email}_${date}`, email, date, done: `Work of ${email}`, pending: '', version: 1, edits: 0, updatedAt: `${date}T10:00:00.000Z`, ...extra })
  // The first request for one day and one person is my own form; the rest fill the list below it.
  const isMine = (data: Row) => data.email === asha.email && data.from === data.to
  const show = async (options: { mine?: (data: Row) => any; list?: (data: Row) => any; save?: (data: Row) => any; daysBack?: number; world?: World } = {}) => {
    answer({ workReportList: data => (isMine(data) ? options.mine : options.list)?.(data) ?? { reports: [], team: [] }, workReportSave: data => options.save?.(data) })
    const world = options.world ?? {}
    const page = mount(inApp(createElement(WorkReport, { email: 'Asha@Example.com', staff: [asha, bala] as any }), { ...world, settings: { tasks: { ...DEFAULT_CRM_SETTINGS.tasks, reportDaysBack: options.daysBack ?? 1 }, ...world.settings } }))
    await page.flush()
    return page
  }

  it('sends one new report, then a correction with the version that was read', async () => {
    let stored: Row | undefined
    const page = await show({ mine: () => ({ reports: stored ? [stored] : [], team: [] }), save: data => { stored = report(asha.email, TODAY, { ...data, version: (stored?.version ?? 0) + 1 }) } })
    expect(page.button('Submit report')!.props.disabled).toBe(true)
    await page.change('What I did', '   ')
    expect(page.button('Submit report')!.props.disabled).toBe(true)
    await page.change('What I did', 'Two visits')
    await page.click('Submit report')
    expect(page.text()).toContain('Saved')
    await page.change('Still pending', 'Quote')
    await page.click('Save correction')
    expect(sent('workReportSave')).toEqual([{ date: TODAY, done: 'Two visits', pending: '', version: undefined }, { date: TODAY, done: 'Two visits', pending: 'Quote', version: 1 }])
  })
  it.each([[0, TODAY], [1, '2026-12-21'], [31, '2026-11-21']])('with %i days allowed the earliest day is %s and the latest is today', async (daysBack, earliest) => {
    const page = await show({ daysBack })
    expect(page.field('Date')!.props).toMatchObject({ min: earliest, max: TODAY, value: TODAY })
  })
  it.each([['2026-12-21T18:29:59.000Z', '2026-12-21'], ['2026-12-21T18:30:00.000Z', TODAY]])('at %s today is %s in India', async (now, today) => {
    vi.setSystemTime(new Date(now))
    const page = await show()
    expect(page.field('Date')!.props).toMatchObject({ value: today, max: today })
  })
  it('keeps the text and says why when a save is refused', async () => {
    const page = await show({ save: () => { throw refusal('This report was changed elsewhere. Reload and try again.', 'functions/aborted') } })
    await page.change('What I did', 'Two visits')
    await page.click('Submit report')
    expect(page.text()).toContain('changed elsewhere')
    expect(page.text()).not.toContain('Saved')
    expect(page.field('What I did')!.props.value).toBe('Two visits')
    expect(page.button('Submit report')!.props.disabled).toBeFalsy()
  })
  it('cannot be sent twice while the first save is on its way', async () => {
    const saving = defer<Row>()
    const page = await show({ save: () => saving.promise })
    await page.change('What I did', 'Two visits')
    await page.click('Submit report')
    await expect(page.click('Submit report')).rejects.toThrow()
    saving.resolve({})
    await page.flush()
    expect(sent('workReportSave')).toHaveLength(1)
  })
  it('a day that did not load cannot be written over', async () => {
    const page = await show({ mine: () => { throw refusal('No access', 'functions/permission-denied') } })
    expect(page.text()).toContain('No access')
    expect(page.field('What I did')!.props.disabled).toBe(true)
    expect(page.button('Submit report')!.props.disabled).toBe(true)
  })
  it('a late answer for the day left behind does not fill the day now open', async () => {
    const slow = defer<Row>()
    const page = await show({ mine: data => (data.from === TODAY ? slow.promise : { reports: [report(asha.email, '2026-12-21', { done: 'Monday work' })], team: [] }) })
    await page.change('Date', '2026-12-21')
    slow.resolve({ reports: [report(asha.email, TODAY, { done: 'Tuesday work' })], team: [] })
    await page.flush()
    expect(page.field('What I did')!.props.value).toBe('Monday work')
  })
  it('text typed for another day survives when the earlier save finishes', async () => {
    const saving = defer<Row>()
    const page = await show({ save: () => saving.promise })
    await page.change('What I did', 'Tuesday work')
    await page.click('Submit report')
    await page.change('Date', '2026-12-21')
    await page.change('What I did', 'Monday work')
    saving.resolve({})
    await page.flush()
    expect(page.field('What I did')!.props.value).toBe('Monday work')
  })
  it('"Saved" is not shown on a day that was not saved', async () => {
    const saving = defer<Row>()
    const page = await show({ save: () => saving.promise })
    await page.change('What I did', 'Tuesday work')
    await page.click('Submit report')
    await page.change('Date', '2026-12-21')
    saving.resolve({})
    await page.flush()
    expect(page.text()).not.toContain('Saved')
  })
  it('words added while the save is on its way are not lost', async () => {
    const saving = defer<Row>()
    let stored: Row[] = []
    const page = await show({ mine: () => ({ reports: stored, team: [] }), save: () => saving.promise })
    await page.change('What I did', 'Two visits')
    await page.click('Submit report')
    const box = page.field('What I did')!
    // Either the box is locked while saving, or what is typed must stay.
    if (!box.props.disabled) {
      await page.change('What I did', 'Two visits and a call')
      stored = [report(asha.email, TODAY, { done: 'Two visits' })]
      saving.resolve({})
      await page.flush()
      expect(page.field('What I did')!.props.value).toBe('Two visits and a call')
    }
  })

  describe('reading reports', () => {
    it('someone without a team gets no person filter and a plain empty message', async () => {
      const page = await show()
      expect(page.field('Person')).toBeUndefined()
      expect(page.text()).toContain('No reports in these dates.')
    })
    it('a manager can pick the team only; a person who left is still listed', async () => {
      const gone = 'gone@example.com'
      const page = await show({ list: data => ({ reports: [report(gone, TODAY)].filter(row => !data.email || row.email === data.email), team: [bala.email] }), world: { role: manager } })
      expect(page.all().filter(node => node.type === 'option').map(node => node.props.value)).toEqual(['', asha.email, bala.email, gone])
      await page.change('Person', bala.email)
      expect(sent('workReportList').slice(-1)[0]).toMatchObject({ email: bala.email })
      expect(page.text()).toContain('No reports in these dates.')
      expect(page.field('Person')!.props.value).toBe(bala.email)
    })
    it('a late answer for the person left behind is ignored', async () => {
      const slow = defer<Row>()
      const page = await show({ list: data => (data.email === bala.email ? slow.promise : { reports: [report('chitra@example.com', TODAY, { done: 'Chitra work' })], team: [bala.email] }) })
      await page.change('Person', bala.email)
      await page.change('Person', '')
      slow.resolve({ reports: [report(bala.email, TODAY, { done: 'Bala work' })], team: [] })
      await page.flush()
      expect(page.text()).toContain('Chitra work')
      expect(page.text()).not.toContain('Bala work')
    })
    it('shows how often a report was corrected and the earlier texts, newest first', async () => {
      const revisions = [{ at: '2026-12-22T04:00:00.000Z', done: 'First text', pending: '' }, { at: '2026-12-22T05:00:00.000Z', done: 'Second text', pending: 'Old pending' }]
      const page = await show({ list: () => ({ reports: [report(bala.email, TODAY, { edits: 2, version: 3, revisions }), report(bala.email, '2026-12-21', { edits: 1 })], team: [bala.email] }) })
      const text = page.text()
      expect(text).toContain('corrected 2 times')
      expect(text).toContain('corrected 1 time,')
      expect(text).toContain('Old pending')
      expect(text.indexOf('Second text')).toBeLessThan(text.indexOf('First text'))
    })
    it('masks numbers in reports and in their earlier versions', async () => {
      const row = report(bala.email, TODAY, { done: `Rang ${PHONE}`, pending: `Text ${PHONE}`, edits: 1, revisions: [{ at: `${TODAY}T04:00:00.000Z`, done: `Try ${PHONE}`, pending: PHONE }] })
      const page = await show({ list: () => ({ reports: [row], team: [bala.email] }), world: { role: manager, masked: true } })
      expect(page.text()).toContain('Rang ')
      expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
    })
    it('says that the reports are loading', async () => {
      const page = await show({ list: () => new Promise(() => {}) })
      expect(page.text()).toMatch(/loading/i)
    })
    it('the error goes away once the dates are right again', async () => {
      const page = await show({ list: data => { if (data.from < '2026-11-22') throw refusal('Choose a range of 1 to 31 days', 'functions/invalid-argument'); return { reports: [], team: [] } } })
      await page.change('From', '2026-11-01')
      expect(page.text()).toContain('Choose a range')
      await page.change('From', '2026-12-01')
      expect(page.text()).not.toContain('Choose a range')
    })
    it('reports of the earlier choice are not left under a person whose reports failed to load', async () => {
      const page = await show({ list: data => { if (data.email) throw refusal('x', 'functions/unavailable'); return { reports: [report('chitra@example.com', TODAY, { done: 'Chitra work' })], team: [bala.email] } } })
      await page.change('Person', bala.email)
      expect(page.text()).toContain('Request failed. Try again.')
      expect(page.text()).not.toContain('Chitra work')
    })
  })
})

const step = (extra: Row = {}) => ({ id: 's1', title: 'Check papers', kind: 'task', who: { kind: 'role', role: 'manager' }, dueDays: 1, ...extra })
const flow = (extra: Row = {}) => ({ id: 'W1', version: 3, archived: false, name: 'Handover', description: '', startRoles: [], steps: [step()], ...extra })
const item = (extra: Row = {}) => ({ id: 'R1', name: 'Handover', title: 'Flat 12', status: 'running', startedBy: asha.email, startedAt: `${TODAY}T04:00:00.000Z`, index: 0, steps: [{ title: 'Check papers', status: 'open', kind: 'task' }], ...extra })
const roles = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }, { id: 'executive', label: 'Executive' }]

describe('R5.6 workflow screen', () => {
  const show = async (answers: Record<string, (data: any) => any> = {}, world: World = {}) => {
    answer({ workflowList: () => ({ workflows: [flow()], runs: [], more: false }), ...answers })
    const role = world.role ?? admin
    const page = mount(inApp(createElement(Workflows, { email: 'Asha@Example.com', isAdmin: role.id === 'admin', roleId: role.id, roles, staff: [asha, bala] as any }), world))
    await page.flush()
    return page
  }
  const listing = (extra: Row) => ({ workflowList: () => ({ workflows: [flow()], runs: [], more: false, ...extra }) })

  it('shows a stopped item as needing attention, and lets it be cancelled', async () => {
    const page = await show(listing({ runs: [item({ status: 'attention' })] }))
    expect(page.text()).toContain('Needs attention')
    expect(page.text()).toContain('was cancelled or archived')
    expect(page.button('Cancel item')).toBeDefined()
  })
  it.each([['done', 'Done'], ['cancelled', 'Cancelled'], ['rejected', 'Rejected']])('lists %s items by name with nothing left to cancel', async (status, label) => {
    const page = await show({ workflowList: data => ({ workflows: [], runs: data.status === status ? [item({ status })] : [], more: false }) })
    await page.change('Show', status)
    expect(page.text()).toMatch(new RegExp(`Flat 12 ${label}Handover`))
    expect(page.button('Cancel item')).toBeUndefined()
  })
  it('a slow answer for the list left behind does not replace the one now open', async () => {
    const slow = defer<Row>()
    const page = await show({ workflowList: data => (data.status === 'running' ? slow.promise : { workflows: [], runs: [item({ status: 'done', title: 'Finished flat' })], more: false }) })
    expect(page.text()).toContain('Loading')
    await page.change('Show', 'done')
    slow.resolve({ workflows: [], runs: [item({ title: 'Running flat' })], more: false })
    await page.flush()
    expect(page.text()).toContain('Finished flat')
    expect(page.text()).not.toContain('Running flat')
  })
  it('says when there is nothing, when only the newest are shown, and when loading failed', async () => {
    expect((await show(listing({ workflows: [] }), { role: executive })).text()).toMatch(/No workflows you can start\..*Nothing here\./s)
    expect((await show(listing({ runs: [item()], more: true }))).text()).toContain('Only the newest items are shown.')
    const failed = (await show({ workflowList: () => { throw refusal('boom', 'functions/internal') } })).text()
    expect(failed).toContain('Request failed. Try again.')
    expect(failed).not.toMatch(/Loading|Nothing here|No workflows you can start/)
  })
  it('offers only workflows open to the role, never an archived one', async () => {
    const workflows = [flow({ id: 'A', name: 'Anyone' }), flow({ id: 'B', name: 'Managers', startRoles: ['manager'] }), flow({ id: 'C', name: 'Old', archived: true })]
    const mine = await show(listing({ workflows }), { role: executive })
    expect(['Anyone', 'Managers', 'Old'].map(name => Boolean(mine.button(name)))).toEqual([true, false, false])
    expect(mine.button('New workflow')).toBeUndefined()
    const all = await show(listing({ workflows }))
    expect(['Anyone', 'Managers', 'Old'].map(name => Boolean(all.button(name)))).toEqual([true, true, false])
  })
  it('archiving sends the version, keeps running items, and offers restore; nothing can be deleted', async () => {
    let archived = false
    const page = await show({ workflowList: () => ({ workflows: [flow({ archived })], runs: [item()], more: false }), workflowArchive: data => { archived = data.archived } })
    await page.click('Archive')
    expect(sent('workflowArchive')).toEqual([{ id: 'W1', version: 3, archived: true }])
    expect(page.text()).toContain('Flat 12')
    expect(page.button('Restore')).toBeDefined()
    expect(page.all().filter(node => node.type === 'button').some(node => /delete/i.test(node.props['aria-label'] ?? node.children.join('')))).toBe(false)
  })
  it('only the starter or an admin may cancel an item, with a reason that survives a refusal', async () => {
    const runs = [item({ startedBy: bala.email })]
    expect((await show(listing({ runs }), { role: executive })).button('Cancel item')).toBeUndefined()
    const page = await show({ ...listing({ runs }), workflowCancel: () => { throw refusal('This workflow item is already closed') } })
    await page.click('Cancel item')
    const confirm = () => page.all().filter(node => node.type === 'button' && node.props.className?.includes('pri') && JSON.stringify(node.children).includes('Cancel item')).slice(-1)[0]!
    expect(confirm().props.disabled).toBe(true)
    await page.change('Reason', '  ')
    expect(confirm().props.disabled).toBe(true)
    await page.change('Reason', 'Buyer left')
    confirm().props.onClick()
    await page.flush()
    expect(page.text()).toContain('already closed')
    expect(page.field('Reason')!.props.value).toBe('Buyer left')
    expect(sent('workflowCancel')).toEqual([{ runId: 'R1', reason: 'Buyer left' }])
  })
  it('a failed start keeps the title and is repeated under the same request id; amounts go in paise', async () => {
    let failing = true
    const page = await show({ workflowStart: () => { if (failing) throw refusal('x', 'functions/unavailable') } })
    await page.click('Handover')
    expect(page.button('Start')!.props.disabled).toBe(true)
    await page.change('Title', 'Flat 12')
    await page.change('Amount', '1234.56')
    await page.click('Start')
    expect(page.text()).toContain('Request failed. Try again.')
    expect(page.field('Title')!.props.value).toBe('Flat 12')
    failing = false
    await page.click('Start')
    const [first, second] = sent('workflowStart')
    expect(first).toMatchObject({ workflowId: 'W1', title: 'Flat 12', amount: 123456, priority: 'normal' })
    expect(second).toEqual(first)
    await page.click('Handover')
    await page.change('Title', 'Flat 12')
    await page.click('Start')
    expect(sent('workflowStart')[2].requestId).not.toBe(first.requestId)
    expect(sent('workflowStart')[2].amount).toBe(0)
  })
  it('a start on its way cannot be sent again', async () => {
    const page = await show({ workflowStart: () => new Promise(() => {}) })
    await page.click('Handover')
    await page.change('Title', 'Flat 12')
    await page.click('Start')
    await expect(page.click('Start')).rejects.toThrow()
    expect(sent('workflowStart')).toHaveLength(1)
  })
  it('the priority a start sends is always one the form shows', async () => {
    const taskPriorities = DEFAULT_CRM_SETTINGS.lists.taskPriorities.map(entry => (entry.id === 'normal' ? { ...entry, active: false } : entry))
    const page = await show({}, { settings: { lists: { ...DEFAULT_CRM_SETTINGS.lists, taskPriorities } } })
    await page.click('Handover')
    expect(shownChoice(page.field('Priority')!)).toBeDefined()
  })
  it('masks numbers in item titles, also in the cancel dialog', async () => {
    const page = await show(listing({ runs: [item({ title: `Call ${PHONE}` })] }), { role: executive, masked: true })
    await page.click('Cancel item')
    expect(page.text()).toContain('Call ')
    expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
  })
  it('after somebody else changed a workflow, opening it again shows the new version', async () => {
    let now = flow()
    const page = await show({ workflowList: () => ({ workflows: [now], runs: [], more: false }), workflowSave: data => { if (data.version !== now.version) throw refusal('Someone else changed this workflow. Reload and try again.', 'functions/aborted') } })
    now = flow({ version: 4, name: 'Handover by Bala' })
    await page.click('Edit')
    await page.change('Name', 'Handover by Asha')
    await page.click('Save')
    expect(page.text()).toContain('Someone else changed this workflow')
    expect(page.field('Name')!.props.value).toBe('Handover by Asha')
    await page.click('Cancel')
    await page.click('Edit')
    expect(page.field('Name')!.props.value).toBe('Handover by Bala')
  })
})

describe('R5.6 workflow editor', () => {
  const show = async (definition?: Row, world: World = {}, save: (data: any) => any = () => ({})) => {
    answer({ workflowSave: save })
    const closed = vi.fn()
    const saved = vi.fn()
    const page = mount(inApp(createElement(WorkflowEditor, { definition: definition as any, roles, staff: [asha, bala] as any, onSaved: saved, onClose: closed }), world))
    await page.flush()
    return { ...page, saved, closed }
  }
  const many = (count: number) => flow({ steps: Array.from({ length: count }, (_, index) => step({ id: `s${index + 1}`, title: `Step ${index + 1}` })) })
  const stepsOf = (index = 0) => sent('workflowSave')[index].steps as Row[]

  it('a workflow keeps at least one step and stops at 20', async () => {
    expect((await show()).button('Remove step 1')!.props.disabled).toBe(true)
    const page = await show(many(19))
    await page.click('Add step')
    expect(page.button('Add step')!.props.disabled).toBe(true)
    await page.change('Title', 'Last')
    await page.change('Who', 'person:bala@example.com')
    await page.click('Save')
    expect(stepsOf()).toHaveLength(20)
    expect(stepsOf()[19]).toMatchObject({ title: 'Last', who: { kind: 'person', email: bala.email } })
  })
  it.each([0, 21])('%i steps are refused before anything is sent', async count => {
    const page = await show(many(count))
    await page.click('Save')
    expect(page.text()).toContain('1 to 20 steps')
    expect(sent('workflowSave')).toEqual([])
  })
  it('a condition stays with its own step when steps are moved or removed', async () => {
    const when = { field: 'priority', op: 'is', value: 'high' }
    const page = await show(flow({ steps: [step({ id: 's1', title: 'One' }), step({ id: 's2', title: 'Two', when }), step({ id: 's3', title: 'Three' })] }))
    await page.click('Move step 2 up')
    await page.click('Remove step 2')
    await page.click('Save')
    expect(stepsOf().map(entry => [entry.title, entry.when])).toEqual([['Two', when], ['Three', undefined]])
    expect(new Set(stepsOf().map(entry => entry.id)).size).toBe(2)
  })
  it.each([['0', true], ['365', true], ['366', false], ['-1', false], ['1.5', false]])('due in %s days is accepted: %s', async (days, accepted) => {
    const page = await show(flow())
    await page.change('Due in (days)', days)
    await page.click('Save')
    expect(sent('workflowSave')).toHaveLength(accepted ? 1 : 0)
  })
  it('an amount condition is entered in rupees and stored in paise', async () => {
    const page = await show(flow())
    await page.change('Only if', 'amount')
    await page.change('Value', '50000')
    await page.click('Save')
    expect(stepsOf()[0].when).toEqual({ field: 'amount', op: 'atLeast', value: 5_000_000 })
  })
  it('a refused save keeps the form, and a save on its way is not repeated', async () => {
    const saving = defer<Row>()
    const page = await show(flow(), {}, () => saving.promise)
    await page.change('Name', 'New name')
    await page.click('Save')
    await expect(page.click('Save')).rejects.toThrow()
    saving.reject(refusal('Someone else changed this workflow. Reload and try again.', 'functions/aborted'))
    await page.flush()
    expect(page.text()).toContain('Someone else changed this workflow')
    expect(page.field('Name')!.props.value).toBe('New name')
    expect(page.saved).not.toHaveBeenCalled()
    expect(sent('workflowSave')).toEqual([expect.objectContaining({ id: 'W1', version: 3 })])
  })
  it('running items are said to keep their steps when an existing workflow is edited', async () => {
    expect((await show(flow())).text()).toContain('Items already running keep the steps they started with.')
    expect((await show()).text()).not.toContain('already running')
  })
  it('a step given to a person who left still shows who that is', async () => {
    const page = await show(flow({ steps: [step({ who: { kind: 'person', email: 'gone@example.com' } })] }))
    expect(shownChoice(page.field('Who')!)).toMatch(/gone@example\.com/)
  })
  it('a step given to a role that was removed still shows that role', async () => {
    const page = await show(flow({ steps: [step({ who: { kind: 'role', role: 'surveyor' } })] }))
    expect(shownChoice(page.field('Who')!)).toMatch(/surveyor/i)
  })
  it.each([['priority', 'taskPriorities', 'urgent'], ['departmentId', 'departments', 'Sales']])('a condition on a hidden %s still shows its name', async (field, list, id) => {
    const lists: any = { ...DEFAULT_CRM_SETTINGS.lists }
    lists[list] = lists[list].map((entry: Row) => (entry.id === id ? { ...entry, label: 'Hidden one', active: false } : entry))
    const page = await show(flow({ steps: [step({ when: { field, op: 'is', value: id } })] }), { settings: { lists } })
    expect(shownChoice(page.field('Value')!)).toMatch(/Hidden one/)
  })
  it('a starting role that was removed can be seen and taken off', async () => {
    const page = await show(flow({ startRoles: ['surveyor'] }))
    expect(page.all().filter(node => node.type === 'input' && node.props.type === 'checkbox' && node.props.checked)).toHaveLength(1)
  })
  it('due days that are hidden for an approval cannot block saving', async () => {
    const page = await show(flow())
    await page.change('Due in (days)', '400')
    await page.change('Kind', 'approval')
    expect(page.field('Due in (days)')).toBeUndefined()
    await page.click('Save')
    expect(sent('workflowSave')).toHaveLength(1)
  })
  it('a long description is limited or refused, never cut without a word', async () => {
    const page = await show(flow())
    const limit = page.field('Description')!.props.maxLength ?? Infinity
    await page.change('Description', 'x'.repeat(Math.min(1001, limit)))
    await page.click('Save')
    const [saved] = sent('workflowSave')
    expect(saved ? saved.description : page.text()).toHaveLength(saved ? Math.min(1001, limit) : page.text().length)
  })
})

const task = (id: string, extra: Row = {}) => ({ id, title: `Job ${id}`, kind: 'task', exec: 'Asha', execEmail: asha.email, start: `${TODAY}T05:00:00.000Z`, status: 'Open', ...extra })
type PageWorld = World & { team?: Row[]; archived?: Row[]; visits?: Row[]; loading?: boolean; email?: string }
async function openPage(rows: Row[], world: PageWorld = {}) {
  let current = rows
  const clean = (list: Row[]) => store.merge(store.fromRemote({ added: list }))
  const element = () => inApp(createElement(Tasks, { tasks: clean(current), visits: world.visits ?? [], staff: [asha, bala] as any, staffNames: ['Asha', 'Bala'], role: (world.role ?? admin) as any, roles, email: world.email ?? asha.email, loading: world.loading,
    teamTasks: clean(world.team ?? []), archivedTasks: clean(world.archived ?? []), actions: { patchVisit: () => {}, patchTask: async () => {} } } as any), world)
  const page = mount(element())
  await page.flush()
  const listed = () => page.all().filter(node => node.type === 'div' && /^task( |$)/.test(node.props.className ?? '')).map(node => String(node.props.className))
  const labelOfButton = (node: Host): string => node.children.map(child => (typeof child === 'string' ? child : labelOfButton(child))).join('')
  const figures = () => page.all().filter(node => node.type === 'div' && node.props.className === 'hr-actions').flatMap(node => node.children as Host[]).map(labelOfButton)
  const go = async (name: string) => {
    const tab = page.all().find(node => node.props.role === 'tab' && labelOfButton(node) === name)
    if (!tab) throw new Error(`No tab "${name}"`)
    tab.props.onClick({ preventDefault() {} })
    await page.flush()
  }
  return { ...page, listed, figures, go, rows: async (next: Row[]) => { current = next; await page.update(element()) } }
}

describe('R5.7 open work', () => {
  const lists = DEFAULT_CRM_SETTINGS.lists
  const custom = { ...lists, taskStatuses: [...lists.taskStatuses, { id: 'c-parked', label: 'Parked', active: false }], projects: [...lists.projects, { id: 'c-plot12', label: 'Old plot', active: false }] }
  const mixed = [
    task('T1', { departmentId: 'Sales', teamEmails: [asha.email, bala.email] }),
    task('T2', { status: 'c-parked', departmentId: 'c-gone01', projectId: 'c-gone02', start: '2026-12-20T05:00:00.000Z' }),
    task('T3', { exec: 'Bala', execEmail: bala.email, approvalRequired: true, closePending: true, projectId: 'c-plot12', start: '2026-10-01T05:00:00.000Z' }),
    task('T4', { exec: 'Bala', execEmail: bala.email, start: '2027-01-05T05:00:00.000Z' }),
    task('T5', { status: 'Done' }), task('T6', { status: 'Cancelled' }),
  ]
  const visit = { id: 'V1', lead: 'Someone', project: 'c-plot12', when: `${TODAY}T05:00:00.000Z`, status: 'Scheduled', exec: 'Asha' }

  it('every figure opens a list of exactly that many tasks', async () => {
    const page = await openPage(mixed, { settings: { lists: custom }, visits: [visit], archived: [task('T9', { archived: 1 })] })
    await page.go('Open work')
    const figures = page.figures()
    expect(figures.length).toBeGreaterThan(8)
    for (const figure of figures) {
      await page.click(figure)
      expect([figure, page.listed().length]).toEqual([figure, Number(figure.split(': ').slice(-1)[0])])
      expect(page.listed().some(name => name.includes('done'))).toBe(false)
      await page.go('Open work')
    }
  })
  it('each group adds up to the open tasks, a shared one once per person, and names hidden projects', () => {
    const groups = pendingGroups(mixed, TODAY, custom)
    expect(groups.map(group => group.figures.reduce((sum, figure) => sum + figure.ids.length, 0))).toEqual([5, 4, 4, 4])
    for (const { figures } of groups) for (const { ids } of figures) expect(new Set(ids).size).toBe(ids.length)
    expect(groups[2].figures.map(figure => figure.label)).toContain('Old plot')
  })
  it('a task without a date is counted and its list opens', async () => {
    const page = await openPage([task('T2'), task('T1', { start: undefined })])
    await page.go('Open work')
    await page.click('No date: 1')
    expect(page.listed()).toHaveLength(1)
    await page.click('Show all tasks')
    expect(page.listed()).toHaveLength(2)
  })
  it('a task without a date does not show a made-up date in the list', async () => {
    const page = await openPage([task('T1', { start: undefined })])
    expect(page.listed()).toHaveLength(1)
    expect(page.text()).not.toContain('1970')
  })
  it('filters and search left on the task tab do not shrink the list a figure opens', async () => {
    const page = await openPage(mixed, { settings: { lists: custom } })
    const search = page.all().find(node => node.props.placeholder === 'Search…')!
    search.props.onChange({ target: { value: 'nothing like this' } })
    await page.change('Show', 'Done')
    await page.change('Person', 'Bala')
    await page.go('Open work')
    await page.click('Asha: 2')
    expect(page.listed()).toHaveLength(2)
  })
  it('a figure larger than one page still leads to all of its tasks', async () => {
    const page = await openPage(Array.from({ length: 130 }, (_, index) => task(`N${index}`)))
    await page.go('Open work')
    await page.click('Asha: 130')
    const left = Number(/\((\d+) left\)/.exec(page.text())?.[1] ?? 0)
    expect(page.listed().length + left).toBe(130)
  })
  it.each([
    ['2026-12-23T00:00:00+05:30', 'Not due yet'], ['2026-12-22T23:59:59+05:30', 'Due today'], ['2026-12-22T00:00:00+05:30', 'Due today'], ['2026-12-21T23:59:59+05:30', '1 to 7 days late'],
    ['2026-12-15T00:00:00+05:30', '1 to 7 days late'], ['2026-12-14T23:59:59+05:30', '8 to 30 days late'], ['2026-11-22T00:00:00+05:30', '8 to 30 days late'], ['2026-11-21T23:59:59+05:30', 'Over 30 days late'],
    ['', 'No date'], [undefined, 'No date'], ['not a date', 'No date'],
  ])('a task for %s is "%s"', (start, age) => expect(ageOf(start, TODAY)).toBe(age))
  it('turns late at midnight in India, not in UTC', async () => {
    const row = task('T1', { start: '2026-12-22T17:00:00.000Z' })
    vi.setSystemTime(new Date('2026-12-22T18:29:59.000Z'))
    const before = await openPage([row])
    await before.go('Open work')
    expect(before.figures()).toContain('Due today: 1')
    vi.setSystemTime(new Date('2026-12-22T18:30:00.000Z'))
    const after = await openPage([row])
    await after.go('Open work')
    expect(after.figures()).toContain('1 to 7 days late: 1')
  })
  it('someone who sees only their own gets their own and shared tasks, each once per person', async () => {
    const mine = task('T1', { teamEmails: [asha.email] })
    const page = await openPage([mine], { role: executive, team: [mine, task('T2', { exec: 'Bala', execEmail: bala.email, teamEmails: [asha.email] })], archived: [task('T3', { archived: 1 })] })
    await page.go('Open work')
    expect(page.figures().slice(0, 2)).toEqual(['Asha: 2', 'Bala: 1'])
    await page.click('Bala: 1')
    expect(page.text()).toContain('Job T2')
    expect(page.listed()).toHaveLength(1)
  })
  it('two people with the same name are two figures', () => {
    const rows = [task('T1'), task('T2', { execEmail: 'asha.two@example.com' })]
    expect(pendingGroups(rows, TODAY, lists)[0].figures.map(figure => figure.ids)).toEqual([['T1'], ['T2']])
  })
  it('leaving through the tabs drops the figure', async () => {
    const page = await openPage(mixed)
    await page.go('Open work')
    await page.click('Bala: 3')
    expect(page.text()).toContain('Showing person: Bala')
    await page.go('Daily report')
    await page.go('Tasks')
    expect(page.text()).not.toContain('Showing person')
  })
  it('shows neither figures nor "No open tasks" while loading, and says so when there are none', async () => {
    const loading = await openPage([], { loading: true })
    await loading.go('Open work')
    expect(loading.text()).not.toContain('No open tasks')
    const empty = await openPage([task('T1', { status: 'Done' })])
    await empty.go('Open work')
    expect(empty.text()).toContain('No open tasks.')
  })
  it('titles behind a figure are masked, and hidden priorities and types keep their names', async () => {
    const hidden = { ...lists, taskPriorities: [{ id: 'c-asap01', label: 'Right away', active: false }], taskKinds: [{ id: 'c-audit1', label: 'Audit', active: false }] }
    const page = await openPage([task('T1', { title: `Call ${PHONE}`, lead: PHONE, leadId: 'L1', kind: 'c-audit1', priority: 'c-asap01' })], { role: manager, masked: true, settings: { lists: hidden } })
    await page.go('Open work')
    await page.click('Asha: 1')
    expect(page.text()).toMatch(/Audit.*Right away/s)
    expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
  })
})

describe('R5.6 complete step on the task', () => {
  const held = task('T1', { workflowRunId: 'R1', workflowStep: 0, teamEmails: [asha.email] })
  const details = async (row: Row, world: PageWorld = {}) => {
    const page = await openPage([row], world)
    await page.change('Show', row.archived ? 'Archived' : 'All')
    await page.click(`Comments and files for ${row.title}`)
    return page
  }

  it.each([
    ['the person it is assigned to', { role: executive }, held, true],
    ['another holder of the role', { role: executive, email: bala.email }, { ...held, teamEmails: [asha.email, bala.email] }, true],
    ['someone who can only see it', { role: manager, email: bala.email }, held, false],
    ['the person it was taken from', { role: manager, email: asha.email }, { ...held, exec: 'Bala', execEmail: bala.email, teamEmails: [bala.email] }, false],
    ['the assignee once it is done', { role: executive }, { ...held, status: 'Done' }, false],
    ['the assignee once it is cancelled', { role: executive }, { ...held, status: 'Cancelled' }, false],
    ['the assignee of an ordinary task', { role: executive }, task('T1'), false],
  ] as [string, PageWorld, Row, boolean][])('%s', async (_who, world, row, offered) => {
    expect(Boolean((await details(row, world)).button('Complete step'))).toBe(offered)
  })
  it('is not offered on an archived task', async () => {
    const page = await openPage([], { archived: [{ ...held, archived: 1 }] })
    await page.change('Show', 'Archived')
    await page.click('Comments and files for Job T1')
    expect(page.text()).toContain('Restore')
    expect(page.button('Complete step')).toBeUndefined()
  })
  it('sends the first step as 0 once, and keeps the note when refused', async () => {
    const saving = defer<Row>()
    answer({ workflowStepDone: () => saving.promise })
    const page = await details(held)
    await page.change('Note for this workflow step', '  Papers checked ')
    await page.click('Complete step')
    await expect(page.click('Complete step')).rejects.toThrow()
    saving.reject(refusal('This step is already closed'))
    await page.flush()
    expect(sent('workflowStepDone')).toEqual([{ runId: 'R1', step: 0, note: 'Papers checked' }])
    expect(page.text()).toContain('This step is already closed')
    expect(page.field('Note for this workflow step')!.props.value).toBe('  Papers checked ')
  })
  it('a late refusal does not show on the next task opened', async () => {
    const saving = defer<Row>()
    answer({ workflowStepDone: () => saving.promise })
    const page = await openPage([held, { ...held, id: 'T2', title: 'Job T2', workflowRunId: 'R2' }])
    await page.click('Comments and files for Job T1')
    await page.change('Note for this workflow step', 'For T1')
    await page.click('Complete step')
    await page.click('Close')
    await page.click('Comments and files for Job T2')
    saving.reject(refusal('This step is already closed'))
    await page.flush()
    expect(page.text()).not.toContain('already closed')
    expect(page.field('Note for this workflow step')!.props.value).toBe('')
  })
})
