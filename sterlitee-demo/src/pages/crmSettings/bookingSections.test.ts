import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CRM_SETTINGS } from '../../crm/crmSettings'
import { DEFAULT_BOOKINGS } from '../../../functions/src/crm/bookingSettingsLib'
import { BookingListsSection } from './BookingListsSection'
import { BookingSettingsSection, draftErrors, draftOf, parseDays, patchOf } from './BookingSettingsSection'
import { DocTemplatesSection, PLACEHOLDER_NAMES, previewOf, templateErrors, unknownPlaceholders } from './DocTemplatesSection'
import { EntitiesSection, entitiesErrors, gstinWarning, numberingSeries, panWarning, sampleNumber } from './EntitiesSection'
import { bookingSections } from './bookingSections'
import type { SectionProps } from './section'

const props: SectionProps = {
  settings: DEFAULT_CRM_SETTINGS, save: () => {}, notify: () => {},
  roles: ['admin', 'manager', 'executive', 'accounts', 'hr', 'gre-desk'].map(id => ({ id, label: id })),
}
const html = (component: (p: SectionProps) => unknown) => renderToStaticMarkup(createElement(component as never, props))

describe('booking sections', () => {
  it('are registered with distinct ids', () => {
    expect(bookingSections.map(item => item.id)).toEqual(['entities', 'booking-settings', 'doc-templates', 'booking-lists'])
  })
  it('render without a document', () => {
    expect(html(EntitiesSection)).toContain('Sterlitee Developers LLP')
    expect(html(BookingSettingsSection)).toContain('Every checklist item must be ticked')
    expect(html(DocTemplatesSection)).toContain('Booking confirmation')
    expect(html(BookingListsSection)).toContain('Buyer types')
  })
})

describe('entities', () => {
  it('shows a live sample number and rejects a bad format', () => {
    const entity = DEFAULT_CRM_SETTINGS.entities[0]
    expect(sampleNumber(entity, '{ENTITY}/BKG/{SEQ:4}', 'never').sample).toBe('SDL/BKG/0001')
    expect(sampleNumber(entity, '{ENTITY}/{FY}', 'fy').error).toMatch(/SEQ/)
  })
  it('lists template series after the fixed ones', () => {
    expect(numberingSeries([{ label: 'Possession letter', series: 'POS' }, { label: 'x', series: 'booking' }]).map(item => item.id)).toEqual(['booking', 'receipt', 'open', 'demand', 'srv', 'pos'])
  })
  it('needs one active company and valid names', () => {
    const entity = DEFAULT_CRM_SETTINGS.entities[0]
    const series = numberingSeries([])
    expect(entitiesErrors({ entities: [entity], projectMeta: {} }, series)).toEqual([])
    expect(entitiesErrors({ entities: [{ ...entity, archived: true }], projectMeta: {} }, series)).toContain('Keep at least one company active')
    expect(entitiesErrors({ entities: [{ ...entity, name: ' ' }], projectMeta: {} }, series)).toContain('Every company needs a name')
  })
})

describe('booking settings', () => {
  it('round-trips the defaults', () => {
    expect(draftErrors(draftOf(DEFAULT_BOOKINGS))).toEqual([])
    const patch = patchOf(draftOf(DEFAULT_BOOKINGS))
    expect(patch.reminders).toEqual(DEFAULT_BOOKINGS.reminders)
    expect(patch.roles?.handover).toEqual(DEFAULT_BOOKINGS.roles.handover)
    expect(patch.handover).toEqual({ requireChecklist: true })
  })
  it('edits the checklist rule and the handover role', () => {
    const draft = draftOf(DEFAULT_BOOKINGS)
    const patch = patchOf({ ...draft, requireChecklist: false, roles: { ...draft.roles, handover: ['hr'] } })
    expect(patch.handover).toEqual({ requireChecklist: false })
    expect(patch.roles?.handover).toEqual(['admin', 'hr'])
  })
  it('flags typos instead of dropping them', () => {
    expect(parseDays('1, 3, x', 0, 365)).toBeNull()
    expect(parseDays('7 1 3', 0, 365)).toEqual([1, 3, 7])
    const draft = draftOf(DEFAULT_BOOKINGS)
    expect(draftErrors({ ...draft, before: '1,x', dlpMonths: '', recipients: 'nope' })).toHaveLength(3)
  })
  it('keeps payment row mappings', () => {
    const draft = draftOf({ ...DEFAULT_BOOKINGS, rowTrack: { m1: 'ats' }, rowNeedsCertification: { m2: true } })
    expect(draft.rows).toEqual([{ key: 'm1', track: 'ats', needsCertification: false }, { key: 'm2', track: '', needsCertification: true }])
    expect(patchOf(draft).rowTrack).toEqual({ m1: 'ats' })
  })
})

describe('letter templates', () => {
  it('previews with sample values and lists placeholders', () => {
    expect(PLACEHOLDER_NAMES).toContain('customer.name')
    expect(previewOf('Dear {{customer.name}}, unit {{unit.no}}')).toBe('Dear A. Buyer, unit V-12')
  })
  it('needs names and one shown template', () => {
    const [first, ...rest] = DEFAULT_BOOKINGS.templates
    expect(templateErrors(DEFAULT_BOOKINGS.templates)).toEqual([])
    expect(templateErrors([{ ...first, label: '' }, ...rest])).toContain('Every template needs a name')
    expect(templateErrors(DEFAULT_BOOKINGS.templates.map(item => ({ ...item, hidden: true })))).toContain('Keep at least one template shown')
  })
})

describe('warnings', () => {
  it('warns, never blocks, on an odd GSTIN or PAN', () => {
    expect(gstinWarning('36ABCDE1234F1Z5')).toBe('')
    expect(gstinWarning('123')).toMatch(/GSTIN/)
    expect(panWarning('ABCDE1234F')).toBe('')
    expect(panWarning('abc')).toMatch(/PAN/)
  })
  it('lists unknown placeholders once', () => {
    expect(unknownPlaceholders('{{customer.name}} {{customer.nmae}} {{ customer.nmae }}')).toEqual(['customer.nmae'])
  })
})
