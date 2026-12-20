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
vi.mock('firebase/storage', () => ({ ref: vi.fn(), uploadBytes: vi.fn() }))
vi.mock('../../firebase', () => ({ storage: {} }))

const { VillaTypesSection, newTypeId } = await import('./VillaTypesSection')
const { sanitizeVillaTypes, typesFromFar, MAX_VILLA_TYPES } = await import('../../../functions/src/crm/villaTypesLib')

// useState order inside VillaTypesSection: useDraft(draft, revision), error, busy, open.
const DRAFT = 0, OPEN = 4, REMOVING = 5
const STORAGE_RULE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/

const many = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `t${i}`, label: `Type ${i}` }))
const render = (villaTypes: unknown[], rates: unknown = null) => renderToStaticMarkup(createElement(VillaTypesSection, { settings: { villaTypes } as never, save: () => {}, notify: () => {}, roles: [], rates: rates as never }))

function call(villaTypes: unknown[], rates: unknown = null, open = '', removing = '') {
  hooks = { calls: 0, overrides: { [OPEN]: open, [REMOVING]: removing }, setters: {} }
  const save = vi.fn(), notify = vi.fn()
  try {
    const tree = (VillaTypesSection as (props: unknown) => ReactElement)({ settings: { villaTypes }, save, notify, roles: [], rates })
    return { tree, save, notify, setDraft: hooks.setters[DRAFT] }
  } finally {
    hooks = null
  }
}
const textOf = (node: ReactNode): string => {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children)
  return ''
}
const findButton = (node: ReactNode, label: string): ReactElement<{ onClick: () => void; disabled?: boolean }> | null => {
  if (Array.isArray(node)) { for (const child of node) { const hit = findButton(child, label); if (hit) return hit } return null }
  if (!isValidElement(node)) return null
  const props = node.props as { children?: ReactNode }
  if (node.type === 'button' && textOf(props.children).trim() === label) return node as never
  return findButton(props.children, label)
}
const click = (tree: ReactElement, label: string) => {
  const button = findButton(tree, label)
  if (!button) throw new Error(`no button "${label}"`)
  button.props.onClick()
}

describe('D1.1 newTypeId edge cases', () => {
  it('falls back to "type" for symbol-only, Hindi-only and emoji-only names', () => {
    for (const label of ['!!!', '@#$%^&*', 'भूतल', '🏠🏡', '   ', '']) expect(newTypeId(label, [])).toBe('type')
  })
  it('keeps the ASCII part of a mixed name', () => {
    expect(newTypeId('तीन 3BHK पूर्व', [])).toBe('3BHK')
  })
  it('caps names longer than 40 chars and the id matches storage.rules', () => {
    const id = newTypeId('A'.repeat(100), [])
    expect(id.length).toBeLessThanOrEqual(40)
    expect(id).toMatch(STORAGE_RULE_ID)
  })
  it('gives the second type with the same name a unique id', () => {
    const first = newTypeId('3BHK East', [])
    const second = newTypeId('3BHK  East!', [first])
    expect(second).not.toBe(first)
    expect(second).toMatch(STORAGE_RULE_ID)
  })
  it('skips every id that already exists, including long ones at the 40-char limit', () => {
    expect(newTypeId('Villa type', ['Villa-type', 'Villa-type-2', 'Villa-type-3'])).toBe('Villa-type-4')
    const long = 'B'.repeat(60)
    const taken: string[] = []
    for (let i = 0; i < 120; i++) taken.push(newTypeId(long, taken))
    expect(new Set(taken).size).toBe(120)
    for (const id of taken) expect(id).toMatch(STORAGE_RULE_ID)
  })
  it('"type" fallback collides safely too', () => {
    expect(newTypeId('!!!', ['type'])).toBe('type-2')
  })
})

describe('D1.1 create, edit, hide', () => {
  it('"Add villa type" adds an active blank type with a fresh valid id, even when "Villa-type" exists', () => {
    const { tree, setDraft } = call([{ id: 'Villa-type', label: 'Old' }])
    click(tree, 'Add villa type')
    const next = setDraft.mock.calls[0][0] as { id: string; active: boolean }[]
    expect(next).toHaveLength(2)
    expect(next[1]).toMatchObject({ id: 'Villa-type-2', active: true })
    expect(next[1].id).toMatch(STORAGE_RULE_ID)
  })
  it('the open editor shows specs, areas, price basis, hide toggle and floor-plan upload limited to the allowed types', () => {
    const types = sanitizeVillaTypes([{ id: 'v3', label: '3BHK', bua: 2000, floorPlans: [{ label: 'Ground', path: 'villa-types/v3/a-g.png' }, { label: 'First', path: 'villa-types/v3/b-f.pdf' }] }])
    const { tree } = call(types, null, 'v3')
    const html = renderToStaticMarkup(tree)
    for (const text of ['Built-up area', 'Carpet area', 'Plot area', 'Price basis', 'Base rate', 'Construction rate', 'Specifications', 'Active', 'Upload floor plan', 'Delete villa type'])
      expect(html).toContain(text)
    expect(html).toContain('accept="image/png,image/jpeg,image/webp,application/pdf"')
    expect(html).toContain('value="Ground"')
    expect(html).toContain('value="First"')
    expect(html).toMatch(/PDF · b-f\.pdf/)
  })
})

describe('D1.1 save and the 50-type cap', () => {
  it('the saved value is the sanitized draft', () => {
    const { tree, save } = call([{ id: 'v1', label: '  Name  ', bua: -5, floorPlans: [{ label: 'x', path: 'villa-types/OTHER/a.png' }] }])
    const onSave = (tree.props as { onSave: () => void }).onSave
    onSave()
    const updater = save.mock.calls[0][0] as (current: Record<string, unknown>) => { villaTypes: unknown }
    const out = updater({ other: 1 })
    expect(out).toMatchObject({ other: 1 })
    expect(sanitizeVillaTypes(out.villaTypes)).toEqual(out.villaTypes)
    expect(out.villaTypes).toEqual([expect.objectContaining({ id: 'v1', label: 'Name', bua: 0, floorPlans: [] })])
  })
  it('disables "Add villa type" at exactly 50 and enables it at 49', () => {
    expect(findButton(call(many(MAX_VILLA_TYPES)).tree, 'Add villa type')?.props.disabled).toBe(true)
    expect(findButton(call(many(MAX_VILLA_TYPES - 1)).tree, 'Add villa type')?.props.disabled).toBe(false)
  })
  it('more than 50 types shows the cap error and blocks Save; 50 does not', () => {
    const over = (call(many(MAX_VILLA_TYPES + 1)).tree.props as { errors: string[] }).errors
    expect(over).toContain(`At most ${MAX_VILLA_TYPES} villa types`)
    const at = (call(many(MAX_VILLA_TYPES)).tree.props as { errors: string[] }).errors
    expect(at).not.toContain(`At most ${MAX_VILLA_TYPES} villa types`)
  })
  it('a blank name blocks Save', () => {
    const errors = (call([{ id: 'v1', label: '   ', config: '', bua: 0, carpet: 0, specs: [], floorPlans: [], priceBasis: {}, active: true }]).tree.props as { errors: string[] }).errors
    expect(errors).toContain('Every villa type needs a name')
  })
  it('even if called, the save never stores more than 50 types', () => {
    const { tree, save } = call(many(MAX_VILLA_TYPES + 5))
    ;(tree.props as { onSave: () => void }).onSave()
    const out = (save.mock.calls[0][0] as (current: object) => { villaTypes: unknown[] })({})
    expect(out.villaTypes).toHaveLength(MAX_VILLA_TYPES)
  })
})

describe('D1.1 "Start from rate card"', () => {
  it('is disabled with no rates', () => {
    expect(findButton(call([]).tree, 'Start from rate card')?.props.disabled).toBe(true)
    expect(render([], null)).toMatch(/<button[^>]*disabled=""[^>]*>Start from rate card/)
  })
  it('an empty far adds nothing and says so', () => {
    for (const rates of [{ far: [], sizes: [] }, { sizes: [] }, {}]) {
      const { tree, setDraft, notify } = call([], rates)
      click(tree, 'Start from rate card')
      expect(setDraft).toHaveBeenCalledWith([])
      expect(notify).toHaveBeenCalledWith('Nothing new in the rate card')
    }
  })
  it('adds the typesFromFar drafts when nothing exists', () => {
    const rates = { far: [{ dimension: '40x60', facing: 'East', bua: 2400 }, { dimension: '40x60', facing: 'West', bua: 2400 }], sizes: [{ dimension: '40x60', plotArea: 2400 }] }
    const { tree, setDraft, notify } = call([], rates)
    click(tree, 'Start from rate card')
    expect(setDraft.mock.calls[0][0]).toEqual(typesFromFar(rates))
    expect(notify).toHaveBeenCalledWith('Added 2 from the rate card')
  })
  it('adds only drafts whose ids are new and keeps existing types untouched', () => {
    const rates = { far: [{ dimension: '40x60', facing: 'East', bua: 2400 }, { dimension: '30x50', facing: 'North', bua: 1800 }] }
    const existing = sanitizeVillaTypes([{ id: '40x60-East', label: 'Edited by admin', bua: 9999 }])
    const { tree, setDraft, notify } = call(existing, rates)
    click(tree, 'Start from rate card')
    const next = setDraft.mock.calls[0][0] as { id: string; label: string; bua: number }[]
    expect(next.map(type => type.id)).toEqual(['40x60-East', '30x50-North'])
    expect(next[0]).toMatchObject({ label: 'Edited by admin', bua: 9999 })
    expect(new Set(next.map(type => type.id)).size).toBe(next.length)
    expect(notify).toHaveBeenCalledWith('Added 1 from the rate card')
  })
  it('all drafts already present adds nothing', () => {
    const rates = { far: [{ dimension: '40x60', facing: 'East', bua: 2400 }] }
    const { tree, setDraft, notify } = call(typesFromFar(rates), rates)
    click(tree, 'Start from rate card')
    expect((setDraft.mock.calls[0][0] as unknown[]).length).toBe(1)
    expect(notify).toHaveBeenCalledWith('Nothing new in the rate card')
  })
  it('rate-card drafts have storage-safe ids and pass sanitizeVillaTypes, even with Hindi or empty dimensions', () => {
    const rates = { far: [{ dimension: 'भूतल', facing: '', bua: 1 }, { dimension: '', facing: '', bua: 1 }, { dimension: 'X'.repeat(80), facing: 'East', bua: 1 }] }
    const drafts = typesFromFar(rates)
    for (const type of drafts) expect(type.id).toMatch(STORAGE_RULE_ID)
    expect(sanitizeVillaTypes(drafts)).toEqual(drafts)
  })
  it('importing past the cap is caught by the cap error before Save', () => {
    const rates = { far: [{ dimension: 'A', facing: 'B', bua: 1 }, { dimension: 'C', facing: 'D', bua: 1 }] }
    const { tree, setDraft } = call(many(MAX_VILLA_TYPES - 1), rates)
    click(tree, 'Start from rate card')
    const next = setDraft.mock.calls[0][0] as unknown[]
    const errors = (call(next).tree.props as { errors: string[] }).errors
    expect(next.length > MAX_VILLA_TYPES ? errors : []).toEqual(next.length > MAX_VILLA_TYPES ? [`At most ${MAX_VILLA_TYPES} villa types`] : [])
  })
})

const findProps = (node: ReactNode, title: string): { onConfirm: () => void; onCancel: () => void } | null => {
  if (Array.isArray(node)) { for (const child of node) { const hit = findProps(child, title); if (hit) return hit } return null }
  if (!isValidElement(node)) return null
  const props = node.props as { children?: ReactNode; title?: string; onConfirm?: () => void; onCancel?: () => void }
  if (props.title === title && props.onConfirm) return props as never
  return findProps(props.children, title)
}

describe('D1.1 delete a type that villas use', () => {
  const types = () => sanitizeVillaTypes([{ id: 'v3', label: 'Used' }, { id: 'v4', label: 'Other' }])
  it('"Delete villa type" asks first and does not touch the draft', () => {
    const { tree, setDraft } = call(types(), null, 'v3')
    click(tree, 'Delete villa type')
    expect(setDraft).not.toHaveBeenCalled()
  })
  it('confirming removes the type from the draft; cancelling keeps it', () => {
    const { tree, setDraft } = call(types(), null, 'v3', 'v3')
    findProps(tree, 'Delete this villa type?')!.onCancel()
    expect(setDraft).not.toHaveBeenCalled()
    findProps(tree, 'Delete this villa type?')!.onConfirm()
    expect(setDraft).toHaveBeenCalledWith([expect.objectContaining({ id: 'v4' })])
  })
})
