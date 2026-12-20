import { readFileSync } from 'node:fs'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_GRE, type GreCategoryId } from '../functions/src/crm/greLib'
import type { GreConfig } from './gre/greApi'

// UX2 Package C edge cases. Node, no DOM: pure helpers directly, components by SSR, by "hook mode"
// (component called as a function with chosen state) or by source shape.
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
vi.mock('./gre/greApi', () => api)

const { extendDays, isIsoDay, revisionPreview } = await import('./hr/revision')
const { groupSections } = await import('./pages/crmSettings/navGroups')
const { idlePhase, IDLE_WARNING_SECONDS, validateStep } = await import('./gre/greForm')
const { GreSteps } = await import('./gre/GreSteps')
const { GreDeskApp } = await import('./gre/GreDeskApp')
const { CrmSettingsPage, SECTIONS } = await import('./pages/CrmSettings')
const { SectionFrame, sectionHost } = await import('./pages/crmSettings/section')
const { QuickChoicesSection } = await import('./pages/crmSettings/QuickChoicesSection')
const { ConfirmDialog } = await import('./ui/Dialog')
const { Inventory } = await import('./pages/Inventory')
const crm = await import('./crm/crmSettings')

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

type ElProps = Record<string, unknown> & { onClick?: () => void; onChange?: (event: unknown) => void; children?: ReactNode }
type El = ReactElement<ElProps>
function all(node: ReactNode, match: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach(child => all(child, match, out))
  else if (isValidElement<ElProps>(node)) {
    if (match(node)) out.push(node)
    all(node.props.children, match, out)
    for (const key of ['body', 'footer']) if (isValidElement(node.props[key]) || Array.isArray(node.props[key])) all(node.props[key] as ReactNode, match, out)
  }
  return out
}
const textOf = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(textOf).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : isValidElement<ElProps>(node) ? textOf(node.props.children) : ''
const button = (tree: ReactNode, text: string) => all(tree, el => el.type === 'button' && textOf(el).trim() === text)[0]

function hookCall<TProps>(component: unknown, props: TProps, overrides: Record<number, unknown> = {}, refs: { current: unknown }[] = []) {
  hooks = { calls: 0, refCalls: 0, overrides, refs, setters: {}, effects: [] }
  try {
    const tree = (component as (value: TProps) => El)(props)
    return { tree, setters: hooks.setters, effects: hooks.effects, refs }
  } finally {
    hooks = null
  }
}

afterEach(() => {
  hooks = null
  sectionHost.current = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------- C1
describe('UX2-C1 revisionPreview: difference and percent', () => {
  it('current 0 is invalid (no division by zero, no Infinity percent)', () => {
    expect(revisionPreview(0, 55000)).toEqual({ valid: false, diff: 0, percent: 0 })
  })
  it('same salary: valid, zero difference, 0%', () => {
    const out = revisionPreview(50000, 50000)
    expect(out).toEqual({ valid: true, diff: 0, percent: 0 })
    expect(Object.is(out.percent, -0)).toBe(false)
  })
  it('lower salary: negative difference and percent', () => {
    expect(revisionPreview(50000, 45000)).toEqual({ valid: true, diff: -5000, percent: -10 })
    expect(revisionPreview(60000, 40000).percent).toBe(-33.3)
  })
  it('percent rounds to one decimal on both sides of .05', () => {
    expect(revisionPreview(30000, 31000).percent).toBe(3.3)
    expect(revisionPreview(50000, 50001).percent).toBe(0)
    expect(revisionPreview(1, 2).percent).toBe(100)
  })
  it('huge values stay finite', () => {
    const out = revisionPreview(1e12, 2e12)
    expect(out).toEqual({ valid: true, diff: 1e12, percent: 100 })
    expect(revisionPreview(50000, Number.MAX_SAFE_INTEGER).valid).toBe(true)
  })
  it('new value Infinity / -Infinity is rejected', () => {
    expect(revisionPreview(50000, Infinity).valid).toBe(false)
    expect(revisionPreview(50000, -Infinity).valid).toBe(false)
  })
  it('non-numeric new basic (Number of the text) is rejected', () => {
    for (const text of ['', 'abc', '5o000', '₹50000', '50,000']) expect(revisionPreview(50000, Number(text)).valid).toBe(false)
  })
  it('negative or NaN current salary is rejected', () => {
    expect(revisionPreview(-50000, 55000).valid).toBe(false)
    expect(revisionPreview(NaN, 55000).valid).toBe(false)
  })
  it('a numeric string as current basic (loose Firestore data) still computes', () => {
    expect(revisionPreview('50000' as unknown as number, 55000)).toEqual({ valid: true, diff: 5000, percent: 10 })
  })
  // Low-severity robustness gap: valid=true must imply finite diff/percent.
  it('BUG (low): current Infinity is reported valid with a NaN percent', () => {
    const out = revisionPreview(Infinity, 55000)
    expect(out.valid && Number.isFinite(out.percent) && Number.isFinite(out.diff)).toBe(out.valid)
    expect(out.valid).toBe(false)
  })
})

describe('UX2-C1 isIsoDay: effective date / last working day', () => {
  it('a date in the past is accepted (retro-dated revision is allowed)', () => {
    expect(isIsoDay('2020-01-01')).toBe(true)
    expect(isIsoDay('1999-12-31')).toBe(true)
  })
  it('leap days on both sides', () => {
    expect(isIsoDay('2024-02-29')).toBe(true)
    expect(isIsoDay('2026-02-29')).toBe(false)
  })
  it('month and day limits on both sides', () => {
    for (const ok of ['2026-12-31', '2026-01-01', '2026-04-30']) expect(isIsoDay(ok)).toBe(true)
    for (const bad of ['2026-13-01', '2026-00-10', '2026-04-31', '2026-12-00', '2026-12-32']) expect(isIsoDay(bad)).toBe(false)
  })
  it('rejects time parts, padding and other formats', () => {
    for (const bad of ['2026-12-20T00:00', ' 2026-12-20', '2026-12-20 ', '2026/12/20', '26-12-20', '2026-1-5', '+02026-12-20']) expect(isIsoDay(bad)).toBe(false)
  })
})

describe('UX2-C1 extendDays: probation extension', () => {
  it('0 is rejected, 1 accepted', () => {
    expect(extendDays('0')).toBe(0)
    expect(extendDays('1')).toBe(1)
  })
  it('365 accepted, 366 rejected', () => {
    expect(extendDays('365')).toBe(365)
    expect(extendDays('366')).toBe(0)
  })
  it('decimals are rejected; an integral decimal is a whole day', () => {
    expect(extendDays('30.5')).toBe(0)
    expect(extendDays('0.9')).toBe(0)
    expect(extendDays('30.0')).toBe(30)
  })
  it('whitespace, junk and negatives', () => {
    expect(extendDays(' 30 ')).toBe(30)
    for (const bad of ['-1', '-0', 'NaN', 'Infinity', '30 days']) expect(extendDays(bad)).toBe(0)
  })
})

describe('UX2-C1 Performance.tsx: salary revision dialog and probation forms (source shape)', () => {
  const source = read('./hr/pages/Performance.tsx')
  it('Review is disabled until the amount is valid and the date is a real day', () => {
    expect(source).toContain('const canReview = !!preview?.valid && isIsoDay(effectiveDate)')
    expect(source).toContain('disabled={!canReview} onClick={() => setReview(true)}>Review</Button>') // ui Button replaced the raw button
  })
  it('"Propose revision" (the submit) only exists in the review footer, which shows current and new together', () => {
    const footer = source.slice(source.indexOf('footer={review'), source.indexOf('>Review</button>'))
    const review = footer.slice(0, footer.indexOf(':'))
    expect(review).toContain('sendRevision()')
    expect(source.match(/sendRevision\(\)/g)).toHaveLength(1)
    const panel = source.slice(source.indexOf('{review ? ('), source.indexOf(') : (<>'))
    expect(panel).toContain('Current monthly basic')
    expect(panel).toContain('New monthly basic')
    expect(panel).toContain('Change')
    expect(panel).toContain('Effective from')
  })
  it('opening the dialog resets the draft and the review step', () => {
    const propose = source.slice(source.indexOf('const propose = async'), source.indexOf('const sendRevision'))
    expect(propose).toContain("setNewBasic('')")
    expect(propose).toContain('setReview(false)')
  })
  it('a missing salary structure is reported, not opened with basic 0', () => {
    expect(source).toContain("if (!salary?.basic) return notify('No salary structure on file')")
  })
  it('the date fields are date pickers; the amount is numeric', () => {
    expect(source).toMatch(/<input type="date" value=\{effectiveDate\}/)
    expect(source).toMatch(/<input type="date" value=\{lastDay\}/)
    expect(source).toMatch(/type="number" inputMode="numeric" min=\{1\} value=\{newBasic\}/)
  })
  it('probation: extension needs 1-365 whole days, termination needs a real date', () => {
    expect(source).toContain("disabled={asking.outcome === 'extend' ? !extendDays(days) : !isIsoDay(lastDay)}")
    expect(source).toContain('payload.extendDays = extendDays(days)')
    expect(source).toContain('payload.lastWorkingDay = lastDay')
  })
  it('terminate is styled as destructive and the dialog closes only on success', () => {
    // ui Button: the destructive look is variant="danger"
    expect(source).toContain("variant={asking.outcome === 'terminate' ? 'danger' : 'primary'}")
    expect(source).toContain('if (result.ok) setAsking(null)')
    expect(source).toContain('if (result.ok) setRevising(null)')
  })
})

describe('UX2-C1 Payroll.tsx: approval confirm text', () => {
  const source = read('./hr/pages/Payroll.tsx')
  it('uses ConfirmDialog naming the month in the title', () => {
    expect(source).toContain('<ConfirmDialog title={`Approve payroll for ${month}?`} destructive confirmLabel="Approve and lock"')
  })
  it('states the number of payslips (singular/plural) and the net total', () => {
    expect(source).toContain("{run.data.totals.count} payslip{run.data.totals.count === 1 ? '' : 's'}")
    expect(source).toContain('net total <b>{inr(run.data.totals.net)}</b>')
  })
  it('the Approve button opens the dialog instead of locking at once', () => {
    expect(source).toContain('onClick={() => setApproving(true)}>Approve</Button>') // ui Button replaced the raw button
  })
})

// ---------------------------------------------------------------- C6
const greConfig = (over: Partial<GreConfig> = {}): GreConfig => ({
  categories: { direct: DEFAULT_GRE.categories.direct, cpCustomer: DEFAULT_GRE.categories.cpCustomer, cp: DEFAULT_GRE.categories.cp },
  fields: DEFAULT_GRE.fields,
  options: { temperature: ['Hot', 'Warm', 'Cold'], refreshment: ['Coffee', 'None'] } as GreConfig['options'],
  hosts: [{ email: 'a@x.in', name: 'Asha' }],
  permissions: { ...DEFAULT_GRE.permissions },
  texts: DEFAULT_GRE.texts,
  waOptIn: DEFAULT_GRE.waOptIn,
  idleSeconds: 60,
  phoneLength: 10,
  ...over,
})
type StepProps = Parameters<typeof GreSteps>[0]
const stepProps = (over: Partial<StepProps> = {}): StepProps => ({
  config: greConfig(), step: 4, category: 'direct', values: {}, bad: [], photo: { declined: false }, note: null, cpMatched: false,
  onCategory: vi.fn(), onValue: vi.fn(), onPhoto: vi.fn(), onLookup: vi.fn(), onSwitchCp: vi.fn(), ...over,
})
const stepsHtml = (over: Partial<StepProps> = {}) => renderToStaticMarkup(createElement(GreSteps, stepProps(over)))
const CONSENT = DEFAULT_GRE.texts.consent.slice(0, 40)

describe('UX2-C6 GreSteps: guest consent screen vs host step', () => {
  it('guest screen: consent shown, host-only fields (temperature, remarks) never on screen', () => {
    const out = stepsHtml({ guest: true })
    expect(out).toContain(CONSENT)
    expect(out).not.toContain('Lead temperature')
    expect(out).not.toContain('Remarks')
    expect(out).not.toContain('Host desk')
  })
  it('host step: temperature shown, consent box hidden', () => {
    const out = stepsHtml({ guest: false })
    expect(out).toContain('Lead temperature')
    expect(out).not.toContain(CONSENT)
    expect(out).not.toContain('type="checkbox"')
    expect(out).toContain('please hand the tablet to our guest')
  })
  it('WhatsApp opt-in appears on the guest screen only when the admin enabled it', () => {
    expect(stepsHtml({ guest: true, config: greConfig({ waOptIn: { show: true, label: 'Send me WA updates' } }) })).toContain('Send me WA updates')
    expect(stepsHtml({ guest: true, config: greConfig({ waOptIn: { show: false, label: 'Send me WA updates' } }) })).not.toContain('Send me WA updates')
    expect(stepsHtml({ guest: false, config: greConfig({ waOptIn: { show: true, label: 'Send me WA updates' } }) })).not.toContain('Send me WA updates')
  })
  it('admin field settings still control the host step (disabled temperature is gone)', () => {
    const fields = { ...DEFAULT_GRE.fields, temperature: { ...DEFAULT_GRE.fields.temperature, enabled: false } }
    expect(stepsHtml({ guest: false, config: greConfig({ fields }) })).not.toContain('Lead temperature')
  })
  it('admin-edited consent text is what the guest reads', () => {
    expect(stepsHtml({ guest: true, config: greConfig({ texts: { ...DEFAULT_GRE.texts, consent: 'Custom consent ZXQ' } }) })).toContain('Custom consent ZXQ')
  })
})

describe('UX2-C6 GreSteps: category tiles come from the admin list', () => {
  const tiles = (out: string) => [...out.matchAll(/<button type="button" class="gd-tile[^"]*"[^>]*>([^<]*)<\/button>/g)].map(match => match[1])
  it('one tile per enabled category with the admin label', () => {
    const categories = { direct: { ...DEFAULT_GRE.categories.direct, label: 'VIP Walk-in' }, cp: DEFAULT_GRE.categories.cp }
    expect(tiles(stepsHtml({ step: 1, category: '', config: greConfig({ categories }) }))).toEqual(['VIP Walk-in', DEFAULT_GRE.categories.cp.label])
  })
  it('an empty category list renders no tiles and no select fallback', () => {
    const out = stepsHtml({ step: 1, category: '', config: greConfig({ categories: {} }) })
    expect(tiles(out)).toEqual([])
    expect(out).not.toContain('<select')
  })
  it('the chosen tile is pressed, the others are not', () => {
    const out = stepsHtml({ step: 1, category: 'cp' as GreCategoryId })
    expect(out).toMatch(/class="gd-tile gd-on" aria-pressed="true">[^<]*Channel/i)
    expect((out.match(/aria-pressed="true"/g) ?? []).length).toBe(1)
  })
})

describe('UX2-C6 validateStep: consent gate on the final step', () => {
  const values = { managedBy: 'a@x.in', name: 'Ravi', mobile: '9876543210', visitType: 'Fresh Visit' }
  it('blocks without consent and passes with it', () => {
    expect(validateStep(greConfig(), 'direct', 4, values, { declined: true })).toMatchObject({ ok: false, bad: expect.arrayContaining(['consent']) })
    expect(validateStep(greConfig(), 'direct', 4, { ...values, consent: 'true' }, { declined: true })).toMatchObject({ ok: false, bad: expect.arrayContaining(['consent']) })
    expect(validateStep(greConfig(), 'direct', 4, { ...values, consent: '1' }, { declined: true }).ok).toBe(true)
  })
})

// useState order in GreDeskApp; refs: 0 scroll, 1 clientRef, ..., 6 touched, 7 idleWatch.
const S = { config: 0, view: 2, step: 3, category: 4, values: 5, photo: 6, done: 11, guest: 16, countdown: 17 }
const READY = { managedBy: 'a@x.in', name: 'Ravi Kumar', mobile: '9876543210', visitType: 'Fresh Visit' }
const desk = (overrides: Record<number, unknown>, refs: { current: unknown }[] = []) => hookCall(GreDeskApp, { onSignOut: vi.fn() }, overrides, refs)

describe('UX2-C6 GreDeskApp: hand-over and consent (hook mode)', () => {
  beforeEach(() => {
    Object.values(api).forEach(fn => fn.mockReset())
    let n = 0
    vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `00000000-0000-4000-8000-00000000000${++n}` as `${string}-${string}-${string}-${string}-${string}`)
  })
  it('the host cannot skip the guest screen: host step button hands over, no submit, no clientRef', () => {
    const refs: { current: unknown }[] = []
    const { tree, setters } = desk({ [S.config]: greConfig(), [S.step]: 4, [S.category]: 'direct', [S.values]: READY, [S.photo]: { declined: true } }, refs)
    expect(button(tree, 'Complete check-in')).toBeUndefined()
    button(tree, 'Hand to guest').props.onClick?.()
    expect(setters[S.guest]).toHaveBeenCalledWith(true)
    expect(api.greSubmit).not.toHaveBeenCalled()
    expect(crypto.randomUUID).not.toHaveBeenCalled()
    expect(refs[1].current).toBe('')
  })
  it('host step with a missing host field does not hand over', () => {
    const { tree, setters } = desk({ [S.config]: greConfig(), [S.step]: 4, [S.category]: 'direct', [S.values]: { ...READY, managedBy: '' }, [S.photo]: { declined: true } })
    button(tree, 'Hand to guest').props.onClick?.()
    expect(setters[S.guest]).not.toHaveBeenCalledWith(true)
  })
  it('guest screen without the tick blocks check-in', () => {
    const { tree } = desk({ [S.config]: greConfig(), [S.step]: 4, [S.category]: 'direct', [S.values]: READY, [S.photo]: { declined: true }, [S.guest]: true })
    button(tree, 'Complete check-in').props.onClick?.()
    expect(api.greSubmit).not.toHaveBeenCalled()
    expect(crypto.randomUUID).not.toHaveBeenCalled()
  })
  it('clientRef is minted only when the guest completes, not on earlier steps', () => {
    api.greSubmit.mockReturnValue(new Promise(() => undefined))
    const refs: { current: unknown }[] = []
    for (const step of [1, 2, 3]) {
      const { tree } = desk({ [S.config]: greConfig(), [S.step]: step, [S.category]: 'direct', [S.values]: READY, [S.photo]: { declined: true } }, refs)
      button(tree, 'Continue')?.props.onClick?.()
    }
    expect(crypto.randomUUID).not.toHaveBeenCalled()
    const { tree } = desk({ [S.config]: greConfig(), [S.step]: 4, [S.category]: 'direct', [S.values]: { ...READY, consent: '1' }, [S.photo]: { declined: true }, [S.guest]: true }, refs)
    button(tree, 'Complete check-in').props.onClick?.()
    expect(crypto.randomUUID).toHaveBeenCalledTimes(1)
    expect(api.greSubmit).toHaveBeenCalledTimes(1)
  })
  it('Back on the guest screen returns to the host step, not step 3', () => {
    const { tree, setters } = desk({ [S.config]: greConfig(), [S.step]: 4, [S.category]: 'direct', [S.values]: READY, [S.guest]: true })
    button(tree, 'Back').props.onClick?.()
    expect(setters[S.guest]).toHaveBeenCalledWith(false)
    expect(setters[S.step]).not.toHaveBeenCalled()
  })
  it('step 1: Continue is disabled with a hint until a category is picked', () => {
    const { tree } = desk({ [S.config]: greConfig(), [S.step]: 1, [S.category]: '' })
    expect(button(tree, 'Continue').props.disabled).toBe(true)
    expect(renderToStaticMarkup(tree)).toContain('Choose a visitor category to continue')
    const picked = desk({ [S.config]: greConfig(), [S.step]: 1, [S.category]: 'direct' })
    expect(button(picked.tree, 'Continue').props.disabled).toBe(false)
  })
  it('picking a tile moves on when photos are off, stays for the portrait when on', () => {
    const off = desk({ [S.config]: greConfig({ permissions: { ...DEFAULT_GRE.permissions, photos: false } }), [S.step]: 1, [S.category]: '' })
    ;(all(off.tree, el => el.type === GreSteps)[0].props.onCategory as (id: string) => void)('direct')
    expect(off.setters[S.category]).toHaveBeenCalledWith('direct')
    expect(off.setters[S.step]).toHaveBeenCalledWith(2)
    const on = desk({ [S.config]: greConfig({ permissions: { ...DEFAULT_GRE.permissions, photos: true } }), [S.step]: 1, [S.category]: '' })
    ;(all(on.tree, el => el.type === GreSteps)[0].props.onCategory as (id: string) => void)('direct')
    expect(on.setters[S.step]).not.toHaveBeenCalled()
  })
  it('GreSteps receives guest only on step 4', () => {
    const three = desk({ [S.config]: greConfig(), [S.step]: 3, [S.category]: 'direct', [S.guest]: true })
    expect(all(three.tree, el => el.type === GreSteps)[0].props.guest).toBeUndefined()
  })
})

// ---------------------------------------------------------------- C7
describe('UX2-C7 idlePhase timing', () => {
  it('off when idleSeconds is 0, negative, NaN or missing', () => {
    for (const idle of [0, -1, NaN, undefined as unknown as number]) expect(idlePhase(99999, idle)).toEqual({ phase: 'active', remaining: 0 })
  })
  it('just before / at the idle boundary', () => {
    expect(idlePhase(59.999, 60).phase).toBe('active')
    expect(idlePhase(60, 60)).toEqual({ phase: 'warn', remaining: IDLE_WARNING_SECONDS })
  })
  it('just before / at the clear boundary', () => {
    expect(idlePhase(60 + IDLE_WARNING_SECONDS - 0.001, 60)).toEqual({ phase: 'warn', remaining: 1 })
    expect(idlePhase(60 + IDLE_WARNING_SECONDS, 60)).toEqual({ phase: 'clear', remaining: 0 })
    expect(idlePhase(1e9, 60).phase).toBe('clear')
  })
  it('countdown never shows more than 30 or less than 1', () => {
    for (let elapsed = 60; elapsed < 90; elapsed += 0.25) {
      const out = idlePhase(elapsed, 60)
      expect(out.remaining).toBeGreaterThanOrEqual(1)
      expect(out.remaining).toBeLessThanOrEqual(30)
    }
  })
  it('the 1 second and 3600 second limits', () => {
    expect(idlePhase(1, 1).phase).toBe('warn')
    expect(idlePhase(3599, 3600).phase).toBe('active')
    expect(idlePhase(3600, 3600).phase).toBe('warn')
  })
  it('negative elapsed (clock moved back) stays active', () => {
    expect(idlePhase(-50, 60).phase).toBe('active')
  })
})

describe('UX2-C7 GreDeskApp idle timer (hook mode, fake timers)', () => {
  const listeners: Record<string, () => void> = {}
  const win = { addEventListener: vi.fn((type: string, fn: () => void) => { listeners[type] = fn }), removeEventListener: vi.fn() }
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 })
    vi.stubGlobal('window', win)
    win.addEventListener.mockClear()
    win.removeEventListener.mockClear()
  })
  const start = (overrides: Record<number, unknown>) => {
    const run = desk({ [S.config]: greConfig({ idleSeconds: 60 }), [S.step]: 2, [S.category]: 'direct', ...overrides })
    const effect = run.effects.find(fn => String(fn).includes('pointerdown'))
    expect(effect).toBeDefined()
    const cleanup = effect!()
    return { ...run, cleanup: cleanup as () => void }
  }
  const lastCountdown = (setters: Record<number, ReturnType<typeof vi.fn>>) => setters[S.countdown].mock.calls[setters[S.countdown].mock.calls.length - 1]?.[0]

  it('warns after the idle period with a 30 s countdown, then clears back to step 1', () => {
    const { setters, cleanup } = start({})
    vi.advanceTimersByTime(59_000)
    expect(lastCountdown(setters)).toBeNull()
    vi.advanceTimersByTime(1_000)
    expect(lastCountdown(setters)).toBe(30)
    vi.advanceTimersByTime(29_000)
    expect(lastCountdown(setters)).toBe(1)
    expect(setters[S.step]).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(setters[S.step]).toHaveBeenCalledWith(1)
    expect(setters[S.category]).toHaveBeenCalledWith('')
    expect(setters[S.guest]).toHaveBeenCalledWith(false)
    cleanup()
  })
  it('a touch during the countdown cancels it and restarts the idle period', () => {
    const { setters, cleanup } = start({})
    vi.advanceTimersByTime(70_000)
    expect(lastCountdown(setters)).toBe(20)
    listeners.pointerdown()
    expect(lastCountdown(setters)).toBeNull()
    vi.advanceTimersByTime(59_000)
    expect(lastCountdown(setters)).toBeNull()
    expect(setters[S.step]).not.toHaveBeenCalled()
    cleanup()
  })
  it('a key press also cancels the countdown', () => {
    const { setters, cleanup } = start({})
    vi.advanceTimersByTime(65_000)
    listeners.keydown()
    vi.advanceTimersByTime(30_000)
    expect(setters[S.step]).not.toHaveBeenCalled()
    cleanup()
  })
  it('does not run on an untouched step 1 (no form in progress)', () => {
    const { setters, cleanup } = start({ [S.step]: 1, [S.category]: '' })
    vi.advanceTimersByTime(600_000)
    expect(setters[S.countdown].mock.calls.every(call => call[0] === null)).toBe(true)
    expect(setters[S.step]).not.toHaveBeenCalled()
    cleanup()
  })
  it('does not run while the done overlay is up or on a staff view', () => {
    for (const overrides of [{ [S.done]: { result: {}, first: 'R', category: 'direct' } }, { [S.view]: 'today' }]) {
      const { setters, cleanup } = start(overrides)
      vi.advanceTimersByTime(600_000)
      expect(setters[S.step]).not.toHaveBeenCalled()
      cleanup()
    }
  })
  it('idleSeconds 0 or missing in the config reply turns it off', () => {
    for (const idleSeconds of [0, undefined]) {
      const { setters, cleanup } = start({ [S.config]: greConfig({ idleSeconds }) })
      vi.advanceTimersByTime(3_700_000)
      expect(setters[S.step]).not.toHaveBeenCalled()
      cleanup()
    }
  })
  it('cleanup removes both listeners and stops the interval', () => {
    const { setters, cleanup } = start({})
    cleanup()
    expect(win.removeEventListener.mock.calls.map(call => call[0]).sort()).toEqual(['keydown', 'pointerdown'])
    const before = setters[S.countdown].mock.calls.length
    vi.advanceTimersByTime(120_000)
    expect(setters[S.countdown].mock.calls.length).toBe(before)
  })
  it('the overlay shows the seconds left and a button to stay', () => {
    const { tree } = desk({ [S.config]: greConfig(), [S.step]: 2, [S.category]: 'direct', [S.countdown]: 12 })
    const out = renderToStaticMarkup(tree)
    expect(out).toContain('Still there?')
    expect(out).toContain('This form clears in 12 seconds.')
    expect(button(tree, 'I’m still here') ?? button(tree, "I'm still here")).toBeDefined()
  })
})

// ---------------------------------------------------------------- C4 + C3 (CrmSettingsPage in hook mode)
// useState order in CrmSettingsPage: query, dirty, undone, leaving, resetting. useRef 0: host.
const P = { query: 0, dirty: 1, undone: 2, leaving: 3, resetting: 4 }
const page = (section: string, overrides: Record<number, unknown> = {}, refs: { current: unknown }[] = []) => {
  const onSection = vi.fn()
  const run = hookCall(CrmSettingsPage, { section, onSection, settings: crm.DEFAULT_CRM_SETTINGS, save: vi.fn(), notify: vi.fn(), roles: [] }, overrides, refs)
  return { ...run, onSection }
}

describe('UX2-C4 unsaved changes', () => {
  it('switching section while clean goes straight there', () => {
    const { tree, onSection, setters } = page('whatsapp')
    button(tree, 'Deals').props.onClick?.()
    expect(onSection).toHaveBeenCalledWith('deals')
    expect(setters[P.leaving]).not.toHaveBeenCalled()
  })
  it('switching section while dirty asks first (nav button and phone picker)', () => {
    const { tree, onSection, setters } = page('whatsapp', { [P.dirty]: true })
    button(tree, 'Deals').props.onClick?.()
    all(tree, el => el.type === 'select')[0].props.onChange?.({ target: { value: 'telephony' } })
    expect(onSection).not.toHaveBeenCalled()
    expect(setters[P.leaving].mock.calls).toEqual([['deals'], ['telephony']])
  })
  it('clicking the current section never prompts', () => {
    const { tree, onSection, setters } = page('whatsapp', { [P.dirty]: true })
    button(tree, 'WhatsApp').props.onClick?.()
    expect(onSection).not.toHaveBeenCalled()
    expect(setters[P.leaving]).not.toHaveBeenCalled()
  })
  it('leave dialog: Stay keeps you, Discard clears dirty and navigates', () => {
    const { tree, onSection, setters } = page('whatsapp', { [P.dirty]: true, [P.leaving]: 'deals' })
    const dialog = all(tree, el => el.type === ConfirmDialog)[0]
    expect(dialog.props.cancelLabel).toBe('Stay')
    expect(dialog.props.body).toContain('WhatsApp')
    ;(dialog.props.onCancel as () => void)()
    expect(onSection).not.toHaveBeenCalled()
    ;(dialog.props.onConfirm as () => void)()
    expect(setters[P.dirty]).toHaveBeenCalledWith(false)
    expect(onSection).toHaveBeenCalledWith('deals')
  })
  it('Reset asks first: SectionFrame hands the reset to the page instead of running it', () => {
    const askReset = vi.fn()
    sectionHost.current = { setDirty: vi.fn(), undo: vi.fn(), askReset }
    const onReset = vi.fn()
    const tree = SectionFrame({ title: 'X', dirty: true, errors: [], onSave: vi.fn(), onReset, children: null }) as El
    button(tree, 'Reset to defaults').props.onClick?.()
    expect(onReset).not.toHaveBeenCalled()
    expect(askReset).toHaveBeenCalledWith(onReset)
  })
  it('Reset sits apart from Undo and Save: it is first, with its own class', () => {
    sectionHost.current = { setDirty: vi.fn(), undo: vi.fn(), askReset: vi.fn() }
    const tree = SectionFrame({ title: 'X', dirty: true, errors: [], onSave: vi.fn(), onReset: vi.fn(), children: null }) as El
    expect(button(tree, 'Reset to defaults').props.className).toContain('cset-reset')
    const labels = all(tree, el => el.type === 'button').map(el => el.props.children)
    expect(labels).toEqual(['Reset to defaults', 'Undo changes', 'Save'])
  })
  it('reset dialog: Cancel does nothing, Reset runs the section reset once', () => {
    const run = vi.fn()
    const { tree, setters } = page('whatsapp', { [P.resetting]: run })
    const dialog = all(tree, el => el.type === ConfirmDialog && el.props.title === 'Reset to defaults?')[0]
    expect(String(dialog.props.body)).toContain('built-in values')
    ;(dialog.props.onCancel as () => void)()
    expect(run).not.toHaveBeenCalled()
    ;(dialog.props.onConfirm as () => void)()
    expect(run).toHaveBeenCalledTimes(1)
    expect(setters[P.resetting]).toHaveBeenCalledWith(null)
  })
  it('askReset stores the function itself (not calling it as a state updater)', () => {
    const refs: { current: unknown }[] = []
    const { setters } = page('whatsapp', {}, refs)
    const host = refs[0].current as { askReset: (fn: () => void) => void }
    const reset = vi.fn()
    host.askReset(reset)
    const arg = setters[P.resetting].mock.calls[0][0] as () => unknown
    expect(reset).not.toHaveBeenCalled()
    expect(arg()).toBe(reset)
  })
  it('Undo remounts the section from the saved value (key changes)', () => {
    const refs: { current: unknown }[] = []
    const first = page('whatsapp', {}, refs)
    ;(refs[0].current as { undo: () => void }).undo()
    const updater = first.setters[P.undone].mock.calls[0][0] as (count: number) => number
    expect(updater(0)).toBe(1)
    const active = all(page('whatsapp', { [P.undone]: 1 }, refs).tree, el => el.key === 'whatsapp:1')
    expect(active).toHaveLength(1)
  })
  it('Undo is shown only with a page host and is disabled when clean', () => {
    const noHost = SectionFrame({ title: 'X', dirty: true, errors: [], onSave: vi.fn(), onReset: vi.fn(), children: null }) as El
    expect(button(noHost, 'Undo changes')).toBeUndefined()
    sectionHost.current = { setDirty: vi.fn(), undo: vi.fn(), askReset: vi.fn() }
    const clean = SectionFrame({ title: 'X', dirty: false, errors: [], onSave: vi.fn(), onReset: vi.fn(), children: null }) as El
    expect(button(clean, 'Undo changes').props.disabled).toBe(true)
  })
  it('beforeunload is registered only while dirty', () => {
    const add = vi.fn()
    const remove = vi.fn()
    vi.stubGlobal('window', { addEventListener: add, removeEventListener: remove })
    const clean = page('whatsapp').effects.find(fn => String(fn).includes('beforeunload'))!
    expect(clean()).toBeUndefined()
    expect(add).not.toHaveBeenCalled()
    const dirty = page('whatsapp', { [P.dirty]: true }).effects.find(fn => String(fn).includes('beforeunload'))!
    const cleanup = dirty() as () => void
    expect(add).toHaveBeenCalledWith('beforeunload', expect.any(Function))
    const event = { preventDefault: vi.fn() }
    ;(add.mock.calls[0][1] as (e: unknown) => void)(event)
    expect(event.preventDefault).toHaveBeenCalled()
    cleanup()
    expect(remove).toHaveBeenCalledWith('beforeunload', add.mock.calls[0][1])
  })
  it('a section unmount reports clean so the page does not keep a stale dirty flag', () => {
    expect(read('./pages/crmSettings/section.tsx')).toContain('return () => sectionHost.current?.setDirty(false)')
  })
  // AC: "editing then clicking another section, tab or browser Back prompts once". Only in-page section
  // switches go through go(); hash changes (browser Back, settings tabs, side menu) re-render with a new
  // `section` prop, the section remounts and DirtyReporter's cleanup silently sets dirty=false.
  it('BUG (fixed): browser Back / another tab while dirty is not guarded (no hashchange/popstate guard)', () => {
    const page = read('./pages/CrmSettings.tsx')
    const app = read('./App.tsx')
    const guarded = /hashchange|popstate/.test(page) || /dirty|unsaved|leaveGuard|confirmLeave/i.test(app.slice(app.indexOf("addEventListener('hashchange'") - 400, app.indexOf("addEventListener('hashchange'") + 200))
    expect(guarded).toBe(true)
  })
})

describe('UX2-C3 find a setting', () => {
  const ids = (groups: ReturnType<typeof groupSections>) => groups.flatMap(group => group.items.map(item => item.id))
  it('case- and outer-space-insensitive', () => {
    for (const query of ['whats', 'WHATS', '  WhAtS  ', '\twhats\n']) expect(ids(groupSections(SECTIONS, query))).toEqual(['whatsapp', 'whatsapp-bot'])
  })
  it('empty or blank query shows every section exactly once', () => {
    for (const query of ['', '   ']) {
      const shown = ids(groupSections(SECTIONS, query))
      expect(shown.sort()).toEqual(SECTIONS.map(section => section.id).sort())
    }
  })
  it('no matches gives no groups and the page says so', () => {
    expect(groupSections(SECTIONS, 'zzzz')).toEqual([])
    expect(renderToStaticMarkup(page('whatsapp', { [P.query]: 'zzzz' }).tree)).toContain('No setting matches.')
  })
  it('regex-like characters are matched literally', () => {
    expect(groupSections(SECTIONS, '.*')).toEqual([])
    expect(ids(groupSections(SECTIONS, '&'))).toEqual(expect.arrayContaining(['scheduling', 'assignment']))
  })
  it('every real section sits in a named group; only Dashboard and System fall under System', () => {
    const system = groupSections(SECTIONS, '').find(group => group.heading === 'System')!
    expect(system.items.map(item => item.id).sort()).toEqual(['dashboard', 'system'])
  })
  it('the filter does not mutate its input and repeated calls are stable', () => {
    const before = JSON.stringify(SECTIONS.map(section => section.id))
    const a = groupSections(SECTIONS, '')
    const b = groupSections(SECTIONS, '')
    expect(JSON.stringify(SECTIONS.map(section => section.id))).toBe(before)
    expect(ids(a)).toEqual(ids(b))
  })
  it('the nav lists only matching sections while filtered', () => {
    const { tree } = page('whatsapp', { [P.query]: 'tele' })
    const nav = all(tree, el => el.type === 'nav')[0]
    expect(all(nav, el => el.type === 'button').map(el => textOf(el))).toEqual(['Telephony'])
  })
  it('the phone picker always lists every section, grouped, whatever the filter', () => {
    const { tree } = page('whatsapp', { [P.query]: 'tele' })
    const select = all(tree, el => el.type === 'select')[0]
    expect(all(select, el => el.type === 'optgroup').length).toBeGreaterThanOrEqual(5)
    expect(all(select, el => el.type === 'option').map(el => el.props.value).sort()).toEqual(SECTIONS.map(section => section.id).sort())
    expect(select.props.value).toBe('whatsapp')
  })
  it('#/settings/crm/<id> deep link opens that section and marks it current', () => {
    const { tree } = page('quick-choices')
    expect(button(tree, 'Call choices').props['aria-current']).toBe('page')
    expect(all(tree, el => el.key === 'quick-choices:0')).toHaveLength(1)
  })
  it('unknown, empty or wrong-case ids fall back to the first section without crashing', () => {
    for (const id of ['nope', '', 'WHATSAPP', '../system']) {
      const { tree } = page(id)
      expect(all(tree, el => el.type === 'select')[0].props.value).toBe(SECTIONS[0].id)
      expect(all(tree, el => el.key === `${SECTIONS[0].id}:0`)).toHaveLength(1)
    }
  })
  it('App routes settings/crm/<id> to the page', () => {
    expect(read('./App.tsx')).toContain("onSection={id => go('settings/crm/' + id)}")
  })
  // Minor: "space-insensitive" inside the query; "whats app" does not find WhatsApp.
  it('MINOR: inner spaces are not ignored ("whats app" finds nothing)', () => {
    expect(ids(groupSections(SECTIONS, 'whats app'))).toEqual(['whatsapp', 'whatsapp-bot'])
  })
})

// ---------------------------------------------------------------- C5
const item = (id: string, label: string, active = true) => ({ id, label, active })
const quickHtml = (callOutcomes: ReturnType<typeof item>[]) =>
  renderToStaticMarkup(createElement(QuickChoicesSection, { settings: { ...crm.DEFAULT_CRM_SETTINGS, callOutcomes }, save: vi.fn(), notify: vi.fn(), roles: [] }))

describe('UX2-C5 call outcome and shortcut editors', () => {
  it('a 40-character name is fine, 41 is flagged', () => {
    expect(quickHtml([item('a', 'x'.repeat(40))])).not.toContain('at most 40 characters')
    expect(quickHtml([item('a', 'x'.repeat(41))])).toContain('Call outcomes: names can be at most 40 characters')
  })
  it('surrounding spaces do not count toward the 40', () => {
    expect(quickHtml([item('a', `  ${'x'.repeat(40)}  `)])).not.toContain('at most 40 characters')
  })
  it('duplicate names (case/space) are flagged', () => {
    expect(quickHtml([item('a', 'Busy'), item('b', ' busy ')])).toContain('names must be different')
  })
  it('all hidden is flagged', () => {
    expect(quickHtml([item('a', 'Busy', false)])).toContain('keep at least one item shown')
  })
  it('sanitize: duplicate ids keep the first, bad ids and blank names are dropped', () => {
    const out = crm.sanitizeQuickItems([item('busy', 'Busy'), item('busy', 'Busy 2'), item('bad id!', 'X'), item('ok', '   ')], crm.DEFAULT_CALL_OUTCOMES)
    expect(out).toEqual([item('busy', 'Busy')])
  })
  it('sanitize: 30 items kept, the 31st dropped', () => {
    const many = Array.from({ length: 31 }, (_, index) => item(`o${index}`, `Outcome ${index}`))
    expect(crm.sanitizeQuickItems(many.slice(0, 30), crm.DEFAULT_CALL_OUTCOMES)).toHaveLength(30)
    expect(crm.sanitizeQuickItems(many, crm.DEFAULT_CALL_OUTCOMES)).toHaveLength(30)
  })
  it('sanitize: labels cut at 40 after trimming', () => {
    expect(crm.sanitizeQuickItems([item('a', ' ' + 'y'.repeat(45))], crm.DEFAULT_CALL_OUTCOMES)[0].label).toBe('y'.repeat(40))
  })
  it('reset to defaults: empty, non-array or all-hidden lists fall back to the defaults (copies)', () => {
    for (const raw of [[], null, 'x', [item('a', 'A', false)]]) {
      const out = crm.sanitizeQuickItems(raw, crm.DEFAULT_CALL_OUTCOMES)
      expect(out).toEqual(crm.DEFAULT_CALL_OUTCOMES)
      expect(out[0]).not.toBe(crm.DEFAULT_CALL_OUTCOMES[0])
    }
    expect(crm.sanitizeFollowUpShortcuts(undefined)).toEqual(crm.DEFAULT_FOLLOW_UP_SHORTCUTS)
  })
  it('the section Reset puts back both default lists', () => {
    expect(read('./pages/crmSettings/QuickChoicesSection.tsx')).toContain('setDraft({ callOutcomes: DEFAULT_CALL_OUTCOMES, followUpShortcuts: DEFAULT_FOLLOW_UP_SHORTCUTS })')
  })
  it('follow-up shortcut days 0 and 365 kept, 366 / -1 / 1.5 dropped; bad time falls back', () => {
    const shortcut = (id: string, days: unknown, time = '10:00') => ({ id, label: id, active: true, days, time })
    const out = crm.sanitizeFollowUpShortcuts([shortcut('a', 0), shortcut('b', 365), shortcut('c', 366), shortcut('d', -1), shortcut('e', 1.5), shortcut('f', 2, '24:00')])
    expect(out.map(entry => [entry.id, entry.days, entry.time])).toEqual([['a', 0, '10:00'], ['b', 365, '10:00'], ['f', 2, '10:00']])
  })
  // The editor allows adding up to listsLib MAX_ITEMS (50); sanitizeQuick keeps 30, so items 31-50 are lost on Save with no warning.
  it('BUG: the outcome editor stops adding at 30 items (Add is disabled)', () => {
    const thirty = Array.from({ length: 30 }, (_, index) => item(`o${index}`, `Outcome ${index}`))
    const add = quickHtml(thirty).match(/<button class="btn"( disabled="")?>(?:(?!<button)[^])*?Add outcome<\/button>/)
    expect(add).not.toBeNull()
    expect(add![1]).toBe(' disabled=""')
  })
  // Minor wording: the nav promises payment choices; the section (title "Call choices") has none.
  it('MINOR: nav title matches the section ("Call choices", no payment items)', () => {
    expect(SECTIONS.find(section => section.id === 'quick-choices')!.title).not.toMatch(/payment/i)
  })
})

// ---------------------------------------------------------------- C8
const RATES = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 4, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [{ dimension: '30 X 50', plotArea: 1500 }], plc: [],
}
const unit = (unitNo: string, extra: Record<string, unknown> = {}) => ({
  id: `U-RP-${unitNo}`, project: 'Sterlitee Regal Park', tower: '', floor: 0, unitNo, config: 'Villa', carpet: 0, sba: 0,
  facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra,
})
const invHtml = (units: ReturnType<typeof unit>[], actions?: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(Inventory, { units, rates: RATES, onOpen: () => undefined, ...(actions ? { actions } : {}) } as never))

describe('UX2-C8 inventory', () => {
  const source = read('./pages/Inventory.tsx')
  it('"Price not confirmed" shows only when canEditPricing is true, whatever the role id', () => {
    const units = [unit('7', { placeholder: 1 })]
    expect(invHtml(units, { role: 'executive', canEditPricing: true })).toContain('Price not confirmed')
    expect(invHtml(units, { role: 'admin', canEditPricing: false })).not.toContain('Price not confirmed')
  })
  it('without the flag it falls back to the role; no actions means read-only (hidden)', () => {
    const units = [unit('7', { placeholder: true })]
    expect(invHtml(units, { role: 'admin' })).toContain('Price not confirmed')
    expect(invHtml(units)).not.toContain('Price not confirmed')
  })
  it('the old internal note is gone; non-placeholder villas never show the badge', () => {
    const out = invHtml([unit('8')], { canEditPricing: true })
    expect(out).not.toContain('Placeholder — verify')
    expect(out).not.toContain('Price not confirmed')
  })
  it('status tiles are buttons with a text label; none pressed and Filters (0) initially', () => {
    const out = invHtml([unit('1'), unit('2', { status: 'Booked' })])
    const kpis = [...out.matchAll(/<button type="button" class="stat-tile stat-act[^"]*" aria-pressed="(true|false)"/g)]
    expect(kpis.length).toBeGreaterThanOrEqual(2)
    expect(kpis.every(match => match[1] === 'false')).toBe(true)
    expect(out).toContain('aria-label="Filters"')
  })
  it('a tile toggles its status filter; the total tile clears it', () => {
    expect(source).toContain('onClick={() => setAvailability(availability === kpi.status ? \'\' : kpi.status)}')
    expect(source).toContain("{ cls: 't-total', status: ''")
    expect(source).toContain("pressed={kpi.status !== '' && availability === kpi.status}")
  })
  it('the filter count covers every filter and not the sort', () => {
    expect(source).toContain('<FilterBar label="Filters">')
    for (const name of ['Availability', 'Facing', 'Villa area', 'Owner party', 'Villa type', 'Tag']) expect(source).toContain(`<Select label="${name}"`)
    expect(source).not.toMatch(/<Select label="Sort"[^>]*>[^]*Filters/)
  })
  it('tiles come from the admin status list (tile and active only)', () => {
    expect(source).toContain('statuses.filter(item => item.tile && item.active)')
    const statuses = [{ id: 'Available', label: 'Open now', tile: true, active: true }, { id: 'Booked', label: 'Gone', tile: false, active: true }]
    const out = renderToStaticMarkup(createElement(Inventory, { units: [unit('1')], rates: RATES, onOpen: () => undefined, statuses } as never))
    expect(out).toContain('Open now')
    expect(out).not.toMatch(/stat-tile[^>]*>[^]*?Gone<\/span><strong/)
  })
  // App passes the static DEFAULT_PERMISSIONS check, so an admin-configured pricing role list is ignored.
  it('BUG (fixed): App passes the admin-configured pricing permission (inventory.canEditPricing) to Inventory', () => {
    const app = read('./App.tsx')
    const line = app.split('\n').find(text => text.includes("page === 'inventory' && <Inventory"))!
    expect(line).toContain('canEditPricing: inventory.canEditPricing')
  })
})

// ---------------------------------------------------------------- native dialogs
describe('No native confirm/prompt/alert left in Package C files', () => {
  const FILES = [
    './hr/pages/Performance.tsx', './hr/pages/Payroll.tsx', './hr/revision.ts',
    './pages/CrmSettings.tsx', './pages/crmSettings/navGroups.ts', './pages/crmSettings/section.tsx', './pages/crmSettings/QuickChoicesSection.tsx',
    './pages/crmSettings/TelephonySection.tsx', './pages/crmSettings/WebsiteSection.tsx', './pages/crmSettings/GreDeskSection.tsx',
    './pages/crmSettings/VillaTypesSection.tsx', './pages/crmSettings/WhatsAppSection.tsx', './pages/LeadStatuses.tsx',
    './gre/GreSteps.tsx', './gre/GreDeskApp.tsx', './gre/greForm.ts', './pages/Inventory.tsx',
  ]
  it.each(FILES)('%s', file => {
    expect(read(file)).not.toMatch(/(^|[^\w.])(confirm|prompt|alert)\s*\(|window\.(confirm|prompt|alert)\b/m)
  })
})
