import { describe, expect, it } from 'vitest'
import { DEFAULT_BOOKINGS } from '../../functions/src/crm/bookingSettingsLib'
import { DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'

describe('crmSettings phase 4 keys', () => {
  it('an old document gets the LLP entity and booking defaults', () => {
    const s = sanitizeCrmSettings({})
    expect(s.entities.map(e => e.id)).toEqual(['sterlitee-developers-llp'])
    expect(s.projectMeta).toEqual({})
    expect(s.bookings).toEqual(DEFAULT_CRM_SETTINGS.bookings)
  })
  it('sanitizes damaged values', () => {
    const s = sanitizeCrmSettings({ entities: 'x', projectMeta: [], bookings: 5 })
    expect(s.entities).toHaveLength(1)
    expect(s.bookings.templates.length).toBeGreaterThan(0)
  })
  it('keeps an admin entity and its project mapping', () => {
    const s = sanitizeCrmSettings({ entities: [{ id: 'abc-co', name: 'ABC Co' }], projectMeta: { p1: { entityId: 'abc-co', type: 'Villas', reraNo: 'R1' } } })
    expect(s.entities[0].id).toBe('abc-co')
    expect(s.projectMeta.p1.entityId).toBe('abc-co')
  })
  it('the default bookings are a deep copy, never the library object', () => {
    expect(DEFAULT_CRM_SETTINGS.bookings).toEqual(DEFAULT_BOOKINGS)
    expect(DEFAULT_CRM_SETTINGS.bookings).not.toBe(DEFAULT_BOOKINGS)
    expect(DEFAULT_CRM_SETTINGS.bookings.templates).not.toBe(DEFAULT_BOOKINGS.templates)
    expect(DEFAULT_CRM_SETTINGS.bookings.roles.confirm).not.toBe(DEFAULT_BOOKINGS.roles.confirm)
  })
})
