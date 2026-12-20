import { describe, expect, it } from 'vitest'
import { BUILTIN_TEMPLATES, DEFAULT_BOOKINGS, removeTemplate, sanitizeBookings } from './bookingSettingsLib'

describe('bookingSettingsLib', () => {
  it('empty / garbage docs equal the defaults', () => {
    expect(sanitizeBookings({})).toEqual(DEFAULT_BOOKINGS)
    expect(sanitizeBookings(undefined)).toEqual(DEFAULT_BOOKINGS)
    expect(sanitizeBookings('x')).toEqual(DEFAULT_BOOKINGS)
  })
  it('ships the six built-ins', () => {
    expect(BUILTIN_TEMPLATES.map(t => t.id)).toEqual(['booking-confirmation', 'allotment', 'demand', 'receipt', 'possession', 'design-change-quote'])
    expect(BUILTIN_TEMPLATES.every(t => t.body.includes('{{customer.name}}') || t.id === 'receipt')).toBe(true)
  })
  it('built-ins can be edited and hidden, and are restored if dropped', () => {
    const s = sanitizeBookings({ templates: [{ id: 'demand', label: 'My demand', body: 'Hi', hidden: true }] })
    const d = s.templates.find(t => t.id === 'demand')!
    expect(d).toMatchObject({ label: 'My demand', body: 'Hi', hidden: true, builtIn: true })
    expect(s.templates.filter(t => t.builtIn)).toHaveLength(6)
  })
  it('custom templates are kept and removable; built-ins are not', () => {
    const s = sanitizeBookings({ templates: [{ id: 'noc', label: 'NOC', body: 'x', builtIn: true }, { id: 'Bad Id', label: 'x' }] })
    const noc = s.templates.find(t => t.id === 'noc')!
    expect(noc.builtIn).toBe(false)
    expect(s.templates.find(t => t.id === 'Bad Id')).toBeUndefined()
    expect(removeTemplate(s, 'noc').ok).toBe(true)
    expect(removeTemplate(s, 'receipt')).toMatchObject({ ok: false })
    expect(removeTemplate(s, 'zzz')).toMatchObject({ ok: false })
  })
  it('sanitizes numbers and lists', () => {
    const s = sanitizeBookings({
      reminders: { before: [3, '7', 3, -1, 'x', 999], after: 'no' },
      ageingBuckets: [90, 30, 30], dlpMonths: '18.7', allocationOrder: 'schedule',
      roles: { confirm: ['x', 'gre-desk', 'x'], certify: 5 }, rowTrack: { r1: 'loan', r2: 3 }, rowNeedsCertification: { r1: true, r2: 'y' },
    })
    expect(s.reminders).toEqual({ before: [3, 7], after: DEFAULT_BOOKINGS.reminders.after })
    expect(s.ageingBuckets).toEqual([30, 90])
    expect(s.dlpMonths).toBe(18)
    expect(s.allocationOrder).toBe('schedule')
    expect(s.roles.confirm).toEqual(['gre-desk'])
    expect(sanitizeBookings({ allocationOrder: 'bogus' }).allocationOrder).toBe('oldest-due')
    expect(s.roles.certify).toEqual(DEFAULT_BOOKINGS.roles.certify)
    expect(s.rowTrack).toEqual({ r1: 'loan' })
    expect(s.rowNeedsCertification).toEqual({ r1: true })
  })
  it('is idempotent', () => {
    const once = sanitizeBookings({ dlpMonths: 6, templates: [{ id: 'noc', label: 'NOC' }] })
    expect(sanitizeBookings(once)).toEqual(once)
  })
})
