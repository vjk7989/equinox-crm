import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

// Hook mode lets a test call the component as a function and fire its handlers without a DOM (as in GreDeskSection.i0edge.test.ts).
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

const { GreListsPanel, greCustomDraft, greListErrors, GRE_LIST_IDS } = await import('./GreListsPanel')
const { GreDeskSection } = await import('./GreDeskSection')
const { ListEditor } = await import('./ListEditor')
const { DEFAULT_CRM_SETTINGS } = await import('../../crm/crmSettings')
const { DEFAULT_GRE, GRE_LIST_SEEDS, LISTED_FIELDS, sanitizeGre } = await import('../../../functions/src/crm/greLib')
const { CUSTOM_ID, MAX_CUSTOM_LISTS, sanitizeLists } = await import('../../../functions/src/crm/listsLib')

type Gre = typeof DEFAULT_GRE
type Settings = typeof DEFAULT_CRM_SETTINGS
type Custom = Settings['lists']['custom']
type Field = (typeof LISTED_FIELDS)[number]
type Select = ReactElement<{ value: string; 'aria-label': string; onChange: (event: unknown) => void; children: ReactNode }>
type Editor = ReactElement<{ items: { id: string; label: string; active: boolean }[]; onChange: (items: unknown[]) => void }>
type Frame = ReactElement<{ errors: string[]; dirty: boolean; onSave: () => void; onReset: () => void; children: ReactNode }>

const SYS_REFS = ['sys:budgetRanges', 'sys:sources', 'sys:configs', 'sys:temperatures', 'sys:cities', 'villaTypes']
const MINE: Custom = { 'c-mylist': { label: 'My list', module: 'general', items: [{ id: 'c-aaaa', label: 'Alpha', active: true }] } }
const fresh = (): Gre => JSON.parse(JSON.stringify(DEFAULT_GRE))
const withList = (key: Field, ref: string): Gre => { const gre = fresh(); gre.lists[key] = ref; return gre }

const findAll = (node: ReactNode, test: (element: ReactElement) => boolean, out: ReactElement[] = []): ReactElement[] => {
  if (Array.isArray(node)) { node.forEach(child => findAll(child, test, out)); return out }
  if (!isValidElement(node)) return out
  if (test(node)) out.push(node)
  findAll((node.props as { children?: ReactNode }).children, test, out)
  return out
}
const textOf = (node: ReactNode): string => {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children)
  return ''
}

function panel(gre: Gre = fresh(), custom: Custom = greCustomDraft(undefined), savedCustom: Custom = {}) {
  const onGre = vi.fn(), onCustom = vi.fn()
  const tree = (GreListsPanel as unknown as (props: unknown) => ReactElement)({ gre, onGre, custom, onCustom, savedCustom })
  const selects = findAll(tree, element => element.type === 'select') as Select[]
  const editors = findAll(tree, element => element.type === ListEditor) as Editor[]
  const labels = findAll(tree, element => element.type === 'label' && typeof element.key === 'string' && (LISTED_FIELDS as string[]).includes(element.key))
  const hintOf = (key: Field) => textOf(findAll(labels.find(label => label.key === key), element => element.type === 'small'))
  const editorTitles = findAll(tree, element => element.type === 'div' && typeof element.key === 'string' && GRE_LIST_IDS.includes(element.key)).map(element => element.key)
  return { tree, selects, editors, editorTitles, hintOf, onGre, onCustom }
}
const optionsOf = (select: Select) => findAll(select.props.children, element => element.type === 'option').map(option => (option.props as { value: string }).value)

// GreDeskSection: useDraft(gre) is states 0-1, useDraft(custom) is states 2-3.
function desk(settings: Settings = DEFAULT_CRM_SETTINGS, gre?: Gre, custom?: Custom) {
  hooks = { calls: 0, overrides: { ...(gre ? { 0: gre } : {}), ...(custom ? { 2: custom } : {}) }, setters: {} }
  const save = vi.fn(), notify = vi.fn()
  try {
    const tree = (GreDeskSection as unknown as (props: unknown) => Frame)({ settings, save, notify, roles: [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }] })
    return { tree, save, notify, setDraft: hooks.setters[0], setCustom: hooks.setters[2] }
  } finally {
    hooks = null
  }
}
const settingsWith = (custom: Custom): Settings => ({ ...DEFAULT_CRM_SETTINGS, lists: sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, custom }) })
function saveOnto(current: Settings, gre?: Gre, custom?: Custom, settings: Settings = current) {
  const { tree, save } = desk(settings, gre, custom)
  tree.props.onSave()
  expect(save).toHaveBeenCalledTimes(1)
  return (save.mock.calls[0][0] as (value: Settings) => Settings)(current)
}

describe('I1.1 edge, lists panel: each chip field has a picker (sys lists, villa types, any custom list)', () => {
  it('there is exactly one picker per listed field and it shows the current mapping', () => {
    const { selects } = panel()
    expect(selects.map(select => select.props.value)).toEqual(LISTED_FIELDS.map(key => DEFAULT_GRE.lists[key]))
  })
  it('every picker offers the 5 sys lists, villa types, every GRE list and every other custom list (saved or drafted)', () => {
    const { selects } = panel(fresh(), { ...greCustomDraft(undefined), 'c-drafted': { label: 'Drafted', module: 'general', items: [] } }, MINE)
    for (const select of selects) {
      const values = optionsOf(select)
      for (const ref of SYS_REFS) expect(values).toContain(ref)
      for (const id of GRE_LIST_IDS) expect(values).toContain(`custom:${id}`)
      expect(values).toContain('custom:c-mylist')
      expect(values).toContain('custom:c-drafted')
      expect(new Set(values).size).toBe(values.length)
    }
  })
  it('a custom list with a blank label is still offered under its id', () => {
    const { selects } = panel(fresh(), greCustomDraft(undefined), { 'c-nolabel': { label: '', module: 'general', items: [] } })
    const option = findAll(selects[0].props.children, element => element.type === 'option' && (element.props as { value: string }).value === 'custom:c-nolabel')[0]
    expect(textOf(option)).toContain('c-nolabel')
  })
  it('changing one picker changes only that field', () => {
    const { selects, onGre } = panel()
    const index = LISTED_FIELDS.indexOf('facing' as Field)
    selects[index].props.onChange({ target: { value: 'sys:sources' } })
    const next = onGre.mock.calls[0][0] as Gre
    expect(next.lists.facing).toBe('sys:sources')
    for (const key of LISTED_FIELDS) if (key !== 'facing') expect(next.lists[key]).toBe(DEFAULT_GRE.lists[key])
    expect(next.permissions).toEqual(DEFAULT_GRE.permissions)
  })
})

describe('I1.1 edge, lists panel: mapped CRM lists vs GRE custom lists', () => {
  it('sys lists say "Edited in Lead options", villa types "Edited in Villa types", and a non-GRE custom list "Edited in Custom lists"', () => {
    const gre = withList('facing', 'custom:c-mylist')
    const { hintOf } = panel(gre, greCustomDraft(undefined), MINE)
    expect(hintOf('budget' as Field)).toBe('Edited in Lead options')
    expect(hintOf('source' as Field)).toBe('Edited in Lead options')
    expect(hintOf('villaType' as Field)).toBe('Edited in Villa types')
    expect(hintOf('facing' as Field)).toBe('Edited in Custom lists')
    expect(hintOf('refreshment' as Field)).toBe('')
  })
  it('by default every one of the 13 GRE lists is mapped and gets exactly one editor', () => {
    const { editorTitles } = panel()
    expect([...editorTitles].sort()).toEqual([...GRE_LIST_IDS].sort())
    expect(GRE_LIST_IDS).toHaveLength(13)
  })
  it('a GRE list no field uses has no editor', () => {
    const { editorTitles } = panel(withList('refreshment', 'sys:sources'))
    expect(editorTitles).not.toContain('c-grerefreshment')
    expect(editorTitles).toHaveLength(12)
  })
  it('a non-GRE custom list never gets an editor here, even when mapped', () => {
    const { editorTitles } = panel(withList('facing', 'custom:c-mylist'), { ...greCustomDraft(undefined), ...MINE }, MINE)
    expect(editorTitles).not.toContain('c-mylist')
    expect(editorTitles).not.toContain('c-grefacing')
  })
  it('two fields mapped to the same GRE list show one editor', () => {
    const { editorTitles } = panel(withList('loan', 'custom:c-grefacing'))
    expect(editorTitles.filter(id => id === 'c-grefacing')).toHaveLength(1)
    expect(editorTitles).not.toContain('c-greloan')
  })
  it('a mapping to a custom id that exists nowhere renders without an editor or crash', () => {
    const { editorTitles, hintOf } = panel(withList('facing', 'custom:c-missing'))
    expect(editorTitles).not.toContain('c-missing')
    expect(hintOf('facing' as Field)).toBe('Edited in Custom lists')
  })
  it('editing one GRE list hands back the other lists unchanged', () => {
    const custom = greCustomDraft(undefined)
    const { editors, onCustom } = panel(fresh(), custom)
    const items = [{ id: 'c-newitem', label: 'New', active: true }]
    editors[0].props.onChange(items)
    const next = onCustom.mock.calls[0][0] as Custom
    const changed = Object.keys(next).filter(id => next[id] !== custom[id])
    expect(changed).toHaveLength(1)
    expect(next[changed[0]].items).toEqual(items)
    expect(next[changed[0]].label).toBe(custom[changed[0]].label)
  })
})

describe('I1.1 edge, lists panel: seeds and their validation', () => {
  it('greCustomDraft holds exactly the 13 GRE ids (never another custom list) with module general', () => {
    for (const saved of [undefined, {}, MINE]) {
      const draft = greCustomDraft(saved)
      expect(Object.keys(draft)).toEqual(GRE_LIST_IDS)
      for (const id of GRE_LIST_IDS) expect(draft[id].module).toBe('general')
    }
  })
  it('seed item ids are valid custom ids and unique per list, so no seed item is lost on save', () => {
    const draft = greCustomDraft(undefined)
    for (const id of GRE_LIST_IDS) {
      expect(id).toMatch(CUSTOM_ID)
      const ids = draft[id].items.map(item => item.id)
      for (const itemId of ids) expect(itemId).toMatch(CUSTOM_ID)
      expect(new Set(ids).size).toBe(ids.length)
      expect(draft[id].items.map(item => item.label)).toEqual(GRE_LIST_SEEDS[id].items)
    }
  })
  it('a materialised seed survives sanitizeLists unchanged (so it is written once and then compares equal)', () => {
    const draft = greCustomDraft(undefined)
    const lists = sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, custom: { ...DEFAULT_CRM_SETTINGS.lists.custom, ...draft } })
    for (const id of GRE_LIST_IDS) expect(lists.custom[id]).toEqual(draft[id])
  })
  it('a saved GRE list wins over its seed, even when it is empty', () => {
    const draft = greCustomDraft({ 'c-grefacing': { label: 'Facing', module: 'general', items: [] } })
    expect(draft['c-grefacing'].items).toEqual([])
    expect(draft['c-greloan'].items.map(item => item.label)).toEqual(GRE_LIST_SEEDS['c-greloan'].items)
  })
  it('the untouched seeds pass validation', () => {
    expect(greListErrors(sanitizeGre(DEFAULT_GRE), greCustomDraft(undefined))).toEqual([])
  })
  it('a blank item in a mapped GRE list is an error', () => {
    const custom = greCustomDraft(undefined)
    custom['c-grefacing'] = { ...custom['c-grefacing'], items: [...custom['c-grefacing'].items, { id: 'c-blank', label: '   ', active: true }] }
    expect(greListErrors(fresh(), custom).join(' ')).toMatch(/every item needs a name/)
  })
  it('a duplicate differing only in case and spacing is an error', () => {
    const custom = greCustomDraft(undefined)
    custom['c-grefacing'] = { ...custom['c-grefacing'], items: [...custom['c-grefacing'].items, { id: 'c-east2', label: '  EAST ', active: true }] }
    expect(greListErrors(fresh(), custom).join(' ')).toMatch(/names must be different/)
  })
  it('the same faults in a GRE list no field uses are not reported (it is not saved either)', () => {
    const custom = greCustomDraft(undefined)
    custom['c-grefacing'] = { ...custom['c-grefacing'], items: [{ id: 'c-blank', label: '', active: true }, { id: 'c-xxxx', label: 'A', active: true }, { id: 'c-yyyy', label: 'a', active: true }] }
    expect(greListErrors(withList('facing', 'sys:sources'), custom)).toEqual([])
  })
  it('an all-hidden or empty GRE list is allowed (the lists are optional)', () => {
    const custom = greCustomDraft(undefined)
    custom['c-grefacing'] = { ...custom['c-grefacing'], items: custom['c-grefacing'].items.map(item => ({ ...item, active: false })) }
    custom['c-greloan'] = { ...custom['c-greloan'], items: [] }
    expect(greListErrors(fresh(), custom)).toEqual([])
  })
  it('a mapping to a missing custom id is not an error and does not throw', () => {
    expect(greListErrors(withList('facing', 'custom:c-missing'), greCustomDraft(undefined))).toEqual([])
  })
})

describe('I1.1 edge, GreDeskSection Save: GRE lists merge into lists.custom through sanitizeLists', () => {
  it('the first save materialises every mapped seed and leaves unrelated custom lists and other lists untouched', () => {
    const current = settingsWith(MINE)
    const result = saveOnto(current, fresh())
    for (const id of GRE_LIST_IDS) expect(result.lists.custom[id]).toEqual(greCustomDraft(undefined)[id])
    expect(result.lists.custom['c-mylist']).toEqual(current.lists.custom['c-mylist'])
    for (const id of Object.keys(current.lists.custom)) expect(result.lists.custom[id]).toEqual(current.lists.custom[id])
    expect(result.lists.channelPartners).toEqual(current.lists.channelPartners)
    expect(result.lists.budgetRanges).toEqual(current.lists.budgetRanges)
  })
  it('once materialised, a second save does not rewrite lists at all', () => {
    const current = settingsWith({ ...MINE, ...greCustomDraft(undefined) })
    const result = saveOnto(current, fresh())
    expect(result.lists).toBe(current.lists)
  })
  it('the admin\'s saved GRE edits are kept by a later save (the draft starts from them, not the seed)', () => {
    const edited = { ...greCustomDraft(undefined), 'c-grefacing': { label: 'GRE facing', module: 'general' as const, items: [{ id: 'c-east', label: 'East only', active: true }] } }
    const current = settingsWith(edited)
    const result = saveOnto(current, fresh())
    expect(result.lists.custom['c-grefacing'].items).toEqual([{ id: 'c-east', label: 'East only', active: true }])
  })
  it('a GRE list that no field uses is not materialised', () => {
    const result = saveOnto(DEFAULT_CRM_SETTINGS, withList('refreshment', 'sys:sources'))
    expect(result.lists.custom['c-grerefreshment']).toBeUndefined()
    expect(result.lists.custom['c-grefacing']).toBeDefined()
  })
  it('a field mapped to a non-GRE custom list leaves that list exactly as stored', () => {
    const current = settingsWith(MINE)
    const result = saveOnto(current, withList('facing', 'custom:c-mylist'))
    expect(result.lists.custom['c-mylist']).toEqual(MINE['c-mylist'])
    expect(result.gre.lists.facing).toBe('custom:c-mylist')
  })
  it('a custom list another admin added after this page loaded survives the save', () => {
    const loaded = settingsWith(MINE)
    const current = settingsWith({ ...MINE, 'c-otheradmin': { label: 'Other', module: 'general', items: [] } })
    const result = saveOnto(current, fresh(), undefined, loaded)
    expect(result.lists.custom['c-otheradmin']).toEqual({ label: 'Other', module: 'general', items: [] })
    expect(result.lists.custom['c-mylist']).toEqual(MINE['c-mylist'])
  })
  it('an edited item in the GRE draft is what gets saved', () => {
    const custom = greCustomDraft(undefined)
    custom['c-grerefreshment'] = { ...custom['c-grerefreshment'], items: [...custom['c-grerefreshment'].items, { id: 'c-greentea', label: 'Green Tea', active: true }] }
    const result = saveOnto(DEFAULT_CRM_SETTINGS, fresh(), custom)
    expect(result.lists.custom['c-grerefreshment'].items.map(item => item.label)).toContain('Green Tea')
  })
  it('with the custom-list cap already reached, the save never drops an unrelated custom list', () => {
    const many: Custom = Object.fromEntries(Array.from({ length: MAX_CUSTOM_LISTS }, (_, index) => [`c-list${String(index).padStart(2, '0')}`, { label: `List ${index}`, module: 'general' as const, items: [] }]))
    const current = settingsWith(many)
    expect(Object.keys(current.lists.custom)).toHaveLength(MAX_CUSTOM_LISTS)
    const result = saveOnto(current, fresh())
    for (const id of Object.keys(many)) expect(result.lists.custom[id]).toEqual(many[id])
  })
  it('a duplicate or blank item in a mapped GRE list blocks Save', () => {
    const custom = greCustomDraft(undefined)
    custom['c-grefacing'] = { ...custom['c-grefacing'], items: [{ id: 'c-xxxx', label: 'East', active: true }, { id: 'c-yyyy', label: 'east', active: true }] }
    const { tree } = desk(DEFAULT_CRM_SETTINGS, undefined, custom)
    expect(tree.props.errors.join(' ')).toMatch(/names must be different/)
    expect(tree.props.dirty).toBe(true)
  })
  it('editing only a GRE list makes the section dirty', () => {
    const custom = greCustomDraft(undefined)
    custom['c-greloan'] = { ...custom['c-greloan'], items: custom['c-greloan'].items.slice(1) }
    expect(desk(DEFAULT_CRM_SETTINGS, undefined, custom).tree.props.dirty).toBe(true)
    expect(desk(DEFAULT_CRM_SETTINGS).tree.props.dirty).toBe(false)
  })
  it('Reset puts back the default mappings and the original seeds', () => {
    const edited = { ...greCustomDraft(undefined), 'c-grefacing': { label: 'X', module: 'general' as const, items: [] } }
    const { tree, setDraft, setCustom } = desk(settingsWith(edited), withList('facing', 'sys:sources'))
    tree.props.onReset()
    expect(setDraft).toHaveBeenLastCalledWith(sanitizeGre(DEFAULT_GRE))
    expect(setCustom).toHaveBeenLastCalledWith(greCustomDraft(undefined))
  })
  it('the panel inside the section receives the saved custom lists for the picker', () => {
    const settings = settingsWith(MINE)
    const { tree } = desk(settings)
    const mounted = findAll(tree.props.children, element => element.type === GreListsPanel)[0] as ReactElement<{ savedCustom: Custom }>
    expect(mounted.props.savedCustom['c-mylist']).toEqual(MINE['c-mylist'])
  })
})
