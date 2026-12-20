import { describe, expect, it } from 'vitest'
import { DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'

// P4-14 edge cases for the entities, projectMeta and bookings keys.
describe('crmSettings phase 4 keys: edges', () => {
  it.each([[undefined], [null], [{}], [{ entities: [] }], [{ entities: [null, 5, { name: '' }] }]])('the LLP entity is the fallback for %j', raw => {
    const s = sanitizeCrmSettings(raw)
    expect(s.entities).toHaveLength(1)
    expect(s.entities[0]).toMatchObject({ id: 'sterlitee-developers-llp', kind: 'LLP', code: 'SDL', archived: false, numbering: {} })
    expect(s.bookings.roles.confirm).toEqual(['admin', 'manager', 'accounts'])
  })
  it('the default matches DEFAULT_CRM_SETTINGS and a sanitised copy is not shared with it', () => {
    const s = sanitizeCrmSettings({})
    expect(s.entities).toEqual(DEFAULT_CRM_SETTINGS.entities)
    expect(s.bookings).toEqual(DEFAULT_CRM_SETTINGS.bookings)
    s.entities[0].numbering.booking = { format: 'X-{SEQ}', reset: 'never' }
    s.bookings.roles.confirm.push('hr')
    s.bookings.templates[0].title = 'Changed'
    const again = sanitizeCrmSettings({})
    expect(again.entities[0].numbering).toEqual({})
    expect(again.bookings.roles.confirm).not.toContain('hr')
    expect(again.bookings.templates[0].title).not.toBe('Changed')
    expect(DEFAULT_CRM_SETTINGS.bookings.roles.confirm).not.toContain('hr')
  })
  it('entities: ids are slugged, duplicates dropped, codes and GSTIN cleaned, bad numbering formats removed', () => {
    const s = sanitizeCrmSettings({
      entities: [
        { name: 'ABC Builders Pvt Ltd', code: 'ab-c 1', gstin: ' 29abcde1234f1z5 ', numbering: { booking: { format: '{ENTITY}/{FY}/{SEQ:4}' }, receipt: { format: 'R-{SEQ}' }, demand: { format: 'D-{SEQ}', reset: 'never' } } },
        { id: 'ABC Builders Pvt Ltd', name: 'Duplicate' },
      ],
    })
    expect(s.entities).toHaveLength(1)
    expect(s.entities[0]).toMatchObject({ id: 'abc-builders-pvt-ltd', code: 'ABC1', gstin: '29ABCDE1234F1Z5' })
    expect(Object.keys(s.entities[0].numbering).sort()).toEqual(['booking', 'demand'])
    expect(s.entities[0].numbering.demand).toEqual({ format: 'D-{SEQ}', reset: 'never' })
  })
  it('an admin entity list replaces the default; an archived entity is kept', () => {
    const s = sanitizeCrmSettings({ entities: [{ id: 'abc', name: 'ABC' }, { id: 'old', name: 'Old Co', archived: true }] })
    expect(s.entities.map(e => [e.id, e.archived])).toEqual([['abc', false], ['old', true]])
  })
  it('projectMeta: unknown entity ids are blanked, prototype keys and junk values are dropped', () => {
    const raw = JSON.parse('{"__proto__": {"entityId": "sterlitee-developers-llp"}, "p1": {"entityId": "gone"}, "p2": "x", "p3": {"entityId": "sterlitee-developers-llp", "type": "Villas", "archived": "yes"}}')
    const s = sanitizeCrmSettings({ projectMeta: raw })
    expect(Object.keys(s.projectMeta).sort()).toEqual(['p1', 'p3'])
    expect(s.projectMeta.p1.entityId).toBe('')
    expect(s.projectMeta.p3).toEqual({ entityId: 'sterlitee-developers-llp', type: 'Villas', reraNo: '', archived: false })
    expect(({} as Record<string, unknown>).entityId).toBeUndefined()
  })
  it('projectMeta is checked against the sanitised entities, not the raw ones', () => {
    const s = sanitizeCrmSettings({ entities: [{ id: 'abc', name: '' }], projectMeta: { p1: { entityId: 'abc' } } })
    expect(s.projectMeta.p1.entityId).toBe('')
  })
  it('bookings: unknown role ids are dropped, an empty list stays empty, a missing one gets the default', () => {
    const s = sanitizeCrmSettings({ bookings: { roles: { confirm: ['manager', 'customer', 'manager', 5], certify: [] } } })
    expect(s.bookings.roles.confirm).toEqual(['manager'])
    expect(s.bookings.roles.certify).toEqual([])
    expect(s.bookings.roles.kycVerify).toEqual(['admin', 'accounts'])
  })
  it('bookings: row maps keep only valid values and never take a prototype key', () => {
    const s = sanitizeCrmSettings({ bookings: { rowTrack: { c1: ' construction ', c2: '', c3: 5, constructor: 'x' }, rowNeedsCertification: { c1: true, c2: 'true' } } })
    expect(s.bookings.rowTrack).toEqual({ c1: 'construction' })
    expect(s.bookings.rowNeedsCertification).toEqual({ c1: true })
  })
  it('bookings: built-in templates cannot be dropped by a stored list', () => {
    const s = sanitizeCrmSettings({ bookings: { templates: [] } })
    expect(s.bookings.templates.map(t => t.id)).toEqual(DEFAULT_CRM_SETTINGS.bookings.templates.map(t => t.id))
  })
})
