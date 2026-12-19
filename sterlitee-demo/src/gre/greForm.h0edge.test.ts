import { describe, expect, it } from 'vitest'
import { DEFAULT_GRE, type GreCategoryId, type GreSettings } from '../../functions/src/crm/greLib'
import { parseCheckin, type GreOptions } from '../../functions/src/crm/greCheckinLib'
import type { GreConfig, GreLookupReply } from './greApi'
import { applyLookup, collect, emptyValues, MSG, validateStep, visibleFields, type GreValues } from './greForm'

// H0.2 edge cases: greForm against the AC in plan-gre-desk.md (H0.2, §2, §3 lookup reply, §4 validation).
const HOSTS = [{ email: 'a@x.in', name: 'Asha' }]
const OPTIONS = {
  budget: ['Below 4 Cr', '4 - 5 Cr'], profession: ['Doctor'], residenceStatus: ['Rented'], purpose: ['Self use'], possession: ['Ready'],
  loan: ['No'], villaType: ['Type A'], plotSize: ['40x60'], refreshment: ['Coffee', 'None'], temperature: ['Hot'],
} as GreConfig['options']
const config = (over: Partial<GreConfig> = {}): GreConfig => ({
  categories: { direct: DEFAULT_GRE.categories.direct, cpCustomer: DEFAULT_GRE.categories.cpCustomer, cp: DEFAULT_GRE.categories.cp },
  fields: DEFAULT_GRE.fields,
  options: OPTIONS,
  hosts: HOSTS,
  permissions: { ...DEFAULT_GRE.permissions },
  texts: DEFAULT_GRE.texts,
  waOptIn: DEFAULT_GRE.waOptIn,
  phoneLength: 10,
  ...over,
})
const declined = { declined: true }
const step2 = (values: GreValues, cat: GreCategoryId = 'direct', c = config(), opts = {}) => validateStep(c, cat, 2, values, declined, opts)
const keys = (c: GreConfig, cat: GreCategoryId, step: number) => visibleFields(c, cat, step).map(f => f.def.key)

describe('validateStep: name (§4 name required)', () => {
  it.each([[''], ['   '], ['\t\n']])('rejects a blank or whitespace name %j with the server message', name => {
    const r = step2({ name, mobile: '9876543210' })
    expect(r).toMatchObject({ ok: false, message: MSG.name })
    expect(r.ok === false && r.bad).toContain('name')
  })
  it('rejects a missing name key', () => {
    expect(step2({ mobile: '9876543210' })).toMatchObject({ ok: false, message: 'Name is required.' })
  })
  it('accepts a one-character name', () => {
    expect(step2({ name: 'A', mobile: '9876543210' }).ok).toBe(true)
  })
  it('name stays required even when the admin turns it off (locked)', () => {
    const fields = { ...DEFAULT_GRE.fields, name: { ...DEFAULT_GRE.fields.name, enabled: false, required: false } }
    expect(step2({ mobile: '9876543210' }, 'direct', config({ fields }))).toMatchObject({ ok: false, bad: ['name'] })
  })
})

describe('validateStep: mobile (§4 mobile = phoneLength digits)', () => {
  const ok = (mobile: string) => step2({ name: 'Ravi', mobile }).ok
  it('accepts spaces and a +91 prefix', () => {
    expect(ok('98765 43210')).toBe(true)
    expect(ok('+91 98765 43210')).toBe(true)
    expect(ok('+91-98765-43210')).toBe(true)
  })
  it('rejects 9 digits (one below the limit) with the server message', () => {
    expect(step2({ name: 'Ravi', mobile: '987654321' })).toMatchObject({ ok: false, message: 'Please enter a 10-digit mobile number.', bad: ['mobile'] })
  })
  it('accepts exactly 10 digits (the limit)', () => {
    expect(ok('9876543210')).toBe(true)
  })
  it('treats 11 digits like the server: the last 10 are kept', () => {
    expect(ok('09876543210')).toBe(true)
    expect(collect(config(), { name: 'R', mobile: '09876543210' }, 'direct').mobile).toBe('9876543210')
  })
  it.each([['abcdefghij'], ['ninetwo'], ['          ']])('rejects letters or blanks %j', mobile => {
    const r = step2({ name: 'Ravi', mobile })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.bad).toContain('mobile')
  })
  it('rejects letters padding a short number (only digits count)', () => {
    expect(ok('98765abcde')).toBe(false)
  })
  it('uses the configured length in the message', () => {
    expect(step2({ name: 'R', mobile: '1234567' }, 'direct', config({ phoneLength: 8 }))).toMatchObject({ message: 'Please enter a 8-digit mobile number.' })
  })
})

describe('validateStep: consent (§4 consent true)', () => {
  it.each([[undefined], [''], ['0'], ['true'], ['on']])('rejects consent %j that is not the ticked value', consent => {
    const values: GreValues = { managedBy: 'a@x.in' }
    if (consent !== undefined) values.consent = consent
    expect(validateStep(config(), 'direct', 4, values, declined)).toMatchObject({ ok: false, message: MSG.consent, bad: ['consent'] })
  })
  it('consent is checked even when the admin disables it (locked)', () => {
    const fields = { ...DEFAULT_GRE.fields, consent: { ...DEFAULT_GRE.fields.consent, enabled: false, required: false } }
    expect(validateStep(config({ fields }), 'cp', 4, { managedBy: 'a@x.in' }, declined)).toMatchObject({ ok: false, bad: ['consent'] })
  })
  it('collect sends consent false when not ticked, true only for "1"', () => {
    expect(collect(config(), { name: 'R', consent: 'yes' }, 'direct').consent).toBe(false)
    expect(collect(config(), { name: 'R', consent: '1' }, 'cp').consent).toBe(true)
  })
})

describe('validateStep: cpMobile (§2 optional only when a CP registration matched)', () => {
  const base = { name: 'Ravi', mobile: '9876543210', cpName: 'Kiran', cpCompany: 'Zen' }
  it('is required for a cp customer with no registration match', () => {
    expect(step2(base, 'cpCustomer')).toMatchObject({ ok: false, bad: ['cpMobile'] })
  })
  it('may be blank once a registration matched', () => {
    expect(step2(base, 'cpCustomer', config(), { cpMatched: true }).ok).toBe(true)
  })
  it('a short cpMobile is still rejected even after a match', () => {
    const r = step2({ ...base, cpMobile: '12345' }, 'cpCustomer', config(), { cpMatched: true })
    expect(r).toMatchObject({ ok: false, bad: ['cpMobile'] })
  })
  it('cpMatched does not relax any other field', () => {
    const r = step2({ name: 'Ravi', mobile: '9876543210' }, 'cpCustomer', config(), { cpMatched: true })
    expect(r.ok === false && r.bad).toEqual(['cpName', 'cpCompany'])
  })
  it('cpMatched for a direct walk-in has no effect (cpMobile is not shown)', () => {
    expect(keys(config(), 'direct', 2)).not.toContain('cpMobile')
  })
})

describe('visibleFields: admin toggles and categories', () => {
  it('hides every admin-disabled unlocked field for every category and step', () => {
    const fields = Object.fromEntries(Object.entries(DEFAULT_GRE.fields).map(([k, v]) => [k, { ...v, enabled: false }])) as GreSettings['fields']
    for (const cat of ['direct', 'cpCustomer', 'cp'] as const) {
      for (const step of [1, 2, 3, 4]) {
        for (const f of visibleFields(config({ fields }), cat, step)) expect(f.def.locked).toBe(true)
      }
    }
  })
  it('always shows the locked fields: category, name, mobile, managedBy, consent', () => {
    const fields = Object.fromEntries(Object.entries(DEFAULT_GRE.fields).map(([k, v]) => [k, { ...v, enabled: false, required: false }])) as GreSettings['fields']
    const c = config({ fields })
    const all = [1, 2, 3, 4].flatMap(step => keys(c, 'direct', step))
    expect(all).toEqual(['category', 'name', 'mobile', 'managedBy', 'consent'])
    expect(visibleFields(c, 'direct', 2).find(f => f.def.key === 'name')?.required).toBe(true)
  })
  it('a field missing from the admin settings defaults to shown', () => {
    const { email: _email, ...rest } = DEFAULT_GRE.fields
    expect(keys(config({ fields: rest as GreSettings['fields'] }), 'direct', 2)).toContain('email')
  })
  it('an unknown category shows no fields and does not throw', () => {
    const bogus = 'vip' as GreCategoryId
    for (const step of [1, 2, 3, 4]) expect(visibleFields(config(), bogus, step)).toEqual([])
    expect(() => collect(config(), { name: 'X' }, bogus)).not.toThrow()
  })
  it('an out-of-range step shows nothing', () => {
    expect(visibleFields(config(), 'direct', 0)).toEqual([])
    expect(visibleFields(config(), 'direct', 5)).toEqual([])
  })
  it('a listed field with no resolved options gets an empty list, not undefined', () => {
    const f = visibleFields(config({ options: {} as GreConfig['options'] }), 'direct', 3).find(x => x.def.key === 'budget')
    expect(f?.options).toEqual([])
  })
  it('readonly visitType is never required', () => {
    expect(visibleFields(config(), 'direct', 4).find(f => f.def.key === 'visitType')?.required).toBe(false)
  })
  it('collect never sends a disabled field even if a value was typed', () => {
    const fields = { ...DEFAULT_GRE.fields, email: { ...DEFAULT_GRE.fields.email, enabled: false } }
    expect('email' in collect(config({ fields }), { name: 'R', email: 'r@x.in' }, 'direct')).toBe(false)
  })
})

describe('validateStep: parity with the server parseCheckin (H0.2 "same rules and messages as the server")', () => {
  const gre: GreSettings = { ...DEFAULT_GRE, permissions: { ...DEFAULT_GRE.permissions, photos: false } }
  const serverOptions = { ...OPTIONS } as GreOptions
  const full: GreValues = {
    ...emptyValues(), name: 'Ravi Kumar', mobile: '+91 98765 43210', location: 'HSR Layout', residenceStatus: 'Rented', purpose: 'Self use',
    budget: 'Below 4 Cr', possession: 'Ready', loan: 'No', villaType: 'Type A', plotSize: '40x60', managedBy: 'a@x.in', consent: '1',
  }
  const c = config({ permissions: gre.permissions })
  const clientOk = (v: GreValues) => [1, 2, 3, 4].every(s => validateStep(c, 'direct', s, v, { declined: false }).ok)
  const serverOk = (v: GreValues) => 'ok' in parseCheckin({ category: 'direct', fields: collect(c, v, 'direct'), photo: { declined: false } }, gre, serverOptions, HOSTS, 10)

  it('a complete direct check-in passes both', () => {
    expect(clientOk(full)).toBe(true)
    expect(serverOk(full)).toBe(true)
  })
  it.each([
    ['blank name', { name: '  ' }],
    ['9-digit mobile', { mobile: '987654321' }],
    ['letters for mobile', { mobile: 'abcdefghij' }],
    ['no consent', { consent: '' }],
    ['unknown host', { managedBy: 'b@x.in' }],
    ['bad email', { email: 'x@y' }],
    ['budget not on the list', { budget: 'Under 50L' }],
  ])('both reject: %s', (_label, change) => {
    expect(clientOk({ ...full, ...change })).toBe(false)
    expect(serverOk({ ...full, ...change })).toBe(false)
  })
  it('a required chip row with no options does not block the desk (server rule)', () => {
    const empty = { ...OPTIONS, residenceStatus: [] } as GreConfig['options']
    const v = { ...full, residenceStatus: '' }
    expect('ok' in parseCheckin({ category: 'direct', fields: collect(c, v, 'direct'), photo: { declined: false } }, gre, empty as GreOptions, HOSTS, 10)).toBe(true)
    expect(validateStep(config({ options: empty, permissions: gre.permissions }), 'direct', 3, v, declined).ok).toBe(true)
  })
  it('an impossible calendar date is rejected like the server does', () => {
    const v = { ...full, followUp: '2026-02-31' }
    expect(serverOk(v)).toBe(false)
    expect(validateStep(c, 'direct', 4, v, declined).ok).toBe(false)
  })
})

describe('applyLookup: summary only (§3 greLookup reply, §12 Q1 summary only)', () => {
  const returning = { count: 3, lastDate: '2026-12-01', attendedBy: 'Asha', category: 'direct' }
  const reg = { cpName: 'Kiran', cpCompany: 'Zen Realty', date: '2026-11-20' }
  // A server bug or a tampered reply carrying more than the contract allows.
  const leaky = {
    returning: { ...returning, name: 'Leaked Name', phone: '9999999999', budget: '6 Cr+' },
    registration: { ...reg, name: 'Leaked Name', phone: '8888888888', notes: 'VIP, discount 5%', leadId: 'L1' },
    name: 'Leaked Name', leads: [{ name: 'Other lead', phone: '7777777777' }],
  } as unknown as GreLookupReply

  it.each(['direct', 'cpCustomer', 'cp'] as const)('never pre-fills the name or mobile (%s)', cat => {
    const r = applyLookup({}, leaky, cat)
    expect(r.values.name).toBeUndefined()
    expect(r.values.mobile).toBeUndefined()
  })
  it.each(['direct', 'cpCustomer', 'cp'] as const)('only touches visitType and the cp registration fields (%s)', cat => {
    const r = applyLookup({}, leaky, cat)
    for (const key of Object.keys(r.values)) expect(['visitType', 'cpName', 'cpCompany', 'leadRegDate']).toContain(key)
  })
  it.each(['direct', 'cpCustomer', 'cp'] as const)('the note carries no phone, budget, note or lead list (%s)', cat => {
    const text = applyLookup({}, leaky, cat).note?.lines.join(' ') ?? ''
    for (const secret of ['9999999999', '8888888888', '7777777777', '6 Cr+', 'VIP', 'discount', 'Leaked Name', 'Other lead', 'L1']) expect(text).not.toContain(secret)
  })
  it('keeps a typed name when the reply arrives', () => {
    expect(applyLookup({ name: 'Typed' }, leaky, 'direct').values.name).toBe('Typed')
  })
  it('does not mutate the input values', () => {
    const input: GreValues = { visitType: 'Fresh Visit' }
    applyLookup(input, { returning, registration: reg }, 'cpCustomer')
    expect(input).toEqual({ visitType: 'Fresh Visit' })
  })
  it('a null reply leaves the values alone and has no note', () => {
    const r = applyLookup({ name: 'R' }, null, 'direct')
    expect(r).toEqual({ values: { name: 'R' }, note: null })
  })
  it('count 0 is not a returning visitor', () => {
    const r = applyLookup(emptyValues(), { returning: { ...returning, count: 0 }, registration: null }, 'direct')
    expect(r.values.visitType).toBe('Fresh Visit')
    expect(r.note).toBeNull()
  })
  it('count 1 uses the singular', () => {
    expect(applyLookup({}, { returning: { ...returning, count: 1 }, registration: null }, 'direct').note?.lines[0]).toContain('1 earlier visit.')
  })
  it('a cp partner registration is ignored for the cp category', () => {
    const r = applyLookup({}, { returning: null, registration: reg }, 'cp')
    expect(r.note).toBeNull()
    expect(r.values.cpName).toBeUndefined()
  })
  it('a non-ISO registration date is not copied into leadRegDate', () => {
    expect(applyLookup({}, { returning: null, registration: { ...reg, date: '20/11/2026' } }, 'cpCustomer').values.leadRegDate).toBeUndefined()
  })
  it('a direct walk-in gets the switch offer and no partner prefill', () => {
    const r = applyLookup({}, { returning, registration: reg }, 'direct')
    expect(r.note).toMatchObject({ tone: 'warn', offerSwitch: true })
    expect(r.values).toEqual({ visitType: 'Revisit' })
  })
  it('a cp customer never gets the switch offer', () => {
    expect(applyLookup({}, { returning: null, registration: reg }, 'cpCustomer').note?.offerSwitch).toBe(false)
  })
  it('a corrected mobile that is not returning drops a stale Revisit', () => {
    const afterReturning = applyLookup(emptyValues(), { returning, registration: null }, 'direct').values
    expect(applyLookup(afterReturning, { returning: null, registration: null }, 'direct').values.visitType).toBe('Fresh Visit')
  })
})
