import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ call: vi.fn(), put: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: { uid: 'u1' } }, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
vi.mock('../ui/Dialog', async () => {
  const { createElement } = await import('react')
  return { Dialog: ({ title, children, footer, onClose }: any) => createElement('dialog', { title }, title, children, typeof footer === 'function' ? footer(onClose) : footer) }
})

const { Legal } = await import('./Legal')
const { DocumentsPanel } = await import('./DocumentsPanel')
const { RegisterPanel, nextDate } = await import('./RegisterPanel')
const { AccessDialog } = await import('./AccessDialog')
const { LinkPicker } = await import('./LinkPicker')
const { LegalSettingsPanel } = await import('./LegalSettingsPanel')
const { parseSteps } = await import('./legalTypes')
const { sanitizeLegalSettings, MAX_FILE_BYTES } = await import('../../functions/src/legal/legalLib')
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
const asha = { email: 'asha@example.com', name: 'Asha' }
const bala = { email: 'bala@example.com', name: 'Bala' }
const twin = { email: 'asha.two@example.com', name: 'Asha' }
const gone = 'gone@example.com'
const PHONE = '+91 90000 12345'
const HIDDEN_PHONE = '90000 12345'
const TODAY = '2026-12-22'
const roles = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }]
const base = sanitizeLegalSettings({})
const CONFLICT = 'Someone else changed this document. Reload and try again.'

type World = { role?: any; masked?: boolean; staff?: Row[]; choices?: Row; today?: string }
const show = async (node: React.ReactElement, { role = admin, masked = false }: World = {}) => {
  const page = mount(createElement(CrmContext.Provider, { value: { role } as any },
    createElement(CrmSettingsContext.Provider, { value: { ...DEFAULT_CRM_SETTINGS, security: { ...DEFAULT_CRM_SETTINGS.security, maskedRoles: masked ? [role.id] : [] } } as any }, node)))
  await page.flush()
  const words = (host: Host): string => host.children.map(child => (typeof child === 'string' ? child : words(child))).join('')
  const openRow = async (title: string) => {
    const row = page.all().find(host => host.type === 'tr' && host.props.onClick && words(host).startsWith(title))
    if (!row) throw new Error(`No row "${title}"`)
    row.props.onClick()
    await page.flush()
  }
  const ticks = () => page.all().filter(host => host.type === 'label' && host.props.className === 'hr-check').map(words)
  const dialog = () => page.all().some(host => host.type === 'dialog')
  return { ...page, words, openRow, ticks, dialog }
}
const defer = <TValue,>() => {
  let resolve!: (value: TValue) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<TValue>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const refusal = (message: string, code = 'functions/failed-precondition') => Object.assign(new Error(message), { code })
const missing = () => refusal('Document not found', 'functions/not-found')
const sent = (name: string) => remote.call.mock.calls.filter(([called]) => called === name).map(([, data]) => data)
const answer = (answers: Record<string, (data: any) => any>) => remote.call.mockImplementation(async (name: string, data: any) => ({ data: (await answers[name]?.(data)) ?? {} }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00.000Z`) })
  vi.stubGlobal('location', { hash: '', assign: vi.fn() })
  vi.stubGlobal('fetch', remote.put)
  remote.put.mockReset().mockResolvedValue({ ok: true })
  remote.call.mockReset().mockResolvedValue({ data: {} })
})

const document = (extra: Row = {}) => ({ id: 'D1', title: 'Lease', typeId: 'other', statusId: 'draft', links: [{ kind: 'customer', id: 'C1' }], restricted: false, allowed: [], archived: false, rev: 3, versions: [], updatedAt: `${TODAY}T05:00:00.000Z`, ...extra })
const docList = (docs: Row[], extra: Row = {}) => ({ docs, more: false, types: base.types, statuses: base.statuses, canManage: true, viewRoles: [], manageRoles: [], version: 1, ...extra })

describe('R8.1 to R8.3 documents', () => {
  const open = async (list: (data: any) => any, answers: Record<string, (data: any) => any> = {}, world: World = {}) => {
    answer({ legalList: list, ...answers })
    return show(createElement(DocumentsPanel, { choices: world.choices ?? { customer: [{ id: 'C1', label: 'Meena' }] }, staff: (world.staff ?? [asha, bala]) as any, isAdmin: (world.role ?? admin).id === 'admin' }), world)
  }
  const file = (name = 'lease.pdf', type = 'application/pdf', size = 10) => ({ name, type, size })
  const pick = async (page: Awaited<ReturnType<typeof open>>, given: Row) => {
    const input = page.all().find(host => host.type === 'input' && host.props.type === 'file')!
    expect(input.props.disabled).toBeFalsy()
    const target = { files: [given], value: 'C:\\fakepath\\x' }
    input.props.onChange({ target })
    await page.flush()
    return target
  }

  it('changing the title keeps the links, sends the version read, and is sent once', async () => {
    const saving = defer<Row>()
    const page = await open(() => docList([document()]), { legalSave: () => saving.promise })
    await page.openRow('Lease')
    await page.change('Title', 'Lease deed')
    await page.click('Save')
    await expect(page.click('Save')).rejects.toThrow()
    saving.resolve({ id: 'D1', rev: 4 })
    await page.flush()
    expect(sent('legalSave')).toHaveLength(1)
    expect(sent('legalSave')[0]).toMatchObject({ docId: 'D1', rev: 3, title: 'Lease deed', typeId: 'other', statusId: 'draft' })
    expect(sent('legalSave')[0].links ?? [{ kind: 'customer', id: 'C1' }]).toEqual([{ kind: 'customer', id: 'C1' }])
    expect(sent('legalSave')[0]).not.toHaveProperty('restricted')
  })
  it('a title can still be changed when a linked record has since gone', async () => {
    const page = await open(() => docList([document()]), { legalSave: data => { if (data.links?.some((link: Row) => link.id === 'C1')) throw refusal('That customer does not exist', 'functions/invalid-argument'); return { id: 'D1' } } }, { choices: {} })
    await page.openRow('Lease')
    await page.change('Title', 'Lease deed')
    await page.click('Save')
    expect(page.text()).not.toContain('That customer does not exist')
  })
  it('a conflict keeps the typed title, and opening the document again shows the newer one', async () => {
    let now = document()
    const page = await open(() => docList([now]), { legalSave: data => { if (data.rev !== now.rev) throw refusal(CONFLICT, 'functions/aborted') } })
    now = document({ rev: 4, title: 'Lease by Bala' })
    await page.openRow('Lease')
    await page.change('Title', 'Lease by Asha')
    await page.click('Save')
    expect(page.text()).toContain(CONFLICT)
    expect(page.field('Title')!.props.value).toBe('Lease by Asha')
    await page.click('Back')
    await page.openRow('Lease')
    expect(page.field('Title')!.props.value).toBe('Lease by Bala')
  })
  it('saving who may see it does not lose a title still being typed', async () => {
    let now = document()
    const page = await open(() => docList([now]), { legalAccessSet: data => { now = document({ rev: 4, restricted: data.restricted, allowed: data.allowed }) } })
    await page.openRow('Lease')
    await page.change('Title', 'Lease deed')
    await page.click('Who may see this')
    await page.change('Restricted', true)
    await page.change('Bala', true)
    await page.click('Save access')
    expect(sent('legalAccessSet')).toEqual([{ docId: 'D1', kind: 'document', rev: 3, restricted: true, allowed: [bala.email] }])
    expect(page.field('Title')!.props.value).toBe('Lease deed')
  })
  it('two admins changing one access list: the second is stopped, sees the change, and drops nobody the first added', async () => {
    const third = { email: 'third@example.com', name: 'Third' }
    let now = document({ restricted: true, allowed: [asha.email] })
    const page = await open(() => docList([now]), {
      legalAccessSet: data => { if (data.rev !== now.rev) throw refusal(CONFLICT, 'functions/aborted'); now = document({ rev: now.rev + 1, restricted: data.restricted, allowed: data.allowed }) },
    }, { staff: [asha, bala, third] })
    await page.openRow('Lease')
    await page.click('Who may see this')
    now = document({ rev: 4, restricted: true, allowed: [asha.email, third.email] })
    await page.change('Bala', true)
    await page.click('Save access')
    await page.flush()
    expect(sent('legalAccessSet')[0]).toMatchObject({ rev: 3 })
    expect(page.text()).toContain(CONFLICT)
    expect(now.allowed).toEqual([asha.email, third.email])
    await page.click('Save access')
    expect(sent('legalAccessSet')[1]).toMatchObject({ rev: 4 })
    expect([...now.allowed].sort()).toEqual([asha.email, bala.email, third.email].sort())
  })
  it.each([['removed', () => docList([])], ['restricted away', () => docList([], { more: false })]])('a document %s while it is open closes without naming a reason', async (_how, after) => {
    let list = docList([document()])
    const page = await open(() => list, { legalSave: () => { throw missing() }, legalFileUrl: () => { throw missing() } }, { role: manager })
    await page.openRow('Lease')
    await page.click('Save')
    expect(page.text()).toContain('Document not found')
    expect(page.text()).not.toMatch(/restricted to|no access|not permitted/i)
    list = after()
    await page.click('Back')
    await page.change('Archived', true)
    await page.change('Archived', false)
    expect(page.text()).toContain('No documents.')
    expect(page.text()).not.toMatch(/Lease|hidden/)
  })
  it('a late answer for the archived list does not replace the current one', async () => {
    const slow = defer<Row>()
    const page = await open(data => (data.archived ? slow.promise : docList([document()])))
    await page.change('Archived', true)
    expect(page.text()).toContain('Loading')
    await page.change('Archived', false)
    slow.resolve(docList([document({ title: 'Old paper', archived: true })]))
    await page.flush()
    expect(page.text()).toContain('Lease')
    expect(page.text()).not.toContain('Old paper')
  })
  it('refusal, failure, nothing and a cut list are told in words', async () => {
    const refused = (await open(() => { throw refusal('You do not have access to the legal register', 'functions/permission-denied') })).text()
    expect(refused).toContain('You do not have access to the legal register')
    expect(refused).not.toMatch(/Loading|No documents/)
    expect((await open(() => { throw refusal('internal', 'functions/internal') })).text()).toContain('Request failed. Try again.')
    expect((await open(() => docList([]))).text()).toContain('No documents.')
    expect((await open(() => docList([document()], { more: true }))).text()).toContain('Only the newest documents are shown.')
  })
  it('a list that failed once can be asked for again', async () => {
    let failing = true
    const page = await open(() => { if (failing) throw refusal('x', 'functions/unavailable'); return docList([document()]) })
    failing = false
    const again = page.all().find(host => host.type === 'button' && /again|refresh|retry/i.test(page.words(host)))
    expect(again).toBeDefined()
  })
  it('someone who may only look sees no way to change or to give access', async () => {
    const page = await open(() => docList([document({ versions: [{ n: 1, name: 'a.pdf', by: asha.email, at: `${TODAY}T05:00:00.000Z` }] })], { canManage: false }), {}, { role: manager })
    expect(page.button('New document')).toBeUndefined()
    await page.openRow('Lease')
    expect(['Save', 'Archive', 'Who may see this', 'Access log'].map(name => Boolean(page.button(name)))).toEqual([false, false, false, false])
    expect(page.field('Title')!.props.readOnly).toBe(true)
    expect(page.all().some(host => host.props.type === 'file')).toBe(false)
    expect(page.button('Open')).toBeDefined()
  })
  it('a type and status switched off stay on a document that has them, by name', async () => {
    const off = (items: any[], id: string) => items.map(row => (row.id === id ? { ...row, active: false } : row))
    const page = await open(() => docList([document()], { types: off(base.types, 'other'), statuses: off(base.statuses, 'draft') }))
    expect(page.text()).toMatch(/Lease.*Other.*Draft/)
    await page.openRow('Lease')
    for (const name of ['Type', 'Status']) {
      const select = page.all().filter(host => host.type === 'label' && page.words(host).startsWith(name)).slice(-1)[0]
      expect(page.words(select)).toMatch(name === 'Type' ? /Other/ : /Draft/)
    }
    await page.click('Back')
    await page.click('New document')
    expect(page.words(page.all().filter(host => host.type === 'label' && page.words(host).startsWith('Type')).slice(-1)[0])).not.toContain('Other')
  })

  describe('files', () => {
    const target = { url: 'https://upload.example/x', path: 'legal/D1/x.pdf', headers: { 'x-goog-if-generation-match': '0' } }
    const openDoc = async (answers: Record<string, (data: any) => any> = {}, list = () => docList([document()])) => {
      const page = await open(list, { legalUploadUrl: () => target, ...answers })
      await page.openRow('Lease')
      return page
    }
    it('uploads, records the version, keeps what is typed, and lets the same file be picked again', async () => {
      const page = await openDoc()
      await page.change('Title', 'Lease deed')
      expect((await pick(page, file())).value).toBe('')
      expect(remote.put).toHaveBeenCalledWith(target.url, expect.objectContaining({ method: 'PUT', headers: { ...target.headers, 'Content-Type': 'application/pdf' } }))
      expect(sent('legalVersionAdd')).toEqual([{ docId: 'D1', path: target.path, name: 'lease.pdf' }])
      expect(page.field('Title')!.props.value).toBe('Lease deed')
      await pick(page, file())
      expect(sent('legalVersionAdd')).toHaveLength(2)
    })
    it.each([['text/html', 10, /PDF, DOCX, JPG or PNG/], ['', 10, /PDF, DOCX, JPG or PNG/], ['application/msword', 10, /PDF, DOCX, JPG or PNG/], ['application/pdf', MAX_FILE_BYTES + 1, /25 MB/]])('type "%s" of %i bytes is refused before anything is sent', async (type, size, words) => {
      const page = await openDoc()
      await pick(page, file('x', type, size))
      expect(page.text()).toMatch(words)
      expect(sent('legalUploadUrl')).toEqual([])
    })
    it('a file of exactly 25 MB is taken', async () => {
      const page = await openDoc()
      await pick(page, file('x.pdf', 'application/pdf', MAX_FILE_BYTES))
      expect(sent('legalVersionAdd')).toHaveLength(1)
    })
    it('an empty file is refused as empty, not as too large', async () => {
      const page = await openDoc({ legalUploadUrl: data => { if (!(data.size > 0)) throw refusal('File must be 25 MB or smaller', 'functions/invalid-argument'); return target } })
      await pick(page, file('x.pdf', 'application/pdf', 0))
      expect(page.text()).not.toContain('File must be 25 MB or smaller')
      expect(sent('legalVersionAdd')).toEqual([])
    })
    it.each([['refused', async () => ({ ok: false })], ['interrupted', async () => { throw new TypeError('Failed to fetch') }]])('an upload that is %s records no version and can be tried again', async (_how, put) => {
      const page = await openDoc()
      remote.put.mockImplementationOnce(put as any)
      await pick(page, file())
      expect(page.text()).toContain('The file was not uploaded. Try again.')
      expect(sent('legalVersionAdd')).toEqual([])
      await pick(page, file())
      expect(sent('legalVersionAdd')).toHaveLength(1)
      expect(page.text()).not.toContain('was not uploaded')
    })
    it('nothing else can be started while a file is on its way', async () => {
      const slow = defer<Row>()
      const page = await openDoc()
      remote.put.mockImplementationOnce(() => slow.promise)
      await pick(page, file())
      expect(page.all().find(host => host.props.type === 'file')!.props.disabled).toBe(true)
      expect(['Save', 'Archive', 'Back'].map(name => page.all().find(host => host.type === 'button' && page.words(host).startsWith(name))!.props.disabled)).toEqual([true, true, true])
      slow.resolve({ ok: true })
      await page.flush()
    })
    it('a list that fails to reload after an upload does not throw away what is typed', async () => {
      let failing = false
      const page = await openDoc({ legalVersionAdd: () => { failing = true } }, () => { if (failing) throw refusal('x', 'functions/unavailable'); return docList([document()]) })
      await page.change('Title', 'Lease deed')
      await pick(page, file())
      expect(page.text()).toContain('Request failed. Try again.')
      expect(page.field('Title')?.props.value).toBe('Lease deed')
    })
    it('opens the version asked for, newest listed first', async () => {
      const versions = [1, 2].map(n => ({ n, name: `v${n}.pdf`, by: asha.email, at: `${TODAY}T05:00:00.000Z` }))
      const page = await openDoc({ legalFileUrl: () => ({ url: 'https://files.example/2' }) }, () => docList([document({ versions })]))
      expect(page.text().indexOf('2. v2.pdf')).toBeLessThan(page.text().indexOf('1. v1.pdf'))
      await page.click('Open')
      expect(sent('legalFileUrl')).toEqual([{ docId: 'D1', version: 2 }])
      expect(location.assign).toHaveBeenCalledWith('https://files.example/2')
    })
  })

  describe('masking', () => {
    const masked = { role: manager, masked: true }
    const numbered = () => docList([document({ title: `Notice to ${PHONE}`, versions: [{ n: 1, name: `Call ${PHONE}.pdf`, by: asha.email, at: `${TODAY}T05:00:00.000Z` }] })], { canManage: false })
    it('the list and the open document hide a number in the title and in file names', async () => {
      const page = await open(numbered, {}, masked)
      expect(page.text()).toContain('Notice to 90xxxxxx45')
      expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
      await page.openRow('Notice')
      expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
    })
    it('a hidden number cannot be found out by searching for it', async () => {
      const page = await open(numbered, {}, masked)
      await page.change('Search titles', '90000 123')
      expect(page.text()).not.toContain('Notice to')
    })
  })
})

describe('R8.2 access', () => {
  const open = async (item: Row, staff: Row[] = [asha, bala], save: () => any = () => ({})) => {
    answer({ legalAccessSet: save })
    const saved = vi.fn()
    return { ...(await show(createElement(AccessDialog, { kind: 'case', item: item as any, staff: staff as any, onSaved: saved, onClose: () => {} }))), saved }
  }
  it('says who cannot be named because their role does not have the Legal page', async () => {
    const page = await open({ id: 'K1', restricted: true, allowed: [] }, [asha, { ...bala, roleId: 'accounts' }])
    expect(page.text()).toContain('Bala (their role does not have the Legal page)')
    expect(page.field('Bala (their role does not have the Legal page)')!.props.disabled).toBe(true)
  })
  it('keeps someone who left in sight, and they can be taken off', async () => {
    const page = await open({ id: 'K1', restricted: true, allowed: [gone, asha.email] })
    expect(page.ticks()).toContain(`${gone} (left)`)
    await page.change(gone, false)
    await page.click('Save access')
    expect(sent('legalAccessSet')).toEqual([{ docId: 'K1', kind: 'case', restricted: true, allowed: [asha.email] }])
  })
  it('lifting the restriction does not forget who was named', async () => {
    const page = await open({ id: 'K1', restricted: true, allowed: [asha.email] })
    await page.change('Restricted', false)
    await page.click('Save access')
    expect(sent('legalAccessSet')[0]).toMatchObject({ restricted: false, allowed: [asha.email] })
  })
  it('a refusal keeps the ticks, and a save on its way is not repeated', async () => {
    const slow = defer<Row>()
    const page = await open({ id: 'K1' }, undefined, () => slow.promise)
    expect(page.ticks()).toHaveLength(1)
    await page.change('Restricted', true)
    await page.change('Bala', true)
    await page.click('Save access')
    await expect(page.click('Save access')).rejects.toThrow()
    slow.reject(refusal(`${bala.email} is not an active staff member`, 'functions/invalid-argument'))
    await page.flush()
    expect(page.text()).toContain('is not an active staff member')
    expect(page.field('Bala')!.props.checked).toBe(true)
    expect(page.saved).not.toHaveBeenCalled()
  })
  it('two people with one name can be told apart', async () => {
    const page = await open({ id: 'K1', restricted: true, allowed: [] }, [asha, twin])
    const people = page.ticks().slice(1)
    expect(people).toHaveLength(2)
    expect(new Set(people).size).toBe(2)
  })
  it('two customers with one name can be told apart when linking', async () => {
    const page = await show(createElement(LinkPicker, { links: [], choices: { customer: [{ id: 'C1', label: 'Meena' }, { id: 'C2', label: 'Meena' }] }, onChange: () => {} }))
    await page.change('Link to a', 'customer')
    const options = page.all().filter(host => host.type === 'option' && /Meena/.test(page.words(host))).map(page.words)
    expect(options).toHaveLength(2)
    expect(new Set(options).size).toBe(2)
  })
  it('the same record is linked once and ten is the most', async () => {
    const change = vi.fn()
    const customer = Array.from({ length: 12 }, (_, index) => ({ id: `C${index}`, label: `Buyer ${index}` }))
    const links = customer.slice(0, 9).map(({ id }) => ({ kind: 'customer' as const, id }))
    const page = await show(createElement(LinkPicker, { links, choices: { customer }, onChange: change }))
    await page.change('Link to a', 'customer')
    await page.change('Customer', 'C3')
    expect(change).not.toHaveBeenCalled()
    await page.change('Customer', 'C9')
    expect(change).toHaveBeenCalledWith([...links, { kind: 'customer', id: 'C9' }])
    const full = await show(createElement(LinkPicker, { links: [...links, { kind: 'customer', id: 'C9' }], choices: { customer }, onChange: change }))
    expect(full.field('Link to a')).toBeUndefined()
  })
})

const shared = (extra: Row) => ({ id: 'K1', title: 'Boundary', links: [{ kind: 'customer', id: 'C1' }], owners: [asha.email], restricted: false, allowed: [], archived: false, rev: 2, ...extra })
const obligation = (extra: Row = {}) => shared({ dueDate: '2027-01-10', status: 'open', outcome: '', ...extra })
const suit = (extra: Row = {}) => shared({ caseNumber: 'OS 12/2026', court: 'Hosur', status: 'open', hearings: [], ...extra })
const hearing = (id: string, date: string, extra: Row = {}) => ({ id, date, purpose: '', outcome: '', cancelled: false, ...extra })
const register = (items: Row[], extra: Row = {}) => ({ items, more: false, canManage: true, caseStatuses: base.caseStatuses, reminderDays: base.reminderDays, hearingDays: base.hearingDays, ...extra })

describe('R8.4 and R8.5 obligations and cases', () => {
  const open = async (kind: 'case' | 'obligation', list: (data: any) => any, answers: Record<string, (data: any) => any> = {}, world: World = {}) => {
    answer({ legalRegisterList: list, ...answers })
    return show(createElement(RegisterPanel, { kind, choices: { customer: [{ id: 'C1', label: 'Meena' }] }, staff: (world.staff ?? [asha, bala]) as any, isAdmin: (world.role ?? admin).id === 'admin', today: world.today ?? TODAY }), world)
  }

  it('changing an outcome keeps "done", the links and the people reminded', async () => {
    const page = await open('obligation', () => register([obligation({ status: 'done', owners: [asha.email, gone] })]))
    await page.openRow('Boundary')
    expect(page.ticks()).toContain(`${gone} (left)`)
    await page.change('Outcome', 'Filed')
    await page.click('Save')
    const [saved] = sent('legalObligationSave')
    expect(saved).toMatchObject({ id: 'K1', rev: 2, outcome: 'Filed', dueDate: '2027-01-10' })
    expect([saved.done ?? true, saved.links ?? 'kept', saved.owners ?? 'kept']).toEqual([true, saved.links ? [{ kind: 'customer', id: 'C1' }] : 'kept', saved.owners ? [asha.email, gone] : 'kept'])
  })
  it.each([
    ['2026-12-21', 'Overdue'], [TODAY, 'Open'], ['2026-12-23', 'Open'],
  ])('due %s is %s today', async (dueDate, state) => {
    const page = await open('obligation', () => register([obligation({ dueDate })]))
    const row = page.all().find(host => host.type === 'tbody')!
    expect(page.words(row)).toMatch(new RegExp(`${state}$`))
  })
  it.each([
    ['2028-02-29', ['2028-02-28', '2028-02-29', '2028-03-01'], '2028-02-29'], ['2028-03-01', ['2028-02-29'], ''], ['2026-12-31', ['2027-01-01', '2026-12-30'], '2027-01-01'], ['2027-02-28', ['2027-03-01'], '2027-03-01'],
  ])('on %s the next hearing of %j is "%s"', (today, dates, next) => {
    expect(nextDate(suit({ hearings: dates.map((date, index) => hearing(`h${index}`, date)) }) as any, today)).toBe(next)
  })
  it('the page takes its day from India, also just before and after midnight', async () => {
    for (const [now, state] of [['2026-12-22T18:29:59.000Z', 'Open'], ['2026-12-22T18:30:00.000Z', 'Overdue']]) {
      vi.setSystemTime(new Date(now))
      answer({ legalList: () => docList([]), legalRegisterList: () => register([obligation({ dueDate: TODAY })]) })
      const page = await show(createElement(Legal, { isAdmin: false, staff: [], roles }))
      page.all().find(host => host.props.role === 'tab' && page.words(host) === 'Obligations')!.props.onClick()
      await page.flush()
      expect(page.words(page.all().find(host => host.type === 'tbody')!)).toMatch(new RegExp(`${state}$`))
      expect(page.all().some(host => host.props.role === 'tab' && page.words(host) === 'Settings')).toBe(false)
    }
  })
  it('a late answer for obligations is not shown under cases', async () => {
    const slow = defer<Row>()
    answer({ legalList: () => docList([]), legalRegisterList: data => (data.kind === 'obligation' ? slow.promise : register([suit({ title: 'Suit' })])) })
    const page = await show(createElement(Legal, { isAdmin: true, staff: [], roles }))
    for (const name of ['Obligations', 'Cases']) {
      page.all().find(host => host.props.role === 'tab' && page.words(host) === name)!.props.onClick()
      await page.flush()
    }
    slow.resolve(register([obligation({ title: 'Rent' })]))
    await page.flush()
    expect(page.text()).toContain('Suit')
    expect(page.text()).not.toContain('Rent')
  })
  it('soonest first and undated last; a cancelled hearing does not count', async () => {
    const page = await open('case', () => register([suit({ id: 'a', title: 'None', hearings: undefined }), suit({ id: 'b', title: 'Later', hearings: [hearing('1', '2027-02-01')] }), suit({ id: 'c', title: 'Sooner', hearings: [hearing('1', '2026-12-23', { cancelled: true }), hearing('2', TODAY)] })]))
    expect(page.words(page.all().find(host => host.type === 'tbody')!)).toMatch(/Sooner22 Dec 2026.*Later01 Feb 2027.*NoneNo date/)
  })
  it('a hearing is saved once with the case version; a refusal keeps it typed', async () => {
    const slow = defer<Row>()
    const page = await open('case', () => register([suit()]), { legalHearingSave: () => slow.promise })
    await page.openRow('Boundary')
    await page.click('Add hearing')
    expect(page.button('Save hearing')!.props.disabled).toBe(true)
    await page.change('Date', '2028-02-29')
    await page.change('Purpose', 'Evidence')
    await page.click('Save hearing')
    await expect(page.click('Save hearing')).rejects.toThrow()
    slow.reject(refusal(CONFLICT, 'functions/aborted'))
    await page.flush()
    expect(sent('legalHearingSave')).toEqual([{ caseId: 'K1', rev: 2, date: '2028-02-29', purpose: 'Evidence', outcome: '', cancelled: false }])
    expect(page.text()).toContain(CONFLICT)
    expect(page.field('Purpose')!.props.value).toBe('Evidence')
  })
  it('saving a hearing does not lose a court name still being typed', async () => {
    let now = suit()
    const page = await open('case', () => register([now]), { legalHearingSave: () => { now = suit({ rev: 3, hearings: [hearing('h1', '2027-01-05')] }) } })
    await page.openRow('Boundary')
    await page.change('Court', 'High Court')
    await page.click('Add hearing')
    await page.change('Date', '2027-01-05')
    await page.click('Save hearing')
    expect(page.text()).toContain('05 Jan 2027')
    expect(page.field('Court')!.props.value).toBe('High Court')
  })
  it('after a conflict, opening the record again shows the newer one', async () => {
    let now = obligation()
    const page = await open('obligation', () => register([now]), { legalObligationSave: data => { if (data.rev !== now.rev) throw refusal(CONFLICT, 'functions/aborted') } })
    now = obligation({ rev: 3, title: 'Boundary wall' })
    await page.openRow('Boundary')
    await page.change('Title', 'Mine')
    await page.click('Save')
    expect(page.field('Title')!.props.value).toBe('Mine')
    await page.click('Back')
    await page.openRow('Boundary')
    expect(page.field('Title')!.props.value).toBe('Boundary wall')
  })
  it('archiving does not save half-typed changes along', async () => {
    const page = await open('obligation', () => register([obligation()]))
    await page.openRow('Boundary')
    await page.change('Title', 'Bound')
    await page.click('Archive')
    const [saved] = sent('legalObligationSave')
    expect(saved).toMatchObject({ id: 'K1', rev: 2, archived: true })
    expect(saved.title ?? 'Boundary').toBe('Boundary')
  })
  it('a new case starts with a status that can be saved, also when Open is switched off', async () => {
    const caseStatuses = base.caseStatuses.map(row => (row.id === 'open' ? { ...row, active: false } : row))
    const page = await open('case', () => register([], { caseStatuses }))
    await page.click('New case')
    await page.change('Title', 'Suit')
    await page.click('Save')
    expect(caseStatuses.filter(row => row.active).map(row => row.id)).toContain(sent('legalCaseSave')[0].status)
  })
  it('a title longer than the server keeps is limited, not cut without a word', async () => {
    const page = await open('case', () => register([]))
    await page.click('New case')
    expect(page.field('Title')!.props.maxLength).toBeLessThanOrEqual(200)
  })
  it('says when reminders are off', async () => {
    const page = await open('obligation', () => register([obligation()], { reminderDays: [] }))
    await page.openRow('Boundary')
    expect(page.text()).toContain('Reminders are off.')
  })
  it('two people with one name can be told apart among those reminded', async () => {
    const page = await open('obligation', () => register([obligation()]), {}, { staff: [asha, twin] })
    await page.openRow('Boundary')
    const people = page.ticks().filter(label => label.startsWith('Asha'))
    expect(people).toHaveLength(2)
    expect(new Set(people).size).toBe(2)
  })
  it('masks numbers in the title, the outcome and the hearings', async () => {
    const page = await open('case', () => register([suit({ title: `Notice ${PHONE}`, hearings: [hearing('h', '2027-01-05', { purpose: `Ring ${PHONE}`, outcome: `Rang ${PHONE}` })] })], { canManage: false }), {}, { role: manager, masked: true })
    expect(page.text()).toContain('Notice 90xxxxxx45')
    await page.openRow('Notice')
    expect(page.text() + page.attributes()).not.toContain(HIDDEN_PHONE)
  })
  it('refusal, nothing and a cut list are told in words', async () => {
    expect((await open('case', () => { throw refusal('You do not have access to the legal register', 'functions/permission-denied') })).text()).toContain('You do not have access')
    expect((await open('case', () => register([]))).text()).toContain('Nothing here.')
    expect((await open('case', () => register([suit()], { more: true }))).text()).toContain('Only the newest records are shown.')
  })
})

describe('R8 settings', () => {
  const open = async (given: Row = {}, save: (data: any) => any = () => ({ version: 2 }), list?: () => any) => {
    let settings: Row = { ...base, version: 1, ...given }
    answer({ legalList: list ?? (() => docList([], settings)), legalRegisterList: () => register([], settings), legalSettingsSave: async data => { await save(data); settings = { ...sanitizeLegalSettings(data), version: 2 } } })
    return show(createElement(LegalSettingsPanel, { roles }))
  }
  const obligationDays = 'Remind before an obligation'

  it.each([['', []], ['0', [0]], ['365', [365]], ['30, 30, 7', [30, 7]], ['7,30 90', [90, 30, 7]], ['1,2,3,4,5,6', [6, 5, 4, 3, 2, 1]]])('days "%s" are saved as %j', async (typed, days) => {
    const page = await open()
    await page.change(obligationDays, typed)
    await page.click('Save settings')
    expect(sanitizeLegalSettings(sent('legalSettingsSave')[0]).reminderDays).toEqual(days)
    expect(page.field(obligationDays)!.props.value).toBe(days.join(', '))
    expect(page.text()).toContain('Saved')
  })
  it.each(['1,2,3,4,5,6,7', '366', '-1', '7.5', 'a week', '٣٠'])('days "%s" are refused', async typed => {
    const page = await open()
    await page.change(obligationDays, typed)
    expect(page.button('Save settings')!.props.disabled).toBe(true)
    expect(page.text()).toContain('up to 6 whole numbers')
    expect(parseSteps(typed)).toBeNull()
  })
  it('a removed role stays in sight and can be taken off; the version is sent', async () => {
    const page = await open({ viewRoles: ['surveyor'] })
    expect(page.ticks()).toContain('surveyor (removed role)')
    await page.change('surveyor', false)
    await page.click('Save settings')
    expect(sent('legalSettingsSave')[0]).toMatchObject({ viewRoles: [], version: 1 })
  })
  it('a conflict keeps what was typed', async () => {
    const page = await open({}, () => { throw refusal('Someone else changed these settings. Reload and try again.', 'functions/aborted') })
    await page.change(obligationDays, '14')
    await page.click('Save settings')
    expect(page.text()).toContain('Someone else changed these settings')
    expect(page.text()).not.toContain('Saved')
    expect(page.field(obligationDays)!.props.value).toBe('14')
  })
  it('what is typed while a save is on its way is not lost', async () => {
    const slow = defer<void>()
    const page = await open({}, () => slow.promise)
    await page.change(obligationDays, '14')
    await page.click('Save settings')
    if (page.field('Remind before a hearing')!.props.disabled) return
    await page.change('Remind before a hearing', '3')
    slow.resolve()
    await page.flush()
    expect(page.field('Remind before a hearing')!.props.value).toBe('3')
  })
  it('loading and failure are told in words', async () => {
    expect((await open({}, undefined, () => new Promise(() => {}))).text()).toContain('Loading')
    expect((await open({}, undefined, () => { throw refusal('internal', 'functions/internal') })).text()).toContain('Request failed. Try again.')
  })
})
