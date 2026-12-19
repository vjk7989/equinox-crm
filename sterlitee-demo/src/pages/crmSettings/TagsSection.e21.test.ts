import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sanitizeLists, type ConfigItem, type Lists } from '../../../functions/src/crm/listsLib'
import { matchesCustomFilters } from '../../crm/columns'
import { DEFAULT_CRM_SETTINGS, type CrmSettings } from '../../crm/crmSettings'
import { TagChips, TagFilter } from '../../crm/TagChips'

// E2.1 edge cases: tag lists in settings, tag chips and the "has any of" tag filter.
// useDraft is swapped for a plain value so TagsSection can be called as a function and its Save handler run in node.
const draftState = vi.hoisted(() => ({ draft: null as null | Record<string, unknown> }))
vi.mock('./section', async importOriginal => {
  const actual = await importOriginal<typeof import('./section')>()
  return { ...actual, useDraft: <TValue,>(saved: TValue) => ({ draft: (draftState.draft ?? saved) as TValue, setDraft: vi.fn(), dirty: true }) }
})

const { TAG_SECTION_LISTS, TagsSection } = await import('./TagsSection')

const settingsWith = (lists: Partial<Lists>): CrmSettings => ({ ...DEFAULT_CRM_SETTINGS, lists: sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, ...lists }) })
const render = (settings: CrmSettings) => renderToStaticMarkup(createElement(TagsSection, { settings, save: () => undefined, notify: () => undefined, roles: [] }))
const tag = (id: string, label: string, extra: Partial<ConfigItem> = {}): ConfigItem => ({ id, label, active: true, ...extra })

// Runs TagsSection's Save and returns the settings it would write.
function saveWith(settings: CrmSettings, draft: Partial<Lists>): { written: CrmSettings; notes: string[] } {
  draftState.draft = { ...Object.fromEntries(TAG_SECTION_LISTS.map(item => [item.name, settings.lists[item.name]])), ...draft }
  let written = settings
  const notes: string[] = []
  const frame = TagsSection({ settings, save: change => { written = change(settings) }, notify: message => notes.push(message), roles: [] }) as ReactElement<{ onSave: () => void; errors: string[] }>
  frame.props.onSave()
  return { written, notes }
}
const errorsWith = (settings: CrmSettings, draft: Partial<Lists>): string[] => {
  draftState.draft = { ...Object.fromEntries(TAG_SECTION_LISTS.map(item => [item.name, settings.lists[item.name]])), ...draft }
  return (TagsSection({ settings, save: () => undefined, notify: () => undefined, roles: [] }) as ReactElement<{ errors: string[] }>).props.errors
}

beforeEach(() => { draftState.draft = null })

describe('TagsSection: 0 items and hidden tags (AC: admin edits the 4 tag lists, incl. hide)', () => {
  it('tag lists start empty (nothing built in)', () => {
    for (const item of TAG_SECTION_LISTS) expect(DEFAULT_CRM_SETTINGS.lists[item.name]).toEqual([])
  })
  it('the server keeps an empty tag list empty (tag lists are optional)', () => {
    const lists = sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, leadTags: [], dealTags: [] })
    expect(lists.leadTags).toEqual([])
    expect(lists.dealTags).toEqual([])
  })
  it('0 items in every tag list is not a validation error (else the section can never be saved on a fresh install)', () => {
    expect(errorsWith(DEFAULT_CRM_SETTINGS, {})).toEqual([])
    expect(render(DEFAULT_CRM_SETTINGS)).not.toContain('keep at least one item shown')
  })
  it('adding tags to one list only, leaving the other three empty, can be saved', () => {
    const settings = settingsWith({})
    expect(errorsWith(settings, { leadTags: [tag('c-vip001', 'VIP')] })).toEqual([])
  })
  it('hiding every tag of a list is allowed (the server allows it for tag lists)', () => {
    const settings = settingsWith({ leadTags: [tag('c-vip001', 'VIP', { active: false })], unitTags: [tag('c-u00001', 'Corner')], dealTags: [tag('c-d00001', 'Hot')], customerTags: [tag('c-c00001', 'NRI')] })
    expect(settings.lists.leadTags).toEqual([{ id: 'c-vip001', label: 'VIP', active: false }])
    expect(errorsWith(settings, {})).toEqual([])
  })
})

describe('TagsSection: label, colour, order', () => {
  it('a duplicate label in one list is an error, case and spaces ignored', () => {
    const errors = errorsWith(settingsWith({}), { leadTags: [tag('c-a00001', 'VIP'), tag('c-b00001', ' vip ')] })
    expect(errors).toContain('Lead tags: names must be different')
  })
  it('the same label in two different tag lists is fine', () => {
    const errors = errorsWith(settingsWith({}), { leadTags: [tag('c-a00001', 'VIP')], dealTags: [tag('c-b00001', 'VIP')], unitTags: [tag('c-c00001', 'X')], customerTags: [tag('c-d00001', 'Y')] })
    expect(errors.filter(error => error.includes('different'))).toEqual([])
  })
  it('a blank label is an error', () => {
    expect(errorsWith(settingsWith({}), { dealTags: [tag('c-a00001', '  ')] })).toContain('Deal tags: every item needs a name')
  })
  it('a non-palette colour is dropped on save, and a chip with one shows gray', () => {
    const settings = settingsWith({})
    const { written } = saveWith(settings, { leadTags: [tag('c-a00001', 'VIP', { color: '#ff0000' }), tag('c-b00001', 'Hot', { color: 'red' })] })
    expect(written.lists.leadTags).toEqual([{ id: 'c-a00001', label: 'VIP', active: true }, { id: 'c-b00001', label: 'Hot', active: true, color: 'red' }])
    const html = renderToStaticMarkup(createElement(TagChips, { ids: ['c-a00001'], items: [tag('c-a00001', 'VIP', { color: '#ff0000' })] }))
    expect(html).toContain('c-gray')
    expect(html).not.toContain('#ff0000')
  })
  it('the saved order is the order the admin left', () => {
    const { written } = saveWith(settingsWith({}), { dealTags: [tag('c-b00001', 'B'), tag('c-a00001', 'A'), tag('c-c00001', 'C')] })
    expect(written.lists.dealTags.map(item => item.id)).toEqual(['c-b00001', 'c-a00001', 'c-c00001'])
  })
})

describe('TagsSection: save', () => {
  it('keeps every non-tag list and the untouched tag lists', () => {
    const settings = settingsWith({ unitTags: [tag('c-u00001', 'Corner', { color: 'blue' })], customerTags: [tag('c-c00001', 'NRI')], channelPartners: [tag('c-p00001', 'Acme')] })
    const { written, notes } = saveWith(settings, { leadTags: [tag('c-vip001', 'VIP', { color: 'pink' })] })
    expect(written.lists.leadTags).toEqual([{ id: 'c-vip001', label: 'VIP', active: true, color: 'pink' }])
    expect(written.lists.unitTags).toEqual(settings.lists.unitTags)
    expect(written.lists.customerTags).toEqual(settings.lists.customerTags)
    expect(written.lists.dealTags).toEqual([])
    for (const name of Object.keys(settings.lists) as (keyof Lists)[]) if (!TAG_SECTION_LISTS.some(item => item.name === name)) expect(written.lists[name]).toEqual(settings.lists[name])
    expect(notes).toEqual(['Saved'])
  })
  it('keeps the rest of the settings (not just lists)', () => {
    const settings = settingsWith({})
    const { written } = saveWith(settings, { leadTags: [tag('c-vip001', 'VIP')] })
    const { lists: _a, ...restBefore } = settings
    const { lists: _b, ...restAfter } = written
    expect(restAfter).toEqual(restBefore)
  })
  it('saving an emptied tag list writes it empty, not the defaults of another list', () => {
    const settings = settingsWith({ leadTags: [tag('c-vip001', 'VIP')] })
    expect(saveWith(settings, { leadTags: [] }).written.lists.leadTags).toEqual([])
  })
})

describe('deleting a tag that records still use', () => {
  it('is allowed by the list sanitiser; the chip then shows the raw id in gray', () => {
    const before = settingsWith({ leadTags: [tag('c-vip001', 'VIP', { color: 'pink' }), tag('c-hot001', 'Hot', { color: 'red' })] })
    const { written } = saveWith(before, { leadTags: [tag('c-hot001', 'Hot', { color: 'red' })] })
    expect(written.lists.leadTags.map(item => item.id)).toEqual(['c-hot001'])
    const html = renderToStaticMarkup(createElement(TagChips, { ids: ['c-vip001', 'c-hot001'], items: written.lists.leadTags }))
    expect(html).toContain('c-vip001')
    expect(html).toContain('c-gray')
    expect(html).toContain('Hot')
    expect(html).toContain('c-red')
  })
  it('a hidden (not deleted) tag still shows its label and colour on rows that carry it', () => {
    const html = renderToStaticMarkup(createElement(TagChips, { ids: ['c-vip001'], items: [tag('c-vip001', 'VIP', { color: 'pink', active: false })] }))
    expect(html).toContain('VIP')
    expect(html).toContain('c-pink')
    expect(html).not.toContain('c-vip001')
  })
  it('no ids renders nothing', () => {
    expect(renderToStaticMarkup(createElement(TagChips, { ids: [], items: [tag('c-vip001', 'VIP')] }))).toBe('')
  })
})

// TagFilter has no hooks, so calling it returns its element tree; the checkboxes' onChange can be fired directly.
type Props = { type?: string; onChange?: () => void; checked?: boolean; children?: ReactNode }
function checkboxes(node: ReactNode): { label: string; checked: boolean; fire: () => void }[] {
  if (!isValidElement<Props>(node)) return Array.isArray(node) ? node.flatMap(checkboxes) : []
  const kids = ([] as ReactNode[]).concat(node.props.children ?? [])
  const input = kids.find(kid => isValidElement<Props>(kid) && kid.props.type === 'checkbox') as ReactElement<Props> | undefined
  if (input) return [{ label: String(kids.filter(kid => typeof kid === 'string').join('')), checked: Boolean(input.props.checked), fire: () => input.props.onChange?.() }]
  return kids.flatMap(checkboxes)
}

describe('TagFilter', () => {
  const items = [tag('c-a00001', 'Alpha'), tag('c-b00001', 'Beta'), tag('c-h00001', 'Hidden', { active: false })]
  it('with no tags at all shows only its label, no checkboxes', () => {
    const tree = TagFilter({ label: 'Tags', items: [], value: '', onChange: () => undefined })
    expect(checkboxes(tree)).toEqual([])
    expect(renderToStaticMarkup(createElement(TagFilter, { label: 'Tags', items: [], value: '', onChange: () => undefined }))).toContain('Tags')
  })
  it('with every tag hidden shows no checkboxes', () => {
    expect(checkboxes(TagFilter({ label: 'Tags', items: items.map(item => ({ ...item, active: false })), value: '', onChange: () => undefined }))).toEqual([])
  })
  it('ticking adds the id, joined with |; unticking removes it', () => {
    const changes: string[] = []
    const boxes = checkboxes(TagFilter({ label: 'Tags', items, value: 'c-a00001', onChange: value => changes.push(value) }))
    expect(boxes.map(box => [box.label, box.checked])).toEqual([['Alpha', true], ['Beta', false]])
    boxes[1].fire()
    boxes[0].fire()
    expect(changes).toEqual(['c-a00001|c-b00001', ''])
  })
  it('ignores empty segments in the value', () => {
    const changes: string[] = []
    const boxes = checkboxes(TagFilter({ label: 'Tags', items, value: '|c-a00001||', onChange: value => changes.push(value) }))
    expect(boxes[0].checked).toBe(true)
    boxes[1].fire()
    expect(changes).toEqual(['c-a00001|c-b00001'])
  })
  it('a picked tag that was hidden later still shows as a ticked checkbox so it can be unticked', () => {
    // Decided: a stale pick stays visible (ticked) so the user can clear it.
    const boxes = checkboxes(TagFilter({ label: 'Tags', items, value: 'c-h00001', onChange: () => undefined }))
    expect(boxes.map(box => box.label)).toEqual(['Alpha', 'Beta', 'Hidden'])
    const def = { id: 'tags', type: 'multiselect' } as never
    expect(matchesCustomFilters({ custom: { tags: ['c-a00001'] } }, [def], { tags: 'c-h00001' })).toBe(false)
  })
})

describe('tag filter "has any of" combined with other filters', () => {
  const defs = [{ id: 'tags', type: 'multiselect' }, { id: 'tier', type: 'select' }, { id: 'due', type: 'date' }] as never[]
  const row = { custom: { tags: ['c-a00001', 'c-c00001'], tier: 'c-gold01', due: '2026-03-10' } }
  it('all filters must hold (AND across fields, OR within the tag pick)', () => {
    expect(matchesCustomFilters(row, defs, { tags: 'c-b00001|c-c00001', tier: 'c-gold01', 'due:from': '2026-03-01' })).toBe(true)
    expect(matchesCustomFilters(row, defs, { tags: 'c-b00001|c-c00001', tier: 'c-silv01' })).toBe(false)
    expect(matchesCustomFilters(row, defs, { tags: 'c-b00001', tier: 'c-gold01' })).toBe(false)
    expect(matchesCustomFilters(row, defs, { tags: 'c-a00001', 'due:to': '2026-03-01' })).toBe(false)
  })
  it('an empty pick does not filter; a row with no custom, null custom or non-array tags fails a non-empty pick', () => {
    expect(matchesCustomFilters({}, defs, { tags: '' })).toBe(true)
    for (const bad of [{}, { custom: null }, { custom: { tags: 'c-a00001' } }, { custom: { tags: null } }]) expect(matchesCustomFilters(bad, defs, { tags: 'c-a00001' })).toBe(false)
  })
})
