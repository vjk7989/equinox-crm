import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasCycle } from '../../functions/src/construction/constructionLib'

const remote = vi.hoisted(() => ({ call: vi.fn(), put: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))

const { Construction } = await import('./Construction')
const { SignOutCheck } = await import('./SignOutCheck')
const { clearConstructionDrafts, draftKeys, expireDrafts, readDraft, unsentKeys, writeDraft } = await import('./drafts')
const { withDates } = await import('./Schedule')
const wait = globalThis.setTimeout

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
      await new Promise(resolve => wait(resolve, 0))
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

type Page = ReturnType<typeof mount>
const refusal = (message: string, code = 'functions/failed-precondition') => Object.assign(new Error(message), { code })
const offline = () => refusal('internal', 'functions/internal')
const CONFLICT = 'Someone else changed this record. Reload and try again.'
const conflict = () => refusal(CONFLICT, 'functions/aborted')
const later = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes }); return { promise, resolve } }
const choice = (id: string, label: string, active = true) => ({ id, label, active })
const TODAY = '2026-12-22'
const DAY = 86_400_000

let site: Row
let handlers: Record<string, (data: Row) => unknown>
let me = ''
let people = 0
const sent = (name: string) => remote.call.mock.calls.filter(call => call[0] === name).map(call => call[1] as Row)
const work = (id: string, extra: Row = {}): Row => ({ id, name: id, plannedStart: '2026-12-01', plannedEnd: '2026-12-10', actualStart: '', actualEnd: '', progress: 0, dependsOn: [], contractorId: '', cancelled: false, ...extra })
const plan = (activities: Row[], extra: Row = {}): Row => ({ id: 'p-p', projectId: 'p', unitId: '', rev: 1, activities, updatedBy: 'other@x.com', ...extra })
const rev = (n: number, label: string, superseded: boolean) => ({ n, label, note: '', by: 'other@x.com', at: '2026-12-20T05:00:00Z', superseded })
const drawing = (extra: Row = {}): Row => ({ id: 'd1', unitId: '', number: 'A-1', title: 'Ground floor', rev: 3, archived: false, revisions: [rev(1, 'R0', true), rev(2, 'R1', false)], ...extra })
const setSite = (patch: Row) => { site = { ...site, ...patch } }

beforeEach(() => {
  me = `person${++people}@x.com`
  site = {
    today: TODAY, version: 1, canManage: true, projects: [choice('p', 'North Block'), choice('p2', 'South Block')], vendors: [{ id: 'v1', name: 'Rao Builders' }, { id: 'v2', name: 'Old Hands', archived: true }],
    settings: {
      viewRoles: [], manageRoles: ['engineer', 'gone-role'], activities: [choice('slab', 'Slab'), choice('roof', 'Roof', false)], trades: [choice('mason', 'Mason')], snagTypes: [choice('crack', 'Crack')], weather: [choice('rain', 'Rain')],
      correctDays: 2, alertDays: 3, draftDays: 7, checklists: [{ id: 'c1', label: 'Tiling', active: true, points: [choice('a', 'Level')] }],
    },
    units: [choice('u1', '101')], schedules: [], oldPlans: [], drawings: [], tasks: [], reports: [], snags: [], inspections: [],
  }
  let files = 0
  handlers = {
    conSiteGet: ({ projectId }) => { if (projectId) return site; const { today, version, canManage, projects, vendors, settings } = site; return { today, version, canManage, projects, vendors, settings } },
    conScheduleSave: data => {
      const old = site.schedules.find((row: Row) => row.unitId === data.unitId)
      if (data.rev !== (old?.rev ?? 0)) throw conflict()
      if (hasCycle(data.activities)) throw refusal('Activities depend on each other in a circle', 'functions/invalid-argument')
      setSite({ schedules: [...site.schedules.filter((row: Row) => row !== old), plan(data.activities, { id: `s-${data.unitId}`, unitId: data.unitId, rev: data.rev + 1 })] })
      return { rev: data.rev + 1 }
    },
    conDrawingSave: ({ id, requestId, projectId: _project, rev: seen, ...own }) => {
      const old = site.drawings.find((row: Row) => row.id === (id ?? requestId))
      if (old && old.requestId !== requestId && old.rev !== seen) throw conflict()
      const next = drawing({ revisions: [], archived: false, ...old, ...own, requestId, id: id ?? requestId, rev: (old?.rev ?? 0) + 1 })
      setSite({ drawings: [...site.drawings.filter((row: Row) => row !== old), next] })
      return { id: next.id, rev: next.rev }
    },
    conDrawingRevisionAdd: ({ id, label }) => {
      const old = site.drawings.find((row: Row) => row.id === id)
      const n = old.revisions.length + 1
      setSite({ drawings: [{ ...old, rev: old.rev + 1, revisions: [...old.revisions.map((row: Row) => ({ ...row, superseded: true })), rev(n, label || String(n), false)] }] })
      return { id, n }
    },
    conUploadUrl: ({ type }) => ({ url: 'https://up.test/x', path: `construction/drawing/p/${++files}`, headers: { 'x-type': type } }),
    conFileUrl: ({ id, n }) => ({ url: `https://files.test/${id}/${n}` }),
    conTaskCreate: data => {
      const old = site.tasks.find((row: Row) => row.id === data.requestId)
      if (old) return { id: old.id, changed: old.title !== data.title }
      if (data.unitId && !site.units.some((row: Row) => row.id === data.unitId)) throw refusal('That villa is not in this project', 'functions/invalid-argument')
      setSite({ tasks: [...site.tasks, { id: data.requestId, unitId: data.unitId, title: data.title, status: 'Open', exec: data.assignee, start: `${data.dueDate}T04:30:00Z` }] })
      return { id: data.requestId }
    },
    conSettingsSave: ({ version, ...own }) => {
      if (version !== site.version) throw refusal('Someone else changed these settings. Reload and try again.', 'functions/aborted')
      setSite({ version: version + 1, settings: { ...site.settings, ...own } })
      return { version: version + 1 }
    },
  }
  remote.call.mockReset().mockImplementation(async (name: string, data: Row) => { if (!handlers[name]) throw refusal(`No answer for ${name}`); return { data: structuredClone(await handlers[name](data)) } })
  remote.put.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('fetch', remote.put)
})
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); for (const key of await draftKeys('')) await clearConstructionDrafts(key.split('|')[0]) })

const STAFF = [{ email: 'asha@x.com', name: 'Asha' }, { email: 'asha2@x.com', name: 'Asha' }]
const ROLES = [{ id: 'admin', label: 'Admin' }, { id: 'engineer', label: 'Site engineer' }, { id: 'sales', label: 'Sales' }]
const start = async (email = me, isAdmin = true) => { const page = mount(createElement(Construction, { email, isAdmin, staff: STAFF as any, roles: ROLES })); await page.flush(); return page }
const leave = (page: Page) => page.update(createElement('div'))
const tab = async (page: Page, name: string) => { page.all().find(node => node.props.role === 'tab' && page.words(node) === name)!.props.onClick(); await page.flush() }
const value = (page: Page, label: string, index = 0) => page.fields(label)[index]?.props.value
const open = async (name: string, email = me) => {
  const page = await start(email)
  if (value(page, 'Project') !== 'p') await page.change('Project', 'p')
  await tab(page, name)
  return page
}
const buttons = (page: Page, label: string) => page.all().filter(node => node.type === 'button' && page.words(node).replace('Saving…', '') === label)
const usable = (page: Page, label: string) => buttons(page, label).some(node => !node.props.disabled)
const press = async (page: Page, label: string, times = 1) => {
  if (!buttons(page, label).length) throw new Error(`No button "${label}"`)
  for (let turn = 0; turn < times; turn += 1) { const found = buttons(page, label)[0]; if (found && !found.props.disabled) found.props.onClick({ preventDefault() {} }) }
  await page.flush()
}
const options = (page: Page, label: string, index = 0) => page.within(page.fields(label)[index]).filter(node => node.type === 'option').map(node => page.words(node))
const stored = (unitId = '') => site.schedules.find((row: Row) => row.unitId === unitId)?.activities as Row[]
const loseAnswer = (name: string) => { const works = handlers[name]; handlers[name] = async data => { handlers[name] = works; await works(data); throw offline() } }
const failOnce = (name: string, error: Error) => { const works = handlers[name]; handlers[name] = () => { handlers[name] = works; throw error } }
const slowRead = () => { const reads = handlers.conSiteGet; const wait = later<void>(); handlers.conSiteGet = async data => { await wait.promise; return reads(data) }; return () => { handlers.conSiteGet = reads; wait.resolve() } }

describe('Schedule', () => {
  const form = async (...rows: Row[]) => { setSite({ schedules: rows.length ? [plan(rows)] : [] }); return open('Schedule') }

  it('progress asks for a start date and 100% for a finish date, filled with today and open to change', async () => {
    const page = await form(work('Slab'))
    await page.change('Progress, %', '40')
    expect([value(page, 'Actual start'), value(page, 'Actual finish')]).toEqual([TODAY, ''])
    await page.change('Progress, %', '100')
    expect(value(page, 'Actual finish')).toBe(TODAY)
    await page.change('Actual start', '2026-12-02'); await page.change('Actual finish', '2026-12-09')
    await press(page, 'Save schedule')
    expect(stored()[0]).toMatchObject({ progress: 100, actualStart: '2026-12-02', actualEnd: '2026-12-09' })
  })
  it('never holds dates and progress the server refuses, in whatever order the form lets them be typed', () => {
    const patches: Row[] = [{ progress: 0 }, { progress: 50 }, { progress: 100 }, { actualStart: '' }, { actualStart: '2026-12-02' }, { actualEnd: '' }, { actualEnd: '2026-12-09' }]
    const states = [work('a')]
    for (let depth = 0; depth < 3; depth += 1) for (const row of [...states]) for (const patch of patches) if (!row.actualEnd || !('progress' in patch)) states.push(withDates(row as any, patch, TODAY))
    const wrong = states.filter(row => (row.progress > 0 && !row.actualStart) || (row.progress === 100) !== Boolean(row.actualEnd))
    expect(wrong.slice(0, 2)).toEqual([])
  })
  it.each([['-5', 0], ['150', 100], ['49.6', 50], ['', 0], ['abc', 0]])('takes typed progress %j as %s', async (typed, kept) => {
    const page = await form(work('Slab'))
    await page.change('Progress, %', typed)
    expect(value(page, 'Progress, %')).toBe(kept)
  })
  it('shows planned, actual and forecast, with days late from the first one', async () => {
    const page = await form(work('Slab', { actualStart: '2026-12-01', progress: 50 }), work('Walls', { plannedStart: '2026-12-11', plannedEnd: '2026-12-15', dependsOn: ['Slab'] }))
    expect(page.text()).toMatch(/33% done.*15 Dec 2026, forecast 31 Dec 2026/)
    expect(page.text()).toContain('16 days late.')
    expect(page.text()).toMatch(/Slab 50% · planned 01 Dec 2026 to 10 Dec 2026 · actual 01 Dec 2026 to not yet · forecast 26 Dec 2026, 16 days late/)
  })
  it('a circle typed in the form does not break the page, is refused in words and can be put right', async () => {
    const page = await form(work('A'), work('B', { dependsOn: ['A'] }))
    await page.change('B', true)
    await press(page, 'Save schedule')
    expect(page.text()).toContain('Activities depend on each other in a circle')
    expect(page.fields('B')[0].props.checked).toBe(true)
    await page.change('B', false)
    await press(page, 'Save schedule')
    expect(stored().map(row => row.dependsOn)).toEqual([[], ['A']])
  })
  it('cancelled work stays in sight and sent, with what waits on it', async () => {
    const page = await form(work('A'), work('B', { dependsOn: ['A'] }))
    await page.change('Cancelled', true)
    expect(page.text()).toContain('A (cancelled)')
    await press(page, 'Save schedule')
    expect(stored()).toMatchObject([{ id: 'A', cancelled: true }, { id: 'B', dependsOn: ['A'] }])
  })
  it('an activity added by mistake can be taken away again before it is saved', async () => {
    const page = await form(work('Slab'))
    await page.change('Progress, %', '40')
    await press(page, 'Add another kind')
    expect(usable(page, 'Save schedule')).toBe(false)
    const away = page.all().find(node => node.type === 'button' && /remove|discard|delete|undo/i.test(`${node.props['aria-label'] ?? ''} ${page.words(node)}`))
    expect(away).toBeDefined()
  })
  it('offers live standard activities only, and needs both planned dates in order', async () => {
    const page = await form()
    expect(options(page, 'Standard activity')).toEqual(['Choose…', 'Slab'])
    await page.change('Standard activity', 'slab')
    expect(value(page, 'Activity')).toBe('Slab')
    expect(usable(page, 'Save schedule')).toBe(false)
    await page.change('Planned start', '2026-12-10'); await page.change('Planned finish', '2026-12-09')
    expect(usable(page, 'Save schedule')).toBe(false)
    await page.change('Planned finish', '2026-12-10')
    await press(page, 'Save schedule', 3)
    expect(sent('conScheduleSave')).toHaveLength(1)
    expect(sent('conScheduleSave')[0]).toMatchObject({ projectId: 'p', unitId: '', rev: 0 })
    expect(page.text()).not.toContain('Not sent yet')
  })
  it('a moved villa shows its earlier plan to read only, and starts a new one', async () => {
    setSite({ oldPlans: [plan([work('Old slab', { progress: 60, actualStart: '2026-12-01' })], { id: 'u-u1', projectId: 'p2', unitId: 'u1' })] })
    const page = await open('Schedule')
    expect(page.text()).not.toContain('Old slab')
    await page.change('Villa', 'u1')
    expect(page.text()).toContain('Made under South Block. It can be read, not changed.')
    expect(page.text()).toContain('Old slab 60%')
    expect(page.fields('Progress, %')).toHaveLength(0)
    await page.change('Standard activity', 'slab')
    await page.change('Planned start', TODAY); await page.change('Planned finish', TODAY)
    await press(page, 'Save schedule')
    expect(sent('conScheduleSave')[0]).toMatchObject({ rev: 0, unitId: 'u1' })
    expect(sent('conScheduleSave')[0].activities.map((row: Row) => row.name)).toEqual(['Slab'])
  })
  it('keeps the plan of each villa and the common works apart', async () => {
    const page = await form(work('Road'))
    await page.change('Progress, %', '10')
    await page.change('Villa', 'u1')
    expect(page.text()).toContain('No activities yet.')
    await page.change('Villa', '')
    expect(value(page, 'Progress, %')).toBe(10)
  })
  it('an archived or removed contractor is named, not blank, and not offered anew', async () => {
    const page = await form(work('A', { contractorId: 'v2' }), work('B', { contractorId: 'ghost' }), work('C'))
    expect(options(page, 'Contractor', 0)).toContain('Old Hands (removed)')
    expect(options(page, 'Contractor', 1)).toContain('Removed from the list')
    expect(options(page, 'Contractor', 2)).toEqual(['Own labour', 'Rao Builders'])
  })
  it('someone who may only look can change nothing', async () => {
    setSite({ canManage: false })
    const page = await form(work('A'), work('B'))
    const inputs = page.all().filter(node => node.type === 'input')
    expect(inputs.every(node => node.props.readOnly || node.props.disabled)).toBe(true)
    expect(page.fields('Contractor')[0].props.disabled).toBe(true)
    expect(['Save schedule', 'Add another kind'].flatMap(label => buttons(page, label))).toEqual([])
  })
  it('a conflict keeps what was typed and takes the activity another person added', async () => {
    const page = await form(work('A'))
    await page.change('Progress, %', '40')
    setSite({ schedules: [plan([work('A'), work('Theirs')], { rev: 2 })] })
    await press(page, 'Save schedule')
    expect(page.text()).toContain(CONFLICT)
    expect(value(page, 'Progress, %')).toBe(40)
    await press(page, 'Save schedule')
    expect(stored()).toMatchObject([{ id: 'A', progress: 40 }, { id: 'Theirs' }])
  })
  it("a conflict on one activity does not put back another person's change to a different field of it", async () => {
    const page = await form(work('A'))
    await page.change('Progress, %', '40')
    setSite({ schedules: [plan([work('A', { contractorId: 'v1', plannedEnd: '2026-12-30' })], { rev: 2 })] })
    await press(page, 'Save schedule')
    await press(page, 'Save schedule')
    expect(stored()[0]).toMatchObject({ progress: 40, contractorId: 'v1', plannedEnd: '2026-12-30' })
  })
  it('what is typed while the schedule is on its way is not lost', async () => {
    const page = await form(work('A'), work('B'))
    const wait = later<void>()
    const works = handlers.conScheduleSave
    handlers.conScheduleSave = async data => { await wait.promise; return works(data) }
    await page.change('Progress, %', '40')
    await press(page, 'Save schedule')
    if (!page.fields('Progress, %')[1].props.disabled && !page.fields('Progress, %')[1].props.readOnly) {
      await page.change('Progress, %', '70', 1)
      wait.resolve(); await page.flush()
      expect(value(page, 'Progress, %', 1)).toBe(70)
    }
  })
  it('a change made before the saved plan is read back does not undo the save', async () => {
    const page = await form(work('A'))
    await page.change('Progress, %', '40')
    const answer = slowRead()
    await press(page, 'Save schedule')
    const field = page.fields('Contractor')[0]
    if (field && !field.props.disabled) await page.change('Contractor', 'v1')
    answer(); await page.flush()
    expect(value(page, 'Progress, %')).toBe(40)
  })
  it('a save whose answer was lost does not ask for the same work again', async () => {
    const page = await form(work('A'))
    await page.change('Progress, %', '40')
    loseAnswer('conScheduleSave')
    await press(page, 'Save schedule')
    await press(page, 'Save schedule')
    expect(stored()).toHaveLength(1)
    expect(stored()[0].progress).toBe(40)
    expect(page.text()).not.toMatch(/Not sent yet|Someone else/)
  })
  it('is kept after leaving, for this person only', async () => {
    const page = await form(work('A'))
    await page.change('Progress, %', '40')
    await leave(page)
    expect(value(await open('Schedule', 'other@x.com'), 'Progress, %')).toBe(0)
    const again = await open('Schedule')
    expect(value(again, 'Progress, %')).toBe(40)
    expect(again.text()).toContain('Not sent yet')
  })
})

describe('Drawings', () => {
  const pdf = (name = 'plan.pdf', type = 'application/pdf', size = 5) => new File([new Uint8Array(size)], name, { type })
  const pick = async (page: Page, file: File, times = 1) => { const field = page.fields('File (PDF, JPG, PNG)')[0]; for (let turn = 0; turn < times; turn += 1) field.props.onChange({ target: { files: [file], value: 'x' } }); await page.flush() }
  const rows = (page: Page) => page.all().filter(node => node.props.className === 'cset-row' && page.words(node).startsWith('Revision')).map(node => page.words(node))
  const withOne = (extra: Row = {}) => { setSite({ drawings: [drawing(extra)] }); return open('Drawings') }

  it('marks one revision current, the newest first, and opens the one asked for', async () => {
    const page = await withOne()
    expect(rows(page)[0]).toMatch(/^Revision R1 Current/)
    expect(rows(page)[1]).toMatch(/^Revision R0 Superseded/)
    buttons(page, 'Get file')[1].props.onClick(); await page.flush()
    expect(sent('conFileUrl')).toEqual([{ kind: 'drawing', id: 'd1', n: 1 }])
    const link = page.all().filter(node => node.type === 'a')
    expect(link.map(node => node.props.href)).toEqual(['https://files.test/d1/1'])
    expect(rows(page)[1]).toContain('Open file')
  })
  it('a file opened before a newer revision came is then marked superseded', async () => {
    const page = await withOne()
    await press(page, 'Get file')
    await page.change('Revision name', 'R2')
    await pick(page, pdf())
    expect(rows(page).map(row => /Current|Superseded/.exec(row)![0])).toEqual(['Current', 'Superseded', 'Superseded'])
    expect(rows(page)[0]).toMatch(/R2.*Get file/)
    expect(rows(page)[1]).toMatch(/R1.*Superseded.*Open file/)
  })
  it('an archived drawing is out of the list, and when asked for is not shown as current', async () => {
    const page = await withOne({ archived: true })
    expect(page.text()).toContain('No drawings.')
    await page.change('Show archived', true)
    expect(page.text()).toMatch(/archived/i)
    expect(rows(page).join()).not.toContain('Current')
    expect(page.fields('File (PDF, JPG, PNG)')).toHaveLength(0)
    await press(page, 'Restore')
    expect(sent('conDrawingSave')[0]).toMatchObject({ id: 'd1', rev: 3, archived: false, title: 'Ground floor' })
  })
  it.each([['notes.docx', 'application/msword', 5], ['noname', '', 5], ['empty.pdf', 'application/pdf', 0]])('refuses %s in words before anything is sent', async (name, type, size) => {
    const page = await withOne()
    await page.change('Revision name', 'R2')
    await pick(page, pdf(name, type, size))
    expect(page.text()).toMatch(/Upload a PDF, JPG or PNG|That file is empty/)
    expect([sent('conUploadUrl').length, remote.put.mock.calls.length]).toEqual([0, 0])
    expect(value(page, 'Revision name')).toBe('R2')
  })
  it.each([['lost', () => Promise.reject(new TypeError('Failed to fetch'))], ['refused', () => Promise.resolve({ ok: false })]])('an upload that is %s adds no revision, keeps the words and can be tried again', async (_how, put) => {
    const page = await withOne()
    await page.change('Revision name', 'R2')
    remote.put.mockImplementationOnce(put)
    await pick(page, pdf())
    expect(page.text()).toContain('The file was not uploaded.')
    expect(sent('conDrawingRevisionAdd')).toEqual([])
    expect(value(page, 'Revision name')).toBe('R2')
    await pick(page, pdf())
    expect(site.drawings[0].revisions).toHaveLength(3)
    expect(value(page, 'Revision name')).toBe('')
  })
  it('one file picked twice in a hurry is one revision', async () => {
    const page = await withOne()
    await pick(page, pdf(), 2)
    expect(sent('conDrawingRevisionAdd')).toHaveLength(1)
    expect(sent('conDrawingRevisionAdd')[0]).toMatchObject({ id: 'd1', path: 'construction/drawing/p/1' })
  })
  it('a revision whose answer was lost is not told as failed while it is shown as current', async () => {
    const page = await withOne()
    await page.change('Revision name', 'R2')
    loseAnswer('conDrawingRevisionAdd')
    await pick(page, pdf())
    await pick(page, pdf())
    expect(site.drawings[0].revisions.map((row: Row) => row.label)).toEqual(['R0', 'R1', 'R2'])
  })
  it('a new drawing is made once: double tap, lost answer, then again', async () => {
    const page = await open('Drawings')
    await press(page, 'New drawing')
    expect(usable(page, 'Save drawing')).toBe(false)
    await page.change('Title', '  '); expect(usable(page, 'Save drawing')).toBe(false)
    await page.change('Title', 'Roof')
    loseAnswer('conDrawingSave')
    await press(page, 'Save drawing', 2)
    expect(value(page, 'Title')).toBe('Roof')
    await press(page, 'Save drawing')
    expect(site.drawings).toHaveLength(1)
    expect(page.text()).toContain('No file yet.')
  })
  it('a conflict keeps the typed title, and the next save does not put back what another person changed', async () => {
    const page = await withOne()
    await press(page, 'Edit details')
    await page.change('Title', 'Ground floor plan')
    setSite({ drawings: [drawing({ rev: 4, number: 'B-7', unitId: 'u1' })] })
    await press(page, 'Save drawing')
    expect(page.text()).toContain(CONFLICT)
    expect(value(page, 'Title')).toBe('Ground floor plan')
    await press(page, 'Save drawing')
    expect(site.drawings[0]).toMatchObject({ title: 'Ground floor plan', number: 'B-7', unitId: 'u1' })
  })
  it('does not say an entry is kept on this phone when it is not', async () => {
    const page = await open('Drawings')
    await press(page, 'New drawing')
    await page.change('Title', 'Roof')
    failOnce('conDrawingSave', offline())
    await press(page, 'Save drawing')
    if (!page.text().includes('kept on this phone')) return
    await leave(page)
    const again = await open('Drawings')
    if (buttons(again, 'New drawing').length) await press(again, 'New drawing')
    expect(value(again, 'Title')).toBe('Roof')
  })
  it('of a removed villa are named so, and one who may only look can open but not change them', async () => {
    setSite({ canManage: false })
    const page = await withOne({ unitId: 'gone' })
    expect(page.text()).toContain('Villa (removed)')
    expect(usable(page, 'Get file')).toBe(true)
    expect(['New drawing', 'Edit details', 'Archive'].flatMap(label => buttons(page, label))).toEqual([])
    expect(page.fields('File (PDF, JPG, PNG)')).toHaveLength(0)
  })
  it('a double tap archives once, and a refusal is told', async () => {
    const page = await withOne()
    failOnce('conDrawingSave', conflict())
    await press(page, 'Archive', 2)
    expect(sent('conDrawingSave')).toHaveLength(1)
    expect(page.text()).toContain(CONFLICT)
    await press(page, 'Archive')
    expect(page.text()).toContain('No drawings.')
  })
})

describe('Site tasks', () => {
  const typed = async () => { const page = await open('Tasks'); await page.change('What to do', 'Check slab'); await page.change('Due', '2026-12-23'); await page.change('Who', 'asha@x.com'); return page }
  it('is made once on a double tap, for the site, and shown', async () => {
    const page = await open('Tasks')
    expect(usable(page, 'Make task')).toBe(false)
    await page.change('What to do', 'Check slab'); await page.change('Due', '2026-12-23')
    expect(usable(page, 'Make task')).toBe(false)
    await page.change('Who', 'asha@x.com'); await page.change('Villa', 'u1')
    await press(page, 'Make task', 3)
    expect(sent('conTaskCreate')).toMatchObject([{ projectId: 'p', unitId: 'u1', title: 'Check slab', dueDate: '2026-12-23', assignee: 'asha@x.com' }])
    expect(page.text()).toContain('Task made.')
    expect(page.text()).toMatch(/Villa 101 · asha@x.com · 23 Dec 2026/)
    expect(value(page, 'What to do')).toBe('')
  })
  it('tells two people of one name apart', async () => {
    const names = options(await open('Tasks'), 'Who')
    expect(new Set(names).size).toBe(3)
    expect(names.join()).toContain('asha2@x.com')
  })
  it('for a villa removed since is refused in words, kept, and sent once another is chosen', async () => {
    const page = await typed()
    await page.change('Villa', 'u1')
    setSite({ units: [], tasks: [{ id: 't0', unitId: 'u1', title: 'Older', status: 'Done', exec: 'Asha', start: { _seconds: 1766471400 } }] })
    await press(page, 'Make task')
    expect(page.text()).toContain('That villa is not in this project')
    expect(options(page, 'Villa')).toContain('Removed from the list')
    expect(page.text()).toContain('Villa (removed) · Asha · 23 Dec 2025')
    expect(value(page, 'What to do')).toBe('Check slab')
    await page.change('Villa', '')
    await press(page, 'Make task')
    expect(site.tasks).toHaveLength(2)
  })
  it('is one task when only the answer was lost, also after leaving the page', async () => {
    const page = await typed()
    loseAnswer('conTaskCreate')
    await press(page, 'Make task')
    await leave(page)
    const again = await open('Tasks')
    await press(again, 'Make task')
    expect(site.tasks).toHaveLength(1)
    const ids = sent('conTaskCreate').map(row => row.requestId)
    expect(ids[0]).toBe(ids[1])
    await again.change('What to do', 'Next'); await again.change('Due', '2026-12-23'); await again.change('Who', 'asha@x.com')
    await press(again, 'Make task')
    expect(site.tasks).toHaveLength(2)
  })
  it('words changed after a lost answer are told as not taken', async () => {
    const page = await typed()
    loseAnswer('conTaskCreate')
    await press(page, 'Make task')
    await page.change('What to do', 'Check walls')
    await press(page, 'Make task')
    expect(page.text()).toContain('already been made')
    expect(site.tasks.map((row: Row) => row.title)).toEqual(['Check slab'])
  })
  it('typed while another is on its way is not lost', async () => {
    const page = await typed()
    const wait = later<void>()
    const works = handlers.conTaskCreate
    handlers.conTaskCreate = async data => { await wait.promise; return works(data) }
    await press(page, 'Make task')
    if (page.fields('What to do')[0].props.disabled) return
    await page.change('What to do', 'Check walls')
    wait.resolve(); await page.flush()
    expect(value(page, 'What to do')).toBe('Check walls')
  })
  it('someone who may only look sees the list and no form', async () => {
    setSite({ canManage: false })
    const page = await open('Tasks')
    expect(page.text()).toContain('No site tasks.')
    expect(page.fields('What to do')).toHaveLength(0)
  })
})

describe('Settings', () => {
  const CORRECT = 'Days a daily report can be corrected'
  const KEEP = 'Days an unsent entry is kept on a phone'
  const adds = async (page: Page, noun: string, label: string) => {
    const add = page.all().find(node => node.type === 'button' && page.words(node) === `Add ${noun}`)!
    add.props.onClick(); await page.flush()
    const inputs = page.all().filter(node => node.type === 'input' && node.props['aria-label'] === `${noun[0].toUpperCase()}${noun.slice(1)} name`)
    inputs[inputs.length - 1].props.onChange({ target: { value: label } }); await page.flush()
  }
  it('are shown to admins only', async () => {
    const tabs = (page: Page) => page.all().filter(node => node.props.role === 'tab').map(node => page.words(node))
    expect(tabs(await start())).toContain('Settings')
    expect(tabs(await start(me, false))).not.toContain('Settings')
  })
  it.each([[CORRECT, '', false], [CORRECT, '-1', false], [CORRECT, '366', false], [CORRECT, '1.5', false], [CORRECT, '0', true], [CORRECT, '365', true], [KEEP, '0', false], [KEEP, '1', true]])('%s takes %j: %s', async (label, typed, saves) => {
    const page = await open('Settings')
    await page.change(label, typed)
    expect(usable(page, 'Save settings')).toBe(saves)
    if (!saves) expect(page.text()).toContain(`${label}: a whole number`)
  })
  it.each(['mason', ' MASON ', ''])('a second trade named %j is stopped with the reason', async name => {
    const page = await open('Settings')
    await adds(page, 'trade', name)
    expect(usable(page, 'Save settings')).toBe(false)
    expect(page.text()).toMatch(/Trades: (names must be different|every item needs a name)/)
  })
  it('a checklist without points is stopped with the reason', async () => {
    const page = await open('Settings')
    await adds(page, 'checklist', 'Painting')
    expect(usable(page, 'Save settings')).toBe(false)
    expect(page.text()).toMatch(/Painting: keep at least one/)
  })
  it('a role that was removed stays in sight until it is unticked; admin is never asked for', async () => {
    const page = await open('Settings')
    expect(page.fields('Removed role')).toHaveLength(1)
    expect(page.fields('Admin')).toHaveLength(0)
    await page.change('Removed role', false)
    await press(page, 'Save settings', 2)
    expect(sent('conSettingsSave')).toHaveLength(1)
    expect(sent('conSettingsSave')[0]).toMatchObject({ version: 1, manageRoles: ['engineer'] })
    expect(page.text()).toContain('Saved')
  })
  it("two admins at once: typed numbers stay, and the other's role and trade are not switched off by the next save", async () => {
    const page = await open('Settings')
    await page.change(CORRECT, '9')
    await page.change('Sales', true)
    await adds(page, 'trade', 'Welder')
    setSite({ version: 2, settings: { ...site.settings, alertDays: 11, viewRoles: ['engineer'], trades: [choice('mason', 'Mason'), choice('tiler', 'Tiler')] } })
    await press(page, 'Save settings')
    expect(page.text()).toContain('Someone else changed these settings')
    expect([value(page, CORRECT), value(page, 'Alert when an activity is this many days late (0 is off)')]).toEqual(['9', 11].map(Number))
    await press(page, 'Save settings')
    expect(site.settings).toMatchObject({ correctDays: 9, alertDays: 11 })
    expect(site.settings.viewRoles.slice().sort()).toEqual(['engineer', 'sales'])
    expect(site.settings.trades.map((row: Row) => row.label).sort()).toEqual(['Mason', 'Tiler', 'Welder'])
  })
  it('what is typed while they are being saved is not lost', async () => {
    const page = await open('Settings')
    await page.change(CORRECT, '9')
    const wait = later<void>()
    const works = handlers.conSettingsSave
    handlers.conSettingsSave = async data => { await wait.promise; return works(data) }
    await press(page, 'Save settings')
    if (page.fields(KEEP)[0].props.disabled) return
    await page.change(KEEP, '30')
    wait.resolve(); await page.flush()
    expect(value(page, KEEP)).toBe(30)
  })
})

describe('Expiry of unsent entries', () => {
  const entry = (savedAt?: number) => ({ savedAt, fields: { work: 'Private words' }, base: {}, photos: [], requestId: 'r' })
  // 18:30Z is midnight in India.
  const midnight = Date.parse('2026-12-22T18:30:00Z')
  it.each([[0, 0], [1, 1], [-1, 0], [-DAY, 0]])('at 7 days and %s ms, around India midnight, drops %s', async (over, gone) => {
    await writeDraft(`${me}|report|p|2026-12-15`, entry(midnight - 7 * DAY - over))
    expect(await expireDrafts(me, 7, midnight)).toBe(gone)
    expect(await unsentKeys(me)).toHaveLength(1 - gone)
  })
  it('one saved just before midnight is not gone just after it', async () => {
    await writeDraft(`${me}|report|p|2026-12-22`, entry(midnight - 1000))
    expect(await expireDrafts(me, 1, midnight + 1000)).toBe(0)
  })
  it('tells how many of mine went, never the count, name or words of another person', async () => {
    const old = Date.now() - 8 * DAY
    await writeDraft(`${me}|snag|p|new`, entry(old))
    await writeDraft('ravi@x.com|snag|p|new', entry(old)); await writeDraft('ravi@x.com|report|p|2026-12-01', entry(old))
    const page = await start()
    expect(page.text()).toContain('1 unsent entry older than 7 days was removed from this phone.')
    expect(`${page.text()}${page.attributes()}`).not.toMatch(/ravi|Private words/)
    const next = await start()
    expect(next.text()).not.toContain('removed from this phone')
  })
  it('says nothing when only entries of another person went', async () => {
    await writeDraft('ravi@x.com|snag|p|new', entry(Date.now() - 8 * DAY))
    const page = await start()
    expect(page.text()).not.toMatch(/removed from this phone|ravi/)
    expect(value(page, 'Project')).toBe('')
  })
  it('keeps the project choice and the last read copy', async () => {
    await writeDraft(`${me}|project`, 'p'); await writeDraft(`${me}|cache|p`, { savedAt: 1 })
    expect(await expireDrafts(me, 1)).toBe(0)
    expect(await draftKeys(`${me}|`)).toHaveLength(2)
  })
  it('a store that cannot be read does not keep the page from opening', async () => {
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('blocked') } })
    expect(value(await start(), 'Project')).toBe('')
  })
})

describe('Sign out', () => {
  const entries = async (count: number, email = me) => { for (let n = 0; n < count; n += 1) await writeDraft(`${email}|snag|p|${n}`, { savedAt: Date.now(), fields: { title: 'Private words' } }) }
  const check = async (email = me) => { const out = vi.fn(); const cancel = vi.fn(); const page = mount(createElement(SignOutCheck, { email, onSignOut: out, onCancel: cancel })); await page.flush(); return { page, out, cancel } }
  it('with nothing unsent goes straight on and takes the read copies along', async () => {
    await writeDraft(`${me}|cache|p`, {}); await writeDraft(`${me}|project`, 'p')
    await entries(2, 'ravi@x.com'); await entries(1, `x${me}`)
    const { page, out } = await check()
    expect(out).toHaveBeenCalledTimes(1)
    expect(page.text()).toBe('')
    expect(await draftKeys(`${me}|`)).toEqual([])
    expect([...await unsentKeys('ravi@x.com'), ...await unsentKeys(`x${me}`)]).toHaveLength(3)
  })
  it.each([[1, '1 construction entry has not been sent. Signing out removes it from this phone.'], [3, '3 construction entries have not been sent. Signing out removes them from this phone.']])('warns of %s, and waits for the answer', async (count, words) => {
    await entries(count); await entries(4, 'ravi@x.com')
    const { page, out } = await check()
    expect(page.text()).toContain(words)
    expect(page.text()).not.toMatch(/ravi|Private words/)
    expect(out).not.toHaveBeenCalled()
    await press(page, 'Sign out')
    expect(out).toHaveBeenCalled()
    expect(await unsentKeys(me)).toEqual([])
    expect(await unsentKeys('ravi@x.com')).toHaveLength(4)
  })
  it('Cancel and Close stay signed in and keep the entries', async () => {
    await entries(2)
    const { page, out, cancel } = await check()
    await press(page, 'Cancel'); await page.click('Close')
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(out).not.toHaveBeenCalled()
    expect(await unsentKeys(me)).toHaveLength(2)
  })
  it('a double tap signs out once', async () => {
    await entries(1)
    const { page, out } = await check()
    await press(page, 'Sign out', 2)
    expect(out).toHaveBeenCalledTimes(1)
  })
  const failing = () => { const request: Row = { error: new Error('no') }; queueMicrotask(() => request.onerror?.()); return request }
  it.each([['throws', () => { throw new Error('blocked') }], ['fails', failing]])('still works on a phone whose store %s', async (_how, openStore) => {
    vi.stubGlobal('indexedDB', { open: openStore })
    expect((await check()).out).toHaveBeenCalledTimes(1)
  })
  const swallow = (request: Row) => queueMicrotask(() => { try { request.onsuccess() } catch { /* the browser only logs it */ } })
  it.each([['never answers', () => ({})], ['opens but has no drafts', () => { const request: Row = { result: { close() {}, transaction: () => { throw new Error('NotFoundError') } } }; swallow(request); return request }]])('still works on a phone whose store %s', async (_how, openStore) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubGlobal('indexedDB', { open: openStore })
    const { page, out } = await check()
    await vi.advanceTimersByTimeAsync(30_000); await page.flush()
    expect(out).toHaveBeenCalledTimes(1)
  })
  it('still works when the entries can be read but not removed', async () => {
    const openStore = () => {
      const request: Row = { result: { close() {}, transaction: (_name: string, mode: string) => {
        const tx: Row = { error: new Error('read only'), objectStore: () => ({ getAllKeys: () => ({ result: [`${me}|snag|p|1`] }), delete: () => ({}) }) }
        queueMicrotask(() => (mode === 'readonly' ? tx.oncomplete() : tx.onabort()))
        return tx
      } } }
      swallow(request)
      return request
    }
    vi.stubGlobal('indexedDB', { open: openStore })
    const { page, out } = await check()
    await press(page, 'Sign out')
    expect(out).toHaveBeenCalledTimes(1)
  })
  it('a late reading after Cancel signs nobody out', async () => {
    const request: Row = {}
    vi.stubGlobal('indexedDB', { open: () => request })
    const { page, out } = await check()
    await leave(page)
    request.error = new Error('late'); request.onerror?.(); await page.flush()
    expect(out).not.toHaveBeenCalled()
  })
})
