// QA round edge cases: Login watchdog, Payroll on-demand reads, Employees manager lookup, Settings lists, CSS.
// No DOM: Login and Payroll run under a hook table (react hooks swapped only while `h.on`), the rest render with
// renderToStaticMarkup on real React, and CSS is checked by resolving the cascade from the shipped files.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Button } from './ui/Button'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

type Element = { type: unknown; props: Record<string, unknown> }
const h = vi.hoisted(() => ({ on: false, slots: [] as unknown[], index: 0, effects: [] as Array<() => unknown> }))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!h.on) return (actual.useState as (value: unknown) => unknown)(initial)
      const slot = h.index++
      if (!(slot in h.slots)) h.slots[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      return [h.slots[slot], (next: unknown) => { h.slots[slot] = typeof next === 'function' ? (next as (value: unknown) => unknown)(h.slots[slot]) : next }]
    },
    // Persistent across renders, like a real ref (the Login.coo2 harness makes a fresh ref each render).
    useRef: (initial: unknown) => {
      if (!h.on) return (actual.useRef as (value: unknown) => unknown)(initial)
      const slot = h.index++
      if (!(slot in h.slots)) h.slots[slot] = { current: initial }
      return h.slots[slot]
    },
    useEffect: (effect: () => unknown, deps?: unknown[]) => {
      if (!h.on) return (actual.useEffect as (run: () => unknown, list?: unknown[]) => void)(effect, deps)
      h.effects.push(effect)
    },
  }
})

const fire = vi.hoisted(() => ({ getDocs: undefined as unknown as Mock }))
vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>()
  return { ...actual, collection: vi.fn((_db: unknown, path: string) => ({ path })), getDocs: (...args: unknown[]) => fire.getDocs(...args), where: vi.fn(() => ({})), doc: vi.fn(() => ({})), getDoc: vi.fn() }
})
vi.mock('firebase/functions', async importOriginal => ({ ...(await importOriginal<object>()), httpsCallable: () => async () => ({ data: {} }) }))
vi.mock('./firebase', () => ({ auth: { name: 'auth' }, db: { name: 'db' }, functions: {}, googleProvider: {} }))
const store = vi.hoisted(() => ({ slips: [] as unknown[], employees: [] as unknown[], subscribed: [] as string[] }))
vi.mock('./hr/store', async importOriginal => ({
  ...(await importOriginal<object>()),
  useEmployees: () => ({ rows: store.employees, loading: false, error: '' }),
  useDocument: () => ({ data: null, loading: false, error: '' }),
  useCollection: (name: string) => { store.subscribed.push(name); return { rows: name === 'hr_payslips' ? store.slips : [], loading: false, error: '' } },
  useAllRequests: () => ({ rows: [], loading: false, error: '' }),
}))
vi.mock('./crm/context', async importOriginal => ({ ...(await importOriginal<object>()), useCrm: () => ({ role: { id: 'hr', view: ['hr-payroll'], create: ['hr-payroll'] } }) }))

const { Login, SLOW_SIGN_IN } = await import('./auth/Login')
const { Payroll } = await import('./hr/pages/Payroll')
const { Employees } = await import('./hr/pages/Employees')
const { CollectionsSection, DealsSection, InventorySection, LeadOptionsSection } = await import('./pages/crmSettings/ListSections')
const { listErrors } = await import('./pages/crmSettings/ListEditor')
const { freshDefaultLists, sanitizeLists } = await import('../functions/src/crm/listsLib')
const registers = await import('./hr/registers')

const all = (node: unknown, out: Element[] = []): Element[] => {
  if (Array.isArray(node)) node.forEach(child => all(child, out))
  else if (node && typeof node === 'object' && 'props' in node) { out.push(node as Element); all((node as Element).props.children, out) }
  return out
}
const text = (node: unknown): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  if (node && typeof node === 'object' && 'props' in node) return text((node as Element).props.children)
  return ''
}
const find = (tree: unknown, test: (element: Element) => boolean) => all(tree).find(test)
const startHooks = () => { h.on = true; h.slots = []; h.effects = []; h.index = 0 }
const stopHooks = () => { h.on = false }

// ---------------------------------------------------------------------------------------------------------------
describe('AC2 Login: slow sign-in message', () => {
  type LoginProps = { error: string; onSignIn: () => void; onSignInWithLogin: (login: string, password: string) => Promise<void> }
  let props: LoginProps
  let cleanups: Array<() => void> = []
  const render = (overrides: Partial<LoginProps> = {}) => { h.index = 0; h.effects = []; return Login({ ...props, ...overrides }) as unknown }
  const mount = (overrides: Partial<LoginProps> = {}) => {
    const tree = render(overrides)
    cleanups = h.effects.splice(0).map(effect => effect()).filter((value): value is () => void => typeof value === 'function')
    return tree
  }
  const unmount = () => cleanups.forEach(cleanup => cleanup())
  const submit = (tree: unknown) => (find(tree, element => element.type === 'form')!.props.onSubmit as (event: unknown) => void)({ preventDefault: () => undefined })
  const flush = () => vi.advanceTimersByTimeAsync(0)
  const shown = (overrides: Partial<LoginProps> = {}) => text(render(overrides))

  beforeEach(() => {
    vi.useFakeTimers()
    startHooks()
    props = { error: '', onSignIn: vi.fn(), onSignInWithLogin: vi.fn(async () => undefined) }
  })
  afterEach(() => { stopHooks(); vi.useRealTimers() })

  it('the message text is exactly the AC wording', () => {
    expect(SLOW_SIGN_IN).toBe('Sign-in did not complete. Check your username and password, then try again.')
  })
  it('boundary: nothing at 9999 ms, the message at 10000 ms after sign-in resolves', async () => {
    submit(mount())
    await flush()
    vi.advanceTimersByTime(9999)
    expect(shown()).not.toContain(SLOW_SIGN_IN)
    vi.advanceTimersByTime(1)
    expect(shown()).toContain(SLOW_SIGN_IN)
  })
  it('the 10 s wait starts when sign-in resolves, not when the button is pressed', async () => {
    let resolve!: () => void
    const tree = mount({ onSignInWithLogin: () => new Promise<void>(done => { resolve = done }) })
    submit(tree)
    vi.advanceTimersByTime(9000)
    resolve()
    await flush()
    vi.advanceTimersByTime(9999)
    expect(shown()).not.toContain(SLOW_SIGN_IN)
    vi.advanceTimersByTime(1)
    expect(shown()).toContain(SLOW_SIGN_IN)
  })
  it('a real error shows at once and the watchdog never replaces it', async () => {
    submit(mount({ onSignInWithLogin: async () => { throw new Error('auth/wrong-password') } }))
    await flush()
    expect(shown()).toContain('Sign-in failed. Try again.')
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(20000)
    expect(shown()).not.toContain(SLOW_SIGN_IN)
  })
  it('an error passed in by the app shows immediately and wins over the slow message', async () => {
    submit(mount())
    await flush()
    expect(shown({ error: 'This account is disabled.' })).toContain('This account is disabled.')
    vi.advanceTimersByTime(10000)
    const banner = shown({ error: 'This account is disabled.' })
    expect(banner).toContain('This account is disabled.')
    expect(banner).not.toContain(SLOW_SIGN_IN)
  })
  it('success: the page unmounts after sign-in resolves and the timer is cleared', async () => {
    submit(mount())
    await flush()
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
  // BUG: src/auth/Login.tsx:76 schedules the watchdog after `await onSignInWithLogin(...)`. When the auth listener
  // unmounts the page before that promise settles, the unmount cleanup (line 68) has already run, so the timer is
  // created after unmount and fires setFailure on a dead component. Fix: keep a mounted ref (set false in the
  // line 68 cleanup) and skip line 76 when it is false.
  it('unmount while sign-in is still pending leaves no timer behind', async () => {
    let resolve!: () => void
    submit(mount({ onSignInWithLogin: () => new Promise<void>(done => { resolve = done }) }))
    unmount()
    resolve()
    await flush()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('a new attempt clears the earlier timer', async () => {
    let calls = 0
    const tree = mount({ onSignInWithLogin: () => (++calls === 1 ? Promise.resolve() : new Promise<void>(() => undefined)) })
    submit(tree)
    await flush()
    vi.advanceTimersByTime(5000)
    submit(render({ onSignInWithLogin: () => (++calls === 1 ? Promise.resolve() : new Promise<void>(() => undefined)) }))
    await flush()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(20000)
    expect(shown()).not.toContain(SLOW_SIGN_IN)
  })
  it('a new attempt clears a message that already showed, and a failing retry shows only the failure', async () => {
    let fail = false
    const attempt = async () => { if (fail) throw new Error('x') }
    submit(mount({ onSignInWithLogin: attempt }))
    await flush()
    vi.advanceTimersByTime(10000)
    expect(shown()).toContain(SLOW_SIGN_IN)
    fail = true
    submit(render({ onSignInWithLogin: attempt }))
    await flush()
    vi.advanceTimersByTime(20000)
    expect(shown()).toContain('Sign-in failed. Try again.')
    expect(shown()).not.toContain(SLOW_SIGN_IN)
  })
})

// ---------------------------------------------------------------------------------------------------------------
describe('AC3 Payroll: hr_private read on demand', () => {
  type Slip = Parameters<typeof registers.epfEcrCsv>[0][number]['slip']
  const slip = (employeeId: string, extra: Partial<Slip> = {}): Slip => ({
    employeeId, month: '2026-11', paidDays: 30, lopDays: 1, calendarDays: 30, earnings: [], reimbursements: [],
    deductions: [{ name: 'EPF', amount: 1800 }, { name: 'ESI', amount: 120 }, { name: 'Professional tax', amount: 200 }, { name: 'TDS', amount: 900 }],
    gross: 20000, reimbursementTotal: 0, totalDeductions: 3020, net: 16980, carryForward: 0, advanceRecoveries: [],
    employer: { epf: 550, eps: 1250, esi: 650, edli: 75 }, regularGross: 20000, tdsGross: 20000, edliWage: 15000, basicEarned: 15000, tdsTaxable: 600000, ...extra,
  } as Slip)
  const PRIVATE: { id: string; data: Record<string, unknown> }[] = [
    { id: 'e1', data: { uan: '100200300400', esiNo: '3100', pan: 'ABCDE1234F' } },
    { id: 'e2', data: { personal: { uan: '999', pan: 'PQRSX9876Z' } } },
    { id: 'e5', data: { uan: 12345, esiNo: null, pan: ['x'] } },
    { id: 'stranger', data: { uan: 'unused' } },
  ]
  // The pre-change lookup (find over the subscribed rows), kept here as the reference for "identical output".
  const field = (data: Record<string, unknown> | undefined, key: string): string | undefined => {
    const personal = data?.personal
    const nested = personal && typeof personal === 'object' ? (personal as Record<string, unknown>)[key] : undefined
    const value = data?.[key] ?? nested
    return typeof value === 'string' ? value : undefined
  }
  const names: Record<string, string> = { e1: 'Asha', e2: 'Rao, "K"', e3: 'Chen', e5: 'Dev' }
  const SLIPS = [slip('e1'), slip('e2'), slip('e3'), slip('e4'), slip('e5', { deductions: [{ name: 'EPF', amount: 0 }] })]
  const before = (build: (rows: Parameters<typeof registers.epfEcrCsv>[0]) => string) => build(SLIPS.map(item => {
    const owner = PRIVATE.find(entry => entry.id === item.employeeId)?.data
    return { name: names[item.employeeId] ?? item.employeeId, uan: field(owner, 'uan'), esiNo: field(owner, 'esiNo'), pan: field(owner, 'pan'), slip: item }
  }))
  const snapshot = () => ({ docs: PRIVATE.map(entry => ({ id: entry.id, data: () => entry.data })) })
  let blobs: Blob[]
  let links: { download?: string; click: () => void }[]
  let notify: Mock
  const month = () => new Date().toISOString().slice(0, 7)
  const render = () => { h.index = 0; return Payroll({ settings: { statutory: { verified: true }, incentives: { enabled: false, label: 'Incentive' } } as never, notify }) as unknown }
  const button = (tree: unknown, label: string) => find(tree, element => (element.type === 'button' || element.type === Button) && text(element) === label) // Payroll now uses the ui Button, not a raw button
  const click = (label: string) => (button(render(), label)!.props.onClick as () => void)()
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  beforeEach(() => {
    startHooks()
    store.slips = SLIPS
    store.employees = Object.entries(names).map(([id, name]) => ({ id, name }))
    store.subscribed = []
    blobs = []
    links = []
    notify = vi.fn()
    fire.getDocs = vi.fn(async () => snapshot())
    vi.stubGlobal('document', { createElement: vi.fn(() => { const link = { click: vi.fn() }; links.push(link); return link }) })
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:test' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
  })
  afterEach(() => { stopHooks(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('opening the page subscribes to payslips but not hr_private, and reads nothing from it', () => {
    render()
    expect(store.subscribed).toContain('hr_payslips')
    expect(store.subscribed).not.toContain('hr_private')
    expect(fire.getDocs).not.toHaveBeenCalled()
  })
  it('a register click reads hr_private once, from the hr_private collection', async () => {
    click('EPF ECR')
    await settle()
    expect(fire.getDocs).toHaveBeenCalledTimes(1)
    expect(fire.getDocs.mock.calls[0][0]).toEqual({ path: 'hr_private' })
  })
  it.each([['EPF ECR', 'epf-ecr', registers.epfEcrCsv], ['ESI', 'esi', registers.esiCsv], ['Professional tax', 'professional-tax', registers.ptCsv], ['TDS', 'tds', registers.tdsCsv]] as const)(
    '%s: CSV bytes and file name are identical to the pre-change output (nested personal ids, missing doc, unknown name, non-string ids, quoting)', async (label, slug, build) => {
      click(label)
      await settle()
      expect(blobs).toHaveLength(1)
      expect(await blobs[0].text()).toBe(before(build))
      expect(links[0].download).toBe(`${slug}-${month()}.csv`)
    })
  it('a hr_private collection with no documents still gives the same CSV as before (blank ids)', async () => {
    fire.getDocs = vi.fn(async () => ({ docs: [] }))
    click('TDS')
    await settle()
    const expected = registers.tdsCsv(SLIPS.map(item => ({ name: names[item.employeeId] ?? item.employeeId, slip: item })))
    expect(await blobs[0].text()).toBe(expected)
  })
  it('read failure: shows the AC message and produces no CSV at all', async () => {
    fire.getDocs = vi.fn(async () => { throw new Error('permission-denied') })
    click('ESI')
    await settle()
    expect(notify).toHaveBeenCalledWith('Could not read the statutory ids. Try again.')
    expect(blobs).toHaveLength(0)
    expect(links).toHaveLength(0)
  })
  it('two quick clicks: every CSV produced is complete and identical, never mixed', async () => {
    let release!: () => void
    const gate = new Promise<void>(done => { release = done })
    fire.getDocs = vi.fn(async () => { await gate; return snapshot() })
    click('EPF ECR')
    click('EPF ECR')
    release()
    await settle()
    expect(fire.getDocs.mock.calls.length).toBeLessThanOrEqual(2)
    expect(blobs.length).toBeGreaterThanOrEqual(1)
    for (const blob of blobs) expect(await blob.text()).toBe(before(registers.epfEcrCsv))
  })
  it('a second click during a failing read is ignored; the message shows and a later click succeeds with a full CSV', async () => {
    let calls = 0
    fire.getDocs = vi.fn(async () => { if (++calls === 1) throw new Error('unavailable'); return snapshot() })
    click('EPF ECR')
    click('EPF ECR')
    await settle()
    expect(fire.getDocs).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('Could not read the statutory ids. Try again.')
    expect(blobs).toHaveLength(0)
    click('EPF ECR')
    await settle()
    expect(blobs).toHaveLength(1)
    expect(await blobs[0].text()).toBe(before(registers.epfEcrCsv))
  })
  it('no payslips: no register buttons, so hr_private is never read', () => {
    store.slips = []
    const tree = render()
    expect(button(tree, 'EPF ECR')).toBeUndefined()
    expect(fire.getDocs).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------------------------------------------
describe('AC4 Employees: manager lookup through a Map', () => {
  const env = { settings: { departments: [], entities: [] }, isHr: false, user: { email: 'a@b.c', name: 'A' }, notify: () => undefined } as never
  const reportsTo = (rows: Record<string, unknown>[], name: string) => {
    store.employees = rows
    const html = renderToStaticMarkup(createElement(Employees, { env, param: '' }))
    const row = html.split('<tr').find(part => part.includes(`<b>${name}</b>`))
    expect(row, `row for ${name}`).toBeDefined()
    const cells = [...row!.matchAll(/<td>([\s\S]*?)<\/td>/g)].map(match => match[1])
    return cells[3]
  }
  const person = (id: string, name: string, managerEmpId?: string, extra: Record<string, unknown> = {}) => ({ id, name, status: 'active', ...(managerEmpId === undefined ? {} : { managerEmpId }), ...extra })

  it('a known manager shows by name', () => {
    expect(reportsTo([person('m1', 'Asha'), person('e1', 'Chen', 'm1')], 'Chen')).toBe('Asha')
  })
  it('no managerEmpId shows blank', () => {
    expect(reportsTo([person('m1', 'Asha'), person('e1', 'Chen')], 'Chen')).toBe('')
  })
  it('an empty-string managerEmpId shows blank', () => {
    expect(reportsTo([person('m1', 'Asha'), person('e1', 'Chen', '')], 'Chen')).toBe('')
  })
  it('a manager id that is not in the list shows blank', () => {
    expect(reportsTo([person('m1', 'Asha'), person('e1', 'Chen', 'ghost')], 'Chen')).toBe('')
  })
  it('a self-manager shows their own name', () => {
    expect(reportsTo([person('e2', 'Bala', 'e2')], 'Bala')).toBe('Bala')
  })
  it('an exited manager still shows by name', () => {
    expect(reportsTo([person('m1', 'Asha', undefined, { status: 'exited' }), person('e1', 'Chen', 'm1')], 'Chen')).toBe('Asha')
  })
  it('a manager id that looks like an Object key does not leak a prototype value', () => {
    expect(reportsTo([person('e1', 'Chen', 'constructor')], 'Chen')).toBe('')
  })
  // BUG: src/hr/pages/Employees.tsx:136 builds `new Map(rows.map(...))`, where the last row with an id wins; the
  // old `rows.find` returned the first. With duplicate ids the "Reports to" name changes. Fix: keep the first,
  // e.g. `new Map(rows.slice().reverse().map(row => [row.id, row.name]))`, or set only when `!names.has(row.id)`.
  it('duplicate ids: the first row with that id is the manager, as with the old find', () => {
    expect(reportsTo([person('m1', 'Asha'), person('m1', 'Zed'), person('e1', 'Chen', 'm1')], 'Chen')).toBe('Asha')
  })
})

// ---------------------------------------------------------------------------------------------------------------
describe('AC5 Settings lists: channelPartners optional, required lists still checked', () => {
  type Lists = ReturnType<typeof freshDefaultLists>
  const props = (change: Partial<Lists>) => {
    const lists = { ...freshDefaultLists(), ...change }
    return { settings: { lists } as never, save: vi.fn(), notify: vi.fn(), roles: [] }
  }
  const html = (component: (value: ReturnType<typeof props>) => unknown, change: Partial<Lists>) =>
    renderToStaticMarkup(createElement(component as never, props(change) as never))
  const hidden = <TItem extends { active: boolean }>(items: TItem[]): TItem[] => items.map(item => ({ ...item, active: false }))
  const custom = (label: string, active = true) => ({ id: `c-${label.toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(4, 'x')}`, label, active })

  it('channelPartners empty: no error in Lead options', () => {
    expect(html(LeadOptionsSection, { channelPartners: [] })).not.toContain('Channel partners:')
  })
  it('channelPartners all hidden: no error in Lead options', () => {
    expect(html(LeadOptionsSection, { channelPartners: [custom('Acme', false), custom('Brick', false)] })).not.toContain('Channel partners:')
  })
  it('channelPartners still needs names on every item and different names', () => {
    expect(html(LeadOptionsSection, { channelPartners: [{ id: 'c-blank', label: ' ', active: false }] })).toContain('Channel partners: every item needs a name')
    expect(html(LeadOptionsSection, { channelPartners: [custom('Acme'), { ...custom('acme '), id: 'c-acme2' }] })).toContain('Channel partners: names must be different')
  })
  it('Lead sources empty or all hidden still errors', () => {
    expect(html(LeadOptionsSection, { sources: [] })).toContain('Lead sources: keep at least one item shown')
    expect(html(LeadOptionsSection, { sources: hidden(freshDefaultLists().sources) })).toContain('Lead sources: keep at least one item shown')
  })
  it('the other Lead options lists are not made optional by the channelPartners flag', () => {
    expect(html(LeadOptionsSection, { projects: [] })).toContain('Projects: keep at least one item shown')
  })
  it('Payment modes empty or all hidden still errors', () => {
    expect(html(CollectionsSection, { paymentModes: [] })).toContain('Payment modes: keep at least one item shown')
    expect(html(CollectionsSection, { paymentModes: hidden(freshDefaultLists().paymentModes) })).toContain('Payment modes: keep at least one item shown')
  })
  it('Deal stages empty still errors', () => {
    expect(html(DealsSection, { dealStages: [] })).toContain('Deal stages: keep at least one item shown')
  })
  it('Unit statuses all hidden still errors', () => {
    expect(html(InventorySection, { unitStatuses: hidden(freshDefaultLists().unitStatuses) as Lists['unitStatuses'] })).toContain('Unit statuses: keep at least one item shown')
  })
  it('the default lists render with no errors at all', () => {
    for (const component of [LeadOptionsSection, CollectionsSection, DealsSection, InventorySection]) expect(html(component as never, {})).not.toContain('keep at least one item shown')
  })
  it('tag and custom lists stay optional: listErrors with optional gives nothing for empty or all hidden', () => {
    expect(listErrors('Lead tags', [], { optional: true })).toEqual([])
    expect(listErrors('Lead tags', [custom('Hot', false)], { optional: true })).toEqual([])
    expect(listErrors('Lead sources', [])).toEqual(['Lead sources: keep at least one item shown'])
  })
  it('saving keeps channelPartners and tag lists all hidden (sanitize does not re-show an item)', () => {
    const saved = sanitizeLists({ ...freshDefaultLists(), channelPartners: [custom('Acme', false)], leadTags: [custom('Hot', false)] })
    expect(saved.channelPartners.every(item => !item.active)).toBe(true)
    expect(saved.leadTags.every(item => !item.active)).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------------------------
describe('AC6 CSS', () => {
  // Bundle order as in layout.resp.test.ts: component CSS first, then styles.css and the mobile sheets.
  const FILES = ['ui/controls.css', 'styles/crm-settings.css', 'inventory.css', 'styles/hr.css', 'styles/hr-payroll.css', 'styles/hr-exits.css', 'styles.css', 'styles/mobile-shell.css', 'styles/mobile-record.css', 'styles/mobile-admin.css']
  type Rule = { order: number; media: string[]; selectors: string[]; decl: Record<string, string> }
  const splitTop = (value: string) => {
    const out: string[] = []
    let depth = 0
    let current = ''
    for (const char of value) {
      if (char === '(') depth++
      else if (char === ')') depth--
      if (char === ',' && depth === 0) { out.push(current.trim()); current = '' } else current += char
    }
    if (current.trim()) out.push(current.trim())
    return out
  }
  const rules: Rule[] = []
  let order = 0
  const walk = (css: string, media: string[]) => {
    let index = 0
    while (index < css.length) {
      const open = css.indexOf('{', index)
      if (open < 0) break
      const prelude = css.slice(index, open).trim()
      let depth = 1
      let close = open + 1
      while (depth && close < css.length) { if (css[close] === '{') depth++; else if (css[close] === '}') depth--; close++ }
      const inner = css.slice(open + 1, close - 1)
      if (prelude.startsWith('@media')) walk(inner, [...media, prelude.slice(6).replace(/\s+/g, '')])
      else if (prelude.startsWith('@supports')) walk(inner, media)
      else if (!prelude.startsWith('@')) {
        const decl: Record<string, string> = {}
        for (const part of inner.split(';')) { const colon = part.indexOf(':'); if (colon > 0) decl[part.slice(0, colon).trim()] = part.slice(colon + 1).trim() }
        rules.push({ order: order++, media, selectors: splitTop(prelude.replace(/\s+/g, ' ').replace(/\s*>\s*/g, ' > ')), decl })
      }
      index = close
    }
  }
  for (const file of FILES) {
    let css = ''
    try { css = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8') } catch { continue }
    walk(css.replace(/\/\*[\s\S]*?\*\//g, ''), [])
  }
  // Fine pointer, no reduced motion; a query list is an OR of `and` chains.
  const mediaOk = (query: string, width: number) => splitTop(query).some(alternative => alternative.split(/and/).every(part => {
    const max = part.match(/max-width:(\d+)px/)
    const min = part.match(/min-width:(\d+)px/)
    if (max) return width <= Number(max[1])
    if (min) return width >= Number(min[1])
    return part === 'screen' || part === '' || part === 'all'
  }))
  type Node = { tag: string; classes: string[] }
  const compoundMatches = (compound: string, node: Node) => {
    if (compound === '*') return true
    const parsed = compound.match(/^([a-z]*)((?:\.[\w-]+)*)$/)
    if (!parsed) return false
    if (parsed[1] && parsed[1] !== node.tag) return false
    return parsed[2].split('.').filter(Boolean).every(name => node.classes.includes(name))
  }
  // path is outermost first, target last; `>` must match the direct parent, a space any ancestor.
  const matches = (selector: string, path: Node[]): boolean => {
    const parts = selector.split(' ').filter(Boolean)
    const step = (partIndex: number, nodeIndex: number, direct: boolean): boolean => {
      if (partIndex < 0) return true
      if (parts[partIndex] === '>') return step(partIndex - 1, nodeIndex, true)
      for (let index = nodeIndex; index >= 0; index--) {
        if (compoundMatches(parts[partIndex], path[index]) && step(partIndex - 1, index - 1, false)) return true
        if (direct) return false
      }
      return false
    }
    const last = parts.length - 1
    return compoundMatches(parts[last], path[path.length - 1]) && step(last - 1, path.length - 2, false)
  }
  const specificity = (selector: string) => {
    const classes = (selector.match(/\.[\w-]+|:[\w-]+|\[[^\]]*\]/g) ?? []).length
    const tags = selector.split(/[ >]+/).filter(part => /^[a-z]/.test(part)).length
    return classes * 100 + tags
  }
  const effective = (path: Node[], property: string, width: number): string | undefined => {
    let best: { rank: number; order: number; value: string } | undefined
    for (const rule of rules) {
      if (!(property in rule.decl) || !rule.media.every(query => mediaOk(query, width))) continue
      for (const selector of rule.selectors) {
        if (!matches(selector, path)) continue
        const rank = specificity(selector) + (rule.decl[property].includes('!important') ? 1e6 : 0)
        if (!best || rank > best.rank || (rank === best.rank && rule.order > best.order)) best = { rank, order: rule.order, value: rule.decl[property].replace('!important', '').trim() }
      }
    }
    return best?.value
  }
  const node = (tag: string, ...classes: string[]): Node => ({ tag, classes })
  const filtersRow = [node('div', 'ds-filters'), node('div', 'ds-filters-row')]
  const select = [...filtersRow, node('label', 'ds-select')]
  const compact = [...filtersRow, node('label', 'ds-select', 'compact')]

  // Design-system rule (DS-A3): on phones the filters sit in one row that scrolls sideways inside its own box.
  // The row is a positioning context, so absolutely positioned screen-reader labels cannot widen the page.
  it.each([320, 600])('%ipx: .ds-filters-row is one non-wrapping row that scrolls in its own box and contains its labels', width => {
    expect(effective(filtersRow, 'display', width)).toBe('flex')
    expect(effective(filtersRow, 'flex-wrap', width) ?? 'nowrap').toBe('nowrap')
    expect(effective(filtersRow, 'overflow-x', width)).toBe('auto')
    expect(effective(filtersRow, 'position', width)).toBe('relative')
    expect(effective(filtersRow, 'min-width', width)).toBe('0')
    expect(effective(filtersRow, 'max-width', width)).toBe('100%')
  })
  it('601px boundary: desktop keeps display: contents for .ds-filters-row', () => {
    expect(effective(filtersRow, 'display', 601)).toBe('contents')
  })
  it('601px boundary: compact select keeps its 150px cap', () => {
    expect(effective(compact, 'max-width', 601)).toBe('150px')
  })
  it('600px: row children keep their size and scroll (flex 0 0 auto)', () => {
    const child = [...filtersRow, node('button', 'btn')]
    expect(effective(child, 'flex', 600)).toBe('0 0 auto')
    void select
  })
  it('task title link colours use tokens only, and the tokens exist', () => {
    const tokens = readFileSync(new URL('./styles/tokens.css', import.meta.url), 'utf8')
    const link = [node('div', 'task'), node('span', 'tt'), node('a')]
    const values = rules.filter(rule => rule.selectors.some(selector => /^\.task \.tt a(:hover)?$/.test(selector))).flatMap(rule => Object.values(rule.decl))
    expect(values.length).toBeGreaterThan(0)
    for (const value of values) expect(value).toMatch(/^(var\(--[\w-]+\)|none|underline|inherit|currentColor)$/)
    for (const name of new Set(values.flatMap(value => [...value.matchAll(/var\((--[\w-]+)\)/g)].map(match => match[1])))) expect(tokens).toContain(`${name}:`)
    expect(effective(link, 'color', 1440)).toBe('var(--tx)')
  })
  // BUG: src/styles.css:54 adds `.task .tt a{color:var(--tx)}`, which overrides the muted colour that
  // `.task.done .tt{color:var(--mut)}` gives a done task, so a finished task's title link renders full-strength.
  // Fix: add `.task.done .tt a{color:var(--mut)}` after it.
  it('a done task title link stays muted', () => {
    expect(effective([node('div', 'task', 'done'), node('span', 'tt'), node('a')], 'color', 1440)).toBe('var(--mut)')
  })
  it.each([320, 600, 601, 1100, 1101, 1440])('%ipx: .crumb and .top-r have min-width 0', width => {
    expect(effective([node('div', 'top'), node('div', 'crumb')], 'min-width', width)).toBe('0')
    expect(effective([node('div', 'top'), node('div', 'top-r')], 'min-width', width)).toBe('0')
  })
  it.each([1101, 1440, 1920])('%ipx: .top is still one 44px flex row', width => {
    const top = [node('div', 'main'), node('div', 'top')]
    expect(effective(top, 'height', width)).toBe('44px')
    expect(effective(top, 'display', width)).toBe('flex')
    expect(effective(top, 'flex-wrap', width) ?? 'nowrap').toBe('nowrap')
    expect(effective(top, 'flex-direction', width) ?? 'row').toBe('row')
  })
})
