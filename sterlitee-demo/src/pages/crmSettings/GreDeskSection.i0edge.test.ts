import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// Hook mode lets a test call the component as a function and fire its handlers without a DOM (as in InventoryControlsSection.b22edge.test.ts).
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

const { GreDeskSection, greErrors, greOf, GRE_PERMISSION_TEXT } = await import('./GreDeskSection')
const { greSections } = await import('./greSections')
const { DEFAULT_CRM_SETTINGS } = await import('../../crm/crmSettings')
const { DEFAULT_GRE, FIELD_DEFS, GRE_CATEGORY_IDS, GRE_PERMISSION_KEYS, MAX_GRE_LABEL, DESK_ROLE_ID, sanitizeGre } = await import('../../../functions/src/crm/greLib')

type Gre = typeof DEFAULT_GRE
type Settings = typeof DEFAULT_CRM_SETTINGS
type Frame = ReactElement<{ errors: string[]; dirty: boolean; onSave: () => void; onReset: () => void; children: ReactNode }>
type Input = ReactElement<{ checked?: boolean; disabled?: boolean; value?: string; maxLength?: number; onChange: (event: unknown) => void }>

// useState order inside GreDeskSection: useDraft(draft, revision).
const DRAFT = 0
const ROLES = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }, { id: 'executive', label: 'Executive' }, { id: DESK_ROLE_ID, label: 'GRE Desk' }]
const CATEGORY_NAMES = { direct: 'Direct walk-in', cpCustomer: 'CP customer', cp: 'Channel partner' } as const
const LOCKED_REASON = 'Always on: the desk cannot work without it'
const fresh = (): Gre => JSON.parse(JSON.stringify(DEFAULT_GRE))

function call(draft?: Gre, settings: Settings = DEFAULT_CRM_SETTINGS) {
  hooks = { calls: 0, overrides: draft ? { [DRAFT]: draft } : {}, setters: {} }
  const save = vi.fn(), notify = vi.fn()
  try {
    const tree = (GreDeskSection as unknown as (props: unknown) => Frame)({ settings, save, notify, roles: ROLES })
    return { tree, save, notify, setDraft: hooks.setters[DRAFT] }
  } finally {
    hooks = null
  }
}
function saveOnto(draft: Gre, current: Settings = DEFAULT_CRM_SETTINGS) {
  const { tree, save, notify } = call(draft)
  tree.props.onSave()
  expect(save).toHaveBeenCalledTimes(1)
  const result = (save.mock.calls[0][0] as (value: Settings) => Settings)(current) as Settings & { gre: Gre }
  return { result, notify }
}
const lastDraft = (setDraft: ReturnType<typeof vi.fn>) => setDraft.mock.calls.slice(-1)[0][0] as Gre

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
const inputsIn = (node: ReactNode) => findAll(node, element => element.type === 'input') as Input[]
const permissionBox = (tree: Frame, key: (typeof GRE_PERMISSION_KEYS)[number]) => {
  const label = findAll(tree.props.children, element => element.type === 'label' && element.key === key)[0]
  return inputsIn((label.props as { children: ReactNode }).children)[0]
}
const byAria = (tree: Frame, aria: string) => findAll(tree.props.children, element => (element.props as { 'aria-label'?: string })['aria-label'] === aria) as Input[]
const fieldLabelInputs = (tree: Frame, key: string) =>
  findAll(tree.props.children, element => element.type === 'div' && element.key === key && (element.props as { className?: string }).className === 'cset-grid')
    .flatMap(row => inputsIn((row.props as { children: ReactNode }).children).filter(input => (input.props as { type?: string }).type !== 'checkbox'))
const render = (settings: Settings = DEFAULT_CRM_SETTINGS, roles = ROLES) =>
  renderToStaticMarkup(createElement(GreDeskSection, { settings, save: () => undefined, notify: () => undefined, roles }))

describe('I0.2 edge: defaults match plan §2', () => {
  it('permissions default to the §2 values', () => {
    expect(DEFAULT_GRE.permissions).toEqual({ checkIn: true, todayList: true, returningSummary: true, cpMatch: true, photos: true, ownHistory: false, readLeads: false, readVisits: false })
    expect([...GRE_PERMISSION_KEYS].sort()).toEqual(Object.keys(DEFAULT_GRE.permissions).sort())
  })
  it('categories are the three fixed ids, all enabled, and host roles default to manager and executive', () => {
    expect([...GRE_CATEGORY_IDS]).toEqual(['direct', 'cpCustomer', 'cp'])
    for (const id of GRE_CATEGORY_IDS) expect(DEFAULT_GRE.categories[id].enabled).toBe(true)
    expect(DEFAULT_GRE.hostRoles).toEqual(['manager', 'executive'])
  })
  it('exactly category, name, mobile, managedBy and consent are locked', () => {
    expect(FIELD_DEFS.filter(entry => entry.locked).map(entry => entry.key).sort()).toEqual(['category', 'consent', 'managedBy', 'mobile', 'name'])
  })
  for (const raw of [undefined, null, 'gre', 42, [], {}, { permissions: 'all' }, { fields: [], categories: null, texts: 7 }]) {
    it(`sanitizeGre(${JSON.stringify(raw)}) falls back to the defaults`, () => {
      expect(sanitizeGre(raw)).toEqual(DEFAULT_GRE)
    })
  }
  it('a settings doc with no gre reads the defaults and the section renders all 8 toggles with their hints', () => {
    const { gre: _unused, ...withoutGre } = DEFAULT_CRM_SETTINGS as Settings & { gre?: unknown }
    expect(greOf(withoutGre as Settings)).toEqual(DEFAULT_GRE)
    const html = render(withoutGre as Settings)
    for (const key of GRE_PERMISSION_KEYS) {
      expect(html).toContain(GRE_PERMISSION_TEXT[key].label.replace(/'/g, '&#x27;'))
      expect(GRE_PERMISSION_TEXT[key].hint.trim().length).toBeGreaterThan(10)
    }
  })
  it('greOf reads a stored gre object', () => {
    const stored = fresh()
    stored.permissions.readLeads = true
    expect(greOf({ ...DEFAULT_CRM_SETTINGS, gre: stored } as Settings).permissions.readLeads).toBe(true)
  })
  it('greSections registers the section first under id gre-desk', () => {
    expect(greSections[0]).toMatchObject({ id: 'gre-desk', title: 'GRE desk', component: GreDeskSection })
  })
})

describe('I0.2 edge: admin is supreme, every toggle saves', () => {
  for (const key of GRE_PERMISSION_KEYS) {
    it(`toggle ${key} flips and saves`, () => {
      const { tree, setDraft } = call(fresh())
      const box = permissionBox(tree, key)
      expect(box.props.checked).toBe(DEFAULT_GRE.permissions[key])
      box.props.onChange({ target: { checked: !DEFAULT_GRE.permissions[key] } })
      const next = lastDraft(setDraft)
      expect(next.permissions[key]).toBe(!DEFAULT_GRE.permissions[key])
      for (const other of GRE_PERMISSION_KEYS.filter(item => item !== key)) expect(next.permissions[other]).toBe(DEFAULT_GRE.permissions[other])
      expect(call(next).tree.props.dirty).toBe(true)
      const { result, notify } = saveOnto(next)
      expect(result.gre.permissions[key]).toBe(!DEFAULT_GRE.permissions[key])
      expect(notify).toHaveBeenCalledWith('Saved')
    })
  }
  it('all permissions off and all on both survive the save', () => {
    for (const value of [true, false]) {
      const draft = fresh()
      for (const key of GRE_PERMISSION_KEYS) draft.permissions[key] = value
      const { result } = saveOnto(draft)
      expect(Object.values(result.gre.permissions).every(item => item === value)).toBe(true)
    }
  })
  for (const id of GRE_CATEGORY_IDS) {
    it(`category ${id} can be disabled, renamed and re-hinted`, () => {
      const { tree, setDraft } = call(fresh())
      const row = findAll(tree.props.children, element => element.type === 'div' && element.key === id)[0]
      const [enabled, label, hint] = inputsIn((row.props as { children: ReactNode }).children)
      enabled.props.onChange({ target: { checked: false } })
      expect(lastDraft(setDraft).categories[id].enabled).toBe(false)
      label.props.onChange({ target: { value: 'Renamed' } })
      expect(lastDraft(setDraft).categories[id].label).toBe('Renamed')
      hint.props.onChange({ target: { value: 'New hint' } })
      expect(lastDraft(setDraft).categories[id].hint).toBe('New hint')
      const draft = fresh()
      draft.categories[id] = { enabled: false, label: 'Renamed', hint: 'New hint' }
      expect(saveOnto(draft).result.gre.categories[id]).toEqual({ enabled: false, label: 'Renamed', hint: 'New hint' })
    })
  }
  it('every unlocked field can be hidden and made optional or required, per category row', () => {
    for (const entry of FIELD_DEFS.filter(item => !item.locked)) {
      for (const id of entry.categories) {
        const name = `${CATEGORY_NAMES[id]} ${entry.label}`
        const { tree, setDraft } = call(fresh())
        const [shown] = byAria(tree, `${name} shown`)
        const [required] = byAria(tree, `${name} required`)
        expect(shown, name).toBeTruthy()
        expect(shown.props.disabled).toBeFalsy()
        expect(required.props.disabled).toBeFalsy()
        required.props.onChange({ target: { checked: !DEFAULT_GRE.fields[entry.key].required } })
        expect(lastDraft(setDraft).fields[entry.key].required).toBe(!DEFAULT_GRE.fields[entry.key].required)
        shown.props.onChange({ target: { checked: false } })
        expect(lastDraft(setDraft).fields[entry.key]).toMatchObject({ enabled: false, required: false })
      }
    }
  })
  it('a hidden field shows its Required box disabled, and hidden+required is saved as not required', () => {
    const draft = fresh()
    draft.fields.email = { ...draft.fields.email, enabled: false, required: true }
    const [required] = byAria(call(draft).tree, 'Direct walk-in Email required')
    expect(required.props.disabled).toBe(true)
    expect(saveOnto(draft).result.gre.fields.email).toMatchObject({ enabled: false, required: false })
  })
  it('re-enabling a field keeps it optional until the admin ticks Required', () => {
    const draft = fresh()
    draft.fields.budget = { ...draft.fields.budget, enabled: false, required: false }
    const { tree, setDraft } = call(draft)
    byAria(tree, 'Direct walk-in Budget shown')[0].props.onChange({ target: { checked: true } })
    expect(lastDraft(setDraft).fields.budget).toMatchObject({ enabled: true, required: false })
  })
  it('saving keeps the rest of the settings doc untouched', () => {
    const current = { ...DEFAULT_CRM_SETTINGS, someOther: { keep: 1 } } as unknown as Settings
    const { result } = saveOnto(fresh(), current)
    expect((result as unknown as { someOther: unknown }).someOther).toEqual({ keep: 1 })
  })
})

describe('I0.2 edge: locked fields cannot be disabled or made optional', () => {
  const locked = FIELD_DEFS.filter(entry => entry.locked)
  it('every locked row renders disabled boxes with the reason', () => {
    const { tree } = call(fresh())
    for (const entry of locked) {
      for (const id of entry.categories) {
        const name = `${CATEGORY_NAMES[id]} ${entry.label}`
        const [shown] = byAria(tree, `${name} shown`)
        const [required] = byAria(tree, `${name} required`)
        expect(shown.props).toMatchObject({ checked: true, disabled: true })
        expect(required.props).toMatchObject({ checked: true, disabled: true })
      }
    }
    const reasons = findAll(tree.props.children, element => element.type === 'span' && textOf((element.props as { children?: ReactNode }).children) === LOCKED_REASON)
    expect(reasons.length).toBe(locked.reduce((sum, entry) => sum + entry.categories.length, 0))
  })
  it('a tampered draft (locked off and optional) is saved locked on and required', () => {
    const draft = fresh()
    for (const entry of locked) draft.fields[entry.key] = { ...draft.fields[entry.key], enabled: false, required: false }
    const { result } = saveOnto(draft)
    for (const entry of locked) expect(result.gre.fields[entry.key], entry.key).toMatchObject({ enabled: true, required: true })
  })
  it('string or number truthy-looking values cannot sneak an unlocked field on', () => {
    const raw = fresh() as unknown as { fields: Record<string, Record<string, unknown>> }
    raw.fields.email = { enabled: 'false', required: 1, label: 'Email' }
    expect(sanitizeGre(raw).fields.email).toMatchObject({ enabled: true, required: false })
  })
  it('a locked field can still be renamed', () => {
    const draft = fresh()
    draft.fields.name = { ...draft.fields.name, label: 'Visitor name' }
    expect(saveOnto(draft).result.gre.fields.name.label).toBe('Visitor name')
  })
})

describe('I0.2 edge: blank, whitespace and prototype-key labels', () => {
  for (const blank of ['', ' ', '   ', '\t\n', '\u00a0']) {
    it(`category label ${JSON.stringify(blank)} blocks save and falls back on sanitize`, () => {
      const draft = fresh()
      draft.categories.direct = { ...draft.categories.direct, label: blank }
      expect(greErrors(draft)).toContain('Direct walk-in: name is required')
      expect(call(draft).tree.props.errors.length).toBeGreaterThan(0)
      expect(sanitizeGre(draft).categories.direct.label).toBe(DEFAULT_GRE.categories.direct.label)
    })
  }
  for (const blank of ['', '   ', '\n']) {
    it(`field label ${JSON.stringify(blank)} falls back to the default label on save`, () => {
      const draft = fresh()
      draft.fields.email = { ...draft.fields.email, label: blank }
      expect(saveOnto(draft).result.gre.fields.email.label).toBe(DEFAULT_GRE.fields.email.label)
    })
    it(`texts ${JSON.stringify(blank)} are flagged and fall back`, () => {
      const draft = fresh()
      draft.texts = { consent: blank, doneMessage: blank }
      expect(greErrors(draft)).toEqual(expect.arrayContaining(['Consent text is required', 'Done message is required']))
      expect(sanitizeGre(draft).texts).toEqual(DEFAULT_GRE.texts)
    })
  }
  it('inner whitespace collapses and labels clip at MAX_GRE_LABEL; label inputs carry that maxLength', () => {
    const draft = fresh()
    draft.categories.cp = { ...draft.categories.cp, label: '  Channel \n\t  Partner  ' }
    draft.fields.remarks = { ...draft.fields.remarks, label: 'x'.repeat(MAX_GRE_LABEL + 1) }
    const clean = sanitizeGre(draft)
    expect(clean.categories.cp.label).toBe('Channel Partner')
    expect(clean.fields.remarks.label).toHaveLength(MAX_GRE_LABEL)
    expect(sanitizeGre({ ...draft, fields: { ...draft.fields, remarks: { ...draft.fields.remarks, label: 'y'.repeat(MAX_GRE_LABEL) } } }).fields.remarks.label).toHaveLength(MAX_GRE_LABEL)
    for (const input of fieldLabelInputs(call(fresh()).tree, 'remarks')) expect(input.props.maxLength).toBe(MAX_GRE_LABEL)
  })
  it('texts clip at 2000 and 300 characters', () => {
    const draft = fresh()
    draft.texts = { consent: 'c'.repeat(2001), doneMessage: 'd'.repeat(301) }
    const { texts } = saveOnto(draft).result.gre
    expect(texts.consent).toHaveLength(2000)
    expect(texts.doneMessage).toHaveLength(300)
  })
  for (const word of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty']) {
    it(`label text ${word} is kept as a plain label`, () => {
      const draft = fresh()
      draft.fields.email = { ...draft.fields.email, label: word }
      draft.categories.direct = { ...draft.categories.direct, label: word }
      const clean = sanitizeGre(draft)
      expect(clean.fields.email.label).toBe(word)
      expect(clean.categories.direct.label).toBe(word)
    })
  }
  it('prototype keys in a stored doc neither pollute Object.prototype nor turn permissions on', () => {
    const raw = JSON.parse('{"__proto__":{"permissions":{"readLeads":true},"polluted":true},"permissions":{"__proto__":{"readLeads":true}},"categories":{"__proto__":{"enabled":false},"constructor":{"label":"x"}},"fields":{"__proto__":{"enabled":false},"constructor":{"enabled":true}},"lists":{"__proto__":"sys:sources"},"texts":{"__proto__":{"consent":"x"}}}')
    const clean = sanitizeGre(raw)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(({} as Record<string, unknown>).readLeads).toBeUndefined()
    expect(clean.permissions).toEqual(DEFAULT_GRE.permissions)
    expect(Object.keys(clean.categories)).toEqual([...GRE_CATEGORY_IDS])
    expect(Object.keys(clean.fields).sort()).toEqual(FIELD_DEFS.map(entry => entry.key).sort())
    expect(Object.prototype.hasOwnProperty.call(clean.fields, 'constructor')).toBe(false)
    expect(clean.texts).toEqual(DEFAULT_GRE.texts)
  })
})

describe('I0.2 edge: unknown categories, fields and list refs', () => {
  it('an unknown category id is dropped and never rendered', () => {
    const raw = { ...fresh(), categories: { ...fresh().categories, vip: { enabled: true, label: 'VIP lounge', hint: 'x' } } }
    const clean = sanitizeGre(raw)
    expect(Object.keys(clean.categories)).toEqual([...GRE_CATEGORY_IDS])
    expect(render({ ...DEFAULT_CRM_SETTINGS, gre: raw } as unknown as Settings)).not.toContain('VIP lounge')
  })
  it('an unknown field key is dropped', () => {
    const raw = { ...fresh(), fields: { ...fresh().fields, salary: { enabled: true, required: true, label: 'Salary' } } }
    expect(sanitizeGre(raw).fields).not.toHaveProperty('salary')
  })
  it('a category stored as a non-object keeps its defaults', () => {
    const raw = { ...fresh(), categories: { direct: 'off', cpCustomer: null, cp: [] } }
    expect(sanitizeGre(raw).categories).toEqual(DEFAULT_GRE.categories)
  })
  it('bad list refs fall back to the default and valid refs are kept', () => {
    const raw = fresh() as unknown as { lists: Record<string, unknown> }
    raw.lists.budget = 'sys:secrets'
    raw.lists.profession = 'custom:c-greresidence'
    raw.lists.purpose = 'custom:../../x'
    raw.lists.source = 42
    const clean = sanitizeGre(raw)
    expect(clean.lists.budget).toBe('sys:budgetRanges')
    expect(clean.lists.profession).toBe('custom:c-greresidence')
    expect(clean.lists.purpose).toBe(DEFAULT_GRE.lists.purpose)
    expect(clean.lists.source).toBe('sys:sources')
  })
})

describe('I0.2 edge: host roles exclude the desk', () => {
  it('the gre-desk role is not offered as a host role', () => {
    const { tree } = call(fresh())
    const labels = findAll(tree.props.children, element => element.type === 'label' && textOf((element.props as { children?: ReactNode }).children).trim() === 'GRE Desk')
    expect(labels).toHaveLength(0)
    expect(render()).not.toContain('GRE Desk')
  })
  it('a stored gre-desk host role is stripped, roles are trimmed and deduped', () => {
    const draft = fresh()
    draft.hostRoles = [DESK_ROLE_ID, ' manager ', 'manager', 'admin', '', 7 as unknown as string]
    expect(saveOnto(draft).result.gre.hostRoles).toEqual(['manager', 'admin'])
  })
  it('only the desk role stored falls back to the default host roles', () => {
    expect(sanitizeGre({ hostRoles: [DESK_ROLE_ID] }).hostRoles).toEqual(['manager', 'executive'])
  })
  it('unticking the last host role blocks save', () => {
    const draft = fresh()
    draft.hostRoles = ['manager']
    const { tree, setDraft } = call(draft)
    const manager = findAll(tree.props.children, element => element.type === 'label' && textOf((element.props as { children?: ReactNode }).children).trim() === 'Manager')[0]
    inputsIn((manager.props as { children: ReactNode }).children)[0].props.onChange({})
    const next = lastDraft(setDraft)
    expect(next.hostRoles).toEqual([])
    expect(greErrors(next)).toContain('Pick at least one host role')
  })
  it('ticking a role adds it', () => {
    const { tree, setDraft } = call(fresh())
    const admin = findAll(tree.props.children, element => element.type === 'label' && textOf((element.props as { children?: ReactNode }).children).trim() === 'Admin')[0]
    inputsIn((admin.props as { children: ReactNode }).children)[0].props.onChange({})
    expect(lastDraft(setDraft).hostRoles).toEqual(['manager', 'executive', 'admin'])
  })
})

describe('I0.2 edge: Reset', () => {
  it('Reset restores every default into the draft without saving', () => {
    const draft = fresh()
    for (const key of GRE_PERMISSION_KEYS) draft.permissions[key] = !draft.permissions[key]
    draft.categories.cp = { enabled: false, label: 'P', hint: 'h' }
    draft.fields.email = { enabled: false, required: false, label: 'E' }
    draft.hostRoles = ['admin']
    draft.texts = { consent: 'c', doneMessage: 'd' }
    const { tree, setDraft, save, notify } = call(draft)
    tree.props.onReset()
    expect(lastDraft(setDraft)).toEqual(DEFAULT_GRE)
    expect(save).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })
  it('Reset does not hand out the shared DEFAULT_GRE object for later mutation', () => {
    const { tree, setDraft } = call(fresh())
    tree.props.onReset()
    expect(lastDraft(setDraft)).not.toBe(DEFAULT_GRE)
  })
  it('an unchanged draft is not dirty', () => {
    expect(call(fresh()).tree.props.dirty).toBe(false)
  })
})
