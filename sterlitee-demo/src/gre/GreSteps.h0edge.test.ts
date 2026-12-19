import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_GRE, type GreCategoryId } from '../../functions/src/crm/greLib'
import type { GreConfig } from './greApi'
import type { LookupNote } from './greForm'

// Hook mode: call GreSteps as a function so its effects can be captured and run without a DOM.
let hooks: { effects: (() => void | (() => void))[] } | null = null
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useRef: (initial: unknown) => (hooks ? { current: initial } : actual.useRef(initial)),
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => (hooks ? void hooks.effects.push(effect) : actual.useEffect(effect, deps)),
  }
})

const { GreSteps, LOOKUP_DEBOUNCE_MS } = await import('./GreSteps')

type ElProps = Record<string, unknown> & { onClick?: () => void }
type Props = Parameters<typeof GreSteps>[0]
const config = (over: Partial<GreConfig> = {}): GreConfig => ({
  categories: { direct: DEFAULT_GRE.categories.direct, cpCustomer: DEFAULT_GRE.categories.cpCustomer, cp: DEFAULT_GRE.categories.cp },
  fields: DEFAULT_GRE.fields,
  options: { budget: ['Below 4 Cr', '4 - 5 Cr'], residenceStatus: ['Rented'], configuration: ['4 BHK', '5 BHK'], location: ['HSR Layout', 'Whitefield'] } as GreConfig['options'],
  hosts: [{ email: 'a@x.in', name: 'Asha' }, { email: 'b@x.in', name: 'Bala' }],
  permissions: { ...DEFAULT_GRE.permissions },
  texts: DEFAULT_GRE.texts,
  waOptIn: DEFAULT_GRE.waOptIn,
  phoneLength: 10,
  ...over,
})
const props = (over: Partial<Props> = {}): Props => ({
  config: config(), step: 2, category: 'direct', values: {}, bad: [], photo: { declined: false }, note: null, cpMatched: false,
  onCategory: vi.fn(), onValue: vi.fn(), onPhoto: vi.fn(), onLookup: vi.fn(), onSwitchCp: vi.fn(), ...over,
})
const html = (p: Props) => renderToStaticMarkup(createElement(GreSteps, p))

function call(p: Props) {
  hooks = { effects: [] }
  try {
    return { tree: (GreSteps as unknown as (value: Props) => ReactElement)(p), effects: hooks.effects }
  } finally {
    hooks = null
  }
}
// Walks plain elements and expands the inline Card helper so its children are reachable.
function find(node: ReactNode, match: (el: ReactElement<ElProps>) => boolean, out: ReactElement<ElProps>[] = []) {
  if (Array.isArray(node)) node.forEach(n => find(n, match, out))
  else if (isValidElement<Record<string, unknown>>(node)) {
    if (match(node)) out.push(node)
    find(node.props.children as ReactNode, match, out)
  }
  return out
}
const text = (el: ReactElement<ElProps>): string => {
  const c = el.props.children
  return Array.isArray(c) ? c.map(x => (typeof x === 'string' ? x : '')).join('') : typeof c === 'string' ? c : ''
}
const chip = (tree: ReactNode, label: string) => find(tree, el => el.type === 'button' && text(el) === label)[0]

afterEach(() => vi.useRealTimers())

describe('GreSteps: renders the 4 steps from config (H0.2)', () => {
  it('step 1 lists only the enabled categories and shows the portrait once one is chosen', () => {
    const c = config({ categories: { direct: DEFAULT_GRE.categories.direct, cp: DEFAULT_GRE.categories.cp } })
    const out = html(props({ config: c, step: 1, category: '' }))
    expect(out).toContain('Direct Walk-in')
    expect(out).not.toContain('CP Customer')
    expect(out).not.toContain('Guest portrait')
    expect(html(props({ config: c, step: 1, category: 'direct' }))).toContain('Guest portrait')
  })
  it('step 1 with no enabled categories still renders the empty picker', () => {
    const out = html(props({ config: config({ categories: {} }), step: 1, category: '' }))
    expect(out).toContain('Select visitor category')
  })
  it('an unknown category renders no fields and does not throw', () => {
    const bogus = 'vip' as GreCategoryId
    for (const step of [1, 2, 3, 4] as const) expect(() => html(props({ step, category: bogus }))).not.toThrow()
    expect(html(props({ step: 2, category: bogus }))).not.toContain('gd-in')
  })
  it('an admin-disabled field is not rendered; a locked one is rendered even when disabled', () => {
    const fields = { ...DEFAULT_GRE.fields, email: { ...DEFAULT_GRE.fields.email, enabled: false }, mobile: { ...DEFAULT_GRE.fields.mobile, enabled: false } }
    const out = html(props({ config: config({ fields }) }))
    expect(out).not.toContain('id="gd-email"')
    expect(out).toContain('id="gd-mobile"')
  })
  it('disabling every partner-profile field hides its card on step 3', () => {
    const off = (k: 'cpCategory' | 'teamSize' | 'focus' | 'empanelment') => ({ ...DEFAULT_GRE.fields[k], enabled: false })
    const fields = { ...DEFAULT_GRE.fields, cpCategory: off('cpCategory'), teamSize: off('teamSize'), focus: off('focus'), empanelment: off('empanelment') }
    expect(html(props({ config: config({ fields }), step: 3, category: 'cp' }))).not.toContain('Partner profile')
  })
  it('the consent card shows the admin consent text and stays even when consent is disabled', () => {
    const fields = { ...DEFAULT_GRE.fields, consent: { ...DEFAULT_GRE.fields.consent, enabled: false } }
    const out = html(props({ config: config({ fields, texts: { ...DEFAULT_GRE.texts, consent: 'Custom <consent> text' } }), step: 4 }))
    expect(out).toContain('type="checkbox"')
    expect(out).toContain('Custom &lt;consent&gt; text')
  })
  it('labels switch for cp', () => {
    expect(html(props({ category: 'cp' }))).toContain('Partner name')
    expect(html(props({ category: 'direct' }))).toContain('Full name')
    expect(html(props({ category: 'cp' }))).toContain('Partner information')
  })
  it('host selects list every host; step 2 has the location datalist', () => {
    const s4 = html(props({ step: 4 }))
    expect(s4).toContain('value="a@x.in"')
    expect(s4).toContain('value="b@x.in"')
    expect(html(props({ step: 2 }))).toContain('<datalist id="gd-locs">')
  })
  it('the switch button appears only when the note offers it', () => {
    const note: LookupNote = { tone: 'warn', lines: ['Registered by a channel partner'], offerSwitch: true }
    expect(html(props({ note }))).toContain('Switch to CP Customer')
    expect(html(props({ note: { ...note, offerSwitch: false } }))).not.toContain('Switch to CP Customer')
  })
  it('a lookup note line with markup is escaped', () => {
    const note: LookupNote = { tone: 'info', lines: ['host <script>x</script>'], offerSwitch: false }
    expect(html(props({ note }))).not.toContain('<script>')
  })
})

describe('GreSteps: chips (H0.2 tapping again clears unless required)', () => {
  it('tapping the selected optional chip clears it', () => {
    const p = props({ step: 3, values: { configuration: '4 BHK' } })
    chip(call(p).tree, '4 BHK').props.onClick?.()
    expect(p.onValue).toHaveBeenCalledWith('configuration', '')
  })
  it('tapping the selected required chip keeps it', () => {
    const p = props({ step: 3, values: { budget: 'Below 4 Cr' } })
    chip(call(p).tree, 'Below 4 Cr').props.onClick?.()
    expect(p.onValue).toHaveBeenCalledWith('budget', 'Below 4 Cr')
  })
  it('tapping another chip selects it', () => {
    const p = props({ step: 3, values: { configuration: '4 BHK' } })
    chip(call(p).tree, '5 BHK').props.onClick?.()
    expect(p.onValue).toHaveBeenCalledWith('configuration', '5 BHK')
  })
  it('an admin who makes an optional chip required stops it clearing', () => {
    const fields = { ...DEFAULT_GRE.fields, configuration: { ...DEFAULT_GRE.fields.configuration, required: true } }
    const p = props({ config: config({ fields }), step: 3, values: { configuration: '4 BHK' } })
    chip(call(p).tree, '4 BHK').props.onClick?.()
    expect(p.onValue).toHaveBeenCalledWith('configuration', '4 BHK')
  })
})

describe('GreSteps: lookup debounce 450ms (H0.2)', () => {
  it('is 450ms', () => {
    expect(LOOKUP_DEBOUNCE_MS).toBe(450)
  })
  it('fires at 450ms, not at 449ms, with the typed mobile', () => {
    vi.useFakeTimers()
    const p = props({ values: { mobile: '98765 43210' } })
    call(p).effects[0]()
    vi.advanceTimersByTime(449)
    expect(p.onLookup).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(p.onLookup).toHaveBeenCalledWith('98765 43210')
  })
  it('a keystroke inside the window cancels the pending lookup', () => {
    vi.useFakeTimers()
    const p = props({ values: { mobile: '987654321' } })
    const cleanup = call(p).effects[0]() as () => void
    vi.advanceTimersByTime(300)
    cleanup()
    vi.advanceTimersByTime(1000)
    expect(p.onLookup).not.toHaveBeenCalled()
  })
  it.each([[1], [3], [4]] as const)('does not look up on step %i', step => {
    vi.useFakeTimers()
    const p = props({ step, values: { mobile: '9876543210' } })
    call(p).effects.forEach(e => e())
    vi.advanceTimersByTime(1000)
    expect(p.onLookup).not.toHaveBeenCalled()
  })
  it('does not look up without a category', () => {
    vi.useFakeTimers()
    const p = props({ category: '', values: { mobile: '9876543210' } })
    call(p).effects[0]()
    vi.advanceTimersByTime(1000)
    expect(p.onLookup).not.toHaveBeenCalled()
  })
})
