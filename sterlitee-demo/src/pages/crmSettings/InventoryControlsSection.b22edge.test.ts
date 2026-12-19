import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// Hook mode lets a test call the component as a function and fire its handlers without a DOM.
type HookState = { calls: number; overrides: Record<number, unknown>; setters: Record<number, ReturnType<typeof vi.fn>> }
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
      return [index in hooks.overrides ? hooks.overrides[index] : initial, setter]
    },
    useEffect: (...args: Parameters<typeof actual.useEffect>) => (hooks ? undefined : actual.useEffect(...args)),
  }
})
// inventoryActions pulls Firebase in; these stubs keep it pure, as in inventoryActions.b12.test.ts.
vi.mock('../../auth/leadActivities', () => ({ createActivity: vi.fn() }))
vi.mock('../../data/crmCollections', () => ({ bookUnitTransaction: vi.fn() }))
vi.mock('../../crm/unitControlsClient', () => ({ blockUnit: vi.fn(), extendBlock: vi.fn(), releaseBlock: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn(), getFunctions: vi.fn(() => ({})) }))
vi.mock('../../firebase', () => ({ functions: {}, storage: {} }))

const { InventoryControlsSection } = await import('./InventoryControlsSection')
const { ListEditor, listErrors } = await import('./ListEditor')
const { DEFAULT_CRM_SETTINGS } = await import('../../crm/crmSettings')
const { DEFAULT_INVENTORY_CONTROLS, sanitizeInventoryControls, planBlock } = await import('../../../functions/src/crm/unitControlsLib')
const { freshDefaultLists, sanitizeLists } = await import('../../../functions/src/crm/listsLib')
const { buildInventoryValue } = await import('../../crm/inventoryActions')
const { RECORD_STORES } = await import('../../data/records')
const { ROLES } = await import('../../auth/roles')

type Settings = typeof DEFAULT_CRM_SETTINGS
type Item = { id: string; label: string; active: boolean; color?: string; system?: boolean }
type SectionDraft = { blockHours: string; extendHours: string; maxExtensions: string; velocityPerMonth: string; blockRoles: string[]; mapTrack: string; lists: Record<string, Item[]> }
type Frame = ReactElement<{ errors: string[]; onSave: () => void; onReset: () => void; children: ReactNode }>

// useState order inside InventoryControlsSection: useDraft(draft, revision).
const DRAFT = 0
const SECTION_LISTS = ['agreementStatuses', 'registrationStatuses', 'constructionStatuses', 'restrictionTypes', 'ownerParties'] as const
const ROLE_LIST = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }, { id: 'executive', label: 'Executive' }]

const listsOf = (settings: Settings) => Object.fromEntries(SECTION_LISTS.map(name => [name, settings.lists[name] as Item[]]))
const baseDraft = (patch: Partial<SectionDraft> = {}): SectionDraft => ({ blockHours: '48', extendHours: '24', maxExtensions: '1', velocityPerMonth: '5', blockRoles: ['admin', 'manager', 'executive'], mapTrack: 'sales', lists: listsOf(DEFAULT_CRM_SETTINGS), ...patch })

function call(draft?: SectionDraft, settings: Settings = DEFAULT_CRM_SETTINGS, roles = ROLE_LIST) {
  hooks = { calls: 0, overrides: draft ? { [DRAFT]: draft } : {}, setters: {} }
  const save = vi.fn(), notify = vi.fn()
  try {
    const tree = (InventoryControlsSection as unknown as (props: unknown) => Frame)({ settings, save, notify, roles })
    return { tree, save, notify, setDraft: hooks.setters[DRAFT] }
  } finally {
    hooks = null
  }
}
// Runs the save handler and applies its change to `current`.
function saveOnto(draft: SectionDraft, current: Settings = DEFAULT_CRM_SETTINGS, settings: Settings = DEFAULT_CRM_SETTINGS) {
  const { tree, save, notify } = call(draft, settings)
  tree.props.onSave()
  expect(save).toHaveBeenCalledTimes(1)
  return { result: (save.mock.calls[0][0] as (value: Settings) => Settings)(current), notify }
}
const errorsOf = (draft: SectionDraft) => call(draft).tree.props.errors
const render = (settings: Settings = DEFAULT_CRM_SETTINGS) => renderToStaticMarkup(createElement(InventoryControlsSection, { settings, save: () => {}, notify: () => {}, roles: ROLE_LIST }))

const textOf = (node: ReactNode): string => {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children)
  return ''
}
const findAll = (node: ReactNode, test: (element: ReactElement) => boolean, out: ReactElement[] = []): ReactElement[] => {
  if (Array.isArray(node)) { node.forEach(child => findAll(child, test, out)); return out }
  if (!isValidElement(node)) return out
  if (test(node)) out.push(node)
  findAll((node.props as { children?: ReactNode }).children, test, out)
  return out
}
const roleCheckbox = (tree: Frame, label: string) => {
  const row = findAll(tree.props.children, element => element.type === 'label' && (element.props as { className?: string }).className === 'hr-check' && textOf((element.props as { children?: ReactNode }).children) === label)[0]
  if (!row) return null
  return findAll((row.props as { children?: ReactNode }).children, element => element.type === 'input')[0] as ReactElement<{ checked: boolean; onChange: (event: unknown) => void }>
}

describe('B2.2 edge: numbers are validated in the form', () => {
  const cases: [keyof SectionDraft, string, boolean][] = [
    // [field, typed value, accepted]
    ['blockHours', '0', false], ['blockHours', '1', true], ['blockHours', '-1', false], ['blockHours', '1.5', false], ['blockHours', '', false], ['blockHours', '   ', false], ['blockHours', 'NaN', false], ['blockHours', '1e3', false], ['blockHours', ' 12 ', true],
    ['extendHours', '0', false], ['extendHours', '1', true], ['extendHours', '-24', false], ['extendHours', '2.0', false],
    ['maxExtensions', '0', true], ['maxExtensions', '-1', false], ['maxExtensions', '0.5', false], ['maxExtensions', '', false],
    ['velocityPerMonth', '0', true], ['velocityPerMonth', '-1', false], ['velocityPerMonth', '3.7', false], ['velocityPerMonth', 'abc', false],
  ]
  for (const [field, value, ok] of cases) {
    it(`${field} = ${JSON.stringify(value)} is ${ok ? 'accepted' : 'rejected'}`, () => {
      const errors = errorsOf(baseDraft({ [field]: value }))
      if (ok) expect(errors).toEqual([])
      else expect(errors).toHaveLength(1)
    })
  }
  it('a huge whole number passes the form and is clamped on save', () => {
    const draft = baseDraft({ blockHours: '99999999', extendHours: '99999999', maxExtensions: '99999999', velocityPerMonth: '99999999999' })
    expect(errorsOf(draft)).toEqual([])
    const { inventoryControls } = saveOnto(draft).result
    expect(inventoryControls).toMatchObject({ blockHours: 2160, extendHours: 2160, maxExtensions: 20, velocityPerMonth: 100000 })
  })
  it('four bad numbers keep Save disabled even though only three errors are shown', () => {
    const draft = baseDraft({ blockHours: '', extendHours: '', maxExtensions: '', velocityPerMonth: '' })
    expect(errorsOf(draft)).toHaveLength(4)
    const markup = renderToStaticMarkup(call(draft).tree)
    expect(markup).toMatch(/<button class="btn pri" disabled="">Save<\/button>/)
  })
})

describe('B2.2 edge: sanitizer clamps at each boundary', () => {
  const at = (patch: Record<string, unknown>) => sanitizeInventoryControls({ ...DEFAULT_INVENTORY_CONTROLS, ...patch })
  it('block and extension hours: 1..2160 (90 days)', () => {
    for (const key of ['blockHours', 'extendHours'] as const) {
      expect(at({ [key]: 0 })[key]).toBe(1)
      expect(at({ [key]: 1 })[key]).toBe(1)
      expect(at({ [key]: -50 })[key]).toBe(1)
      expect(at({ [key]: 2160 })[key]).toBe(2160)
      expect(at({ [key]: 2161 })[key]).toBe(2160)
      expect(at({ [key]: Number.MAX_SAFE_INTEGER })[key]).toBe(2160)
      expect(at({ [key]: 0.4 })[key]).toBe(1)
      expect(at({ [key]: 2.5 })[key]).toBe(3)
    }
  })
  it('extensions allowed: 0..20', () => {
    expect(at({ maxExtensions: -1 }).maxExtensions).toBe(0)
    expect(at({ maxExtensions: 0 }).maxExtensions).toBe(0)
    expect(at({ maxExtensions: 20 }).maxExtensions).toBe(20)
    expect(at({ maxExtensions: 21 }).maxExtensions).toBe(20)
    expect(at({ maxExtensions: 0.49 }).maxExtensions).toBe(0)
  })
  it('sales target: 0..100000', () => {
    expect(at({ velocityPerMonth: -1 }).velocityPerMonth).toBe(0)
    expect(at({ velocityPerMonth: 0 }).velocityPerMonth).toBe(0)
    expect(at({ velocityPerMonth: 100000 }).velocityPerMonth).toBe(100000)
    expect(at({ velocityPerMonth: 100001 }).velocityPerMonth).toBe(100000)
  })
  it('NaN, Infinity, strings, null and missing fall back to the defaults', () => {
    for (const bad of [NaN, Infinity, -Infinity, '48', null, undefined, {}, true]) {
      const out = at({ blockHours: bad, extendHours: bad, maxExtensions: bad, velocityPerMonth: bad })
      expect(out).toMatchObject({ blockHours: 48, extendHours: 24, maxExtensions: 1, velocityPerMonth: 5 })
    }
  })
  it('a non-object input gives the full defaults', () => {
    for (const raw of [null, undefined, 7, 'x', []]) expect(sanitizeInventoryControls(raw)).toEqual(DEFAULT_INVENTORY_CONTROLS)
  })
  it('an empty typed field reaching the save handler becomes the minimum, not NaN', () => {
    // The form blocks this; the handler alone turns '' into Number('') = 0, so the clamp applies.
    const { inventoryControls } = saveOnto(baseDraft({ blockHours: '', maxExtensions: '' })).result
    expect(inventoryControls.blockHours).toBe(1)
    expect(inventoryControls.maxExtensions).toBe(0)
  })
})

describe('B2.2 edge: block roles', () => {
  const manager = { email: 'm@x.com', role: 'manager' }
  const admin = { email: 'a@x.com', role: 'admin' }
  const rules = { holdStatus: 'Hold', availableStatus: 'Available', bookableStatuses: ['Available'] }
  const unit = { id: 'V-1', status: 'Available' }
  it('an empty list is saved as empty and admin can still block', () => {
    const { inventoryControls } = saveOnto(baseDraft({ blockRoles: [] })).result
    expect(inventoryControls.blockRoles).toEqual([])
    expect(planBlock(unit, manager, 0, inventoryControls, rules).ok).toBe(false)
    expect(planBlock(unit, admin, 0, inventoryControls, rules).ok).toBe(true)
  })
  it('admin is never shown as a checkbox, even when it is in the list', () => {
    const { tree } = call(baseDraft({ blockRoles: ['admin'] }))
    expect(roleCheckbox(tree, 'Admin')).toBeNull()
    expect(roleCheckbox(tree, 'Manager')?.props.checked).toBe(false)
  })
  it('unticking a role keeps admin and the other roles', () => {
    const { tree, setDraft } = call(baseDraft())
    roleCheckbox(tree, 'Manager')!.props.onChange({ target: { checked: false } })
    expect(setDraft.mock.calls[0][0].blockRoles).toEqual(['admin', 'executive'])
  })
  it('ticking a role adds it once', () => {
    const { tree, setDraft } = call(baseDraft({ blockRoles: ['admin'] }))
    roleCheckbox(tree, 'Executive')!.props.onChange({ target: { checked: true } })
    expect(setDraft.mock.calls[0][0].blockRoles).toEqual(['admin', 'executive'])
  })
  it('admin is not removed from the saved list by the sanitizer', () => {
    expect(sanitizeInventoryControls({ blockRoles: ['admin', 'manager'] }).blockRoles).toEqual(['admin', 'manager'])
  })
  it('blank, duplicate, padded and non-string roles are cleaned', () => {
    expect(sanitizeInventoryControls({ blockRoles: [' manager ', 'manager', '', '   ', 7, null, 'executive'] }).blockRoles).toEqual(['manager', 'executive'])
  })
  it('a non-array role list falls back to the defaults', () => {
    for (const bad of [null, 'manager', { manager: true }]) expect(sanitizeInventoryControls({ blockRoles: bad }).blockRoles).toEqual(DEFAULT_INVENTORY_CONTROLS.blockRoles)
  })
  it('an unknown role id is kept as stored (no role exists to match it)', () => {
    const controls = sanitizeInventoryControls({ blockRoles: ['ghost'] })
    expect(controls.blockRoles).toEqual(['ghost'])
    expect(planBlock(unit, manager, 0, controls, rules).ok).toBe(false)
  })
  it('a role list holding a role that no longer exists renders without a checkbox for it', () => {
    const settings = { ...DEFAULT_CRM_SETTINGS, inventoryControls: { ...DEFAULT_INVENTORY_CONTROLS, blockRoles: ['ghost'] } }
    expect(render(settings)).not.toContain('ghost')
  })
})

describe('B2.2 edge: map colour track', () => {
  it('an unknown, empty or wrong-case track is saved as sales', () => {
    for (const track of ['zoning', '', 'Agreement', ' sales']) {
      expect(saveOnto(baseDraft({ mapTrack: track })).result.inventoryControls.mapTrack).toBe('sales')
    }
  })
  it('every known track survives a save', () => {
    for (const track of ['sales', 'agreement', 'registration', 'construction']) {
      expect(saveOnto(baseDraft({ mapTrack: track })).result.inventoryControls.mapTrack).toBe(track)
    }
  })
  it('the select marks the saved track', () => {
    const settings = { ...DEFAULT_CRM_SETTINGS, inventoryControls: { ...DEFAULT_INVENTORY_CONTROLS, mapTrack: 'construction' as const } }
    expect(render(settings)).toMatch(/<option value="construction" selected="">Construction status<\/option>/)
  })
})

describe('B2.2 edge: the five lists', () => {
  const withList = (name: (typeof SECTION_LISTS)[number], items: Item[]) => baseDraft({ lists: { ...listsOf(DEFAULT_CRM_SETTINGS), [name]: items } })
  const agreement = () => (DEFAULT_CRM_SETTINGS.lists.agreementStatuses as Item[]).map(item => ({ ...item }))
  it('duplicate names in any list block Save, ignoring case and padding', () => {
    for (const name of SECTION_LISTS) {
      const items = [{ id: 'c-aaaa', label: 'Same', active: true }, { id: 'c-bbbb', label: ' same ', active: true }]
      expect(errorsOf(withList(name, items)).some(error => error.includes('names must be different'))).toBe(true)
    }
  })
  it('names that differ only by inner spaces are not saved as two identical names', () => {
    const items = [...agreement(), { id: 'c-aaaa', label: 'Not  started', active: true }]
    const draft = withList('agreementStatuses', items)
    // The form now collapses inner spaces too, so it reports the duplicate and blocks Save...
    expect(errorsOf(draft).length).toBeGreaterThan(0)
    const saved = saveOnto(draft).result.lists.agreementStatuses.map(item => item.label.toLowerCase())
    // ...so the saved list must still have unique names after the sanitizer collapses spaces.
    expect(new Set(saved).size).toBe(saved.length)
  })
  it('all hidden blocks Save, and the sanitizer still keeps one shown', () => {
    for (const name of SECTION_LISTS) {
      const items = (DEFAULT_CRM_SETTINGS.lists[name] as Item[]).map(item => ({ ...item, active: false }))
      expect(errorsOf(withList(name, items))).toContain(`${['Agreement statuses', 'Registration statuses', 'Construction statuses', 'Restriction types', 'Owner parties'][SECTION_LISTS.indexOf(name)]}: keep at least one item shown`)
      const saved = sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, [name]: items })[name]
      expect(saved.filter(item => item.active)).toHaveLength(1)
    }
  })
  it('built-in items show no Delete button; added items do', () => {
    const items = [...agreement(), { id: 'c-aaaa', label: 'Custom', active: true }]
    const markup = renderToStaticMarkup(createElement(ListEditor, { items, noun: 'Status', blank: (id: string) => ({ id, label: '', active: true }), onChange: () => {} }))
    for (const item of agreement()) expect(markup).not.toContain(`aria-label="Delete ${item.label}"`)
    expect(markup).toContain('aria-label="Delete Custom"')
    expect(markup.match(/Built in/g)).toHaveLength(agreement().length)
  })
  it('a built-in item removed from the stored list comes back on save', () => {
    for (const name of SECTION_LISTS) {
      const defaults = DEFAULT_CRM_SETTINGS.lists[name] as Item[]
      const saved = saveOnto(withList(name, defaults.slice(1).map(item => ({ ...item })))).result.lists[name]
      expect(saved.map(item => item.id).sort()).toEqual(defaults.map(item => item.id).sort())
    }
  })
  it('a renamed built-in keeps its id and system flag; a blanked name falls back to the default', () => {
    const items = agreement()
    items[0] = { ...items[0], label: 'Pending' }
    items[1] = { ...items[1], label: '   ' }
    const saved = sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, agreementStatuses: items }).agreementStatuses
    expect(saved[0]).toMatchObject({ id: agreement()[0].id, label: 'Pending', system: true })
    expect(saved[1].label).toBe(agreement()[1].label)
  })
  it('a blank name blocks Save', () => {
    const items = agreement()
    items[0] = { ...items[0], label: '  ' }
    expect(errorsOf(withList('agreementStatuses', items))).toContain('Agreement statuses: every item needs a name')
  })
  it('an added item with a forged id is dropped on save', () => {
    const saved = saveOnto(withList('ownerParties', [...(DEFAULT_CRM_SETTINGS.lists.ownerParties as Item[]), { id: '__proto__', label: 'Forged', active: true }])).result.lists.ownerParties
    expect(saved.map(item => item.label)).not.toContain('Forged')
  })
  it('HTML in a name is rendered as text, never markup', () => {
    const items = [...agreement(), { id: 'c-aaaa', label: '<img src=x onerror=alert(1)>', active: true }]
    const settings = { ...DEFAULT_CRM_SETTINGS, lists: { ...DEFAULT_CRM_SETTINGS.lists, agreementStatuses: items } } as Settings
    const markup = render(settings)
    expect(markup).not.toContain('<img src=x')
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;')
    // Stored as typed; escaping is the renderer's job.
    expect(sanitizeLists(settings.lists).agreementStatuses.slice(-1)[0]?.label).toBe('<img src=x onerror=alert(1)>')
  })
  it('listErrors on an empty list asks for one shown item', () => {
    expect(listErrors('Owner parties', [])).toEqual(['Owner parties: keep at least one item shown'])
  })
})

describe('B2.2 edge: blocked and closed flags', () => {
  const noHold = () => (DEFAULT_CRM_SETTINGS.lists.unitStatuses).map(item => ({ ...item, blocked: false }))
  it('unticking blocked on every status is saved as no hold status at all', () => {
    const lists = sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, unitStatuses: noHold() })
    expect(lists.unitStatuses.filter(item => item.blocked)).toEqual([])
  })
  it('with no blocked status, the server rule gives an empty hold status and Block writes status ""', () => {
    // Same derivation as loadSettings in functions/src/unitControls.ts.
    const statuses = sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, unitStatuses: noHold() }).unitStatuses
    const rules = { holdStatus: statuses.find(s => s.blocked)?.id ?? '', availableStatus: statuses.find(s => s.available)?.id ?? '', bookableStatuses: statuses.filter(s => s.bookable).map(s => s.id) }
    expect(rules.holdStatus).toBe('')
    const plan = planBlock({ id: 'V-1', status: 'Available' }, { email: 'a@x.com', role: 'admin' }, 0, DEFAULT_INVENTORY_CONTROLS, rules)
    expect(plan.ok && plan.patch.status).toBe('')
  })
  it('with no blocked status, the client lets anyone set Hold by hand (the "Use Block" guard is gone)', () => {
    const crm = { ...DEFAULT_CRM_SETTINGS, lists: sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, unitStatuses: noHold() }) }
    const docs: Record<string, unknown> = { inventory: RECORD_STORES.inventory.fromRemote({ added: [{ id: 'V-1', project: 'P', tower: '', floor: 0, unitNo: '1', config: 'Villa', carpet: 0, sba: 0, facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0 }] }), deals: RECORD_STORES.deals.empty, rates: { rates: null } }
    const notify = vi.fn()
    const value = buildInventoryValue({
      documents: docs as never,
      updateDocument: ((id: string, mutation: (doc: unknown) => unknown) => { docs[id] = mutation(docs[id]) }) as never,
      store: { leads: [] } as never, role: ROLES.find(item => item.id === 'admin') as never, user: { email: 'a@x.com', name: 'A' }, notify, crm,
    })
    value.setStatus('V-1', 'Hold')
    expect(notify).not.toHaveBeenCalledWith('Use Block to hold a villa')
    const units = RECORD_STORES.inventory.merge(docs.inventory as never) as unknown as { id: string; status: string }[]
    expect(units.find(item => item.id === 'V-1')?.status).toBe('Hold')
  })
  it('with the default list, the client refuses Hold by hand', () => {
    const docs: Record<string, unknown> = { inventory: RECORD_STORES.inventory.fromRemote({ added: [{ id: 'V-1', project: 'P', tower: '', floor: 0, unitNo: '1', config: 'Villa', carpet: 0, sba: 0, facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0 }] }), deals: RECORD_STORES.deals.empty, rates: { rates: null } }
    const notify = vi.fn()
    const value = buildInventoryValue({ documents: docs as never, updateDocument: ((id: string, mutation: (doc: unknown) => unknown) => { docs[id] = mutation(docs[id]) }) as never, store: { leads: [] } as never, role: ROLES.find(item => item.id === 'admin') as never, user: { email: 'a@x.com', name: 'A' }, notify, crm: DEFAULT_CRM_SETTINGS })
    value.setStatus('V-1', 'Hold')
    expect(notify).toHaveBeenCalledWith('Use Block to hold a villa')
  })
  it('unticking closed on every stage leaves no closed stage, so offboarding sees every deal as open', () => {
    const stages = DEFAULT_CRM_SETTINGS.lists.dealStages.map(item => ({ ...item, closed: false }))
    const lists = sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, dealStages: stages })
    // Same set offboard.ts builds; only the /lost|cancel/ name rule still closes a deal.
    expect(lists.dealStages.filter(item => item.closed).map(item => item.id)).toEqual([])
  })
  it('a missing flag on a built-in falls back to its default; on an added item to false', () => {
    const stored = DEFAULT_CRM_SETTINGS.lists.unitStatuses.map(({ blocked: _blocked, ...rest }) => rest)
    const lists = sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, unitStatuses: [...stored, { id: 'c-hold2', label: 'Hold 2', active: true }], dealStages: [...DEFAULT_CRM_SETTINGS.lists.dealStages.map(({ closed: _closed, ...rest }) => rest), { id: 'c-lost', label: 'Dropped', active: true }] })
    expect(lists.unitStatuses.find(item => item.id === 'Hold')?.blocked).toBe(true)
    expect(lists.unitStatuses.find(item => item.id === 'c-hold2')?.blocked).toBe(false)
    expect(lists.dealStages.find(item => item.id === 'Possession')?.closed).toBe(true)
    expect(lists.dealStages.find(item => item.id === 'c-lost')?.closed).toBe(false)
  })
  it('a non-boolean flag is ignored', () => {
    const statuses = DEFAULT_CRM_SETTINGS.lists.unitStatuses.map(item => (item.id === 'Available' ? { ...item, blocked: 'yes' } : item))
    expect(sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, unitStatuses: statuses }).unitStatuses.find(item => item.id === 'Available')?.blocked).toBe(false)
  })
})

describe('B2.2 edge: one save, other keys untouched', () => {
  const current = (): Settings => ({
    ...DEFAULT_CRM_SETTINGS,
    approvals: { marker: 'approvals' } as never,
    villaTypes: [{ id: 't1', label: 'Type 1' }] as never,
    lists: sanitizeLists({
      ...DEFAULT_CRM_SETTINGS.lists,
      sources: [...DEFAULT_CRM_SETTINGS.lists.sources, { id: 'c-ref1', label: 'Referral X', active: true }],
      dealStages: DEFAULT_CRM_SETTINGS.lists.dealStages.map(item => (item.id === 'Possession' ? { ...item, closed: false } : item)),
      unitStatuses: DEFAULT_CRM_SETTINGS.lists.unitStatuses.map(item => (item.id === 'Sold' ? { ...item, blocked: true } : item)),
      custom: { 'c-mylist': { label: 'Mine', module: 'general', items: [{ id: 'c-one1', label: 'One', active: true }] } },
    }),
  })
  it('calls save once, notifies once, and writes both keys in that one change', () => {
    const { tree, save, notify } = call(baseDraft({ blockHours: '72' }))
    tree.props.onSave()
    expect(save).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('Saved')
    const out = (save.mock.calls[0][0] as (value: Settings) => Settings)(current())
    expect(out.inventoryControls.blockHours).toBe(72)
    expect(out.lists.agreementStatuses).toBeDefined()
  })
  it('keeps every other top-level key by reference', () => {
    const before = current()
    const { result } = saveOnto(baseDraft({ velocityPerMonth: '9' }), before)
    for (const key of Object.keys(before) as (keyof Settings)[]) {
      if (key === 'inventoryControls' || key === 'lists') continue
      expect(result[key]).toBe(before[key])
    }
  })
  it('keeps the other lists, the booking stage and custom lists as they are in the latest settings', () => {
    const before = current()
    const { result } = saveOnto(baseDraft(), before)
    for (const name of Object.keys(before.lists) as (keyof Settings['lists'])[]) {
      if ((SECTION_LISTS as readonly string[]).includes(name)) continue
      expect(result.lists[name]).toEqual(before.lists[name])
    }
  })
  it('a stale settings prop does not overwrite lists changed elsewhere since the page loaded', () => {
    // The section rendered from the defaults; another admin then added a source.
    const latest = current()
    const { result } = saveOnto(baseDraft(), latest, DEFAULT_CRM_SETTINGS)
    expect(result.lists.sources.map(item => item.id)).toContain('c-ref1')
  })
})

describe('B2.2 edge: reset', () => {
  const custom = (): Settings => ({
    ...DEFAULT_CRM_SETTINGS,
    inventoryControls: { blockHours: 5, extendHours: 2, maxExtensions: 9, blockRoles: ['manager'], velocityPerMonth: 77, mapTrack: 'registration' },
    approvals: { marker: 'approvals' } as never,
    lists: sanitizeLists({
      ...DEFAULT_CRM_SETTINGS.lists,
      sources: [...DEFAULT_CRM_SETTINGS.lists.sources, { id: 'c-ref1', label: 'Referral X', active: true }],
      agreementStatuses: [...DEFAULT_CRM_SETTINGS.lists.agreementStatuses.map(item => ({ ...item, label: item.label + ' (x)' })), { id: 'c-agr1', label: 'Extra', active: true }],
      ownerParties: DEFAULT_CRM_SETTINGS.lists.ownerParties.map(item => ({ ...item, active: item.id === 'Developer' })),
    }),
  })
  const resetDraft = (settings: Settings) => {
    const { tree, setDraft, save } = call(undefined, settings)
    tree.props.onReset()
    expect(save).not.toHaveBeenCalled()
    return setDraft.mock.calls[0][0] as SectionDraft
  }
  it('puts every control back to the built-in default', () => {
    const draft = resetDraft(custom())
    expect(draft).toMatchObject({ blockHours: '48', extendHours: '24', maxExtensions: '1', velocityPerMonth: '5', mapTrack: 'sales', blockRoles: DEFAULT_INVENTORY_CONTROLS.blockRoles })
  })
  it('puts the five lists back to the defaults, dropping added items', () => {
    const draft = resetDraft(custom())
    const defaults = freshDefaultLists()
    for (const name of SECTION_LISTS) expect(draft.lists[name]).toEqual(defaults[name])
  })
  it('the draft holds only this section\'s keys', () => {
    const draft = resetDraft(custom())
    expect(Object.keys(draft).sort()).toEqual(['blockHours', 'blockRoles', 'extendHours', 'lists', 'mapTrack', 'maxExtensions', 'velocityPerMonth'])
    expect(Object.keys(draft.lists).sort()).toEqual([...SECTION_LISTS].sort())
  })
  it('saving after reset leaves the other keys and lists as they were', () => {
    const before = custom()
    const draft = resetDraft(before)
    const { result } = saveOnto(draft, before, before)
    expect(result.inventoryControls).toEqual(DEFAULT_INVENTORY_CONTROLS)
    expect(result.approvals).toBe(before.approvals)
    expect(result.lists.sources).toEqual(before.lists.sources)
    expect(result.lists.unitStatuses).toEqual(before.lists.unitStatuses)
    const defaults = sanitizeLists(freshDefaultLists())
    for (const name of SECTION_LISTS) expect(result.lists[name]).toEqual(defaults[name])
  })
  it('unticking a role after reset does not change the shared defaults', () => {
    const snapshot = JSON.stringify(DEFAULT_INVENTORY_CONTROLS)
    const draft = resetDraft(custom())
    const { tree, setDraft } = call(draft)
    roleCheckbox(tree, 'Manager')!.props.onChange({ target: { checked: false } })
    expect(setDraft.mock.calls[0][0].blockRoles).toEqual(['admin', 'executive'])
    expect(JSON.stringify(DEFAULT_INVENTORY_CONTROLS)).toBe(snapshot)
  })
})
