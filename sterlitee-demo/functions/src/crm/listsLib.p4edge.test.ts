import { describe, expect, it } from 'vitest'
import { freshDefaultLists, sanitizeLists, type Lists } from './listsLib'

// P4-05 edge cases: built-ins survive any stored value, flags are clamped at both sides of each limit.
const NEW_LISTS = ['buyerTypes', 'kycDocs', 'chargeTypes', 'loanSteps', 'registrationSteps', 'handoverItems', 'warranties', 'serviceCategories', 'serviceStatuses', 'entityKinds', 'projectTypes'] as const
const item = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: id, active: true, ...extra })
const one = <TName extends keyof Lists>(lists: Lists, name: TName, id: string) => (lists[name] as { id: string }[]).find(entry => entry.id === id) as Record<string, any>

describe('phase 4 lists: built-ins', () => {
  it.each([[undefined], [null], ['junk'], [[]], [{}]])('every new list ships non-empty with an active built-in for stored %j', raw => {
    const lists = sanitizeLists(raw)
    for (const name of NEW_LISTS) {
      expect(lists[name].length).toBeGreaterThan(0)
      expect(lists[name].some(entry => entry.active)).toBe(true)
      expect(lists[name].every(entry => (entry as { system?: boolean }).system === true)).toBe(true)
    }
  })
  it.each(NEW_LISTS.map(name => [name]))('built-ins of %s come back when the stored list is empty, junk or only customs', name => {
    const builtIns = freshDefaultLists()[name].map(entry => entry.id)
    for (const stored of [[], 'x', [null, 5, 'a'], [item('c-custom1')]]) {
      expect(sanitizeLists({ [name]: stored })[name].map(entry => entry.id)).toEqual(expect.arrayContaining(builtIns))
    }
  })
  it('a hidden built-in stays in the list, hidden, and is never deleted', () => {
    const lists = sanitizeLists({ buyerTypes: [item('NRI', { active: false })], paymentModes: [item('TDS (26QB)', { active: false })] })
    expect(one(lists, 'buyerTypes', 'NRI')).toMatchObject({ active: false, system: true })
    expect(one(lists, 'paymentModes', 'TDS (26QB)')).toMatchObject({ active: false, system: true })
  })
  it('hiding every item of a required new list keeps one active', () => {
    const stored = freshDefaultLists().buyerTypes.map(entry => ({ ...entry, active: false }))
    expect(sanitizeLists({ buyerTypes: stored }).buyerTypes.some(entry => entry.active)).toBe(true)
  })
  it('a custom item needs a c- id; free-text ids are dropped and duplicates collapse', () => {
    const lists = sanitizeLists({ buyerTypes: [item('Trust'), item('c-trust1'), item('c-trust1', { label: 'Again' }), item('Individual'), item('Individual')] })
    const ids = lists.buyerTypes.map(entry => entry.id)
    expect(ids).not.toContain('Trust')
    expect(ids.filter(id => id === 'c-trust1')).toHaveLength(1)
    expect(ids.filter(id => id === 'Individual')).toHaveLength(1)
  })
  it('the TDS (26QB) payment mode is a built-in with the exact id', () => {
    expect(one(sanitizeLists(undefined), 'paymentModes', 'TDS (26QB)')).toMatchObject({ label: 'TDS (26QB)', active: true, system: true })
  })
})

describe('phase 4 lists: flags are clamped', () => {
  const months = (value: unknown, id = 'Fittings') => one(sanitizeLists({ warranties: [item(id, { months: value })] }), 'warranties', id).months
  const sla = (value: unknown) => one(sanitizeLists({ serviceCategories: [item('Plumbing', { slaHours: value })] }), 'serviceCategories', 'Plumbing').slaHours
  it('warranty months: 0 and 600 are kept, 601 is clamped to 600, negatives to 0, fractions rounded', () => {
    expect([months(0), months(600), months(601), months(-1), months(12.4), months(12.5)]).toEqual([0, 600, 600, 0, 12, 13])
  })
  it('warranty months: non-numbers fall back to the built-in value, a custom item to 12', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, '24', null, undefined, true]) expect(months(bad)).toBe(12)
    expect(months('x', 'Structure')).toBe(60)
    expect(months(undefined, 'c-paint1')).toBe(12)
  })
  it('SLA hours: 8760 kept, 8761 clamped, negatives to 0, junk falls back to 48', () => {
    expect([sla(8760), sla(8761), sla(-5), sla(0), sla('72'), sla(Number.NaN)]).toEqual([8760, 8760, 0, 0, 48, 48])
  })
  it('service kind accepts only complaint or defect (case-sensitive); escalateTo is cleaned and capped at 120', () => {
    const lists = sanitizeLists({ serviceCategories: [item('Structural defect', { kind: 'Complaint' }), item('Plumbing', { kind: 'defect', escalateTo: `  a\n\nb ${'x'.repeat(200)}` }), item('c-roof1', { kind: 7, escalateTo: 5 })] })
    expect(one(lists, 'serviceCategories', 'Structural defect').kind).toBe('defect')
    expect(one(lists, 'serviceCategories', 'Plumbing').kind).toBe('defect')
    const escalate = one(lists, 'serviceCategories', 'Plumbing').escalateTo as string
    expect(escalate.startsWith('a b ')).toBe(true)
    expect(escalate).toHaveLength(120)
    expect(one(lists, 'serviceCategories', 'c-roof1')).toMatchObject({ kind: 'complaint', escalateTo: '', slaHours: 48 })
  })
  it('boolean flags take only real booleans, else the built-in value (custom charge types default to taxable)', () => {
    const lists = sanitizeLists({
      chargeTypes: [item('Registration', { taxable: 'true' }), item('Legal', { taxable: false }), item('c-stamp1', { taxable: 1 })],
      serviceStatuses: [item('Resolved', { closed: 'no' }), item('Open', { closed: true })],
      kycDocs: [item('PAN', { mandatory: 'false' }), item('Photo', { mandatory: true })],
    })
    expect(one(lists, 'chargeTypes', 'Registration').taxable).toBe(false)
    expect(one(lists, 'chargeTypes', 'Legal').taxable).toBe(false)
    expect(one(lists, 'chargeTypes', 'c-stamp1').taxable).toBe(true)
    expect(one(lists, 'serviceStatuses', 'Resolved').closed).toBe(true)
    expect(one(lists, 'serviceStatuses', 'Open').closed).toBe(true)
    expect(one(lists, 'kycDocs', 'PAN').mandatory).toBe(true)
    expect(one(lists, 'kycDocs', 'Photo').mandatory).toBe(true)
  })
  it('kycDocs buyerTypes: a non-array keeps the built-in filter, non-strings are dropped, the list is capped', () => {
    const many = Array.from({ length: 80 }, (_, i) => `T${i}`)
    const lists = sanitizeLists({ kycDocs: [item('Passport', { buyerTypes: 'NRI' }), item('Aadhaar', { buyerTypes: [1, null, 'Joint', {}] }), item('PAN', { buyerTypes: many })] })
    expect(one(lists, 'kycDocs', 'Passport').buyerTypes).toEqual(['NRI'])
    expect(one(lists, 'kycDocs', 'Aadhaar').buyerTypes).toEqual(['Joint'])
    expect(one(lists, 'kycDocs', 'PAN').buyerTypes.length).toBeLessThanOrEqual(50)
  })
  it('an empty buyerTypes array on a doc means it applies to everyone', () => {
    expect(one(sanitizeLists({ kycDocs: [item('Passport', { buyerTypes: [] })] }), 'kycDocs', 'Passport').buyerTypes).toEqual([])
  })
})
