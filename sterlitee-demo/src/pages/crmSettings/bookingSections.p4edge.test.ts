// Phase 4 U1/U2 edge cases: numbering sample, companies and projects, booking settings, letter templates, booking lists.
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CRM_SETTINGS, type CrmSettings } from '../../crm/crmSettings'
import { BUILTIN_TEMPLATES, DEFAULT_BOOKINGS, ROLE_KEYS, removeTemplate, sanitizeBookings, type DocTemplate } from '../../../functions/src/crm/bookingSettingsLib'
import { sanitizeEntities, seriesKey, type Entity } from '../../../functions/src/crm/entityLib'
import { seriesConfig } from '../../../functions/src/crm/numberingLib'
import { BookingListsSection } from './BookingListsSection'
import { BookingSettingsSection, draftErrors, draftOf, parseDays, patchOf, type BookingDraft } from './BookingSettingsSection'
import { DocTemplatesSection, PLACEHOLDER_NAMES, newTemplateId, previewOf, templateErrors } from './DocTemplatesSection'
import { EntitiesSection, entitiesErrors, newEntityId, numberingSeries, sampleNumber } from './EntitiesSection'
import type { SectionProps } from './section'

const ROLES = ['admin', 'manager', 'executive', 'accounts', 'hr', 'gre-desk'].map(id => ({ id, label: `Role ${id}` }))
const withSettings = (patch: Partial<CrmSettings>): SectionProps => ({ settings: { ...DEFAULT_CRM_SETTINGS, ...patch }, save: () => {}, notify: () => {}, roles: ROLES })
const render = (component: (p: SectionProps) => unknown, props: SectionProps = withSettings({})) => renderToStaticMarkup(createElement(component as never, props))
const ENTITY: Entity = { ...DEFAULT_CRM_SETTINGS.entities[0] }
const SERIES = numberingSeries([])
const base = (): BookingDraft => draftOf(DEFAULT_BOOKINGS)
const label = (text: string) => `<span class="ds-btn-label">${text}</span>`
const countOf = (html: string, needle: string) => html.split(needle).length - 1

describe('U1 numbering sample', () => {
  afterEach(() => vi.useRealTimers())
  it('renders tokens and odd widths', () => {
    expect(sampleNumber(ENTITY, '{ENTITY}-{SEQ}', 'never').sample).toBe('SDL-1')
    expect(sampleNumber(ENTITY, '{SEQ:10}', 'never').sample).toBe('0000000001')
    expect(sampleNumber(ENTITY, '{SEQ:01}', 'never').sample).toBe('1')
    expect(sampleNumber(ENTITY, '{PROJECT}/{SEQ:3}', 'never').sample).toBe('PRJ/001')
  })
  it('refuses widths outside 1 to 10 and malformed tokens', () => {
    for (const format of ['{SEQ:0}', '{SEQ:11}', '{SEQ:}', '{SEQ:-1}', '{seq}', '{SEQ}{SEQ}', '{ENTITY}/{SEQ', 'X}{SEQ}', '{FOO}{SEQ}']) {
      const out = sampleNumber(ENTITY, format, 'never')
      expect(out.sample, format).toBe('')
      expect(out.error, format).not.toBe('')
    }
  })
  it('refuses an empty or blank format', () => {
    expect(sampleNumber(ENTITY, '', 'never')).toEqual({ sample: '', error: 'Format is empty' })
    expect(sampleNumber(ENTITY, '   ', 'never').error).toBe('Format is empty')
  })
  it('needs {FY} when the counter restarts each financial year', () => {
    expect(sampleNumber(ENTITY, '{ENTITY}/{SEQ:4}', 'fy').error).toMatch(/FY/)
    expect(sampleNumber(ENTITY, '{ENTITY}/{SEQ:4}', 'never').error).toBe('')
  })
  it('switches financial year at midnight IST on 1 April, not UTC', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2027-03-31T18:29:59Z')) // 31 Mar 23:59:59 IST
    expect(sampleNumber(ENTITY, '{FY}/{SEQ}', 'fy').sample).toBe('2026-27/1')
    vi.setSystemTime(new Date('2027-03-31T18:30:00Z')) // 1 Apr 00:00 IST, still 31 Mar in UTC
    expect(sampleNumber(ENTITY, '{FY}/{SEQ}', 'fy').sample).toBe('2027-28/1')
    expect(sampleNumber(ENTITY, '{YYYY}{MM}-{SEQ}', 'never').sample).toBe('202704-1')
  })
  it('takes a prefix up to 80 characters and refuses 81', () => {
    const at80 = `${'P'.repeat(75)}{SEQ}`
    expect(at80).toHaveLength(80)
    expect(sampleNumber(ENTITY, at80, 'never').sample).toBe(`${'P'.repeat(75)}1`)
    expect(sampleNumber(ENTITY, `P${at80}`, 'never').error).toBe('Format is too long')
  })
  it('falls back to initials, then the id, when the company has no code', () => {
    expect(sampleNumber({ ...ENTITY, code: '' }, '{ENTITY}{SEQ}', 'never').sample).toBe('SDL1')
    expect(sampleNumber({ ...ENTITY, code: ' s-d l ' }, '{ENTITY}{SEQ}', 'never').sample).toBe('SDL1')
    expect(sampleNumber({ ...ENTITY, code: '', name: '', id: 'company-ab12' }, '{ENTITY}{SEQ}', 'never').sample).toBe('COMPAN1')
  })
  it('shows the live sample and the format error in the section', () => {
    const out = render(EntitiesSection, withSettings({ entities: [{ ...ENTITY, numbering: { booking: { format: '{ENTITY}/B/{SEQ:5}', reset: 'never' } } }] }))
    expect(out).toContain('Next: SDL/B/00001')
    expect(out).toContain('Use default ({ENTITY}/BOOKING/{FY}/{SEQ:4})')
  })
  it('blocks saving a stored bad format and names the series', () => {
    const bad = { ...ENTITY, numbering: { receipt: { format: '{ENTITY}', reset: 'never' as const } } }
    expect(entitiesErrors({ entities: [bad], projectMeta: {} }, SERIES)).toEqual(['Sterlitee Developers LLP, Receipt numbering: {SEQ} is required exactly once'])
  })
  // BUG EntitiesSection.tsx:20 keys a template series with `[^a-z0-9]+ -> _`, entityLib.ts:27 re-slugs it on save, and the server
  // reads `template.series.toLowerCase()` (crmDocuments.ts:95). For series "A-B" the custom format is saved under "a_b" but looked up
  // under "a-b", so it is silently ignored. Fix: one shared seriesKey() used by all three, or refuse non A-Z0-9 series in templateErrors.
  it('a custom format for a punctuated template series reaches the server key', () => {
    const [item] = numberingSeries([{ label: 'Custom', series: 'A-B' }]).slice(-1)
    const saved = sanitizeEntities([{ ...ENTITY, numbering: { [item.id]: { format: '{ENTITY}/AB/{SEQ}', reset: 'never' } } }])[0]
    expect(seriesConfig(saved, seriesKey('A-B')).format).toBe('{ENTITY}/AB/{SEQ}')
  })
})

describe('U1 companies: fields, GSTIN and PAN', () => {
  it('shows every company field, the kind from the list and the projects', () => {
    const out = render(EntitiesSection, withSettings({ lists: { ...DEFAULT_CRM_SETTINGS.lists, projects: [{ id: 'p1', label: 'Lake Villas', active: true }] }, projectMeta: { p1: { entityId: ENTITY.id, type: '', reraNo: 'P0123', archived: false } } }))
    for (const label of ['Name', 'Kind', 'Short code', 'GSTIN', 'PAN', 'Authorised signatory', 'Address', 'Company', 'Type', 'RERA number']) expect(out, label).toContain(`>${label}`)
    expect(out).toContain('Lake Villas')
    expect(out).toContain('value="P0123"')
  })
  it('caps GSTIN at 15 and PAN at 10 characters in the inputs', () => {
    const out = render(EntitiesSection)
    expect(out).toMatch(/maxLength="15"/)
    expect(out).toMatch(/maxLength="10"/)
  })
  // GAP (not an AC line): the UI upper-cases GSTIN and PAN but neither checks the shape nor warns. Pinned so a change is noticed.
  it('upper-cases GSTIN and PAN on save but does not validate their shape', () => {
    const [saved] = sanitizeEntities([{ ...ENTITY, gstin: ' 36abcde1234f1z5 ', pan: 'abcde1234f' }])
    expect(saved.gstin).toBe('36ABCDE1234F1Z5')
    expect(saved.pan).toBe('ABCDE1234F')
    const [spaced] = sanitizeEntities([{ ...ENTITY, gstin: '36 ABC 1234', pan: 'AB 12' }])
    expect(spaced.gstin).toBe('36 ABC 1234')
    expect(entitiesErrors({ entities: [spaced], projectMeta: {} }, SERIES)).toEqual([])
  })
  it('refuses blank and duplicate names, ignoring case and spaces', () => {
    const errors = entitiesErrors({ entities: [ENTITY, { ...ENTITY, id: 'b', name: ' sterlitee developers llp ' }], projectMeta: {} }, SERIES)
    expect(errors).toContain('Company names must be different')
  })
  it('makes new company ids that never collide', () => {
    const seq = [0, 0, 0.5]
    const id = newEntityId(['company-0000'], () => seq.shift() ?? 0.5)
    expect(id).not.toBe('company-0000')
    expect(id).toMatch(/^company-[0-9a-z]{4}$/)
  })
})

describe('U1 archive and restore', () => {
  const second: Entity = { ...ENTITY, id: 'second', name: 'Second LLP', code: 'SEC' }
  it('refuses to archive the last active company', () => {
    expect(entitiesErrors({ entities: [{ ...ENTITY, archived: true }, { ...second, archived: true }], projectMeta: {} }, SERIES)).toContain('Keep at least one company active')
    expect(entitiesErrors({ entities: [{ ...ENTITY, archived: true }, second], projectMeta: {} }, SERIES)).toEqual([])
  })
  it('disables Archive on the only active company and offers Restore on an archived one', () => {
    const one = render(EntitiesSection)
    expect(one).toContain(`disabled="">${label('Archive')}`)
    const two = render(EntitiesSection, withSettings({ entities: [ENTITY, { ...second, archived: true }] }))
    expect(two).toContain(label('Restore'))
    expect(two).toContain('Archived')
    expect(two).toContain(`disabled="">${label('Archive')}`) // the remaining active one is still locked
    expect(render(EntitiesSection, withSettings({ entities: [ENTITY, second] }))).not.toContain(`disabled="">${label('Archive')}`)
  })
  it('keeps a project pointing at an archived company selectable and restorable', () => {
    const props = withSettings({
      entities: [ENTITY, { ...second, archived: true }],
      lists: { ...DEFAULT_CRM_SETTINGS.lists, projects: [{ id: 'p1', label: 'Lake Villas', active: true }] },
      projectMeta: { p1: { entityId: 'second', type: '', reraNo: '', archived: true } },
    })
    const out = render(EntitiesSection, props)
    expect(out).toContain('Second LLP')
    expect(countOf(out, label('Restore'))).toBe(2)
  })
  it('shows project meta saved for a project no longer in the list', () => {
    const out = render(EntitiesSection, withSettings({ projectMeta: { 'old-proj': { entityId: '', type: '', reraNo: '', archived: false } } }))
    expect(out).toContain('old-proj')
  })
  // BUG EntitiesSection.tsx:33-45: an active project owned by an archived company passes entitiesErrors, and entityOfProject
  // (entityLib.ts:77) keeps issuing that project's letters and receipts under the archived company. The section hint says archiving
  // stops a company being used. Fix: push an error (or warning) "<project> belongs to archived company <name>" in entitiesErrors.
  it('flags an active project whose company is archived', () => {
    const errors = entitiesErrors({ entities: [ENTITY, { ...second, archived: true }], projectMeta: { p1: { entityId: 'second', type: '', reraNo: '', archived: false } } }, SERIES)
    expect(errors.join(' ')).toMatch(/archived/i)
  })
})

describe('U2 reminders, buckets and DLP', () => {
  it('sorts and de-duplicates offsets', () => {
    expect(parseDays('7, 1, 3, 3, 1', 0, 365)).toEqual([1, 3, 7])
    expect(parseDays('1;3', 0, 365)).toBeNull()
  })
  it('takes 0 and 365, refuses -1, 366, decimals and words', () => {
    expect(parseDays('0, 365', 0, 365)).toEqual([0, 365])
    for (const raw of ['-1', '366', '1.5', 'one', '1-3', 'NaN', 'Infinity']) expect(parseDays(raw, 0, 365), raw).toBeNull()
  })
  it('allows no reminders but needs at least one bucket', () => {
    expect(parseDays('', 0, 365)).toEqual([])
    expect(draftErrors({ ...base(), before: '', after: ' , ' })).toEqual([])
    expect(draftErrors({ ...base(), buckets: '' })).toContain('Ageing buckets: at least one whole number of days, separated by commas')
  })
  it('refuses a 0-day or over-ten-year bucket and saves unsorted buckets ascending', () => {
    expect(draftErrors({ ...base(), buckets: '0, 30' })).toHaveLength(1)
    expect(draftErrors({ ...base(), buckets: '3651' })).toHaveLength(1)
    expect(patchOf({ ...base(), buckets: '90, 30, 60, 30' }).ageingBuckets).toEqual([30, 60, 90])
  })
  it('accepts 0 in both before and after (the server sends one due-day reminder)', () => {
    const draft = { ...base(), before: '0, 3', after: '0, 7' }
    expect(draftErrors(draft)).toEqual([])
    expect(patchOf(draft).reminders).toEqual({ before: [0, 3], after: [0, 7] })
  })
  it('takes DLP 0 and 120, refuses 121, -1, decimals and blank', () => {
    for (const ok of ['0', '120', ' 12 ']) expect(draftErrors({ ...base(), dlpMonths: ok }), ok).toEqual([])
    for (const bad of ['121', '-1', '1.5', '', ' ', 'twelve']) expect(draftErrors({ ...base(), dlpMonths: bad }), bad).toEqual(['Defect liability period: whole months from 0 to 120'])
  })
  // BUG BookingSettingsSection.tsx:42 and :54 parse with Number(), so "0x10", "1e2" and "0b11" pass as 16, 100 and 3 days/months
  // instead of being shown as typos. Fix: test each part with /^\d+$/ before Number() (and the DLP text the same way).
  it('treats hex, binary and exponent text as typos', () => {
    expect(parseDays('0x10', 0, 365)).toBeNull()
    expect(parseDays('1e2', 0, 365)).toBeNull()
    expect(draftErrors({ ...base(), dlpMonths: '0x0C' })).toHaveLength(1)
  })
  it('normalises and checks overdue recipients', () => {
    expect(patchOf({ ...base(), recipients: ' A@X.com; a@x.com\nb@y.in ' }).overdueRecipients).toEqual(['a@x.com', 'b@y.in'])
    expect(draftErrors({ ...base(), recipients: 'a@x.com, bad@' })).toEqual(['Overdue alert recipients: "bad@" is not an email address'])
  })
  it('edits the allocation order and keeps only known values on save', () => {
    expect(patchOf({ ...base(), allocationOrder: 'schedule' }).allocationOrder).toBe('schedule')
    expect(sanitizeBookings({ ...DEFAULT_BOOKINGS, allocationOrder: 'random' }).allocationOrder).toBe('oldest-due')
  })
})

describe('U2 role matrix and handover', () => {
  it('covers all six role keys including handover, with admin ticked and locked in each', () => {
    expect(ROLE_KEYS).toEqual(['confirm', 'recordReceipt', 'certify', 'issueDocument', 'kycVerify', 'handover'])
    const out = render(BookingSettingsSection)
    expect((out.match(/<fieldset/g) ?? []).length).toBe(6)
    expect(out).toContain('Record handover')
    expect(countOf(out, '<input type="checkbox" disabled="" checked=""/>')).toBe(6)
  })
  it('keeps admin even when the draft drops it', () => {
    const draft = base()
    const roles = Object.fromEntries(ROLE_KEYS.map(key => [key, []])) as unknown as BookingDraft['roles']
    const patch = patchOf({ ...draft, roles })
    for (const key of ROLE_KEYS) expect(patch.roles?.[key], key).toEqual(['admin'])
    expect(draftErrors({ ...draft, roles })).toEqual([])
  })
  it('drops an unknown role id from settings on save, without breaking the form', () => {
    const settings = { ...DEFAULT_BOOKINGS, roles: { ...DEFAULT_BOOKINGS.roles, confirm: ['manager', 'ghost'] } }
    const draft = draftOf(settings)
    expect(draft.roles.confirm).toEqual(['manager', 'ghost'])
    expect(render(BookingSettingsSection, withSettings({ bookings: settings }))).not.toContain('ghost')
    expect(sanitizeBookings({ ...settings, ...patchOf(draft) }).roles.confirm).toEqual(['admin', 'manager'])
  })
  it('toggles handover.requireChecklist and explains the off state', () => {
    expect(patchOf({ ...base(), requireChecklist: false }).handover).toEqual({ requireChecklist: false })
    const off = render(BookingSettingsSection, withSettings({ bookings: { ...DEFAULT_BOOKINGS, handover: { requireChecklist: false } } }))
    expect(off).toContain('Possession can be recorded with items unticked')
    expect(render(BookingSettingsSection)).not.toContain('Possession can be recorded with items unticked')
  })
  it('maps rows to a track and certification, trims keys and refuses blank or duplicate keys', () => {
    const rows = [{ key: ' m1 ', track: 'ats', needsCertification: true }, { key: 'm2', track: '', needsCertification: false }]
    const patch = patchOf({ ...base(), rows })
    expect(patch.rowTrack).toEqual({ m1: 'ats' })
    expect(patch.rowNeedsCertification).toEqual({ m1: true })
    expect(draftErrors({ ...base(), rows: [...rows, { key: ' ', track: '', needsCertification: false }] })).toContain('Every payment row needs a key')
    expect(draftErrors({ ...base(), rows: [...rows, { key: 'm1', track: 'atb', needsCertification: false }] })).toContain('Payment row keys must be different')
  })
})

describe('U2 letter templates', () => {
  it('lists every placeholder once and offers an insert button per placeholder per template', () => {
    expect(new Set(PLACEHOLDER_NAMES).size).toBe(PLACEHOLDER_NAMES.length)
    const out = render(DocTemplatesSection)
    expect(countOf(out, label('customer.name'))).toBe(BUILTIN_TEMPLATES.length)
    expect(out).toContain('add a placeholder to the end')
  })
  it('previews with spaces inside the braces', () => {
    expect(previewOf('{{ customer.name }} / {{unit.no}}')).toBe('A. Buyer / V-12')
  })
  it('leaves an unknown placeholder visible as written, so a typo shows in the preview', () => {
    expect(previewOf('Dear {{customer.nmae}}')).toBe('Dear {{customer.nmae}}')
  })
  // BUG DocTemplatesSection.tsx:14-19: SAMPLE has no value for "designChange.request", which PLACEHOLDER_NAMES lists, so its
  // preview shows raw braces like a typo. Fix: add 'designChange.request': 'Move the kitchen wall' to SAMPLE.
  it('previews every listed placeholder with a sample value', () => {
    for (const name of PLACEHOLDER_NAMES) expect(previewOf(`{{${name}}}`), name).not.toContain('{{')
  })
  it('escapes HTML typed into a template title or wording in the preview', () => {
    const xss = '<img src=x onerror=alert(1)><script>alert(2)</script>'
    const templates = BUILTIN_TEMPLATES.map((item, index) => (index === 0 ? { ...item, title: xss, body: `Hi ${xss}\n\n{{customer.name}}` } : { ...item }))
    const out = render(DocTemplatesSection, withSettings({ bookings: { ...DEFAULT_BOOKINGS, templates } }))
    expect(out).not.toContain('<img src=x')
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;script&gt;')
  })
  it('lets built-ins be hidden but never removed', () => {
    expect(render(DocTemplatesSection)).not.toContain(label('Remove'))
    const custom: DocTemplate = { id: 'tpl-abcd', label: 'NOC', title: 'NOC', body: '', series: 'NOC', portalVisible: false, builtIn: false, hidden: false }
    const out = render(DocTemplatesSection, withSettings({ bookings: { ...DEFAULT_BOOKINGS, templates: [...BUILTIN_TEMPLATES.map(item => ({ ...item, hidden: true })), custom] } }))
    expect(countOf(out, label('Remove'))).toBe(1)
    expect(countOf(out, label('Show'))).toBe(BUILTIN_TEMPLATES.length)
    expect(removeTemplate(DEFAULT_BOOKINGS, 'receipt').ok).toBe(false)
    expect(sanitizeBookings({ ...DEFAULT_BOOKINGS, templates: [] }).templates.map(item => item.id)).toEqual(BUILTIN_TEMPLATES.map(item => item.id))
  })
  it('never makes a custom id that collides with a built-in, and drops a stored one that does', () => {
    const builtInIds = BUILTIN_TEMPLATES.map(item => item.id)
    expect(builtInIds).not.toContain(newTemplateId(builtInIds))
    const clash = { id: 'allotment', label: 'My allotment', title: 'x', body: 'mine', series: 'MYA', portalVisible: false, builtIn: false, hidden: false }
    const saved = sanitizeBookings({ ...DEFAULT_BOOKINGS, templates: [...BUILTIN_TEMPLATES, clash] }).templates
    expect(saved.filter(item => item.id === 'allotment')).toHaveLength(1)
    expect(saved.find(item => item.id === 'allotment')?.body).not.toBe('mine')
  })
  it('caps the wording at 20000 characters and still previews a body that long', () => {
    const long = 'x'.repeat(25000)
    const saved = sanitizeBookings({ ...DEFAULT_BOOKINGS, templates: [{ ...BUILTIN_TEMPLATES[0], body: long }] }).templates[0]
    expect(saved.body).toHaveLength(20000)
    expect(previewOf(`${'y'.repeat(19980)}{{unit.no}}`).endsWith('V-12')).toBe(true)
    expect(render(DocTemplatesSection)).toContain('maxLength="20000"')
  })
  it('needs a series on a custom template and refuses names that differ only by case', () => {
    const custom: DocTemplate = { id: 'tpl-abcd', label: 'receipt ', title: '', body: '', series: ' ', portalVisible: false, builtIn: false, hidden: false }
    const errors = templateErrors([...BUILTIN_TEMPLATES, custom])
    expect(errors).toContain('Template names must be different')
    expect(errors).toContain('Every template needs a number series, for example DOC')
  })
})

describe('U2 booking lists', () => {
  const LISTS = { buyerTypes: 'Buyer types', kycDocs: 'KYC documents', agreementStatuses: 'Agreement steps', chargeTypes: 'Charge types', loanSteps: 'Loan steps', registrationSteps: 'Registration steps', handoverItems: 'Handover checklist', warranties: 'Warranties', serviceCategories: 'Service categories', serviceStatuses: 'Service statuses', entityKinds: 'Company kinds', projectTypes: 'Project types' } as const
  const listsWith = (patch: Partial<CrmSettings['lists']>) => withSettings({ lists: { ...DEFAULT_CRM_SETTINGS.lists, ...patch } })
  it('edits 12 lists, each with built-in items by default', () => {
    expect(Object.keys(LISTS)).toHaveLength(12)
    for (const name of Object.keys(LISTS) as (keyof typeof LISTS)[]) expect(DEFAULT_CRM_SETTINGS.lists[name].length, name).toBeGreaterThan(0)
  })
  it('refuses renaming a built-in to blank, in every one of the 12 lists', () => {
    for (const [name, title] of Object.entries(LISTS) as [keyof typeof LISTS, string][]) {
      const items = DEFAULT_CRM_SETTINGS.lists[name].map((item, index) => (index === 0 ? { ...item, label: '  ' } : item))
      expect(render(BookingListsSection, listsWith({ [name]: items })), name).toContain(`${title}: every item needs a name`)
    }
  })
  it('shows built-ins with no delete button', () => {
    const out = render(BookingListsSection)
    expect(out).toContain('Built in')
    expect(out).not.toMatch(/aria-label="Delete /)
  })
  it('refuses hiding every item in a list', () => {
    const hidden = DEFAULT_CRM_SETTINGS.lists.warranties.map(item => ({ ...item, active: false }))
    expect(render(BookingListsSection, listsWith({ warranties: hidden }))).toContain('Warranties: keep at least one item shown')
  })
  // BUG BookingListsSection.tsx:28 (errors) and :10 (whole): an SLA of 0 hours can be saved (sanitizeLists keeps 0, and whole() turns
  // "-5", "2.5" or "" into 0), but the server refuses every new request in that category (serviceRequests.ts:51 "This category has no
  // SLA hours set"). Fix: add `${title}: reply-within hours must be 1 or more` for serviceCategories with slaHours < 1, and make
  // whole() keep the typed text so a decimal or negative is shown as an error instead of becoming 0.
  it('warns when a service category has an SLA of 0 hours', () => {
    const zero = DEFAULT_CRM_SETTINGS.lists.serviceCategories.map((item, index) => (index === 0 ? { ...item, slaHours: 0 } : item))
    expect(render(BookingListsSection, listsWith({ serviceCategories: zero }))).toMatch(/hour/i)
  })
  it('keeps a stored escalateTo that is not a known role visible as its own option', () => {
    // The server falls back to admins for an address or role it cannot resolve (serviceRequests.ts:119), so this is safe.
    const odd = DEFAULT_CRM_SETTINGS.lists.serviceCategories.map((item, index) => (index === 0 ? { ...item, escalateTo: 'not-a-role' } : item))
    expect(render(BookingListsSection, listsWith({ serviceCategories: odd }))).not.toContain('error')
    expect(odd[0].escalateTo).toBe('not-a-role')
  })
})

describe('design system', () => {
  const SOURCES = ['EntitiesSection.tsx', 'BookingSettingsSection.tsx', 'DocTemplatesSection.tsx', 'BookingListsSection.tsx', 'bookingFields.tsx']
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  it('uses no native confirm, prompt or alert, and no inline style', () => {
    for (const file of SOURCES) {
      const text = read(`./${file}`)
      expect(text, file).not.toMatch(/\b(window\.)?(confirm|prompt|alert)\(/)
      expect(text, file).not.toMatch(/style=\{\{/)
    }
  })
  it('keeps bookings.css to tokens and grid columns that fit a 360 px screen', () => {
    const css = read('../../styles/bookings.css')
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
    expect(css).not.toMatch(/@media/)
    for (const [, px] of css.matchAll(/minmax\((\d+)px/g)) expect(Number(px)).toBeLessThanOrEqual(328)
  })
})
