import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reportOpen } from '../../functions/src/construction/constructionLib'

const remote = vi.hoisted(() => ({ call: vi.fn(), put: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))

const { Construction } = await import('./Construction')
const { draftKeys, readDraft, writeDraft } = await import('./drafts')
const wait = globalThis.setTimeout
// The day the answers below call today, whatever the real one is.
const NOW = new Date('2026-12-22T06:00:00Z')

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

let site: Row
let handlers: Record<string, (data: Row) => unknown>
let me = ''
let people = 0
const sent = (name: string) => remote.call.mock.calls.filter(call => call[0] === name).map(call => call[1] as Row)
// The server took the change, but its answer never reached the phone.
const loseAnswer = (name: string, alsoReads = false) => {
  const works = handlers[name]
  const reads = handlers.conSiteGet
  handlers[name] = async data => { await works(data); handlers[name] = works; if (alsoReads) handlers.conSiteGet = () => { throw offline() }; throw offline() }
  return () => { handlers.conSiteGet = reads }
}
// As the server does: the same request from the same person is a retry, and a photo already on the record is not added again.
const resent = (old: Row | undefined, data: Row) => !!old && old.requestId === data.requestId && old.updatedBy === me
const joined = (old: Row | undefined, added: Row[]) => [...(old?.photos ?? []), ...added.filter(photo => !(old?.photos ?? []).some((row: Row) => row.path === photo.path))]
const report = (extra: Row = {}): Row => ({ id: 'p-2026-12-22', date: '2026-12-22', weatherId: '', work: 'Their work', issues: '', labour: [], photos: [], rev: 1, updatedBy: 'other@x.com', ...extra })
const snag = (extra: Row = {}): Row => ({ id: 's', unitId: 'u1', typeId: 'crack', title: 'Cracked tile', description: 'Hall', contractorId: 'v1', status: 'open', photos: [], rev: 4, createdBy: 'other@x.com', ...extra })

beforeEach(() => {
  me = `person${++people}@x.com`
  site = {
    today: '2026-12-22', version: 1, canManage: true, projects: [choice('p', 'North Block'), choice('p2', 'South Block')], vendors: [{ id: 'v1', name: 'Rao Builders' }],
    settings: {
      viewRoles: [], manageRoles: [], activities: [], trades: [choice('mason', 'Mason'), choice('old', 'Old trade', false)], snagTypes: [choice('crack', 'Crack')], weather: [choice('rain', 'Rain')], correctDays: 2, alertDays: 3, draftDays: 7,
      checklists: [{ id: 'c1', label: 'Tiling', active: true, points: [choice('a', 'Level'), choice('b', 'Grout'), choice('z', 'Dropped point', false)] }, { id: 'c2', label: 'Old list', active: false, points: [choice('q', 'Any')] }],
    },
    units: [choice('u1', '101')], reports: [], snags: [], inspections: [],
  }
  let files = 0
  handlers = {
    conSiteGet: ({ projectId }) => { if (projectId) return site; const { units, reports, snags, inspections, ...base } = site; return base },
    conUploadUrl: ({ type }) => ({ url: 'https://up.test/x', path: `construction/photo/p/${++files}`, headers: { 'x-type': type } }),
    conReportSave: data => {
      const at = site.reports.findIndex((row: Row) => row.date === data.date)
      const old = site.reports[at]
      const again = resent(old, data)
      if (!reportOpen(data.date, site.today, site.settings.correctDays, false)) throw refusal('Reports can be changed for 2 days only. Ask an admin.')
      if (!again && data.rev !== (old?.rev ?? 0)) throw conflict()
      const { addPhotos, projectId, ...own } = data
      const next = report({ ...own, id: `p-${data.date}`, rev: old?.rev ?? 0, updatedBy: me, photos: joined(old, addPhotos) })
      if (again && JSON.stringify(next) === JSON.stringify(old)) return { id: old.id, rev: old.rev }
      next.rev += 1
      site = { ...site, reports: [...site.reports.filter((row: Row) => row !== old), next] }
      return { id: next.id, rev: next.rev }
    },
    conSnagSave: data => {
      const id = data.id ?? data.requestId
      const old = site.snags.find((row: Row) => row.id === id)
      if (old && !resent(old, data) && old.rev !== data.rev) throw conflict()
      if (old?.status === 'closed') throw refusal('This snag is closed')
      const { addPhotos, fixed, projectId, rev, ...own } = data
      site = { ...site, snags: [...site.snags.filter((row: Row) => row !== old), snag({ ...old, ...own, id, updatedBy: me, rev: (old?.rev ?? 0) + 1, photos: joined(old, addPhotos), status: fixed === undefined ? old?.status ?? 'open' : fixed ? 'fixed' : 'open' })] }
      return { id, rev: 1 }
    },
    conSnagReinspect: data => {
      const old = site.snags.find((row: Row) => row.id === data.id)
      if (old.requestId === data.requestId) return { id: old.id }
      if (old.rev !== data.rev) throw conflict()
      site = { ...site, snags: [...site.snags.filter((row: Row) => row !== old), { ...old, status: data.passed ? 'closed' : 'open', rev: old.rev + 1, requestId: data.requestId }] }
      return { id: old.id }
    },
    conInspectionSave: data => {
      const failed = data.results.filter((row: Row) => row.result === 'fail').length
      const old = site.inspections.find((row: Row) => row.id === data.requestId)
      if (old) return { id: old.id, snags: failed, changed: old.note !== data.note }
      site = { ...site, inspections: [{ id: data.requestId, unitId: data.unitId, checklist: 'Tiling', date: site.today, passed: !failed, snagId: '', note: data.note, by: me, results: [] }, ...site.inspections] }
      return { id: data.requestId, snags: failed }
    },
  }
  remote.call.mockReset().mockImplementation(async (name: string, data: Row) => { if (!handlers[name]) throw refusal(`No answer for ${name}`); return { data: structuredClone(await handlers[name](data)) } })
  remote.put.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('fetch', remote.put)
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const start = async (email = me, isAdmin = false) => { const page = mount(createElement(Construction, { email, isAdmin, staff: [], roles: [] })); await page.flush(); return page }
const leave = (page: Page) => page.update(createElement('div'))
const tab = async (page: Page, name: string) => { const found = page.all().find(node => node.props.role === 'tab' && page.words(node) === name)!; found.props.onClick(); await page.flush() }
const open = async (name?: string, email = me, isAdmin = false) => {
  const page = await start(email, isAdmin)
  if (value(page, 'Project') !== 'p') await page.change('Project', 'p')
  if (name) await tab(page, name)
  return page
}
const buttons = (page: Page, label: string) => page.all().filter(node => node.type === 'button' && page.words(node).replace('Saving…', '') === label)
const usable = (page: Page, label: string) => buttons(page, label).some(node => !node.props.disabled)
const press = async (page: Page, label: string, times = 1) => {
  if (!buttons(page, label).length) throw new Error(`No button "${label}"`)
  for (let turn = 0; turn < times; turn += 1) { const found = buttons(page, label)[0]; if (found && !found.props.disabled) found.props.onClick({ preventDefault() {} }) }
  await page.flush()
}
const value = (page: Page, label: string, index = 0) => page.fields(label)[index]?.props.value
const options = (page: Page, label: string) => page.within(page.fields(label)[0]).filter(node => node.type === 'option').map(node => page.words(node))
const photo = (name = 'wall.jpg', type = 'image/jpeg', size = 5) => new File([new Uint8Array(size)], name, { type, lastModified: Date.UTC(2026, 11, 20, 6) })
const attach = async (page: Page, ...files: File[]) => { page.fields('Take or choose photos')[0].props.onChange({ target: { files, value: 'x' } }); await page.flush() }
const picked = (page: Page) => buttons(page, 'Remove').length
const UNSENT = 'Not sent yet'
const phone = (getCurrentPosition: unknown) => vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } })

describe('Daily report', () => {
  const typed = async (work = 'Poured slab') => { const page = await open(); await page.change('Work done', work); return page }

  it('sends what was typed, with labour, once on a double tap', async () => {
    const page = await typed()
    await press(page, 'Add labour')
    expect(usable(page, 'Send report')).toBe(false)
    await page.change('Trade', 'mason'); await page.change('Contractor', 'v1'); await page.change('Number', '12')
    await press(page, 'Send report', 3)
    expect(sent('conReportSave')).toEqual([expect.objectContaining({ projectId: 'p', date: '2026-12-22', rev: 0, work: 'Poured slab', labour: [{ tradeId: 'mason', contractorId: 'v1', count: 12 }], addPhotos: [] })])
    expect(page.text()).toContain('Report sent.')
    expect(page.text()).not.toContain(UNSENT)
  })
  it.each([['', false], ['1.5', false], ['0', true], ['2000', true]])('takes a labour count of %j: %s', async (count, sends) => {
    const page = await typed()
    await press(page, 'Add labour')
    await page.change('Trade', 'mason'); await page.change('Number', count)
    expect(usable(page, 'Send report')).toBe(sends)
  })
  it('needs work done, not blanks', async () => { const page = await typed('  '); expect(usable(page, 'Send report')).toBe(false) })
  it('keeps the entry when the page is left, and names other days not sent', async () => {
    const page = await typed()
    await page.change('Date', '2026-12-21')
    expect(value(page, 'Work done')).toBe('')
    await page.change('Work done', 'Day before')
    await leave(page)
    const again = await open()
    expect(value(again, 'Work done')).toBe('Poured slab')
    expect(again.text()).toContain(UNSENT)
    const other = again.all().find(node => node.type === 'button' && again.words(node).startsWith('Not sent:'))!
    other.props.onClick(); await again.flush()
    expect(value(again, 'Work done')).toBe('Day before')
  })
  it('never shows one person the entry, list or project of another on the same phone', async () => {
    await leave(await typed('Private words'))
    const page = await start('second@x.com')
    expect(value(page, 'Project')).toBe('')
    await page.change('Project', 'p')
    expect(value(page, 'Work done')).toBe('')
    expect(page.text()).not.toMatch(/Not sent/)
    await page.change('Work done', 'Second person')
    await leave(page)
    expect(value(await open(), 'Work done')).toBe('Private words')
  })
  it('keeps projects apart', async () => {
    const page = await typed()
    await page.change('Project', 'p2')
    expect(value(page, 'Work done')).toBe('')
  })
  it('takes newer parts of the stored report around what was typed', async () => {
    await leave(await typed('Mine'))
    site.reports = [report({ work: '', issues: 'Rain stopped work', weatherId: 'rain', rev: 3 })]
    const page = await open()
    expect([value(page, 'Work done'), value(page, 'Problems'), value(page, 'Weather')]).toEqual(['Mine', 'Rain stopped work', 'rain'])
    await press(page, 'Send report')
    expect(sent('conReportSave')[0]).toMatchObject({ rev: 3, work: 'Mine', issues: 'Rain stopped work' })
  })
  it("warns before an older entry replaces words someone else has sent since", async () => {
    await leave(await typed('Mine'))
    site.reports = [report({ work: 'Their long account', rev: 1 })]
    const page = await open()
    expect(value(page, 'Work done')).toBe('Mine')
    expect(/their long account|someone else|newer|differ|replace/i.test(page.text())).toBe(true)
  })
  it('tells a conflict and keeps the words', async () => {
    const page = await typed('Mine')
    site.reports = [report()]
    await press(page, 'Send report')
    expect(page.text()).toContain('Someone else changed this record')
    expect(value(page, 'Work done')).toBe('Mine')
    expect(page.text()).toContain('Sent by other@x.com')
  })

  it("opens on today's date although the phone still holds yesterday's copy", async () => {
    site.today = '2026-12-21'
    await leave(await open())
    site.today = '2026-12-22'
    const works = handlers.conSiteGet
    handlers.conSiteGet = async data => { await new Promise(resolve => wait(resolve, 30)); return works(data) }
    const page = await start()
    await new Promise(resolve => wait(resolve, 60))
    await page.flush()
    expect(value(page, 'Date')).toBe('2026-12-22')
  })
  it('lets today be picked without signal when the kept copy is from yesterday', async () => {
    vi.setSystemTime(new Date('2026-12-22T19:00:00Z'))
    await leave(await open())
    handlers.conSiteGet = () => { throw offline() }
    const page = await start()
    expect(page.fields('Date')[0].props.max).toBe('2026-12-23')
  })
  it('sends a report begun before midnight under its own day', async () => {
    const page = await typed('Night pour')
    site.today = '2026-12-23'
    await press(page, 'Send report')
    expect(sent('conReportSave')[0]).toMatchObject({ date: '2026-12-22', work: 'Night pour' })
    expect(page.text()).toContain('Report sent.')
  })
  it.each([['2026-12-20', false, true], ['2026-12-19', false, false], ['2026-12-19', true, true]])('for %s and admin %s may be sent: %s', async (date, isAdmin, sends) => {
    const page = await open(undefined, me, isAdmin)
    await page.change('Date', date)
    expect(buttons(page, 'Send report').length > 0).toBe(sends)
    if (!sends) { expect(page.text()).toContain('Ask an admin'); expect(page.fields('Work done')[0].props.readOnly).toBe(true) }
  })
  it('keeps the words when the day closed before they could be sent', async () => {
    const page = await typed('Late words')
    site.today = '2026-12-26'
    await press(page, 'Send report')
    expect(page.text()).toContain('Ask an admin')
    expect(value(page, 'Work done')).toBe('Late words')
  })
  it('does not call a day outside the loaded reports new', async () => {
    site.reports = Array.from({ length: 60 }, (_, index) => report({ id: `r${index}`, date: new Date(Date.UTC(2026, 11, 22 - index)).toISOString().slice(0, 10) }))
    handlers.conReportSave = () => { throw conflict() }
    const page = await open(undefined, me, true)
    await page.change('Date', '2026-10-01')
    expect(/not (loaded|listed|shown)|older|newest|last 60/i.test(page.text())).toBe(true)
  })

  it('is kept when sending fails and sent again as the same request', async () => {
    const works = handlers.conReportSave
    handlers.conReportSave = () => { throw offline() }
    const page = await typed()
    await press(page, 'Send report')
    expect(page.text()).toContain('Request failed. Try again.')
    expect(value(page, 'Work done')).toBe('Poured slab')
    await leave(page)
    handlers.conReportSave = works
    const again = await open()
    await press(again, 'Send report')
    const [first, second] = sent('conReportSave')
    expect(second.requestId).toBe(first.requestId)
    expect(site.reports).toHaveLength(1)
  })
  it('makes one report when only the answer was lost', async () => {
    const page = await typed()
    await attach(page, photo())
    loseAnswer('conReportSave')
    await press(page, 'Send report')
    await press(page, 'Send report')
    expect(site.reports).toMatchObject([{ rev: 1, work: 'Poured slab', photos: [{}] }])
    expect(remote.put).toHaveBeenCalledTimes(1)
    expect(page.text()).toContain('Report sent.')
  })
  it('sends words added after a lost answer as a correction', async () => {
    const page = await typed()
    loseAnswer('conReportSave')
    await press(page, 'Send report')
    await page.change('Work done', 'Poured slab and stairs')
    await press(page, 'Send report')
    expect(site.reports).toMatchObject([{ rev: 2, work: 'Poured slab and stairs' }])
  })
  it('does not lose words typed while the report is on its way', async () => {
    const answer = later<Row>()
    const works = handlers.conReportSave
    handlers.conReportSave = async data => { const result = await works(data); await answer.promise; return result }
    const page = await typed()
    await press(page, 'Send report')
    const field = page.fields('Problems')[0]
    if (!field.props.readOnly && !field.props.disabled) {
      await page.change('Problems', 'Pump broke')
      answer.resolve({})
      await page.flush()
      expect(value(page, 'Problems')).toBe('Pump broke')
    }
    answer.resolve({})
  })
  it('keeps the entry and the project choice without signal', async () => {
    await leave(await open())
    handlers.conSiteGet = () => { throw offline() }
    const page = await start()
    expect(page.text()).toContain('Request failed. Try again.')
    await page.change('Work done', 'Typed offline')
    await leave(page)
    expect(value(await start(), 'Work done')).toBe('Typed offline')
  })
  it('shows a removed trade, contractor and weather, and the refusal in words', async () => {
    const page = await typed()
    await page.change('Weather', 'rain')
    await press(page, 'Add labour')
    await page.change('Trade', 'mason'); await page.change('Contractor', 'v1'); await page.change('Number', '4')
    await leave(page)
    site.vendors = []; site.settings = { ...site.settings, trades: [], weather: [choice('rain', 'Rain', false)] }
    handlers.conReportSave = () => { throw refusal('Trade is not valid', 'functions/invalid-argument') }
    const again = await open()
    expect(options(again, 'Trade')).toEqual(['Choose…', 'Removed from the list'])
    expect(options(again, 'Contractor')).toEqual(['Own labour', 'Removed from the list'])
    expect(options(again, 'Weather')).toContain('Rain (removed)')
    await press(again, 'Send report')
    expect(again.text()).toContain('Trade is not valid')
    expect(value(again, 'Number')).toBe(4)
  })
  it('does not offer a trade that is switched off', async () => {
    const page = await typed(); await press(page, 'Add labour')
    expect(options(page, 'Trade')).toEqual(['Choose…', 'Mason'])
  })
  it('is read only for a role that may only look', async () => {
    site.canManage = false; site.reports = [report()]
    const page = await open()
    expect(value(page, 'Work done')).toBe('Their work')
    expect(page.fields('Work done')[0].props.readOnly).toBe(true)
    expect([page.fields('Take or choose photos').length, buttons(page, 'Send report').length, buttons(page, 'Add labour').length]).toEqual([0, 0, 0])
  })
})

describe('Photos', () => {
  const send = async (page: Page) => { await page.change('Work done', 'x'); await press(page, 'Send report') }

  it('carry no date or place unless asked, and both when allowed', async () => {
    phone((yes: any) => yes({ coords: { latitude: 17.1234567, longitude: 78.7654321 } }))
    const page = await open()
    await attach(page, photo('a.jpg'))
    await page.change('Keep the date and my location with new photos', true)
    await attach(page, photo('b.jpg'))
    await send(page)
    const [plain, placed] = sent('conReportSave')[0].addPhotos
    expect(plain).toMatchObject({ takenAt: null, lat: null, lng: null })
    expect(placed).toMatchObject({ takenAt: '2026-12-20T06:00:00.000Z', lat: 17.12346, lng: 78.76543 })
  })
  it.each([['refused', (_yes: unknown, no: any) => no({ code: 1 })], ['missing', undefined]])('are added with no place when location is %s', async (_name, position) => {
    if (position) phone(position); else vi.stubGlobal('navigator', {})
    const page = await open()
    await page.change('Keep the date and my location with new photos', true)
    await attach(page, photo())
    expect(picked(page)).toBe(1)
    expect(page.text()).toContain('Place: not available')
  })
  it('are added without a place when the phone never answers', async () => {
    // Faking again while the date is already faked does nothing, so the first is taken off.
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'], now: NOW })
    phone(() => {})
    const page = await open()
    await page.change('Keep the date and my location with new photos', true)
    await attach(page, photo())
    expect(page.text()).toContain('Preparing…')
    await vi.advanceTimersByTimeAsync(30_000)
    await page.flush()
    expect(picked(page)).toBe(1)
  })
  it('still being prepared are not left behind by an early send', async () => {
    let answer: any
    phone((yes: unknown) => { answer = yes })
    const page = await open()
    await page.change('Work done', 'x')
    await page.change('Keep the date and my location with new photos', true)
    await attach(page, photo())
    await press(page, 'Send report')
    answer({ coords: { latitude: 1, longitude: 2 } })
    await page.flush()
    if (!sent('conReportSave').length) await press(page, 'Send report')
    expect(sent('conReportSave')[0].addPhotos).toHaveLength(1)
  })
  it.each([['notes.pdf', 'application/pdf', 5], ['clip.heic', 'image/heic', 5], ['empty.jpg', 'image/jpeg', 0]])('refuse %s in words and keep the good one', async (name, type, size) => {
    const page = await open()
    await attach(page, photo(name, type, size), photo('good.png', 'image/png'))
    expect(page.text()).toContain('Only JPG or PNG photos can be added.')
    expect(page.text()).toContain('good.png')
    expect(picked(page)).toBe(1)
  })
  it('over the 25 MB limit are refused when chosen, not when the report is sent', async () => {
    const page = await open()
    await attach(page, photo('huge.jpg', 'image/jpeg', 25 * 1024 * 1024 + 1))
    expect(picked(page)).toBe(0)
    expect(page.text()).toMatch(/25 MB|too (large|big)/i)
  })
  it('stop at ten and say so', async () => {
    const page = await open()
    await attach(page, ...Array.from({ length: 11 }, (_, index) => photo(`n${index}.jpg`)))
    expect(picked(page)).toBe(10)
    expect(page.text()).toContain('Up to 10 photos')
  })
  it('chosen twice go once', async () => {
    const page = await open()
    const same = photo()
    await attach(page, same)
    await attach(page, same)
    expect(picked(page)).toBe(1)
  })
  it('stay after the page is left, and one can be removed', async () => {
    const page = await open()
    await attach(page, photo('a.jpg'), photo('b.jpg'))
    await leave(page)
    const again = await open()
    expect(picked(again)).toBe(2)
    await press(again, 'Remove')
    expect(again.text()).not.toContain('a.jpg')
    expect(picked(again)).toBe(1)
  })
  it.each([['is lost', () => Promise.reject(new TypeError('Failed to fetch'))], ['is refused', () => Promise.resolve({ ok: false })]])('already up are not sent again when the connection %s midway', async (_name, breaks) => {
    remote.put.mockReset().mockResolvedValueOnce({ ok: true }).mockImplementationOnce(breaks).mockResolvedValue({ ok: true })
    const page = await open()
    await attach(page, photo('a.jpg'), photo('b.jpg'))
    await send(page)
    expect(page.text()).toContain('A photo was not uploaded.')
    expect(sent('conReportSave')).toEqual([])
    expect(picked(page)).toBe(2)
    await leave(page)
    const again = await open()
    await press(again, 'Send report')
    expect(remote.put).toHaveBeenCalledTimes(3)
    expect(sent('conReportSave')[0].addPhotos.map((row: Row) => row.path)).toEqual(['construction/photo/p/1', 'construction/photo/p/3'])
  })
  it('on a record open by link, and a refusal is told in words', async () => {
    site.reports = [report({ photos: [{ path: 'construction/photo/p/9', takenAt: null, lat: null, lng: null }] })]
    const page = await open()
    await press(page, 'Get photo')
    expect(page.text()).toContain('No answer for conFileUrl')
    handlers.conFileUrl = () => ({ url: 'https://files.test/9' })
    await press(page, 'Get photo')
    expect(page.attributes()).toContain('https://files.test/9')
    expect(sent('conFileUrl')[1]).toEqual({ kind: 'report', id: 'p-2026-12-22', path: 'construction/photo/p/9' })
  })
})

describe('Phone storage', () => {
  // A full phone opens the store but aborts each write; a blocked one refuses to open it.
  const full = { open: () => {
    const request: Row = { result: { close() {}, createObjectStore() {}, transaction: (_store: string, mode: string) => {
      const tx: Row = { error: new Error('QuotaExceededError'), objectStore: () => new Proxy({}, { get: (_target, name) => () => ({ result: name === 'getAllKeys' ? [] : undefined, set onsuccess(done: () => void) { queueMicrotask(done) } }) }) }
      wait(() => (mode === 'readonly' ? tx.oncomplete?.() : tx.onabort?.()), 0)
      return tx
    } } }
    wait(() => request.onsuccess(), 0)
    return request
  } }
  const blocked = { open: () => { throw new Error('SecurityError') } }

  it.each([['full', full], ['blocked', blocked]])('that is %s still lets a report be typed and sent, with a warning', async (_name, storage) => {
    vi.stubGlobal('indexedDB', storage)
    const page = await open()
    await page.change('Work done', 'Poured slab')
    await attach(page, photo())
    expect(page.text()).toContain('could not keep a copy')
    expect(page.text()).not.toContain('Kept on this phone')
    await press(page, 'Send report')
    expect(sent('conReportSave')[0]).toMatchObject({ work: 'Poured slab', addPhotos: [{}] })
    expect(page.text()).toContain('Report sent.')
  })
  it('that is full never claims an entry is kept after a failed send', async () => {
    vi.stubGlobal('indexedDB', full)
    handlers.conReportSave = () => { throw offline() }
    const page = await open()
    await page.change('Work done', 'Poured slab')
    await press(page, 'Send report')
    expect(page.text()).toContain('Request failed. Try again.')
    expect(page.text()).not.toMatch(/is kept on this phone/i)
    expect(value(page, 'Work done')).toBe('Poured slab')
  })
  it('lists only the keys of the person asked for', async () => {
    await writeDraft('ann@x.com|report|p|2026-12-22', { fields: {}, base: {}, photos: [], requestId: 'r' })
    expect(await draftKeys('ann@x.com|')).toEqual(['ann@x.com|report|p|2026-12-22'])
    expect(await draftKeys('nn@x.com|')).toEqual([])
    expect(await readDraft('ann@x.com|report|p|2026-12-21')).toBeUndefined()
  })
})

describe('Inspections', () => {
  const answer = async (page: Page, point: string, label: string) => {
    const set = page.all().find(node => node.type === 'fieldset' && page.words(node).startsWith(point))!
    const row = page.within(set).find(node => node.type === 'label' && page.words(node) === label)!
    page.within(row).find(node => node.type === 'input')!.props.onChange({}); await page.flush()
  }
  const begin = async () => { const page = await open('Inspections'); await page.change('Checklist', 'c1'); return page }

  it('need every live point answered, then open snags once', async () => {
    const page = await begin()
    expect(page.text()).not.toContain('Dropped point')
    await answer(page, 'Level', 'Pass')
    expect(usable(page, 'Save inspection')).toBe(false)
    await answer(page, 'Grout', 'Fail')
    await page.change('What is wrong', 'Loose')
    await press(page, 'Save inspection', 3)
    expect(sent('conInspectionSave')).toEqual([expect.objectContaining({ projectId: 'p', checklistId: 'c1', results: [{ pointId: 'a', result: 'pass', note: '' }, { pointId: 'b', result: 'fail', note: 'Loose' }] })])
    expect(page.text()).toContain('1 snag opened')
    expect(value(page, 'Checklist')).toBe('')
  })
  it('send no fault note with a point that now passes', async () => {
    const page = await begin()
    await answer(page, 'Level', 'Fail'); await page.change('What is wrong', 'Sloping'); await answer(page, 'Level', 'Pass'); await answer(page, 'Grout', 'Does not apply')
    await press(page, 'Save inspection')
    expect(sent('conInspectionSave')[0].results[0]).toEqual({ pointId: 'a', result: 'pass', note: '' })
  })
  it('drop answers to points removed since and ask the new ones', async () => {
    const page = await begin()
    await answer(page, 'Level', 'Pass'); await answer(page, 'Grout', 'Pass')
    await leave(page)
    site.settings = { ...site.settings, checklists: [{ id: 'c1', label: 'Tiling', active: true, points: [choice('b', 'Grout'), choice('n', 'Skirting')] }] }
    const again = await open('Inspections')
    expect(usable(again, 'Save inspection')).toBe(false)
    await answer(again, 'Skirting', 'Pass')
    await press(again, 'Save inspection')
    expect(sent('conInspectionSave')[0].results.map((row: Row) => row.pointId)).toEqual(['b', 'n'])
  })
  it.each([['switched off', (lists: Row[]) => [{ ...lists[0], active: false }]], ['gone', () => []]])('begun on a checklist since %s keep the note and say so', async (_name, change) => {
    const page = await begin()
    await answer(page, 'Level', 'Pass'); await answer(page, 'Grout', 'Pass')
    await leave(page)
    site.settings = { ...site.settings, checklists: change(site.settings.checklists) }
    handlers.conInspectionSave = () => { throw refusal('Checklist is not valid', 'functions/invalid-argument') }
    const again = await open('Inspections')
    expect(options(again, 'Checklist')[1]).toMatch(/removed/i)
    if (usable(again, 'Save inspection')) { await press(again, 'Save inspection'); expect(again.text()).toContain('Checklist is not valid') }
    expect(again.text()).toContain(UNSENT)
  })
  it('are saved once when only the answer was lost', async () => {
    const page = await begin()
    await answer(page, 'Level', 'Pass'); await answer(page, 'Grout', 'Pass')
    loseAnswer('conInspectionSave')
    await press(page, 'Save inspection')
    await press(page, 'Save inspection')
    expect(site.inspections).toHaveLength(1)
  })
  it('are not recorded a second time after a lost answer and an added note', async () => {
    const page = await begin()
    await answer(page, 'Level', 'Pass'); await answer(page, 'Grout', 'Fail')
    loseAnswer('conInspectionSave')
    await press(page, 'Save inspection')
    if (page.fields('Note').length) { await page.change('Note', 'Seen with the mason'); await press(page, 'Save inspection') }
    expect(site.inspections).toHaveLength(1)
  })
  it('name a removed villa and show an empty list plainly', async () => {
    const page = await open('Inspections')
    expect(page.text()).toContain('None yet.')
    await leave(page)
    site.canManage = false
    site.inspections = [{ id: 'i', unitId: 'gone', checklist: 'Tiling', date: '2026-12-20', passed: false, snagId: '', note: '', by: 'o@x.com', results: [{ pointId: 'a', label: 'Level', result: 'na', note: '' }] }]
    const again = await open('Inspections')
    expect(again.text()).toContain('Villa (removed)')
    expect(again.text()).toContain('Level: Does not apply')
    expect(buttons(again, 'Save inspection')).toEqual([])
  })
})

describe('Snags', () => {
  const show = async (row = snag()) => { site.snags = [row]; const page = await open('Snags'); await choose(page, row.title); return page }
  const choose = async (page: Page, title: string) => { const found = page.all().find(node => node.type === 'button' && page.words(node).startsWith(title))!; found.props.onClick(); await page.flush() }

  it('are raised once with photos, needing a title', async () => {
    const page = await open('Snags')
    expect(page.text()).toContain('No snags.')
    await press(page, 'New snag')
    expect(usable(page, 'Save snag')).toBe(false)
    await page.change('What is wrong', 'Leak'); await page.change('Villa', 'u1'); await attach(page, photo())
    await press(page, 'Save snag', 3)
    expect(sent('conSnagSave')).toHaveLength(1)
    expect(sent('conSnagSave')[0]).toMatchObject({ projectId: 'p', unitId: 'u1', title: 'Leak', addPhotos: [{}] })
    expect(page.text()).toContain('Leak')
    await press(page, 'New snag')
    expect(value(page, 'What is wrong')).toBe('')
  })
  it.each([['the list is fresh', false], ['the list could not be read either', true]])('are not doubled by an edit after a lost answer when %s', async (_name, alsoReads) => {
    const page = await open('Snags')
    await press(page, 'New snag')
    await page.change('What is wrong', 'Leak')
    const back = loseAnswer('conSnagSave', alsoReads)
    await press(page, 'Save snag')
    back()
    await page.change('Details', 'Under the sink')
    await press(page, 'Save snag')
    if (usable(page, 'Save snag')) await press(page, 'Save snag')
    expect(site.snags).toHaveLength(1)
    expect(site.snags[0].description).toBe('Under the sink')
  })
  it('two raised one after the other are two', async () => {
    const page = await open('Snags')
    for (const title of ['Leak', 'Leak']) { await press(page, 'New snag'); await page.change('What is wrong', title); await press(page, 'Save snag') }
    expect(site.snags).toHaveLength(2)
  })
  it('go from open to re-inspection to closed with the version read', async () => {
    const page = await show()
    expect(buttons(page, 'Passed, close it')).toEqual([])
    await press(page, 'Fixed, ready to re-inspect', 2)
    expect(sent('conSnagSave')).toEqual([expect.objectContaining({ id: 's', rev: 4, fixed: true, title: 'Cracked tile' })])
    await choose(page, 'Cracked tile')
    await page.change('Note', 'Neat')
    await press(page, 'Passed, close it', 2)
    expect(sent('conSnagReinspect')).toEqual([expect.objectContaining({ id: 's', rev: 5, passed: true, note: 'Neat' })])
    expect(page.text()).toContain('No snags.')
  })
  it('failed again return to open', async () => {
    const page = await show(snag({ status: 'fixed' }))
    await press(page, 'Failed, open again')
    expect(sent('conSnagReinspect')[0].passed).toBe(false)
    expect(site.snags[0].status).toBe('open')
  })
  it('closed by someone else are shown closed with the reason and no more actions', async () => {
    const page = await show(snag({ status: 'fixed' }))
    await page.change('Note', 'Mine')
    site.snags = [snag({ status: 'closed', rev: 5 })]
    await press(page, 'Passed, close it')
    expect(page.text()).toContain('Someone else changed this record')
    expect(page.text()).toContain('Closed')
    expect(['Passed, close it', 'Failed, open again', 'Save snag'].filter(label => usable(page, label))).toEqual([])
  })
  it('do not stay "not sent" once a lost answer turns out to have closed them', async () => {
    const page = await show(snag({ status: 'fixed' }))
    loseAnswer('conSnagReinspect')
    await press(page, 'Passed, close it')
    expect(site.snags[0].status).toBe('closed')
    expect(page.text()).not.toContain(UNSENT)
  })
  it('do not drop an edit made just before the re-inspection', async () => {
    const page = await show(snag({ status: 'fixed' }))
    await page.change('Details', 'Hall and porch')
    if (usable(page, 'Passed, close it')) await press(page, 'Passed, close it')
    const kept = page.fields('Details').length > 0 && value(page, 'Details') === 'Hall and porch'
    expect(kept || site.snags[0].description === 'Hall and porch').toBe(true)
  })
  it('keep the entry when a save fails, and after leaving', async () => {
    handlers.conSnagSave = () => { throw offline() }
    const page = await show()
    await page.change('What is wrong', 'Cracked tile, hall')
    await press(page, 'Save snag')
    expect(page.text()).toContain('Request failed. Try again.')
    await press(page, 'Back to the list')
    await choose(page, 'Cracked tile')
    expect(value(page, 'What is wrong')).toBe('Cracked tile, hall')
  })
  it('show a removed villa, kind and contractor instead of a blank', async () => {
    site.units = []; site.vendors = []; site.settings = { ...site.settings, snagTypes: [] }
    const page = await show()
    for (const label of ['Villa', 'Kind', 'Contractor']) expect(options(page, label)).toContain('Removed from the list')
    await press(page, 'Back to the list')
    expect(page.text()).toContain('Villa (removed)')
  })
  it('offer no change to a role that may only look', async () => {
    site.canManage = false
    const page = await show(snag({ status: 'fixed' }))
    expect(['Save snag', 'Passed, close it', 'Failed, open again', 'New snag'].filter(label => buttons(page, label).length)).toEqual([])
    expect(page.fields('What is wrong')[0].props.readOnly).toBe(true)
  })
  it('list closed ones only when asked', async () => {
    site.snags = [snag(), snag({ id: 't', title: 'Old leak', status: 'closed' })]
    const page = await open('Snags')
    expect(page.text()).not.toContain('Old leak')
    await page.change('Show closed', true)
    expect(page.text()).toContain('Old leak')
    expect(page.text()).not.toContain('Cracked tile')
  })
})

describe('The page', () => {
  it('says it is loading, then why it failed, and recovers', async () => {
    const answer = later<Row>()
    const works = handlers.conSiteGet
    handlers.conSiteGet = () => answer.promise
    expect((await start()).text()).toContain('Loading…')
    handlers.conSiteGet = () => { throw offline() }
    const page = await start('fresh@x.com')
    expect(page.text()).toContain('Request failed. Try again.')
    expect(page.text()).not.toContain('Loading…')
    handlers.conSiteGet = works
    await press(page, 'Try again')
    expect(page.fields('Project')).toHaveLength(1)
    expect(page.text()).not.toContain('Request failed')
  })
  it('shows nothing kept on the phone to someone whose access was taken away', async () => {
    site.reports = [report({ work: 'Secret work' })]
    const page = await open()
    expect(value(page, 'Work done')).toBe('Secret work')
    await leave(page)
    handlers.conSiteGet = () => { throw refusal('You do not have access to construction', 'functions/permission-denied') }
    const refused = await start()
    expect(refused.text()).toContain('You do not have access to construction')
    expect(`${refused.text()}${refused.attributes()}`).not.toContain('Secret work')
    await leave(refused)
    handlers.conSiteGet = () => { throw offline() }
    const later = await start()
    expect(`${later.text()}${later.attributes()}`).not.toContain('Secret work')
  })
  it('shows the project picked last when an earlier one answers late', async () => {
    const slow = later<Row>()
    const works = handlers.conSiteGet
    handlers.conSiteGet = data => (data.projectId === 'p2' ? slow.promise : works(data))
    site.reports = [report({ work: 'North work' })]
    const page = await start()
    await page.change('Project', 'p2')
    await page.change('Project', 'p')
    slow.resolve({ ...site, reports: [report({ work: 'South work' })] })
    await page.flush()
    expect(value(page, 'Work done')).toBe('North work')
  })
})
