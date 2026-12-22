import { describe, expect, it } from 'vitest'
import { ERASABLE, eraseApplicants, erasePatch, matches, personalFields, phoneKeyOf, sanitizePrivacy } from './privacyLib'

const lead = ERASABLE.crm_leads

describe('matching', () => {
  it.each([undefined, null, '', ' ', 'abc', {}, [], true])('an empty or odd value %j gives no key', value => expect(phoneKeyOf(value)).toBe(''))

  it('reads every stored phone format', () => {
    for (const phone of ['9000000001', 9000000001, '+91 90000 00001', '09000000001', '0091-9000000001']) expect(matches(lead, { phone }, { phone: '9000000001', email: '', name: '' })).toBe(true)
  })

  it('an empty search matches nobody, even a blank record', () => {
    for (const spec of Object.values(ERASABLE)) expect(matches(spec, { phone: '', email: '', name: '' }, { phone: '', email: '', name: '' }, true)).toBe(false)
  })

  it('a broker on a check-in is not a reason to erase it', () => {
    const who = { phone: '9000000001', email: '', name: '' }
    const row = { mobile: '9000000002', cp: { mobile: '9000000001' } }
    expect(matches(ERASABLE.gre_checkins, row, who)).toBe(false)
    expect(matches(ERASABLE.gre_checkins, row, who, true)).toBe(true)
  })
})

describe('erasing', () => {
  it('has nothing left to do on an erased record', () => {
    const row = { name: 'Test Person', phone: '9000000001', custom: { a: 1 }, notes: 'x' }
    const patch = erasePatch(row, personalFields(lead, row))
    expect(personalFields(lead, { ...row, ...patch })).toEqual([])
  })

  it('copes with an applicant index that no longer exists, and with no applicants', () => {
    const applicants = [{ name: 'Test Person', phone: '9000000001' }]
    expect(eraseApplicants({ applicants }, [3]).applicants).toEqual(applicants)
    expect(eraseApplicants({}, [0])).toEqual({ applicants: [], phones: [], pans: [] })
  })
})

describe('settings', () => {
  it.each([undefined, null, 'x', [], { retention: 'x', roles: 'admin' }])('broken settings %j are safe', raw => {
    expect(sanitizePrivacy(raw)).toMatchObject({ roles: [], selfApprove: false, retention: [{ enabled: false }] })
  })

  it.each([[1, 1], [600, 600], [601, 600], [0, 36], ['x', 36]])('keeps months within limits: %j gives %j', (months, expected) => {
    expect(sanitizePrivacy({ retention: [{ months }] }).retention[0].months).toBe(expected)
  })
})
