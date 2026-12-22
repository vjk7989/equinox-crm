// R2.5 edges: masked phones on every staff screen, no mask ever saved, real numbers still sent, one audit row per reveal.
// No jsdom: a small keyed hook runtime expands the element tree, so state, keys (remounts) and handlers behave as on screen.
import { Fragment, createElement as h, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const rt = vi.hoisted(() => ({
  store: new Map<string, unknown[]>(), path: '', i: 0, contexts: [] as [unknown, unknown][],
  effects: [] as (() => unknown)[], runEffects: false,
}))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  type Slot = { value?: unknown; deps?: unknown[] }
  const slot = (make: () => unknown): Slot => {
    const slots = rt.store.get(rt.path) ?? rt.store.set(rt.path, []).get(rt.path)!
    const at = rt.i++
    if (!(at in slots)) slots[at] = make()
    return slots[at] as Slot
  }
  const same = (a?: unknown[], b?: unknown[]) => Boolean(a && b && a.length === b.length && a.every((item, at) => Object.is(item, b[at])))
  const useState = (init: unknown) => {
    const state = slot(() => ({ value: typeof init === 'function' ? (init as () => unknown)() : init }))
    return [state.value, (next: unknown) => { state.value = typeof next === 'function' ? (next as (value: unknown) => unknown)(state.value) : next }]
  }
  const useRef = (current: unknown) => slot(() => ({ value: { current } })).value
  const useMemo = (make: () => unknown, deps?: unknown[]) => {
    const memo = slot(() => ({}))
    if (!same(memo.deps, deps)) { memo.value = make(); memo.deps = deps }
    return memo.value
  }
  const useEffect = (effect: () => unknown, deps?: unknown[]) => {
    const memo = slot(() => ({}))
    if (!same(memo.deps, deps)) { memo.deps = deps; rt.effects.push(effect) }
  }
  const hooks = {
    useState, useRef, useMemo, useEffect, useLayoutEffect: useEffect,
    useCallback: (callback: unknown, deps?: unknown[]) => useMemo(() => callback, deps),
    useId: () => { rt.i++; return 'id' },
    useContext: (context: { _currentValue: unknown }) => rt.contexts.find(([known]) => known === context)?.[1] ?? context._currentValue,
  }
  return { ...actual, ...hooks, default: { ...actual, ...hooks } }
})

const api = vi.hoisted(() => ({
  audit: [] as { event: string; detail: string; email: string }[], auditError: null as Error | null, queue: new Map<string, string>(),
  calls: [] as { name: string; data: unknown }[], checkins: [] as Record<string, unknown>[], waRows: [] as Record<string, unknown>[],
  messages: [] as Record<string, unknown>[], updateApplicants: vi.fn(), replies: {} as Record<string, unknown>,
}))
vi.mock('../firebase', () => ({ db: {}, storage: {}, functions: {}, auth: { currentUser: { email: 'exec@x.com', displayName: 'Exec' } } }))
vi.mock('firebase/storage', () => ({ ref: () => ({}), getDownloadURL: async () => '' }))
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => async (data: unknown) => {
    api.calls.push({ name, data })
    return { data: name in api.replies ? api.replies[name] : { ok: true } }
  },
}))
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => name, query: (name: string) => name, where: () => null, orderBy: () => null, limit: () => null, doc: () => '',
  addDoc: async (_name: string, row: { event: string; detail: string; email: string }) => { if (api.auditError) throw api.auditError; api.audit.push(row) },
  getDocs: async (name: string) => ({ docs: (name === 'gre_checkins' ? api.checkins : []).map(row => ({ id: 'E1', data: () => row })) }),
  onSnapshot: (name: string, next: (snapshot: unknown) => void) => {
    const rows = String(name).startsWith('wa_') ? api.waRows : []
    next({ docs: rows.map((row, at) => ({ id: String(row.id ?? at), data: () => row })), size: rows.length })
    return () => undefined
  },
}))
vi.mock('../ui/Dialog', () => ({
  Dialog: ({ title, children, footer, onClose }: { title: unknown; children: unknown; footer: unknown; onClose: () => void }) => h('section', null, h('h2', null, title as string), children as string, typeof footer === 'function' ? footer(onClose) : footer),
  ConfirmDialog: ({ title, body }: { title: string; body: ReactElement }) => h('section', null, title, body),
}))
vi.mock('./waClient', async importOriginal => ({ ...(await importOriginal<object>()), useWaMessages: () => api.messages, useApprovalStatuses: () => null }))
vi.mock('./booking/bookingClient', async importOriginal => ({ ...(await importOriginal<object>()), updateApplicants: api.updateApplicants }))

vi.stubGlobal('localStorage', { getItem: (key: string) => api.queue.get(key) ?? null, setItem: (key: string, value: string) => void api.queue.set(key, value), removeItem: (key: string) => void api.queue.delete(key) })

const { maskPhone, isPhoneMasked, ownNumbers, PhoneText } = await import('./mask')
const { CrmContext } = await import('./context')
const { CrmSettingsContext, DEFAULT_CRM_SETTINGS } = await import('./crmSettings')
const { securitySettings } = await import('../../functions/src/security/securitySettingsLib')
const { DEFAULT_LISTS } = await import('../../functions/src/crm/listsLib')
const { DEFAULT_STATUSES, DEFAULT_DEAL_STAGE_RULES } = await import('./leadStatuses')
const { LEAD_CONFIG, DEAL_CONFIG, findDuplicatePhone } = await import('./recordConfig')
const { ROLES } = await import('../auth/roles')
const { RecordPage } = await import('../pages/RecordPage')
const { RecordDrawer } = await import('./RecordDrawer')
const { CommButtons, ComposeModal, PhoneLink, RecordTimeline } = await import('./RecordWorkspace')
const { MergeLeadsDialog } = await import('./MergeLeadsDialog')
const { CustomerKycPanel, PhoneField } = await import('./booking/CustomerKycPanel')
const { WhatsAppThread } = await import('./WhatsAppThread')
const { GreCheckinPanel } = await import('../gre/GreCheckinPanel')
const { GreDeskApp } = await import('../gre/GreDeskApp')
const { WhatsApp } = await import('../pages/WhatsApp')
const { CallLogs } = await import('../pages/CallLogs')
const callLogs = await import('./callLogs')
const { leadColumns, toCsv } = await import('./csvExport')
const { searchLeads } = await import('./leadPick')
const { findMergeCandidates } = await import('./mergeLeadsClient')
const { flushQueuedEvents } = await import('../auth/activityLog')

type Node = { type: string; props: Record<string, any>; path: string }
type Row = Record<string, any>
const REAL = '9876543210'
const ALT = '9123456780'
const MASK = '98xxxxxx10'
const digitsOf = (text: string) => text.replace(/\D/g, '')

// Expands function components, keeps their hook slots by key path and drops the slots of what unmounted.
function screen(element: () => unknown) {
  rt.store.clear()
  let nodes: Node[] = []
  let texts: string[] = []
  let live = new Set<string>()
  const walk = (node: any, path: string): void => {
    if (node === null || node === undefined || typeof node === 'boolean') return
    if (typeof node === 'string' || typeof node === 'number') return void texts.push(String(node))
    if (Array.isArray(node)) return node.forEach((child, at) => walk(child, `${path}/${child?.key ?? at}`))
    const { type, props } = node
    const own = `${path}.${node.key ?? ''}`
    if (type === Fragment) return walk(props.children, own)
    if (typeof type === 'string') {
      nodes.push({ type, props, path: own })
      texts.push(...['title', 'aria-label', 'value', 'placeholder', 'alt'].filter(name => props[name] !== undefined).map(name => String(props[name])))
      walk(props.children, own)
      return void texts.push('\n')
    }
    if (type?._context && type.$$typeof === Symbol.for('react.provider')) {
      rt.contexts.unshift([type._context, props.value])
      walk(props.children, own)
      return void rt.contexts.shift()
    }
    const call = typeof type === 'function' ? type : typeof type?.render === 'function' ? type.render : type?.type
    if (typeof call !== 'function') throw new Error(`cannot expand ${String(type?.$$typeof)}`)
    const id = `${own}<${call.name}>`
    live.add(id)
    ;[rt.path, rt.i] = [id, 0]
    walk(call(props, null), id)
  }
  const draw = () => {
    nodes = []; texts = []; live = new Set(); rt.effects = []
    walk(element(), '')
    for (const path of [...rt.store.keys()]) if (!live.has(path)) rt.store.delete(path)
    if (rt.runEffects) rt.effects.forEach(effect => effect())
  }
  const words = (node: Node): string => { const flat = (child: any): string => (Array.isArray(child) ? child.map(flat).join('') : child?.props ? flat(child.props.children) : typeof child === 'string' ? child : ''); return flat(node.props.children) }
  draw()
  return {
    draw,
    text: () => texts.join(' '),
    all: (test: (node: Node) => boolean) => nodes.filter(test),
    links: () => nodes.filter(node => typeof node.props.href === 'string').map(node => String(node.props.href)),
    buttons: (label: string) => nodes.filter(node => node.type === 'button' && (words(node).includes(label) || node.props['aria-label'] === label)),
    click(label: string, at = 0) { const found = this.buttons(label)[at]; if (!found) throw new Error(`no button ${label}`); found.props.onClick?.({ preventDefault() {} }); draw() },
    fields: (type = 'input') => nodes.filter(node => node.type === type),
    type(node: Node, value: string) { node.props.onChange({ target: { value } }); draw() },
    async settle() { for (let turn = 0; turn < 5; turn++) { await new Promise(resolve => setImmediate(resolve)); draw() } },
  }
}

const crm = (roleId: string, over: Row = {}) => ({
  statuses: DEFAULT_STATUSES, groups: [], dealStageRules: DEFAULT_DEAL_STAGE_RULES, templates: [], whatsappConfig: { provider: 'meta', senderPhone: '' }, visits: [],
  user: { email: 'exec@x.com', name: 'Exec' }, role: ROLES.find(role => role.id === roleId) ?? { ...ROLES.find(role => role.id === 'executive')!, id: roleId },
  canWriteLeads: true, canWriteDeals: true, isAdmin: roleId === 'admin', roleOf: () => '', notify: vi.fn(), patchLead: vi.fn(), changeLeadStatus: vi.fn(), patchDeal: vi.fn(),
  changeDealStage: vi.fn(), schedule: vi.fn(), staffNames: [], ...over,
})
type Setup = { role?: string; maskedRoles?: unknown; over?: Row; settings?: Row }
const within = (element: () => unknown, { role = 'executive', maskedRoles = ['executive'], over = {}, settings = {} }: Setup = {}) => {
  const value = crm(role, over)
  const security = securitySettings(maskedRoles === 'missing' ? undefined : { maskedRoles })
  const view = screen(() => h(CrmSettingsContext.Provider, { value: { ...DEFAULT_CRM_SETTINGS, ...settings, security } as never }, h(CrmContext.Provider, { value: value as never }, element() as never)))
  return Object.assign(view, { crm: value })
}
const hidden = (view: { text: () => string }, ...numbers: string[]) => { for (const number of numbers) expect(digitsOf(view.text())).not.toContain(number) }

const LEAD: Row = { id: 'L-1', name: 'Asha', phone: REAL, altPhone: ALT, email: 'asha@x.com', status: DEFAULT_STATUSES[0].id, exec: 'Exec', execEmail: 'exec@x.com' }
const ctl = (over: Row = {}): any => ({ config: LEAD_CONFIG, canWrite: true, items: [], state: 'ready', error: '', tab: 'note', compose: null, composerRef: { current: null }, log: vi.fn(async () => true), edit: vi.fn(async () => true), remove: vi.fn(), reload: vi.fn(), setTab: vi.fn(), setCompose: vi.fn(), ...over })
const page = (record: () => Row = () => LEAD, setup: Setup = {}, config: unknown = LEAD_CONFIG) =>
  within(() => h(RecordPage as never, { key: record().id, record: record(), config, canAssign: false, staff: [], onBack: () => {}, leads: [] } as never), setup)
const activity = (body: string, over: Row = {}) => ({ id: 'A1', at: '2026-12-20T10:00:00.000Z', kind: 'note', author_name: 'Exec', author_email: 'exec@x.com', body, meta: null, edited_at: null, ...over })

beforeEach(() => {
  Object.assign(api, { audit: [], auditError: null, calls: [], checkins: [], waRows: [], messages: [], replies: {} })
  api.queue.clear()
  api.updateApplicants.mockReset().mockResolvedValue({ ok: true })
  rt.runEffects = false
})
afterEach(() => { rt.contexts = [] })

describe('maskPhone formats', () => {
  it.each([
    ['+91 98765-43210', MASK], ['(098765) 43210', MASK], ['0091 98765 43210', MASK], [9876543210, MASK], ['+1 (415) 555-2671', '41xxxxxx71'], ['+44 20 7946 0958', '20xxxxxx58'],
    ['123456', '12xx56'], ['12345', 'xxxxx'], ['7', 'x'], ['', ''], ['  ', '  '], [null, ''], [undefined, ''], ['not given', 'not given'],
  ])('%j -> %j', (given, shown) => expect(maskPhone(given)).toBe(shown))

  it.each(['9876543210 / 9123456780', '9876543210,9123456780', '+91 98765 43210 or +91 91234 56780'])('several numbers in one field: none is shown (%s)', value => {
    const shown = digitsOf(maskPhone(value))
    expect(shown.length).toBeLessThanOrEqual(4)
  })
  it('a number typed in another script is masked too', () => {
    expect(maskPhone('९८७६५४३२१०')).not.toBe('९८७६५४३२१०')
  })
  it('masking twice does not bring digits back', () => expect(digitsOf(maskPhone(maskPhone(REAL)))).toHaveLength(0))
})

describe('nobody is masked by default', () => {
  it.each([['empty', []], ['missing', 'missing'], ['null', null], ['text', 'executive'], ['number', 5], ['object', { executive: true }], ['junk items', [1, null, {}, '']]])('maskedRoles %s: record page and list show the number', (_name, maskedRoles) => {
    const view = page(() => LEAD, { maskedRoles })
    expect(view.fields().some(input => input.props.value === REAL)).toBe(true)
    expect(view.buttons('Reveal')).toHaveLength(0)
    expect(within(() => h(PhoneText, { value: '+91 98765 43210' }), { maskedRoles }).text()).toBe('+91 98765 43210')
  })
  it('admin is never masked, even when listed', () => {
    expect(isPhoneMasked(['admin'], 'admin')).toBe(false)
    expect(page(() => LEAD, { role: 'admin', maskedRoles: ['admin', 'executive'] }).fields().some(input => input.props.value === REAL)).toBe(true)
  })
  it('role ids match exactly: no partial or case match', () => {
    expect(isPhoneMasked(['executive'], 'exec')).toBe(false)
    expect(isPhoneMasked(['executive'], 'Executive')).toBe(false)
  })
  it('the lead CSV is byte for byte the same with masking off or not passed', () => {
    const labels = { lists: DEFAULT_LISTS, statuses: DEFAULT_STATUSES }
    expect(toCsv(leadColumns({ ...labels, maskPhones: false }), [LEAD] as never)).toBe(toCsv(leadColumns(labels), [LEAD] as never))
  })
})

describe('masked role: record page and drawer', () => {
  it('shows neither phone nor alternate phone, and offers Reveal', () => {
    const view = page()
    hidden(view, REAL, ALT)
    expect(view.text()).toContain(MASK)
    expect(view.buttons('Reveal').length).toBeGreaterThan(0)
  })
  it('a deal phone is masked too', () => hidden(page(() => ({ id: 'D-1', customer: 'Asha', unit: 'V1', phone: `+91 ${REAL}`, stage: 'Booked', exec: 'Exec' }), {}, DEAL_CONFIG), REAL))
  it('the channel partner phone on the lead is masked too', () => hidden(page(() => ({ ...LEAD, cpName: 'Broker', cpPhone: '9000011111' })), '9000011111'))
  it('a lead with no profile name is named by its number (waInbound.ts:133): the title is masked', () => {
    hidden(page(() => ({ ...LEAD, name: `+91${REAL}` })), REAL)
  })
  it('the drawer hides the number in its fields, buttons and timeline', () => {
    const view = within(() => h(RecordDrawer as never, { record: LEAD, config: LEAD_CONFIG, manage: true, canAssign: false, staff: [], onClose: () => {}, fields: h(PhoneText, { value: LEAD.phone, revealFor: 'leads L-1' }) } as never))
    hidden(view, REAL, ALT)
  })
  it('no tel: or wa.me link carries the number for a masked role', () => {
    const view = within(() => h('div', null, h(CommButtons, { record: LEAD, ctl: ctl() }), h(PhoneLink, { record: LEAD, ctl: ctl(), startCall: () => {} })))
    hidden(view, REAL)
    expect(view.links().filter(href => digitsOf(href).includes(REAL))).toEqual([])
  })
  it('welcome desk check-ins on the lead do not show the visitor mobile', async () => {
    rt.runEffects = true
    api.checkins = [{ date: '2026-12-20', time: '10:00', category: 'direct', mobile: REAL, email: 'a@x.com' }]
    const view = within(() => h(GreCheckinPanel, { field: 'leadId', id: 'L-1' }))
    await view.settle()
    expect(view.text()).toContain('Mobile')
    hidden(view, REAL)
  })
})

describe('Reveal', () => {
  it('shows the number for the record, logs one pii_view with who and which record, and never the number', async () => {
    const view = page()
    view.click('Reveal')
    expect(view.fields().some(input => input.props.value === REAL)).toBe(true)
    expect(view.buttons('Reveal')).toHaveLength(0)
    view.draw(); view.draw()
    await view.settle()
    expect(api.audit).toHaveLength(1)
    expect(api.audit[0]).toMatchObject({ event: 'pii_view', email: 'exec@x.com', detail: 'leads L-1' })
    expect(digitsOf(JSON.stringify({ ...api.audit[0], at: '' }))).not.toContain(REAL)
  })
  it('does not carry over to another record, nor back to the first one', () => {
    let record = LEAD
    const view = page(() => record)
    view.click('Reveal')
    record = { ...LEAD, id: 'L-2', phone: '9000022222', altPhone: '' }
    view.draw()
    hidden(view, '9000022222')
    record = LEAD
    view.draw()
    hidden(view, REAL, ALT)
  })
  it('does not survive sign-out', () => {
    let signedIn = true
    const view = within(() => (signedIn ? h(PhoneText, { value: REAL, revealFor: 'leads L-1' }) : null))
    view.click('Reveal')
    expect(view.text()).toContain(REAL)
    signedIn = false; view.draw()
    signedIn = true; view.draw()
    hidden(view, REAL)
  })
  it('when logging fails the number is still shown and the entry is kept and sent later, once', async () => {
    api.auditError = new Error('offline')
    const view = within(() => h(PhoneText, { value: REAL, revealFor: 'leads L-1' }))
    view.click('Reveal')
    await view.settle()
    expect(view.text()).toContain(REAL)
    expect(api.audit).toHaveLength(0)
    expect([...api.queue.values()].join('')).toContain('pii_view')
    api.auditError = null
    await flushQueuedEvents()
    await flushQueuedEvents()
    expect(api.audit.map(row => row.detail)).toEqual(['leads L-1'])
  })
  it('lists have no Reveal', () => expect(within(() => h(PhoneText, { value: REAL })).buttons('Reveal')).toHaveLength(0))
})

describe('a mask is never saved', () => {
  it('record page: editing another field patches only that field', () => {
    const view = page()
    const name = view.fields().find(input => input.props.value === 'Asha')!
    view.type(name, 'Asha R')
    view.fields().find(input => input.props.value === 'Asha R')!.props.onBlur?.()
    expect(view.crm.patchLead).toHaveBeenCalledWith('L-1', { name: 'Asha R' })
    expect(JSON.stringify(view.crm.patchLead.mock.calls)).not.toContain('xx')
  })
  it('KYC: editing the name and saving sends the real phone', async () => {
    const applicants = [{ applicantId: 'a', name: 'Asha', phone: REAL }, { applicantId: 'b', name: 'Ravi', phone: '+91 91234 56780' }]
    const view = kyc(applicants)
    hidden(view, REAL, ALT)
    view.click('Edit applicants')
    hidden(view, REAL, ALT)
    view.type(view.fields().find(input => input.props.value === 'Asha')!, 'Asha R')
    view.click('Save')
    await view.settle()
    expect(api.updateApplicants).toHaveBeenCalledTimes(1)
    expect((api.updateApplicants.mock.calls[0][1] as Row[]).map(item => [item.name, item.phone])).toEqual([['Asha R', REAL], ['Ravi', '+91 91234 56780']])
  })
  it('KYC: the masked input is read only until Reveal, then edits the real number', () => {
    let value = REAL
    const view = within(() => h(PhoneField, { label: 'Phone', value, record: 'bookings B1', onChange: next => { value = next } }))
    expect(view.fields()[0].props).toMatchObject({ value: MASK, readOnly: true })
    view.click('Reveal')
    expect(view.fields()[0].props).toMatchObject({ value: REAL, readOnly: false })
  })
  it('KYC: a new co-applicant phone can be typed without Reveal', () => {
    let value = ''
    const view = within(() => h(PhoneField, { label: 'Phone', value, record: 'bookings B1', onChange: next => { value = next } }))
    view.type(view.fields()[0], '9')
    view.type(view.fields()[0], '98')
    expect(value).toBe('98')
    expect(view.fields()[0].props).toMatchObject({ value: '98', readOnly: false })
  })
  it('KYC: removing a co-applicant does not expose the next one (older rows have no applicantId)', () => {
    const view = kyc([{ name: 'Asha', phone: REAL }, { name: 'Ravi', phone: '9000022222' }, { name: 'Mira', phone: '9000033333' }])
    view.click('Edit applicants')
    view.click('Remove', 0)
    hidden(view, '9000033333')
    expect(api.audit).toHaveLength(0)
  })
  it('editing a note that quotes the number keeps the number', async () => {
    const edit = vi.fn(async () => true)
    const controller = ctl({ items: [activity(`Call ${REAL} at 5`)], edit })
    const view = within(() => h(RecordTimeline, { record: LEAD, ctl: controller }))
    hidden(view, REAL)
    view.click('Edit note')
    hidden(view, REAL)
    view.type(view.fields('textarea')[0], `Call ${MASK} at 6`)
    view.click('Save')
    await view.settle()
    expect(edit).toHaveBeenCalledWith('A1', `Call ${REAL} at 6`)
  })
})

const kyc = (applicants: Row[]) => within(() => h(CustomerKycPanel as never, { booking: { id: 'B1' }, customer: { applicants, kyc: {} }, settings: DEFAULT_CRM_SETTINGS, role: ROLES.find(role => role.id === 'executive') } as never))

describe('ownNumbers in free text', () => {
  const own = ownNumbers(true, REAL, ALT)
  it.each([REAL, '98765 43210', '+91 98765-43210', '098765 43210', '(98765) 43210'])('hides %s and restores it exactly', number => {
    const text = `Ring ${number} today`
    expect(digitsOf(own.hide(text))).not.toContain(REAL)
    expect(own.restore(own.hide(text), text)).toBe(text)
  })
  it('hides the number written with dots', () => expect(digitsOf(own.hide('Ring 98765.43210'))).not.toContain(REAL))
  it('hides every number when the phone field holds two', () => {
    const text = ownNumbers(true, `${REAL} / 9000022222`).hide(`Ring ${REAL} or 9000022222`)
    expect(digitsOf(text)).not.toContain('9000022222')
    expect(digitsOf(text)).not.toContain(REAL)
  })
  it('two numbers with the same mask: deleting the first keeps the second, not the first', () => {
    const [first, second] = ['9811111110', '9822222210']
    const pair = ownNumbers(true, first, second)
    expect(pair.restore(`or ${maskPhone(second)}`, `${first} or ${second}`)).toBe(`or ${second}`)
  })
  it('leaves other numbers, prices and dates alone, and text without the number as typed', () => {
    const text = 'Rs 98,50,000 on 21-12-2026, plot 9876'
    expect(own.hide(text)).toBe(text)
    expect(own.restore(`${text}!`, text)).toBe(`${text}!`)
  })
  it('does nothing when not masked or with no number', () => {
    expect(ownNumbers(false, REAL).hide(REAL)).toBe(REAL)
    expect(ownNumbers(true, '', null, undefined, '12345').hide('12345')).toBe('12345')
  })
})

describe('messages sent use the real number and text', () => {
  const template = { id: 't', channel: 'whatsapp', name: 'Hello', subject: '', body: 'Hi {{name}}, your number is {{phone}}' }
  const compose = (record: Row = LEAD) => {
    const controller = ctl({ compose: 'whatsapp' })
    return { controller, view: within(() => h(ComposeModal, { record, ctl: controller }), { over: { templates: [template] } }) }
  }
  const open = vi.fn()
  beforeEach(() => { open.mockReset(); vi.stubGlobal('window', { open, location: {} }) })
  it('the preview is masked; WhatsApp opens with the real number and real text', () => {
    const { view, controller } = compose()
    hidden(view, REAL)
    view.type(view.fields('textarea')[0], `${view.fields('textarea')[0].props.value}!`)
    view.click('Open WhatsApp')
    const url = decodeURIComponent(open.mock.calls[0][0])
    expect(url).toBe(`https://wa.me/91${REAL}?text=Hi Asha, your number is ${REAL}!`)
    expect(controller.log.mock.calls[0][1]).toBe(`Hi Asha, your number is ${REAL}!`)
  })
  it('the call log keeps the real number', () => {
    const controller = ctl()
    const view = within(() => h(CommButtons, { record: LEAD, ctl: controller }))
    view.all(node => node.type === 'a' || node.type === 'button').find(node => String(node.props.title).startsWith('Call'))!.props.onClick({ preventDefault() {} })
    expect(controller.log).toHaveBeenCalledWith('call', 'Call started', { phone: `+91${REAL}`, event: 'started' })
  })
})

describe('WhatsApp screens', () => {
  const settings = { whatsapp: { ...DEFAULT_CRM_SETTINGS.whatsapp, enabled: true } }
  it('the lead WhatsApp thread hides the number inside a sent template', () => {
    api.messages = [{ id: 'm', direction: 'out', status: 'sent', at: 1, text: `Your number is ${REAL}` }]
    const view = within(() => h(WhatsAppThread, { lead: LEAD, canSend: true }), { settings })
    expect(view.text()).toContain('Your number is')
    hidden(view, REAL)
  })
  it('the opt-out list is masked', async () => {
    rt.runEffects = true
    api.waRows = [{ id: REAL, phoneKey: REAL, leadId: 'L-1', source: 'STOP' }]
    const view = within(() => h(WhatsApp as never, { notify: () => {}, templates: [], statuses: [], canBulk: false, leadNames: { 'L-1': 'Asha' } } as never), { settings })
    view.click('Opt-outs')
    await view.settle()
    expect(view.text()).toContain('START to opt back in')
    hidden(view, REAL)
  })
})

describe('GRE desk leads table', () => {
  const table = async (maskPhones?: boolean) => {
    rt.runEffects = true
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
    api.replies = {
      greConfig: { categories: {}, options: {}, hosts: [], phoneLength: 10, permissions: { readLeads: true }, ...(maskPhones === undefined ? {} : { maskPhones }) },
      greRecords: [{ name: 'Asha', phone: `+91 ${REAL}`, status: 'New', exec: 'E', created: '' }],
    }
    const view = within(() => h(GreDeskApp, { onSignOut: () => {} }), { maskedRoles: [] })
    await view.settle()
    if (view.buttons('Leads').length) view.click('Leads')
    await view.settle()
    expect(view.text()).toContain('Asha')
    return view
  }
  it('is masked when the server says so', async () => hidden(await table(true), REAL))
  it.each([[false], [undefined]])('shows the number with maskPhones %s (an old server sends nothing)', async maskPhones => expect((await table(maskPhones)).text()).toContain(`+91 ${REAL}`))
})

describe('call logs', () => {
  const call = (over: Row = {}): any => ({ id: 'C1', at: '2026-12-20T10:00:00.000Z', direction: 'inbound', status: 'Missed', customerNumber: `+91${REAL}`, leadId: '', leadName: '', agent: 'Exec', agentEmail: 'exec@x.com', durationSec: 0, recordingUrl: '', ...over })
  const logs = async (rows: unknown[], setup: Setup = {}) => {
    rt.runEffects = true
    vi.spyOn(callLogs, 'fetchCalls').mockResolvedValue({ calls: rows, more: false } as never)
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    const role = ROLES.find(item => item.id === (setup.role ?? 'manager'))!
    const view = within(() => h(CallLogs, { role, email: 'exec@x.com' }), { role: role.id, maskedRoles: ['manager'], ...setup })
    await view.settle()
    return view
  }
  it('text, labels and titles are masked, with or without a lead name', async () => {
    const view = await logs([call(), call({ id: 'C2', leadId: 'L-1', leadName: 'Asha', customerNumber: ALT })])
    expect(view.text()).toContain('Asha')
    hidden(view, REAL, ALT)
  })
  it('a lead that is named by its number is masked', async () => hidden(await logs([call({ leadId: 'L-1', leadName: `+91${REAL}` })]), REAL))
  it('the Call back link does not carry the number', async () => {
    expect((await logs([call()])).links().filter(href => digitsOf(href).includes(REAL))).toEqual([])
  })
  it('search by typed phone still finds the call, and unmasked roles see it as before', async () => {
    expect(callLogs.filterCalls([call()], { ...callLogs.DEFAULT_FILTERS, range: 'all', search: '98765 43210' } as never, new Date('2026-12-20T12:00:00.000Z'))).toHaveLength(1)
    expect(digitsOf((await logs([call()], { maskedRoles: [] })).text())).toContain(REAL)
  })
})

describe('merge dialog, search and duplicates', () => {
  const OTHER: Row = { id: 'L-9', name: 'Ravi', phone: '9000022222', altPhone: '9000033333', phoneKey: '9000022222', notes: 'Wife 9000033333', email: 'r@x.com' }
  const merge = () => within(() => h(MergeLeadsDialog, { primary: { ...LEAD, phoneKey: REAL }, leads: [LEAD, OTHER], notify: () => {}, onClose: () => {}, onMerged: () => {} }))
  it('is found by a typed number, and no phone shows in the list or the preview', () => {
    const view = merge()
    view.type(view.fields()[0], '90000 22222')
    const found = view.buttons('Ravi')
    expect(found).toHaveLength(1)
    found[0].props.onClick()
    view.draw()
    const table = view.all(node => node.type === 'td').map(node => String(node.props.children)).join(' ')
    expect(table).toContain('90xxxxxx22')
    for (const number of [REAL, ALT, '9000022222', '9000033333']) expect(digitsOf(table.replace(/x+/g, '|'))).not.toContain(number)
  })
  it('merging sends ids only, never a phone or a mask', async () => {
    const { mergeLeads } = await import('./mergeLeadsClient')
    await mergeLeads('L-1', 'L-9')
    expect(api.calls).toEqual([{ name: 'mergeLeads', data: { primaryId: 'L-1', otherId: 'L-9' } }])
  })
  it('search and duplicate checks run on the real number', () => {
    expect(searchLeads([LEAD], [], '+91 98765 43210').matches).toHaveLength(1)
    expect(findMergeCandidates([OTHER], 'L-1', '9000022222')).toHaveLength(1)
    expect(findDuplicatePhone(REAL, [LEAD], 'L-2')?.id).toBe('L-1')
    expect(findDuplicatePhone(MASK, [LEAD], 'L-2')).toBeUndefined()
  })
})

describe('lead CSV for a masked role', () => {
  const csv = (row: Row) => toCsv(leadColumns({ lists: DEFAULT_LISTS, statuses: DEFAULT_STATUSES, maskPhones: true }), [row] as never)
  it.each([REAL, '+91 98765 43210', '09876543210'])('no phone, alternate or partner number (%s)', phone => {
    const file = digitsOf(csv({ ...LEAD, phone, cpPhone: '9000011111' }).replace(/x+/g, '|'))
    for (const number of [REAL, ALT, '9000011111']) expect(file).not.toContain(number)
  })
  it('a lead named by its number is masked in the file', () => expect(csv({ ...LEAD, name: `+91${REAL}` })).not.toContain(REAL))
})
