import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_GRE } from '../../functions/src/crm/greLib'
import type { GreConfig, GreSubmitResult } from './greApi'

// Hook mode: call GreDeskApp as a function with chosen state; refs persist across calls like one mounted desk.
type HookState = {
  calls: number; refCalls: number; overrides: Record<number, unknown>; refs: { current: unknown }[]
  setters: Record<number, ReturnType<typeof vi.fn>>; effects: (() => void | (() => void))[]
}
let hooks: HookState | null = null
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hooks) return actual.useState(initial)
      const index = hooks.calls++
      const setter = vi.fn()
      hooks.setters[index] = setter
      const start = typeof initial === 'function' ? (initial as () => unknown)() : initial
      return [index in hooks.overrides ? hooks.overrides[index] : start, setter]
    },
    useRef: (initial: unknown) => {
      if (!hooks) return actual.useRef(initial)
      const index = hooks.refCalls++
      hooks.refs[index] ??= { current: initial }
      return hooks.refs[index]
    },
    useCallback: (fn: unknown, deps: unknown[]) => (hooks ? fn : actual.useCallback(fn as () => void, deps)),
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => (hooks ? void hooks.effects.push(effect) : actual.useEffect(effect, deps)),
  }
})

const api = vi.hoisted(() => ({
  greConfig: vi.fn(), greLookup: vi.fn(), greToday: vi.fn(), greRecordsLeads: vi.fn(), greRecordsVisits: vi.fn(), greSubmit: vi.fn(),
}))
vi.mock('./greApi', () => api)

const { GreDeskApp } = await import('./GreDeskApp')

// useState order in GreDeskApp.
const S = { config: 0, loadError: 1, view: 2, step: 3, category: 4, values: 5, photo: 6, bad: 7, note: 8, cpMatched: 9, saving: 10, done: 11, toast: 12, rows: 14 }
// useRef order: scrollRef, clientRef, lastLook, lastReply, doneTimer, toastTimer.
const R = { clientRef: 1 }

type ElProps = Record<string, unknown> & { onClick?: () => void }
type El = ReactElement<ElProps>
const config = (over: Partial<GreConfig> = {}): GreConfig => ({
  categories: { direct: DEFAULT_GRE.categories.direct, cpCustomer: DEFAULT_GRE.categories.cpCustomer, cp: DEFAULT_GRE.categories.cp },
  fields: DEFAULT_GRE.fields,
  options: { refreshment: ['Coffee', 'None'] } as GreConfig['options'],
  hosts: [{ email: 'a@x.in', name: 'Asha' }],
  permissions: { ...DEFAULT_GRE.permissions },
  texts: DEFAULT_GRE.texts,
  waOptIn: DEFAULT_GRE.waOptIn,
  phoneLength: 10,
  ...over,
})
const perms = (over: Partial<GreConfig['permissions']>) => config({ permissions: { ...DEFAULT_GRE.permissions, ...over } })
const READY = { managedBy: 'a@x.in', consent: '1', name: '  Ravi   Kumar ', mobile: '+91 98765 43210', visitType: 'Fresh Visit' }
const result = (over: Partial<GreSubmitResult> = {}): GreSubmitResult => ({ entryId: 'E1', slNo: 7, categoryLabel: 'Direct Walk-in', hostName: 'Asha', refreshment: 'Coffee', leadOutcome: 'created', ...over })
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

function desk(overrides: Record<number, unknown>, onSignOut = vi.fn(), refs: { current: unknown }[] = []) {
  hooks = { calls: 0, refCalls: 0, overrides, refs, setters: {}, effects: [] }
  try {
    const tree = (GreDeskApp as unknown as (p: { onSignOut: () => void }) => El)({ onSignOut })
    return { tree, setters: hooks.setters, effects: hooks.effects, refs, onSignOut }
  } finally {
    hooks = null
  }
}
const atStep4 = (extra: Record<number, unknown> = {}) => ({ [S.config]: config(), [S.step]: 4, [S.category]: 'direct', [S.values]: READY, [S.photo]: { declined: true }, ...extra })
function all(node: ReactNode, match: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach(n => all(n, match, out))
  else if (isValidElement<Record<string, unknown>>(node)) {
    if (match(node)) out.push(node)
    all(node.props.children as ReactNode, match, out)
  }
  return out
}
const textOf = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(textOf).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : isValidElement<Record<string, unknown>>(node) ? textOf(node.props.children as ReactNode) : ''
const button = (tree: ReactNode, text: string) => all(tree, el => el.type === 'button' && textOf(el).trim() === text)[0]
const tabs = (tree: ReactNode) => all(tree, el => el.props.role === 'tab').map(el => textOf(el))
const html = (tree: El) => renderToStaticMarkup(tree)

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  api.greConfig.mockReturnValue(new Promise(() => undefined))
  let n = 0
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-00000000000${++n}` as `${string}-${string}-${string}-${string}-${string}`)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('GreDeskApp: clientRef (H1.1 one crypto.randomUUID per visitor, reused on retry)', () => {
  it('a failed submit and its retry send the same clientRef', async () => {
    api.greSubmit.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(result())
    const refs: { current: unknown }[] = []
    button(desk(atStep4(), vi.fn(), refs).tree, 'Complete check-in').props.onClick?.()
    await flush()
    button(desk(atStep4(), vi.fn(), refs).tree, 'Complete check-in').props.onClick?.()
    await flush()
    expect(api.greSubmit).toHaveBeenCalledTimes(2)
    const [a, b] = api.greSubmit.mock.calls.map(c => c[0].clientRef)
    expect(a).toBe(b)
    expect(crypto.randomUUID).toHaveBeenCalledTimes(1)
  })
  it('"Next visitor" starts a new clientRef', async () => {
    api.greSubmit.mockResolvedValue(result())
    const refs: { current: unknown }[] = []
    button(desk(atStep4(), vi.fn(), refs).tree, 'Complete check-in').props.onClick?.()
    await flush()
    const first = api.greSubmit.mock.calls[0][0].clientRef
    button(desk(atStep4({ [S.done]: { result: result(), first: 'Ravi', category: 'direct' } }), vi.fn(), refs).tree, 'Next visitor').props.onClick?.()
    expect(refs[R.clientRef].current).toBe('')
    button(desk(atStep4(), vi.fn(), refs).tree, 'Complete check-in').props.onClick?.()
    await flush()
    expect(api.greSubmit.mock.calls[1][0].clientRef).not.toBe(first)
  })
  it('without consent the host step hands over to the guest screen and does not mint a clientRef or call the server', () => {
    const refs: { current: unknown }[] = []
    const { tree, setters } = desk(atStep4({ [S.values]: { ...READY, consent: '' } }), vi.fn(), refs)
    button(tree, 'Hand to guest').props.onClick?.()
    expect(setters[16]).toHaveBeenCalledWith(true)
    expect(api.greSubmit).not.toHaveBeenCalled()
    expect(crypto.randomUUID).not.toHaveBeenCalled()
  })
  it('on the guest screen a missing consent tick still blocks the check-in', () => {
    const refs: { current: unknown }[] = []
    button(desk(atStep4({ [S.values]: { ...READY, consent: '' }, 16: true }), vi.fn(), refs).tree, 'Complete check-in').props.onClick?.()
    expect(api.greSubmit).not.toHaveBeenCalled()
    expect(crypto.randomUUID).not.toHaveBeenCalled()
  })
  it('the failure is toasted with the server message', async () => {
    api.greSubmit.mockRejectedValueOnce(new Error('Check-in is disabled by admin.'))
    const { tree, setters } = desk(atStep4())
    button(tree, 'Complete check-in').props.onClick?.()
    await flush()
    expect(setters[S.toast]).toHaveBeenCalledWith('Check-in is disabled by admin.')
    expect(setters[S.saving]).toHaveBeenLastCalledWith(false)
  })
  it('the saving state disables Complete and shows "Saving…"', () => {
    const btn = all(desk(atStep4({ [S.saving]: true })).tree, el => el.type === 'button' && textOf(el) === 'Saving…')[0]
    expect(btn.props.disabled).toBe(true)
  })
})

describe('GreDeskApp: submit payload (§4 greSubmit, photo)', () => {
  it('a declined portrait is sent as declined with no data', async () => {
    api.greSubmit.mockResolvedValue(result())
    button(desk(atStep4()).tree, 'Complete check-in').props.onClick?.()
    await flush()
    expect(api.greSubmit.mock.calls[0][0].photo).toEqual({ declined: true })
  })
  it('a not-permitted portrait sends no photo data', async () => {
    api.greSubmit.mockResolvedValue(result())
    const c = perms({ photos: false })
    button(desk(atStep4({ [S.config]: c, [S.photo]: { declined: false, notPermitted: true } })).tree, 'Complete check-in').props.onClick?.()
    await flush()
    expect(api.greSubmit.mock.calls[0][0].photo.data).toBeUndefined()
  })
  it('sends the trimmed, normalised fields', async () => {
    api.greSubmit.mockResolvedValue(result())
    button(desk(atStep4()).tree, 'Complete check-in').props.onClick?.()
    await flush()
    expect(api.greSubmit.mock.calls[0][0]).toMatchObject({ category: 'direct', fields: { name: 'Ravi   Kumar', mobile: '9876543210', consent: true } })
  })
})

describe('GreDeskApp: done overlay (H1.1)', () => {
  const doneState = (r: Partial<GreSubmitResult> = {}, category = 'direct', first = 'Ravi', c = config()) =>
    desk({ [S.config]: c, [S.step]: 4, [S.category]: category, [S.done]: { result: result(r), first, category } }).tree
  it('customers: "Welcome to Regal Park, {first}."; cp: "Welcome, {first}."', () => {
    expect(html(doneState())).toContain('Welcome to Regal Park, Ravi.')
    expect(html(doneState({}, 'cpCustomer'))).toContain('Welcome to Regal Park, Ravi.')
    const cp = html(doneState({}, 'cp', 'Kiran'))
    expect(cp).toContain('Welcome, Kiran.')
    expect(cp).not.toContain('Regal Park, Kiran')
  })
  it('the first name is the first word of the trimmed name', async () => {
    api.greSubmit.mockResolvedValue(result())
    const { tree, setters } = desk(atStep4())
    button(tree, 'Complete check-in').props.onClick?.()
    await flush()
    expect(setters[S.done]).toHaveBeenCalledWith(expect.objectContaining({ first: 'Ravi' }))
  })
  it('replaces {host} with the host name, with slNo, category and refreshment', () => {
    const out = html(doneState())
    expect(out).toContain('Asha will be with you shortly.')
    expect(out).toContain('<b>7</b>')
    expect(out).toContain('Direct Walk-in')
    expect(out).toContain('Coffee on its way')
  })
  it('an empty host name falls back to "Your host"', () => {
    expect(html(doneState({ hostName: '' }))).toContain('Your host will be with you shortly.')
  })
  it('a host name and an admin message with markup are escaped', () => {
    const c = config({ texts: { ...DEFAULT_GRE.texts, doneMessage: '<img src=x onerror=alert(1)> {host} is coming' } })
    const out = html(doneState({ hostName: '<script>alert(1)</script>' }, 'direct', 'Ravi', c))
    expect(out).not.toContain('<script>')
    expect(out).not.toContain('<img src=x')
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt; is coming')
  })
  it('a host name containing "$&" is inserted literally', () => {
    expect(html(doneState({ hostName: 'A$&B' }))).toContain('A$&amp;B will be with you shortly.')
  })
  it('a message without {host} is shown unchanged', () => {
    const c = config({ texts: { ...DEFAULT_GRE.texts, doneMessage: 'Please take a seat.' } })
    expect(html(doneState({}, 'direct', 'Ravi', c))).toContain('Please take a seat.')
  })
  it('every {host} in the admin message is replaced', () => {
    const c = config({ texts: { ...DEFAULT_GRE.texts, doneMessage: '{host} will come. Ask for {host}.' } })
    const out = html(doneState({}, 'direct', 'Ravi', c))
    expect(out).toContain('Asha will come. Ask for Asha.')
  })
  it.each([[''], ['None']])('refreshment %j shows no "on its way"', refreshment => {
    expect(html(doneState({ refreshment }))).not.toContain('on its way')
  })
  it('auto-resets after 15s, not before', async () => {
    api.greSubmit.mockResolvedValue(result())
    const { tree, setters } = desk(atStep4())
    vi.useFakeTimers()
    button(tree, 'Complete check-in').props.onClick?.()
    await vi.advanceTimersByTimeAsync(0)
    setters[S.done].mockClear()
    await vi.advanceTimersByTimeAsync(14999)
    expect(setters[S.done]).not.toHaveBeenCalledWith(null)
    await vi.advanceTimersByTimeAsync(1)
    expect(setters[S.done]).toHaveBeenCalledWith(null)
  })
  it('"Next visitor" resets at once: form, category, step and photo', () => {
    const { tree, setters } = desk(atStep4({ [S.done]: { result: result(), first: 'Ravi', category: 'direct' } }))
    button(tree, 'Next visitor').props.onClick?.()
    expect(setters[S.done]).toHaveBeenCalledWith(null)
    expect(setters[S.category]).toHaveBeenCalledWith('')
    expect(setters[S.step]).toHaveBeenCalledWith(1)
    expect(setters[S.values]).toHaveBeenCalledWith({ visitType: 'Fresh Visit' })
    expect(setters[S.photo]).toHaveBeenCalledWith({ declined: false })
  })
})

describe('GreDeskApp: permission tabs (H1.1, §2)', () => {
  const tabsFor = (over: Partial<GreConfig['permissions']>) => tabs(desk({ [S.config]: perms(over) }).tree)
  it('defaults: Check-in and Today’s check-ins only', () => {
    expect(tabsFor({})).toEqual(['Check-in', 'Today’s check-ins'])
  })
  it('all staff toggles on: every tab', () => {
    expect(tabsFor({ ownHistory: true, readLeads: true, readVisits: true })).toEqual(['Check-in', 'Today’s check-ins', 'My past check-ins', 'Leads', 'Visits'])
  })
  it.each([
    ['todayList', 'Today’s check-ins'], ['ownHistory', 'My past check-ins'], ['readLeads', 'Leads'], ['readVisits', 'Visits'],
  ] as const)('%s off hides "%s"', (key, label) => {
    const on = { todayList: true, ownHistory: true, readLeads: true, readVisits: true }
    expect(tabsFor({ ...on, [key]: false })).not.toContain(label)
  })
  it('only check-in allowed: no tab bar at all', () => {
    expect(tabsFor({ todayList: false })).toEqual([])
  })
  it('a hidden view left in state falls back to the first allowed tab and never loads', () => {
    const { tree } = desk({ [S.config]: perms({ readLeads: false }), [S.view]: 'leads' })
    expect(html(tree)).not.toContain('<th>Phone</th>')
    expect(api.greRecordsLeads).not.toHaveBeenCalled()
  })
  it('opening the Leads tab calls only greRecords leads', () => {
    api.greRecordsLeads.mockResolvedValue([])
    const { tree } = desk({ [S.config]: perms({ readLeads: true }) })
    all(tree, el => el.props.role === 'tab' && textOf(el) === 'Leads')[0].props.onClick?.()
    expect(api.greRecordsLeads).toHaveBeenCalledTimes(1)
    expect(api.greRecordsVisits).not.toHaveBeenCalled()
  })
  it('checkIn off with nothing else: "Check-in disabled by admin" and no Continue', () => {
    const out = html(desk({ [S.config]: perms({ checkIn: false, todayList: false }) }).tree)
    expect(out).toContain('Check-in disabled by admin')
    expect(out).not.toContain('Continue')
  })
  it('checkIn off with default toggles: still says "Check-in disabled by admin" (§2)', () => {
    const out = html(desk({ [S.config]: perms({ checkIn: false }) }).tree)
    expect(out).toContain('Check-in disabled by admin')
  })
  it('checkIn off hides the Check-in tab and the step form', () => {
    const { tree } = desk({ [S.config]: perms({ checkIn: false, readLeads: true }) })
    expect(tabs(tree)).not.toContain('Check-in')
    expect(html(tree)).not.toContain('Complete check-in')
  })
})

describe('GreDeskApp: Lock desk (H1.1, §10 Q6 sign out)', () => {
  it('resets the form and calls onSignOut', () => {
    const { tree, setters, onSignOut, refs } = desk(atStep4({ [S.note]: { tone: 'info', lines: ['x'], offerSwitch: false }, [S.cpMatched]: true }))
    refs[R.clientRef].current = 'abc'
    button(tree, 'Lock desk').props.onClick?.()
    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(setters[S.values]).toHaveBeenCalledWith({ visitType: 'Fresh Visit' })
    expect(setters[S.category]).toHaveBeenCalledWith('')
    expect(setters[S.step]).toHaveBeenCalledWith(1)
    expect(setters[S.note]).toHaveBeenCalledWith(null)
    expect(setters[S.cpMatched]).toHaveBeenCalledWith(false)
    expect(refs[R.clientRef].current).toBe('')
  })
  it('works while the done overlay is up', () => {
    const { tree, setters, onSignOut } = desk(atStep4({ [S.done]: { result: result(), first: 'Ravi', category: 'direct' } }))
    button(tree, 'Lock desk').props.onClick?.()
    expect(setters[S.done]).toHaveBeenCalledWith(null)
    expect(onSignOut).toHaveBeenCalled()
  })
  it('works when check-in is disabled', () => {
    const { tree, onSignOut } = desk({ [S.config]: perms({ checkIn: false, todayList: false }) })
    button(tree, 'Lock desk').props.onClick?.()
    expect(onSignOut).toHaveBeenCalled()
  })
  it('a config load failure offers Sign out', () => {
    const { tree, onSignOut } = desk({ [S.loadError]: 'Couldn’t load the desk settings.' })
    button(tree, 'Sign out').props.onClick?.()
    expect(onSignOut).toHaveBeenCalled()
  })
})

describe('GreDeskApp: lookup never pre-fills the name (§12 Q1 summary only)', () => {
  it('a returning reply keeps the typed name and sets Revisit', async () => {
    api.greLookup.mockResolvedValue({ returning: { count: 2, lastDate: '2026-12-01', attendedBy: 'Asha', category: 'direct' }, registration: null })
    const { tree, setters } = desk({ [S.config]: config(), [S.step]: 2, [S.category]: 'direct', [S.values]: { name: '' } })
    const steps = all(tree, el => typeof el.type === 'function' && 'onLookup' in el.props)[0]
    ;(steps.props.onLookup as (m: string) => void)('98765 43210')
    await flush()
    expect(api.greLookup).toHaveBeenCalledWith({ mobile: '9876543210', category: 'direct' })
    const update = setters[S.values].mock.calls[setters[S.values].mock.calls.length - 1]?.[0] as (v: Record<string, string>) => Record<string, string>
    expect(update({ name: '' })).toEqual({ name: '', visitType: 'Revisit' })
  })
  it('a short mobile never calls the server', () => {
    const { tree } = desk({ [S.config]: config(), [S.step]: 2, [S.category]: 'direct' })
    const steps = all(tree, el => typeof el.type === 'function' && 'onLookup' in el.props)[0]
    ;(steps.props.onLookup as (m: string) => void)('98765 4321')
    expect(api.greLookup).not.toHaveBeenCalled()
  })
})
