import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// FormsSection uses useDraft; replace only that hook so the element tree can be walked and handlers called.
const state = vi.hoisted(() => ({ draft: undefined as unknown, setDraft: (() => {}) as (value: unknown) => void }))
vi.mock('./section', async original => ({
  ...(await original<typeof import('./section')>()),
  useDraft: (saved: unknown) => ({ draft: state.draft ?? saved, setDraft: state.setDraft, dirty: true }),
}))

const { freshDefaultFieldDefs, protectBuiltIns, sanitizeFieldDefs: sanitizeWithTags } = await import('../../../functions/src/crm/customFieldsLib')
// The built-in tag fields are always present (tags.oa3.test.ts); this suite looks at the rest.
const withoutTags = <TDef extends { id: string }>(defs: TDef[]): TDef[] => defs.filter(item => !(item.id === 'tags'))
const sanitizeFieldDefs = (raw: unknown) => withoutTags(sanitizeWithTags(raw))
type FieldDef = import('../../../functions/src/crm/customFieldsLib').FieldDef
const { DEFAULT_LISTS, selectableLists } = await import('../../../functions/src/crm/listsLib')
const { DEFAULT_TRACKED_FIELDS } = await import('../../../functions/src/crm/leadTriggersLib')
const { DEFAULT_CRM_SETTINGS } = await import('../../crm/crmSettings')
type CrmSettings = import('../../crm/crmSettings').CrmSettings
const { LOCKED_FIELDS, sanitizeForms } = await import('../../crm/formSettings')
const { FieldDefsEditor } = await import('./FieldDefsEditor')
const { FormsSection } = await import('./FormsSection')

type AnyProps = Record<string, unknown> & { children?: ReactNode }
function walk(node: ReactNode): ReactElement<AnyProps>[] {
  if (Array.isArray(node)) return node.flatMap(walk)
  if (!isValidElement(node)) return []
  const element = node as ReactElement<AnyProps>
  if (typeof element.type === 'function') return walk((element.type as (props: AnyProps) => ReactNode)(element.props))
  return [element, ...walk(element.props.children)]
}
const byLabel = (nodes: ReactElement<AnyProps>[], label: string | RegExp) => nodes.filter(node => typeof node.props['aria-label'] === 'string' && (typeof label === 'string' ? node.props['aria-label'] === label : label.test(node.props['aria-label'] as string)))
const text = (node: ReactElement<AnyProps>): string => [node.props.children].flat(5).map(child => (typeof child === 'string' || typeof child === 'number' ? String(child) : isValidElement(child) ? text(child as ReactElement<AnyProps>) : '')).join('')
const buttonsNamed = (nodes: ReactElement<AnyProps>[], name: string) => nodes.filter(node => node.type === 'button' && text(node).includes(name))
const click = (node: ReactElement<AnyProps>) => (node.props.onClick as () => void)()
const change = (node: ReactElement<AnyProps>, value: string | boolean) => (node.props.onChange as (event: unknown) => void)({ target: { value, checked: value } })
// The checkbox inside the <label> whose text is `name`, within the given nodes.
const checkboxIn = (nodes: ReactElement<AnyProps>[], name: string) => nodes.filter(node => node.type === 'label' && text(node) === name).map(label => walk(label.props.children).find(node => node.type === 'input')!)

const def = (extra: Partial<FieldDef> = {}): FieldDef => ({ id: 'mood', entity: 'leads', label: 'Mood', type: 'text', required: false, order: 40, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...extra })
const roles = [{ id: 'admin', label: 'Admin' }, { id: 'sales', label: 'Sales' }]

describe('FieldDefsEditor', () => {
  const render = (defs: FieldDef[], savedKeys: string[] = [], onChange = vi.fn()) => ({ nodes: walk(FieldDefsEditor({ entity: 'leads', defs, savedKeys: new Set(savedKeys), lists: selectableLists(DEFAULT_LISTS), roles, onChange })), onChange })

  it('disables the type select for saved fields only', () => {
    const { nodes } = render([def({ id: 'saved' }), def({ id: 'fresh', label: 'Fresh' })], ['leads/saved'])
    expect(byLabel(nodes, 'Field type').map(node => node.props.disabled)).toEqual([true, false])
  })

  it('a saved key of another entity does not lock this entity\'s field', () => {
    const { nodes } = render([def({ id: 'mood' })], ['deals/mood'])
    expect(byLabel(nodes, 'Field type')[0].props.disabled).toBe(false)
  })

  it('shows delete only on non-built-in fields', () => {
    const { nodes } = render([def({ id: 'core', label: 'Core', builtIn: true }), def({ id: 'mine', label: 'Mine' })])
    expect(byLabel(nodes, /^Delete /).map(node => node.props['aria-label'])).toEqual(['Delete Mine'])
    expect(nodes.filter(node => node.type === 'span' && text(node) === 'Built in')).toHaveLength(1)
  })

  it('only shows this entity\'s fields but keeps the others in onChange', () => {
    const { nodes, onChange } = render([def({ id: 'a', label: 'A' }), def({ id: 'b', label: 'B', entity: 'deals' })])
    expect(byLabel(nodes, 'Field name')).toHaveLength(1)
    click(byLabel(nodes, 'Delete A')[0])
    expect(onChange.mock.calls[0][0].map((item: FieldDef) => `${item.entity}/${item.id}`)).toEqual(['deals/b'])
  })

  it('changing an unsaved dropdown to text drops its list; to file clears filterable', () => {
    const { nodes, onChange } = render([def({ type: 'select', listId: 'c-lossreasons', filterable: true })])
    change(byLabel(nodes, 'Field type')[0], 'text')
    expect(onChange.mock.calls[0][0][0]).not.toHaveProperty('listId')
    change(byLabel(nodes, 'Field type')[0], 'file')
    expect(onChange.mock.calls[1][0][0].filterable).toBe(false)
  })

  it('dropdown fields offer built-in and custom lists', () => {
    const { nodes } = render([def({ type: 'select', listId: 'c-lossreasons' })])
    const options = walk(byLabel(nodes, 'List')[0].props.children).filter(node => node.type === 'option').map(node => node.props.value)
    expect(options).toEqual(expect.arrayContaining(['', 'sources', 'c-lossreasons', 'c-fundingsources']))
  })

  it('adds a field with a valid id, after the highest order, and no id clash', () => {
    const { nodes, onChange } = render([def({ id: 'mood', order: 90 })])
    click(buttonsNamed(nodes, 'Add field')[0])
    const added = onChange.mock.calls[0][0][1] as FieldDef
    expect(added.id).toMatch(/^[a-z][A-Za-z0-9]*$/)
    expect(added.id).not.toBe('mood')
    expect(added).toMatchObject({ entity: 'leads', type: 'text', order: 100, active: true })
  })

  it('adding to an entity with no fields starts at order 10', () => {
    const { nodes, onChange } = render([])
    click(buttonsNamed(nodes, 'Add field')[0])
    expect(onChange.mock.calls[0][0][0].order).toBe(10)
  })

  it('the admin role is never offered in role pickers', () => {
    const { nodes } = render([def()])
    expect(nodes.filter(node => node.type === 'label' && text(node) === 'Admin')).toHaveLength(0)
    expect(checkboxIn(nodes, 'Sales')).toHaveLength(2)
  })
})

describe('FormsSection', () => {
  let saved: CrmSettings | undefined
  const setDraft = vi.fn()
  const props = (current: CrmSettings = DEFAULT_CRM_SETTINGS) => ({
    settings: current, roles, notify: vi.fn(),
    save: (update: (value: CrmSettings) => CrmSettings) => { saved = update(current) },
  })
  const render = (current?: CrmSettings) => walk(FormsSection(props(current)))
  const draft = (extra: Partial<{ forms: CrmSettings['forms']; fields: FieldDef[]; history: CrmSettings['history'] }> = {}) => ({ forms: DEFAULT_CRM_SETTINGS.forms, fields: DEFAULT_CRM_SETTINGS.fields, history: DEFAULT_CRM_SETTINGS.history, ...extra })
  beforeEach(() => { saved = undefined; setDraft.mockReset(); state.draft = undefined; state.setDraft = setDraft })

  it('built-in fields have label, section, order, shown and required controls and no delete button', () => {
    const nodes = render()
    for (const name of ['Email label', 'Email section', 'Email order']) expect(byLabel(nodes, name).length).toBeGreaterThan(0)
    // Only custom fields (the three seeded lead fields) carry delete buttons.
    expect(byLabel(nodes, /^Delete /).map(node => node.props['aria-label'])).toEqual(['Delete Funding source', 'Delete Purchase timeline', 'Delete Decision makers'])
  })

  it('locked fields show Locked and their Shown / Required boxes are disabled and ticked', () => {
    const nodes = render()
    const lockedRows = nodes.filter(node => node.props.className === 'cset-row' && walk(node.props.children).some(child => child.type === 'span' && text(child) === 'Locked'))
    expect(lockedRows).toHaveLength(Object.values(LOCKED_FIELDS).flat().length)
    for (const row of lockedRows) {
      const boxes = walk(row.props.children).filter(child => child.type === 'input' && child.props.type === 'checkbox')
      expect(boxes.map(box => [box.props.disabled, box.props.checked])).toEqual([[true, true], [true, true]])
    }
  })

  it('hiding a built-in field writes visible:false; showing again removes the rule', () => {
    const nodes = render()
    const emailRow = nodes.find(node => node.props.className === 'cset-row' && walk(node.props.children).some(child => child.props['aria-label'] === 'Email label'))!
    const shown = walk(emailRow.props.children).filter(child => child.type === 'input' && child.props.type === 'checkbox')[0]
    change(shown, false)
    expect(setDraft.mock.calls[0][0].forms.leads.email).toEqual({ visible: false })
    state.draft = setDraft.mock.calls[0][0]
    const again = walk(FormsSection(props())).find(node => node.props.className === 'cset-row' && walk(node.props.children).some(child => child.props['aria-label'] === 'Email label'))!
    change(walk(again.props.children).filter(child => child.type === 'input' && child.props.type === 'checkbox')[0], true)
    expect(setDraft.mock.calls[1][0].forms.leads).not.toHaveProperty('email')
  })

  it('clearing the order input removes the order rule', () => {
    state.draft = draft({ forms: sanitizeForms({ leads: { email: { order: 5 } } }) })
    change(byLabel(render(), 'Email order')[0], '')
    expect(setDraft.mock.calls[0][0].forms.leads).not.toHaveProperty('email')
  })

  it('type select is disabled for saved custom fields, enabled for unsaved', () => {
    state.draft = draft({ fields: [...DEFAULT_CRM_SETTINGS.fields, def({ id: 'unsaved', label: 'Unsaved' })] })
    const types = byLabel(render(), 'Field type')
    // 3 seeded lead fields + the built-in tags field, the new field, then the built-in tags fields of units, deals and customers.
    expect(types.map(node => node.props.disabled)).toEqual([true, true, true, true, false, true, true, true])
  })

  it('save payload: sanitized forms, fields and history', () => {
    state.draft = draft({ forms: { ...DEFAULT_CRM_SETTINGS.forms, leads: { ...DEFAULT_CRM_SETTINGS.forms.leads, name: { visible: false, label: ' Full name ' } } }, fields: [...DEFAULT_CRM_SETTINGS.fields, def()], history: { trackedFields: ['source', 'custom.mood', 'bad key'] } })
    click(buttonsNamed(render(), 'Save')[0])
    expect(Object.keys(saved!).sort()).toEqual(Object.keys(DEFAULT_CRM_SETTINGS).sort())
    expect(saved!.forms.leads.name).toEqual({ label: 'Full name' })
    expect(withoutTags(saved!.fields).map(item => item.id)).toEqual(['fundingSource', 'purchaseTimeline', 'decisionMakers', 'mood'])
    expect(saved!.history).toEqual({ trackedFields: ['source', 'custom.mood'] })
    expect(saved!.lists).toBe(DEFAULT_CRM_SETTINGS.lists)
  })

  it('save keeps built-in fields even when the draft dropped them, and their type is fixed', () => {
    const current = { ...DEFAULT_CRM_SETTINGS, fields: [def({ id: 'core', label: 'Core', builtIn: true, type: 'number' })] }
    state.draft = draft({ fields: [def({ id: 'core', label: 'Renamed', type: 'text', section: 'S', order: 3, required: true, active: false })] })
    click(buttonsNamed(render(current), 'Save')[0])
    expect(withoutTags(saved!.fields)).toEqual([def({ id: 'core', label: 'Renamed', type: 'number', section: 'S', order: 3, required: true, active: false, builtIn: true })])
    state.draft = draft({ fields: [] })
    click(buttonsNamed(render(current), 'Save')[0])
    expect(withoutTags(saved!.fields).map(item => item.id)).toEqual(['core'])
  })

  // BUG: the "type fixed once saved" rule lives only in the UI (disabled select). protectBuiltIns guards built-in
  // fields only, so a saved admin-added field's type changes on save if the draft carries another type.
  it('save keeps the type of an already saved admin-added field', () => {
    state.draft = draft({ fields: DEFAULT_CRM_SETTINGS.fields.map(item => (item.id === 'decisionMakers' ? { ...item, type: 'number' as const } : item)) })
    click(buttonsNamed(render(), 'Save')[0])
    expect(saved!.fields.find(item => item.id === 'decisionMakers')!.type).toBe('text')
  })

  it('blocks save for blank names, duplicate names and dropdowns with no list', () => {
    state.draft = draft({ fields: [def({ id: 'a', label: ' ' }), def({ id: 'b', label: 'X' }), def({ id: 'c', label: 'x ' }), def({ id: 'd', label: 'D', type: 'select' })] })
    const nodes = render()
    const errors = nodes.filter(node => node.type === 'span' && node.props.className === 'cset-error').map(text)
    expect(errors).toEqual(['Leads: every field needs a name', 'Leads: field names must be different', 'Leads: choose a list for each dropdown'])
    expect(buttonsNamed(nodes, 'Save')[0].props.disabled).toBe(true)
  })

  // BUG: a dropdown whose list was deleted under Custom lists keeps its dangling listId; no error is shown and
  // the field then rejects every value (and blocks every save if required).
  it('flags a dropdown whose custom list no longer exists', () => {
    const { 'c-fundingsources': _gone, ...rest } = DEFAULT_LISTS.custom
    const current = { ...DEFAULT_CRM_SETTINGS, lists: { ...DEFAULT_CRM_SETTINGS.lists, custom: rest } }
    expect(buttonsNamed(render(current), 'Save')[0].props.disabled).toBe(true)
  })

  it('reset restores default forms, fresh default fields and default history', () => {
    click(buttonsNamed(render(), 'Reset to defaults')[0])
    expect(setDraft.mock.calls[0][0]).toEqual({ forms: sanitizeForms({}), fields: freshDefaultFieldDefs(), history: { trackedFields: DEFAULT_TRACKED_FIELDS } })
    expect(saved).toBeUndefined()
  })

  describe('history tracked fields', () => {
    const trackedBoxes = (nodes: ReactElement<AnyProps>[]) => {
      const details = nodes.find(node => node.type === 'details' && walk(node.props.children).some(child => child.type === 'summary' && text(child).startsWith('Fields kept in dated history')))!
      return walk(details.props.children).filter(node => node.type === 'label').map(label => ({ label: text(label), box: walk(label.props.children).find(child => child.type === 'input')! }))
    }

    it('offers the built-in trackable fields plus every named custom lead field as custom.<id>', () => {
      state.draft = draft({ fields: [...DEFAULT_CRM_SETTINGS.fields, def({ id: 'unnamed', label: '  ' }), def({ id: 'dealOnly', entity: 'deals', label: 'Deal only' })] })
      expect(trackedBoxes(render()).map(entry => entry.label)).toEqual(['Source', 'Config', 'Project', 'City', 'Budget range', 'Assigned to', 'Funding source', 'Purchase timeline', 'Decision makers', 'Tags'])
    })

    it('ticking a custom field stores custom.<id>, unticking removes it and its bare form', () => {
      state.draft = draft({ history: { trackedFields: ['source', 'decisionMakers'] } })
      const boxes = trackedBoxes(render())
      change(boxes.find(entry => entry.label === 'Funding source')!.box, true)
      expect(setDraft.mock.calls[0][0].history.trackedFields).toEqual(['source', 'decisionMakers', 'custom.fundingSource'])
      change(boxes.find(entry => entry.label === 'Decision makers')!.box, false)
      expect(setDraft.mock.calls[1][0].history.trackedFields).toEqual(['source'])
    })

    it('unticking a built-in field removes it', () => {
      state.draft = draft({ history: { trackedFields: ['source', 'city'] } })
      change(trackedBoxes(render()).find(entry => entry.label === 'City')!.box, false)
      expect(setDraft.mock.calls[0][0].history.trackedFields).toEqual(['source'])
    })

    // BUG: DEFAULT_TRACKED_FIELDS lists fundingSource/purchaseTimeline/decisionMakers bare, but the checked test
    // `!key.includes('.') && ...replace('custom.', '')` can never match a custom.<id> key, so these show unticked.
    it('default bare custom-field ids show as ticked', () => {
      state.draft = draft({ history: { trackedFields: ['fundingSource'] } })
      expect(trackedBoxes(render()).find(entry => entry.label === 'Funding source')!.box.props.checked).toBe(true)
    })

    it('summary counts the stored tracked fields', () => {
      const nodes = render()
      expect(nodes.some(node => node.type === 'summary' && text(node) === `Fields kept in dated history: ${DEFAULT_TRACKED_FIELDS.length}`)).toBe(true)
    })
  })

  it('renders to markup with defaults and with a garbage field set', () => {
    expect(renderToStaticMarkup(createElement(FormsSection, props()))).toContain('Fields &amp; forms')
    const garbage = { ...DEFAULT_CRM_SETTINGS, fields: sanitizeFieldDefs([null, 'x', { id: '__proto__' }, def({ type: 'bogus' as never })]) }
    expect(garbage.fields).toEqual([])
    expect(renderToStaticMarkup(createElement(FormsSection, props(garbage)))).toContain('Add field')
  })

  it('protectBuiltIns re-adds a removed built-in at the end and ignores builtIn claims on new fields', () => {
    const previous = [def({ id: 'core', builtIn: true })]
    const next = sanitizeFieldDefs([def({ id: 'mine', builtIn: true })])
    const out = withoutTags(protectBuiltIns(next, previous))
    expect(out.map(item => item.id)).toEqual(['mine', 'core'])
    // A brand-new field cannot claim builtIn, so it keeps its delete button.
    expect(out[0].builtIn).toBeUndefined()
  })
})
