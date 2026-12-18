import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The sections use useDraft; replace only that hook so the element tree can be walked and handlers called.
const state = vi.hoisted(() => ({ draft: undefined as unknown, setDraft: (() => {}) as (value: unknown) => void }))
vi.mock('./section', async original => ({
  ...(await original<typeof import('./section')>()),
  useDraft: (saved: unknown) => ({ draft: state.draft ?? saved, setDraft: state.setDraft, dirty: true }),
}))
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), getDoc: vi.fn(() => Promise.resolve({ data: () => ({}) })), setDoc: vi.fn() }))
vi.mock('../../firebase', () => ({ db: {} }))

const { DEFAULT_LISTS, LIST_MODULES, MAX_CUSTOM_LISTS, MAX_ITEMS, CUSTOM_ID } = await import('../../../functions/src/crm/listsLib')
type ConfigItem = import('../../../functions/src/crm/listsLib').ConfigItem
type CustomList = import('../../../functions/src/crm/listsLib').CustomList
const { DEFAULT_CRM_SETTINGS } = await import('../../crm/crmSettings')
type CrmSettings = import('../../crm/crmSettings').CrmSettings
const { ListEditor, listErrors } = await import('./ListEditor')
const { CustomListsSection } = await import('./CustomListsSection')
const { SECTIONS } = await import('../CrmSettings')

type AnyProps = Record<string, unknown> & { children?: ReactNode }
// Flattens host elements, expanding hook-free function components (SectionFrame, ListEditor).
function walk(node: ReactNode): ReactElement<AnyProps>[] {
  if (Array.isArray(node)) return node.flatMap(walk)
  if (!isValidElement(node)) return []
  const element = node as ReactElement<AnyProps>
  if (typeof element.type === 'function') return walk((element.type as (props: AnyProps) => ReactNode)(element.props))
  return [element, ...walk(element.props.children)]
}
const byLabel = (nodes: ReactElement<AnyProps>[], label: string | RegExp) => nodes.filter(node => typeof node.props['aria-label'] === 'string' && (typeof label === 'string' ? node.props['aria-label'] === label : label.test(node.props['aria-label'] as string)))
const text = (node: ReactElement<AnyProps>): string => [node.props.children].flat(5).map(child => (typeof child === 'string' ? child : isValidElement(child) ? text(child as ReactElement<AnyProps>) : '')).join('')
const buttonsNamed = (nodes: ReactElement<AnyProps>[], name: string) => nodes.filter(node => node.type === 'button' && text(node).includes(name))
const click = (node: ReactElement<AnyProps>) => (node.props.onClick as () => void)()
const change = (node: ReactElement<AnyProps>, value: string | boolean) => (node.props.onChange as (event: unknown) => void)({ target: { value, checked: value } })

const item = (id: string, label = id, extra: Partial<ConfigItem> = {}): ConfigItem => ({ id, label, active: true, ...extra })

describe('ListEditor', () => {
  const render = (items: ConfigItem[], onChange = vi.fn()) => ({ nodes: walk(ListEditor({ items, onChange, blank: id => item(id, ''), noun: 'Item', withColor: true })), onChange })

  it('shows a delete button only on admin-added items', () => {
    const { nodes } = render([item('Hot', 'Hot', { system: true }), item('c-aaaa', 'Mine')])
    expect(byLabel(nodes, /^Delete /).map(node => node.props['aria-label'])).toEqual(['Delete Mine'])
    expect(nodes.filter(node => node.type === 'span' && text(node) === 'Built in')).toHaveLength(1)
  })

  it('every item, built-in or not, can be renamed, recoloured and hidden', () => {
    const { nodes, onChange } = render([item('Hot', 'Hot', { system: true })])
    change(byLabel(nodes, 'Item name')[0], 'Very hot')
    change(byLabel(nodes, 'Colour')[0], 'red')
    const shown = nodes.find(node => node.type === 'input' && node.props.type === 'checkbox')!
    change(shown, false)
    expect(onChange.mock.calls.map(call => call[0][0])).toEqual([
      { id: 'Hot', label: 'Very hot', active: true, system: true },
      { id: 'Hot', label: 'Hot', active: true, system: true, color: 'red' },
      { id: 'Hot', label: 'Hot', active: false, system: true },
    ])
  })

  it('choosing "No colour" removes the colour', () => {
    const { nodes, onChange } = render([item('c-aaaa', 'A', { color: 'red' })])
    change(byLabel(nodes, 'Colour')[0], '')
    expect(onChange.mock.calls[0][0][0].color).toBeUndefined()
  })

  it('reorders and disables moves past either end', () => {
    const { nodes, onChange } = render([item('c-aaaa', 'A'), item('c-bbbb', 'B'), item('c-cccc', 'C')])
    const up = byLabel(nodes, 'Move up'), down = byLabel(nodes, 'Move down')
    expect(up[0].props.disabled).toBe(true)
    expect(down[2].props.disabled).toBe(true)
    expect(up[1].props.disabled).toBe(false)
    click(down[0])
    click(up[2])
    expect(onChange.mock.calls.map(call => call[0].map((entry: ConfigItem) => entry.id))).toEqual([['c-bbbb', 'c-aaaa', 'c-cccc'], ['c-aaaa', 'c-cccc', 'c-bbbb']])
  })

  it('deleting removes exactly that item', () => {
    const { nodes, onChange } = render([item('c-aaaa', 'A'), item('c-bbbb', 'B')])
    click(byLabel(nodes, 'Delete B')[0])
    expect(onChange.mock.calls[0][0].map((entry: ConfigItem) => entry.id)).toEqual(['c-aaaa'])
  })

  it('adds an item with a fresh custom id, and stops at MAX_ITEMS', () => {
    const { nodes, onChange } = render([item('c-aaaa', 'A')])
    click(buttonsNamed(nodes, 'Add item')[0])
    const added = onChange.mock.calls[0][0][1] as ConfigItem
    expect(added.id).toMatch(CUSTOM_ID)
    expect(added.id).not.toBe('c-aaaa')
    const full = render(Array.from({ length: MAX_ITEMS }, (_, at) => item(`c-x${String(at).padStart(4, '0')}`)))
    expect(buttonsNamed(full.nodes, 'Add item')[0].props.disabled).toBe(true)
  })

  it('renders an empty list with only the add button', () => {
    const { nodes } = render([])
    expect(byLabel(nodes, 'Item name')).toHaveLength(0)
    expect(buttonsNamed(nodes, 'Add item')).toHaveLength(1)
  })

  it('listErrors flags blank names, duplicate names (case/space-insensitive) and all-hidden lists', () => {
    expect(listErrors('L', [item('c-aaaa', 'A')])).toEqual([])
    expect(listErrors('L', [item('c-aaaa', '  ')])).toContain('L: every item needs a name')
    expect(listErrors('L', [item('c-aaaa', 'Self'), item('c-bbbb', ' self ')])).toContain('L: names must be different')
    expect(listErrors('L', [item('c-aaaa', 'A', { active: false })])).toContain('L: keep at least one item shown')
  })
})

describe('CustomListsSection', () => {
  let saved: CrmSettings | undefined
  const setDraft = vi.fn()
  const settings = (custom: Record<string, CustomList> = DEFAULT_LISTS.custom): CrmSettings => ({ ...DEFAULT_CRM_SETTINGS, lists: { ...DEFAULT_CRM_SETTINGS.lists, custom } })
  const props = (current = settings()) => ({
    settings: current, roles: [], notify: vi.fn(),
    save: (update: (value: CrmSettings) => CrmSettings) => { saved = update(current) },
  })
  const render = (current = settings()) => walk(CustomListsSection(props(current)))
  beforeEach(() => { saved = undefined; setDraft.mockReset(); state.draft = undefined; state.setDraft = setDraft })

  it('lists the seeded lists with name, module and a delete button for each', () => {
    const nodes = render()
    expect(byLabel(nodes, 'List name').map(node => node.props.value)).toEqual(Object.values(DEFAULT_LISTS.custom).map(list => list.label))
    expect(byLabel(nodes, /^Delete list /)).toHaveLength(4)
    expect(byLabel(nodes, 'Used in').every(node => node.props.value === 'leads')).toBe(true)
  })

  it('offers every module in the "Used in" select', () => {
    const select = byLabel(render(), 'Used in')[0]
    expect(walk(select.props.children).filter(node => node.type === 'option').map(node => node.props.value)).toEqual([...LIST_MODULES])
  })

  it('renames a list and changes its module', () => {
    const nodes = render()
    change(byLabel(nodes, 'List name')[0], 'Why we lost')
    expect(setDraft.mock.calls[0][0].custom['c-lossreasons'].label).toBe('Why we lost')
    change(byLabel(nodes, 'Used in')[0], 'deals')
    expect(setDraft.mock.calls[1][0].custom['c-lossreasons'].module).toBe('deals')
  })

  it('deletes a whole list', () => {
    click(byLabel(render(), 'Delete list Competitors')[0])
    expect(Object.keys(setDraft.mock.calls[0][0].custom)).not.toContain('c-competitors')
  })

  it('adds a blank general list with a valid custom id, and caps at MAX_CUSTOM_LISTS', () => {
    click(buttonsNamed(render(), 'Add list')[0])
    const added = Object.entries(setDraft.mock.calls[0][0].custom as Record<string, CustomList>).find(([id]) => !(id in DEFAULT_LISTS.custom))!
    expect(added[0]).toMatch(CUSTOM_ID)
    expect(added[1]).toEqual({ label: '', module: 'general', items: [] })
    const many = Object.fromEntries(Array.from({ length: MAX_CUSTOM_LISTS }, (_, at) => [`c-l${String(at).padStart(4, '0')}`, { label: 'L' + at, module: 'general', items: [] } as CustomList]))
    expect(buttonsNamed(render(settings(many)), 'Add list')[0].props.disabled).toBe(true)
  })

  it('blocks save while a list has no name or duplicate item names', () => {
    const nodes = render(settings({ 'c-abcd': { label: ' ', module: 'general', items: [item('c-aaaa', 'X'), item('c-bbbb', 'x')] } }))
    const errors = nodes.filter(node => node.type === 'span' && node.props.className === 'cset-error').map(text)
    expect(errors).toContain('List name required')
    expect(errors.some(error => error.endsWith(': names must be different'))).toBe(true)
    expect(buttonsNamed(nodes, 'Save')[0].props.disabled).toBe(true)
  })

  it('an empty list (no items) is allowed', () => {
    expect(buttonsNamed(render(settings({ 'c-abcd': { label: 'Empty', module: 'leads', items: [] } })), 'Save')[0].props.disabled).toBe(false)
  })

  it('save writes the draft through sanitizeLists and leaves other lists alone', () => {
    state.draft = { custom: { 'c-abcd': { label: 'New', module: 'deals', items: [item('c-aaaa', 'One', { color: 'green' })] } } }
    click(buttonsNamed(render(), 'Save')[0])
    expect(saved!.lists.custom).toEqual({ 'c-abcd': { label: 'New', module: 'deals', items: [{ id: 'c-aaaa', label: 'One', active: true, color: 'green' }] } })
    expect(saved!.lists.sources).toEqual(DEFAULT_CRM_SETTINGS.lists.sources)
  })

  it('deleting every list saves an empty map that does not re-seed', () => {
    state.draft = { custom: {} }
    click(buttonsNamed(render(), 'Save')[0])
    expect(saved!.lists.custom).toEqual({})
  })

  it('reset puts back the seed lists', () => {
    click(buttonsNamed(render(settings({})), 'Reset to defaults')[0])
    expect(Object.keys(setDraft.mock.calls[0][0].custom).sort()).toEqual(Object.keys(DEFAULT_LISTS.custom).sort())
  })

  it('renders to markup without crashing, also with no lists', () => {
    expect(renderToStaticMarkup(createElement(CustomListsSection, props()))).toContain('Loss reasons')
    expect(renderToStaticMarkup(createElement(CustomListsSection, props(settings({}))))).toContain('Add list')
  })
})

describe('CrmSettings tabs', () => {
  it('has a Custom lists tab and a Fields & forms tab, ids unique', () => {
    expect(SECTIONS.find(section => section.id === 'custom-lists')?.component).toBe(CustomListsSection)
    expect(SECTIONS.find(section => section.id === 'forms')?.title).toBe('Fields & forms')
    expect(new Set(SECTIONS.map(section => section.id)).size).toBe(SECTIONS.length)
  })
})
