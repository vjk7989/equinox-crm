import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Edge cases for PX3, PX4, PX5, PX6 (client) and PX8. Sections are walked as plain functions with useDraft replaced.
const state = vi.hoisted(() => ({ draft: undefined as unknown }))
vi.mock('../pages/crmSettings/section', async original => ({
  ...(await original<typeof import('../pages/crmSettings/section')>()),
  useDraft: (saved: unknown) => ({ draft: state.draft ?? saved, setDraft: (value: unknown) => { state.draft = value }, dirty: true }),
}))
vi.mock('./publicLogin', () => ({ publishSupportContact: vi.fn(async () => true) }))
vi.mock('../firebase', () => ({ functions: {}, db: {} }))
const callable = vi.hoisted(() => ({ impl: (async () => ({ data: {} })) as (data: unknown) => Promise<unknown> }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn(() => (data: unknown) => callable.impl(data)) }))

const { DEFAULT_FOLLOW_UP_WINDOW, sanitizeFollowUpWindow, sanitizeScheduling } = await import('../../functions/src/crm/schedulingLib')
const { staggerDue } = await import('../../functions/src/crm/leadTriggersLib')
const { DEFAULT_ASSIGN, sanitizeAssign } = await import('../../functions/src/crm/assignLib')
const { DEFAULT_CRM_SETTINGS, DEFAULT_LEAD_VIEWS, sanitizeCrmSettings, sanitizeLeadViews } = await import('./crmSettings')
type CrmSettings = import('./crmSettings').CrmSettings
const { missingVisitFields, sanitizeForms } = await import('./formSettings')
const quality = await import('./leadQuality')
// @ts-expect-error plain .mjs report script without types
const script = await import('../../scripts/report/lead-quality.mjs')
const { buildLeadViewContext, matchesLeadView, visibleLeadViews } = await import('./leadViews')
const { findMergeCandidates, mergeLeads, mergePreview } = await import('./mergeLeadsClient')
const { SystemSection } = await import('../pages/crmSettings/SystemSection')
const { SchedulingSection } = await import('../pages/crmSettings/SchedulingSection')
const { AssignmentSection } = await import('../pages/crmSettings/AssignmentSection')
const { FormsSection } = await import('../pages/crmSettings/FormsSection')

type AnyProps = Record<string, unknown> & { children?: ReactNode }
// Components that hold their own state are left unwalked; none of the PX controls live inside them.
const OPAQUE = new Set(['VisitStatusEditor'])
function walk(node: ReactNode): ReactElement<AnyProps>[] {
  if (Array.isArray(node)) return node.flatMap(walk)
  if (!isValidElement(node)) return []
  const element = node as ReactElement<AnyProps>
  if (typeof element.type === 'function') {
    if (OPAQUE.has((element.type as { name: string }).name)) return [element]
    return walk((element.type as (props: AnyProps) => ReactNode)(element.props))
  }
  return [element, ...walk(element.props.children)]
}
const text = (node: ReactElement<AnyProps>): string => [node.props.children].flat(5).map(child => (typeof child === 'string' || typeof child === 'number' ? String(child) : isValidElement(child) ? text(child as ReactElement<AnyProps>) : '')).join('')
const inputBySpan = (nodes: ReactElement<AnyProps>[], span: string) => {
  const label = nodes.find(node => node.type === 'label' && walk(node.props.children).some(child => child.type === 'span' && text(child) === span))
  if (!label) throw new Error(`no field ${span}`)
  return walk(label.props.children).find(node => node.type === 'input')!
}
const checkboxByText = (nodes: ReactElement<AnyProps>[], name: string) => nodes.filter(node => node.type === 'label' && text(node) === name).map(label => walk(label.props.children).find(node => node.type === 'input')!)
const change = (node: ReactElement<AnyProps>, value: string | boolean) => (node.props.onChange as (event: unknown) => void)({ target: { value, checked: value } })
const saveButton = (nodes: ReactElement<AnyProps>[]) => nodes.find(node => node.type === 'button' && text(node) === 'Save')!
const errorsOf = (nodes: ReactElement<AnyProps>[]) => nodes.filter(node => node.props.role === 'alert').map(text)
const roles = [{ id: 'executive', label: 'Executive' }, { id: 'manager', label: 'Manager' }]

// Renders a section, lets `edit` change inputs, and returns the change function its Save would apply (or null when Save is disabled).
type Section = (props: never) => ReactNode
function sectionSave(section: Section, settings: CrmSettings, edit: (render: () => ReactElement<AnyProps>[]) => void = () => {}) {
  let change: ((current: CrmSettings) => CrmSettings) | null = null
  const props = { settings, roles, notify: vi.fn(), save: (update: (current: CrmSettings) => CrmSettings) => { change = update } }
  const render = () => walk((section as unknown as (props: unknown) => ReactNode)(props))
  edit(render)
  const nodes = render()
  const button = saveButton(nodes)
  if (button.props.disabled) return { change: null, errors: errorsOf(nodes) }
  ;(button.props.onClick as () => void)()
  return { change: change as ((current: CrmSettings) => CrmSettings) | null, errors: errorsOf(nodes) }
}
const withWindow = (window: { startHour: number; endHour: number; slotMinutes: number }): CrmSettings => ({ ...DEFAULT_CRM_SETTINGS, scheduling: { ...DEFAULT_CRM_SETTINGS.scheduling, followUpWindow: window } })
const editWindow = (values: Partial<Record<'Start hour (0-23)' | 'End hour (1-24)' | 'Slot length (minutes)', string>>) => (render: () => ReactElement<AnyProps>[]) => {
  for (const [span, value] of Object.entries(values)) change(inputBySpan(render(), span), value)
}

beforeEach(() => { state.draft = undefined })

describe('PX4 sanitizeFollowUpWindow boundaries', () => {
  const ok = (startHour: number, endHour: number, slotMinutes: number) => expect(sanitizeFollowUpWindow({ startHour, endHour, slotMinutes })).toEqual({ startHour, endHour, slotMinutes })
  const rejected = (raw: unknown) => expect(sanitizeFollowUpWindow(raw)).toEqual(DEFAULT_FOLLOW_UP_WINDOW)

  it('accepts the widest window 0-24 and the edges of each range', () => {
    ok(0, 24, 30)
    ok(23, 24, 60)
    ok(0, 1, 5)
    ok(8, 20, 240)
  })
  it('rejects start equal to end and start after end', () => {
    rejected({ startHour: 10, endHour: 10, slotMinutes: 20 })
    rejected({ startHour: 18, endHour: 10, slotMinutes: 20 })
  })
  it('rejects hours just outside 0-23 / 1-24', () => {
    rejected({ startHour: -1, endHour: 18, slotMinutes: 20 })
    rejected({ startHour: 24, endHour: 24, slotMinutes: 20 })
    rejected({ startHour: 10, endHour: 25, slotMinutes: 20 })
    rejected({ startHour: 0, endHour: 0, slotMinutes: 20 })
  })
  it('rejects fractional hours and fractional slots', () => {
    rejected({ startHour: 9.5, endHour: 18, slotMinutes: 20 })
    rejected({ startHour: 9, endHour: 17.5, slotMinutes: 20 })
    rejected({ startHour: 9, endHour: 18, slotMinutes: 20.5 })
  })
  it('rejects slot 0, negative, below 5, above 240 and above 1440', () => {
    for (const slotMinutes of [0, -20, 4, 241, 1441]) rejected({ startHour: 9, endHour: 18, slotMinutes })
  })
  it('rejects a slot longer than the window, accepts one exactly as long', () => {
    rejected({ startHour: 10, endHour: 11, slotMinutes: 61 })
    ok(10, 11, 60)
  })
  it('rejects strings, NaN, null, arrays and a partial window as a whole', () => {
    rejected({ startHour: '9', endHour: '18', slotMinutes: '20' })
    rejected({ startHour: Number.NaN, endHour: 18, slotMinutes: 20 })
    rejected(null)
    rejected([])
    rejected({ startHour: 8 })
  })
  it('accepts a slot that does not divide 60 and still places tasks inside the window', () => {
    ok(10, 18, 7)
    const window = { startHour: 10, endHour: 18, slotMinutes: 7 }
    // 02:00 IST on a Monday: every lead id is moved into the window, never past its end.
    const early = new Date('2026-12-14T20:30:00Z')
    for (let index = 0; index < 300; index++) {
      const due = staggerDue(early, `L-${index}`, window)
      const ist = new Date(due.getTime() + 330 * 60_000)
      const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes()
      expect(minutes).toBeGreaterThanOrEqual(10 * 60)
      expect(minutes).toBeLessThan(18 * 60)
    }
  })
  it('a stored window survives sanitizeScheduling and sanitizeCrmSettings', () => {
    const window = { startHour: 8, endHour: 20, slotMinutes: 15 }
    expect(sanitizeScheduling({ followUpWindow: window }).followUpWindow).toEqual(window)
    expect(sanitizeCrmSettings({ scheduling: { followUpWindow: window } }).scheduling.followUpWindow).toEqual(window)
    expect(sanitizeCrmSettings({}).scheduling.followUpWindow).toEqual(DEFAULT_FOLLOW_UP_WINDOW)
  })
})

describe('PX4 System section window editor', () => {
  const stored = { startHour: 8, endHour: 20, slotMinutes: 30 }

  it('saves an edited window into scheduling.followUpWindow and keeps the other scheduling fields', () => {
    const settings = withWindow(stored)
    const { change } = sectionSave(SystemSection, settings, editWindow({ 'Start hour (0-23)': '9', 'End hour (1-24)': '17', 'Slot length (minutes)': '15' }))
    const next = change!(settings)
    expect(next.scheduling.followUpWindow).toEqual({ startHour: 9, endHour: 17, slotMinutes: 15 })
    expect(next.scheduling.kinds).toEqual(settings.scheduling.kinds)
    expect(next.scheduling.minMinutes).toBe(settings.scheduling.minMinutes)
  })
  it.each([
    ['start equal to end', { 'Start hour (0-23)': '12', 'End hour (1-24)': '12' }],
    ['start after end', { 'Start hour (0-23)': '19', 'End hour (1-24)': '9' }],
    ['start 24', { 'Start hour (0-23)': '24', 'End hour (1-24)': '24' }],
    ['negative start', { 'Start hour (0-23)': '-1' }],
    ['end 25', { 'End hour (1-24)': '25' }],
    ['fractional hour', { 'Start hour (0-23)': '9.5' }],
    ['slot 0', { 'Slot length (minutes)': '0' }],
    ['negative slot', { 'Slot length (minutes)': '-15' }],
    ['slot 1441', { 'Slot length (minutes)': '1441' }],
    ['slot longer than the window', { 'Start hour (0-23)': '10', 'End hour (1-24)': '11', 'Slot length (minutes)': '90' }],
    ['blank slot', { 'Slot length (minutes)': '' }],
    ['blank end', { 'End hour (1-24)': '' }],
    ['letters', { 'Start hour (0-23)': 'ten' }],
  ] as const)('blocks Save and shows the window error for %s', (_name, values) => {
    const { change, errors } = sectionSave(SystemSection, withWindow(stored), editWindow(values))
    expect(change).toBeNull()
    expect(errors[0]).toMatch(/^Follow-up window/)
  })
  // Bug: SystemSection.tsx:12-13 reads Number('') as 0, so a cleared start hour saves as midnight without an error.
  // Fix: treat a blank (trimmed) hour or slot as invalid before Number(), e.g. `draft.startHour.trim() !== '' && ...` in windowOk.
  it('blocks Save when the start hour is cleared (blank is not midnight)', () => {
    const { change, errors } = sectionSave(SystemSection, withWindow(stored), editWindow({ 'Start hour (0-23)': '' }))
    expect(change).toBeNull()
    expect(errors[0]).toMatch(/^Follow-up window/)
  })
  it('accepts a slot of 7 minutes (does not divide 60) without an error', () => {
    const settings = withWindow(stored)
    const { change } = sectionSave(SystemSection, settings, editWindow({ 'Slot length (minutes)': '7' }))
    expect(change!(settings).scheduling.followUpWindow).toEqual({ ...stored, slotMinutes: 7 })
  })
})

describe('PX4 saving Scheduling and System in either order never loses the window', () => {
  const stored = { startHour: 8, endHour: 20, slotMinutes: 30 }
  const edited = { startHour: 9, endHour: 17, slotMinutes: 15 }
  const changes = (settings: CrmSettings) => {
    const system = sectionSave(SystemSection, settings, editWindow({ 'Start hour (0-23)': '9', 'End hour (1-24)': '17', 'Slot length (minutes)': '15' })).change!
    state.draft = undefined
    const scheduling = sectionSave(SchedulingSection, settings).change!
    return { system, scheduling }
  }

  it('Scheduling alone keeps the stored window', () => {
    const settings = withWindow(stored)
    expect(sectionSave(SchedulingSection, settings).change!(settings).scheduling.followUpWindow).toEqual(stored)
  })
  it('System then Scheduling keeps the edited window', () => {
    const settings = withWindow(stored)
    const { system, scheduling } = changes(settings)
    expect(scheduling(system(settings)).scheduling.followUpWindow).toEqual(edited)
  })
  it('Scheduling then System keeps the edited window', () => {
    const settings = withWindow(stored)
    const { system, scheduling } = changes(settings)
    expect(system(scheduling(settings)).scheduling.followUpWindow).toEqual(edited)
  })
  it('System saved twice (unchanged) is stable', () => {
    const settings = withWindow(stored)
    const once = sectionSave(SystemSection, settings).change!(settings)
    state.draft = undefined
    expect(sectionSave(SystemSection, once).change!(once).scheduling.followUpWindow).toEqual(stored)
  })
})

describe('PX5 reclaimOrphans', () => {
  it('defaults to true when missing, null, or not a boolean', () => {
    expect(DEFAULT_ASSIGN.reclaimOrphans).toBe(true)
    expect(sanitizeAssign(undefined).reclaimOrphans).toBe(true)
    expect(sanitizeAssign({}).reclaimOrphans).toBe(true)
    expect(sanitizeAssign({ reclaimOrphans: null }).reclaimOrphans).toBe(true)
    expect(sanitizeAssign({ reclaimOrphans: 'false' }).reclaimOrphans).toBe(true)
    expect(sanitizeAssign({ reclaimOrphans: 0 }).reclaimOrphans).toBe(true)
    expect(sanitizeCrmSettings({}).assignment.reclaimOrphans).toBe(true)
  })
  it('round-trips false and true through sanitizeAssign and sanitizeCrmSettings', () => {
    for (const value of [false, true]) {
      const once = sanitizeAssign({ ...DEFAULT_ASSIGN, reclaimOrphans: value })
      expect(once.reclaimOrphans).toBe(value)
      expect(sanitizeAssign(JSON.parse(JSON.stringify(once)))).toEqual(once)
      expect(sanitizeCrmSettings({ assignment: { reclaimOrphans: value } }).assignment.reclaimOrphans).toBe(value)
    }
  })
  const LABEL = 'Return leads of deactivated users / admin to rotation (checked every 15 minutes)'
  it('the toggle shows the saved value and saving it off writes false without touching other assignment fields', () => {
    const settings = DEFAULT_CRM_SETTINGS
    expect(checkboxByText(walk(AssignmentSection({ settings, roles, notify: vi.fn(), save: vi.fn() })), LABEL)[0].props.checked).toBe(true)
    const { change } = sectionSave(AssignmentSection, settings, render => change_(render, false))
    const next = change!(settings)
    expect(next.assignment).toEqual({ ...settings.assignment, reclaimOrphans: false })
  })
  it('turning it back on saves true', () => {
    const settings = { ...DEFAULT_CRM_SETTINGS, assignment: { ...DEFAULT_CRM_SETTINGS.assignment, reclaimOrphans: false } }
    expect(checkboxByText(walk(AssignmentSection({ settings, roles, notify: vi.fn(), save: vi.fn() })), LABEL)[0].props.checked).toBe(false)
    const { change } = sectionSave(AssignmentSection, settings, render => change_(render, true))
    expect(change!(settings).assignment.reclaimOrphans).toBe(true)
  })
  const change_ = (render: () => ReactElement<AnyProps>[], on: boolean) => change(checkboxByText(render(), LABEL)[0], on)
})

describe('PX3 visitDoneRequires', () => {
  const formsWith = (visitDoneRequires: string[]): CrmSettings => ({ ...DEFAULT_CRM_SETTINGS, forms: { ...DEFAULT_CRM_SETTINGS.forms, visitDoneRequires } })

  it('an empty list is kept (no requirement), a missing list gives the defaults', () => {
    expect(sanitizeForms({ visitDoneRequires: [] }).visitDoneRequires).toEqual([])
    expect(sanitizeForms({}).visitDoneRequires).toEqual(['config', 'budgetRange'])
    expect(sanitizeForms({ visitDoneRequires: 'config' }).visitDoneRequires).toEqual(['config', 'budgetRange'])
    expect(missingVisitFields([], {})).toEqual([])
    expect(missingVisitFields([], undefined)).toEqual([])
  })
  it('keeps unknown but well-formed keys, drops malformed ones and duplicates', () => {
    expect(sanitizeForms({ visitDoneRequires: ['config', 'legacyField', 'config', 'bad key', '', 7, null, '9lives', 'custom.mood'] }).visitDoneRequires).toEqual(['config', 'legacyField'])
  })
  it('the picker lists an unknown saved key, checked, and saving keeps it', () => {
    const settings = formsWith(['config', 'legacyField'])
    const nodes = walk(FormsSection({ settings, roles, notify: vi.fn(), save: vi.fn() }))
    expect(checkboxByText(nodes, 'legacyField').map(node => node.props.checked)).toEqual([true])
    const { change } = sectionSave(FormsSection, settings)
    expect(change!(settings).forms.visitDoneRequires).toEqual(['config', 'legacyField'])
  })
  it('unchecking every box saves an empty list, not the defaults', () => {
    const settings = formsWith(['config', 'budgetRange'])
    const saved = sectionSave(FormsSection, settings, render => {
      change(checkboxByText(render(), 'Config')[0], false)
      change(checkboxByText(render(), 'Budget range')[0], false)
    })
    expect(saved.change!(settings).forms.visitDoneRequires).toEqual([])
  })
  it('checking a box that is already on does not duplicate it', () => {
    const settings = formsWith(['config'])
    const saved = sectionSave(FormsSection, settings, render => change(checkboxByText(render(), 'Config')[0], true))
    expect(saved.change!(settings).forms.visitDoneRequires).toEqual(['config'])
  })
  it('locked lead fields are not offered in the picker', () => {
    const nodes = walk(FormsSection({ settings: formsWith([]), roles, notify: vi.fn(), save: vi.fn() }))
    const details = nodes.find(node => node.type === 'details' && /Required when a visit is marked done/.test(text(node)))!
    const labels = walk(details.props.children).filter(node => node.type === 'label').map(text)
    expect(labels).toContain('Budget range')
    expect(labels).not.toContain('Name')
    expect(labels).not.toContain('Phone')
    expect(labels).not.toContain('Assigned to')
  })
  it('budgetRange is satisfied by a positive numeric budget (number or numeric string)', () => {
    expect(missingVisitFields(['config', 'budgetRange'], { config: '3 BHK', budget: 5_000_000 })).toEqual([])
    expect(missingVisitFields(['budgetRange'], { budget: '7500000' })).toEqual([])
    expect(missingVisitFields(['budgetRange'], { budgetRange: '1-1.5 Cr', budget: 0 })).toEqual([])
  })
  it('budgetRange is still missing when budget is 0, negative, blank or not a number', () => {
    for (const budget of [0, -1, '', '0', 'abc', null, undefined]) expect(missingVisitFields(['budgetRange'], { budget })).toEqual(['budgetRange'])
    expect(missingVisitFields(['budgetRange'], { budgetRange: '   ' })).toEqual(['budgetRange'])
  })
  // Bug: formSettings.ts:85 treats budget 0 as filled, but intake writes budget: 0 for "unknown" (googleAdsLead.ts:64), so
  // requiring Budget never blocks Completed. Fix: in missingVisitFields, `if (key === 'budget') return !(Number(value) > 0)`.
  it('requiring Budget blocks when the lead has the intake default budget 0', () => {
    expect(missingVisitFields(['budget'], { budget: 0 })).toEqual(['budget'])
  })
})

describe('PX8 leadQuality port matches the .mjs report', () => {
  const fixture: Record<string, unknown>[] = [
    { id: 'p1', name: 'Ravi Kumar', phone: '+91 98765 43210', email: 'ravi@gmail.com' },
    { id: 'p2', name: 'R K', phone: '098765-43210', email: 'RAVI@gmail.com' },
    { id: 'p3', name: 'Someone', phoneKey: '9876543210' },
    { id: 'p4', name: 'Meena', phone: '' },
    { id: 'p5', name: 'meena.', phone: '   ' },
    { id: 'p6', name: 'Meena', phone: '9000000001' },
    { id: 'p7', name: '12345', phone: '9000000002', email: 'x@gmial.com' },
    { id: 'p8', name: '😀', phone: '9000000003', email: 'y@gmail.con' },
    { id: 'p9', name: 'राजेश कुमार', phone: '9000000004', email: 'z@yahoo.co.in' },
    { id: 'p10', name: 'ಸುರೇಶ್', phone: '9000000005', email: 'w@hotmial.com' },
    { id: 'p11', name: 'Archived Twin', phone: '9000000004', archived: true },
    { id: 'p12', name: 'Archived One', phone: '9000000005', archived: 1 },
    { id: 'p13', name: 'A', phone: '987654321' },
    { id: 'p14', name: 'Long', phone: '98765432101' },
    { id: 'p15', name: '', email: '' },
    { id: 'p16', name: null, phone: 9876543210, email: 42 },
    { id: 'p17', name: '  Kavya  ', phone: '+91-9000000006', email: 'k@yahooo.com' },
    { id: 'p18', name: 'kavya', phone: '919000000006', email: 'k@outlook.com' },
  ]
  it('leadQuality gives identical rows on the same fixture', () => {
    expect(quality.leadQuality(fixture)).toEqual(script.leadQuality(fixture))
  })
  it('isTypoEmail and isJunkName agree on every input', () => {
    const emails = ['a@gmial.com', 'a@gmail.con', 'a@GMAIL.CO', 'a@gmail.cm', 'a@gmail.com', 'a@yahoo.co.in', 'a@yahoo.co', 'a@yahoomail.com', '', null, 'noatsign', 'a@', ' a@gamil.in ']
    const names = ['', '   ', 'A', 'Ab', '123', '+91 98765', '😀 Ravi', 'राम', 'ರಾಮ', 'श्री', 'ಶ್ರೀ', 'जी', 'क', '.', null, 7]
    for (const email of emails) expect(quality.isTypoEmail(email)).toBe(script.isTypoEmail(email))
    for (const name of names) expect(quality.isJunkName(name)).toBe(script.isJunkName(name))
  })
  it('numeric ids: the port stringifies ids, the script keeps them raw; same ids after String()', () => {
    const leads = [{ id: 1, name: 'X', phone: '' }, { id: 2, name: 'X', phone: '' }]
    expect(quality.leadQuality(leads)).toEqual(script.leadQuality(leads).map((row: { rule: string; id: unknown }) => ({ ...row, id: String(row.id) })))
  })
  it('empty input gives no rows in both', () => {
    expect(quality.leadQuality([])).toEqual([])
    expect(script.leadQuality([])).toEqual([])
  })
})

describe('PX8 leadQuality rules', () => {
  const rules = (leads: Record<string, unknown>[], id: string) => quality.leadQuality(leads).filter(row => row.id === id).map(row => row.rule).sort()

  it('Indian phone formats (+91, leading 0, spaces, dashes, 91 prefix) all count as the same phone', () => {
    const formats = ['+91 98765 43210', '+91-98765-43210', '09876543210', '98765 43210', '919876543210', '9876543210']
    const leads = formats.map((phone, index) => ({ id: `f${index}`, name: `Person ${index}`, phone }))
    for (let index = 0; index < formats.length; index++) expect(rules(leads, `f${index}`)).toEqual(['same_phone'])
  })
  it('a 9-digit phone is not "no phone" and does not match a 10-digit number ending the same', () => {
    const leads = [{ id: 'n9', name: 'Nine', phone: '987654321' }, { id: 'n10', name: 'Ten', phone: '9987654321' }]
    expect(rules(leads, 'n9')).toEqual([])
    expect(rules(leads, 'n10')).toEqual([])
  })
  it('an 11-digit number with a leading 0 matches its 10-digit form', () => {
    const leads = [{ id: 'a', name: 'Aa', phone: '09000000009' }, { id: 'b', name: 'Bb', phone: '9000000009' }]
    expect(rules(leads, 'a')).toEqual(['same_phone'])
  })
  it('flags gmial / gmail.con typos, case and whitespace insensitive, but not real domains', () => {
    for (const email of ['a@gmial.com', 'a@gmail.con', 'A@GMAIL.CON', ' a@gmial.com ', 'a@gamil.com', 'a@gmail.co', 'a@hotmial.com', 'a@outlok.com']) expect(quality.isTypoEmail(email)).toBe(true)
    for (const email of ['a@gmail.com', 'a@yahoo.com', 'a@yahoo.in', 'a@yahoo.co.in', 'a@outlook.com', 'a@company.in', 'a@', 'plain', undefined]) expect(quality.isTypoEmail(email)).toBe(false)
  })
  it('flags junk names: digits, one letter, punctuation, emoji', () => {
    for (const name of ['12345', 'A', '.', '---', '+91 98765 43210', '😀', 'Ravi 😀', 'x']) expect(quality.isJunkName(name)).toBe(true)
  })
  it('does not flag Hindi, Kannada, Tamil or Telugu names, including vowel signs and conjuncts', () => {
    for (const name of ['राजेश कुमार', 'प्रिया', 'श्री', 'जी', 'ಸುರೇಶ್', 'ರಾಮ', 'ಶ್ರೀ', 'ಕೃಷ್ಣ', 'முருகன்', 'శ్రీనివాస్', 'Ravi K', 'Mr. Rao']) expect(quality.isJunkName(name)).toBe(false)
  })
  it('same name with no phone groups names that differ only in case and punctuation; both-with-phone is not flagged', () => {
    const leads = [{ id: 'a', name: 'Meena Rao', phone: '' }, { id: 'b', name: 'meena-rao', phone: '9000000011' }, { id: 'c', name: 'Gita', phone: '9000000012' }, { id: 'd', name: 'Gita', phone: '9000000013' }]
    expect(rules(leads, 'a')).toEqual(['no_phone', 'same_name_no_phone'])
    expect(rules(leads, 'b')).toEqual(['same_name_no_phone'])
    expect(rules(leads, 'c')).toEqual([])
  })
  it('archived leads (true or 1) are ignored and do not make a live lead a duplicate', () => {
    const leads = [{ id: 'live', name: 'Live', phone: '9000000021', email: 'l@x.com' }, { id: 'old', name: 'Old', phone: '9000000021', email: 'l@x.com', archived: true }, { id: 'old1', name: '123', phone: '', archived: 1 }]
    expect(rules(leads, 'live')).toEqual([])
    expect(rules(leads, 'old')).toEqual([])
    expect(rules(leads, 'old1')).toEqual([])
  })
  it('1000 leads, including a worst case where all share a phone and a name, run under 2 s (CI runners are shared, so budgets are loose)', () => {
    const mixed = Array.from({ length: 1000 }, (_, index) => ({ id: `m${index}`, name: index % 7 ? `Name ${index % 300}` : '123', phone: index % 5 ? `9${String(index % 400).padStart(9, '0')}` : '', email: index % 3 ? `u${index % 250}@gmial.com` : '' }))
    const same = Array.from({ length: 1000 }, (_, index) => ({ id: `s${index}`, name: 'Same Name', phone: '9999999999', email: 'same@x.com' }))
    quality.leadQuality(mixed.slice(0, 50))
    for (const leads of [mixed, same]) {
      const started = performance.now()
      quality.issuesByLead(leads)
      quality.dataIssueLeadIds(leads)
      expect(performance.now() - started).toBeLessThan(2000)
    }
  })
})

describe('PX8 Data issues view', () => {
  const ctx = (leads?: Record<string, unknown>[]) => buildLeadViewContext({ email: 'a@x.com', today: '2026-12-20', tasks: [], visits: [], doneVisitStatuses: [], isFinal: () => false, ...(leads ? { leads } : {}) })

  it('is hidden for non-admins (default and explicit false) and visible for admins', () => {
    expect(visibleLeadViews(DEFAULT_LEAD_VIEWS).map(view => view.id)).not.toContain('data-issues')
    expect(visibleLeadViews(DEFAULT_LEAD_VIEWS, false).map(view => view.id)).not.toContain('data-issues')
    expect(visibleLeadViews(DEFAULT_LEAD_VIEWS, true).map(view => view.id)).toContain('data-issues')
  })
  it('admin can rename it; a blank name falls back and a long name is cut to 40', () => {
    expect(visibleLeadViews(sanitizeLeadViews({ 'data-issues': { label: 'Bad data', visible: true } }), true).find(view => view.id === 'data-issues')?.label).toBe('Bad data')
    expect(sanitizeLeadViews({ 'data-issues': { label: '   ' } })['data-issues'].label).toBe('Data issues')
    expect(sanitizeLeadViews({ 'data-issues': { label: 'x'.repeat(60) } })['data-issues'].label).toHaveLength(40)
  })
  it('admin can hide it, and then even admins do not see it; other views are unaffected', () => {
    const views = sanitizeLeadViews({ 'data-issues': { label: 'Data issues', visible: false } })
    expect(visibleLeadViews(views, true).map(view => view.id)).not.toContain('data-issues')
    expect(visibleLeadViews(views, false).map(view => view.id)).toEqual(visibleLeadViews(DEFAULT_LEAD_VIEWS, false).map(view => view.id))
  })
  it('matches only leads that break a rule; with no lead list it matches nothing', () => {
    const leads = [{ id: 'bad', name: '123', phone: '9000000031' }, { id: 'good', name: 'Good Name', phone: '9000000032' }]
    expect(matchesLeadView('data-issues', leads[0], ctx(leads))).toBe(true)
    expect(matchesLeadView('data-issues', leads[1], ctx(leads))).toBe(false)
    expect(matchesLeadView('data-issues', leads[0], ctx())).toBe(false)
    expect(matchesLeadView('data-issues', leads[0], ctx([]))).toBe(false)
  })
  const APP = readFileSync(fileURLToPath(new URL('../App.tsx', import.meta.url)), 'utf8')
  // Bug: App.tsx:547 calls visibleLeadViews(leadViews) with no isAdmin, so admins never get the Data issues button.
  // Fix: pass the admin flag, e.g. visibleLeadViews(leadViews, role.id === 'admin').
  it('the lead list passes isAdmin to visibleLeadViews', () => {
    expect(APP).toMatch(/visibleLeadViews\(leadViews,\s*[^)]+\)/)
  })
  // Bug: App.tsx:459 builds the view context without `leads`, so dataIssueLeadIds is never set and the view is always empty.
  // Fix: pass `leads: rows` (or the full lead list) to buildLeadViewContext and add it to the useMemo deps.
  it('the lead list builds the view context with the lead list', () => {
    const call = APP.slice(APP.indexOf('buildLeadViewContext({'), APP.indexOf('buildLeadViewContext({') + 600)
    expect(call).toMatch(/\bleads\s*[:,}]/)
  })
})

describe('PX6 mergeLeadsClient', () => {
  it('mergePreview: primary wins unless blank; whitespace counts as blank; 0 and false are values', () => {
    const rows = mergePreview({ name: 'Ravi', email: '  ', city: 'Bengaluru', budget: 0, vip: false }, { name: 'R', email: 'r@x.com', city: '', phone: '98', budget: 5, vip: true })
    expect(Object.fromEntries(rows.map(row => [row.key, row.winner]))).toEqual({ name: 'primary', email: 'other', city: 'primary', budget: 'primary', vip: 'primary', phone: 'other' })
  })
  it('mergePreview: never offers exec, status, archived or bookkeeping keys and drops keys blank on both', () => {
    const rows = mergePreview({ id: 'A', exec: '', status: '', note: '' }, { id: 'B', exec: 'Ann', execEmail: 'ann@x.com', status: 'new', archived: true, mergedInto: 'Z', registrations: [{}], note: null })
    expect(rows).toEqual([])
  })
  it('mergePreview: empty leads give no rows', () => {
    expect(mergePreview({}, {})).toEqual([])
  })
  it('findMergeCandidates excludes the primary itself, archived (true or 1) and already merged leads', () => {
    const leads = [
      { id: 'A', name: 'Ravi Kumar' }, { id: 'B', name: 'Ravi K' }, { id: 'C', name: 'Ravi C', archived: true },
      { id: 'D', name: 'Ravi D', archived: 1 }, { id: 'E', name: 'Ravi E', mergedInto: 'A' }, { id: 'F', name: 'Ravi F', archived: false },
    ]
    expect(findMergeCandidates(leads, 'A', 'ravi').map(lead => lead.id)).toEqual(['B', 'F'])
  })
  it('findMergeCandidates: short queries give nothing; phone digits match formatted numbers; limit applies', () => {
    const leads = [{ id: 'A', name: 'Keep' }, { id: 'B', name: 'Other', phone: '+91 98765 43210' }, ...Array.from({ length: 20 }, (_, index) => ({ id: `X${index}`, name: `Xavier ${index}` }))]
    expect(findMergeCandidates(leads, 'A', '')).toEqual([])
    expect(findMergeCandidates(leads, 'A', ' x ')).toEqual([])
    expect(findMergeCandidates(leads, 'A', '98765').map(lead => lead.id)).toEqual(['B'])
    expect(findMergeCandidates(leads, 'A', '98').map(lead => lead.id)).toEqual([])
    expect(findMergeCandidates(leads, 'A', 'xavier')).toHaveLength(8)
    expect(findMergeCandidates(leads, 'A', 'xavier', 3)).toHaveLength(3)
  })
  it('mergeLeads maps results and errors', async () => {
    callable.impl = async () => ({ data: { merged: false, moved: { crm_visits: 0 } } })
    expect(await mergeLeads('A', 'B')).toEqual({ ok: true, moved: { crm_visits: 0 }, already: true })
    callable.impl = async () => { throw Object.assign(new Error('Admins only'), { code: 'functions/permission-denied' }) }
    expect(await mergeLeads('A', 'B')).toEqual({ ok: false, error: 'Only admins can merge leads' })
    callable.impl = async () => { throw Object.assign(new Error('Pick two different leads'), { code: 'functions/invalid-argument' }) }
    expect(await mergeLeads('A', 'A')).toEqual({ ok: false, error: 'Pick two different leads' })
    callable.impl = async () => { throw Object.assign(new Error('functions/internal'), { code: 'functions/internal' }) }
    expect((await mergeLeads('A', 'B')).ok).toBe(false)
    callable.impl = async () => { throw 'boom' }
    expect(await mergeLeads('A', 'B')).toEqual({ ok: false, error: 'The merge failed. Nothing was deleted; try again.' })
  })
  // Bug: PX6 AC asks for a merge button on the lead page, but nothing renders MergeLeadsDialog (RecordWorkspace.tsx has no import).
  // Fix: add an admin-only "Merge" action in src/crm/RecordWorkspace.tsx that opens <MergeLeadsDialog primary={lead} leads={...} />.
  it('the lead page renders MergeLeadsDialog', () => {
    expect(readFileSync(fileURLToPath(new URL('./RecordWorkspace.tsx', import.meta.url)), 'utf8')).toContain('MergeLeadsDialog')
  })
})
