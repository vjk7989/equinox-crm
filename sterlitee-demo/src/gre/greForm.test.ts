import { describe, expect, it } from 'vitest'
import { DEFAULT_GRE } from '../../functions/src/crm/greLib'
import type { GreConfig } from './greApi'
import { applyLookup, collect, emptyValues, idlePhase, validateStep, visibleFields } from './greForm'

const config = (over: Partial<GreConfig> = {}): GreConfig => ({
  categories: {},
  fields: DEFAULT_GRE.fields,
  options: { budget: ['Below 4 Cr', '4 - 5 Cr'], profession: ['Doctor'] } as GreConfig['options'],
  hosts: [{ email: 'a@x.in', name: 'Asha' }],
  permissions: { ...DEFAULT_GRE.permissions },
  texts: DEFAULT_GRE.texts,
  waOptIn: DEFAULT_GRE.waOptIn,
  phoneLength: 10,
  ...over,
})
const keys = (c: GreConfig, cat: 'direct' | 'cp' | 'cpCustomer', step: number) => visibleFields(c, cat, step).map(f => f.def.key)

describe('visibleFields', () => {
  it('follows category and step', () => {
    expect(keys(config(), 'cp', 2)).toContain('company')
    expect(keys(config(), 'direct', 2)).not.toContain('company')
    expect(keys(config(), 'cpCustomer', 2)).toContain('cpName')
  })
  it('hides admin-disabled fields but never locked ones', () => {
    const fields = { ...DEFAULT_GRE.fields, email: { ...DEFAULT_GRE.fields.email, enabled: false }, name: { ...DEFAULT_GRE.fields.name, enabled: false } }
    const k = keys(config({ fields }), 'direct', 2)
    expect(k).not.toContain('email')
    expect(k).toContain('name')
  })
  it('uses the admin label and the cp label', () => {
    expect(visibleFields(config(), 'cp', 2).find(f => f.def.key === 'name')?.label).toBe('Partner name')
    expect(visibleFields(config(), 'direct', 2).find(f => f.def.key === 'name')?.label).toBe('Full name')
  })
  it('makes cpMobile optional once a registration matched', () => {
    const req = (m: boolean) => visibleFields(config(), 'cpCustomer', 2, { cpMatched: m }).find(f => f.def.key === 'cpMobile')?.required
    expect(req(false)).toBe(true)
    expect(req(true)).toBe(false)
  })
})

describe('validateStep', () => {
  it('step 1 needs a category then a photo or decline', () => {
    expect(validateStep(config(), '', 1, {}, { declined: false })).toMatchObject({ ok: false, message: 'Please choose the visitor category.' })
    expect(validateStep(config(), 'direct', 1, {}, { declined: false })).toMatchObject({ ok: false, bad: ['photo'] })
    expect(validateStep(config(), 'direct', 1, {}, { declined: true }).ok).toBe(true)
  })
  it('skips the photo rule when photos are off', () => {
    const c = config({ permissions: { ...DEFAULT_GRE.permissions, photos: false } })
    expect(validateStep(c, 'direct', 1, {}, { declined: false, notPermitted: true }).ok).toBe(true)
  })
  it('uses the server messages for name and mobile', () => {
    expect(validateStep(config(), 'direct', 2, { mobile: '9876543210' }, { declined: true })).toMatchObject({ message: 'Name is required.' })
    expect(validateStep(config(), 'direct', 2, { name: 'A', mobile: '123' }, { declined: true })).toMatchObject({ message: 'Please enter a 10-digit mobile number.' })
    expect(validateStep(config(), 'direct', 2, { name: 'A', mobile: '98765 43210' }, { declined: true }).ok).toBe(true)
  })
  it('honours the configured phone length', () => {
    const c = config({ phoneLength: 8 })
    expect(validateStep(c, 'direct', 2, { name: 'A', mobile: '12345678' }, { declined: true }).ok).toBe(true)
  })
  it('checks email, optional phones and chip options', () => {
    expect(validateStep(config(), 'direct', 2, { name: 'A', mobile: '9876543210', email: 'x' }, { declined: true })).toMatchObject({ bad: ['email'] })
    expect(validateStep(config(), 'direct', 2, { name: 'A', mobile: '9876543210', altMobile: '12' }, { declined: true })).toMatchObject({ bad: ['altMobile'] })
    expect(validateStep(config(), 'direct', 2, { name: 'A', mobile: '9876543210', profession: 'Pilot' }, { declined: true })).toMatchObject({ bad: ['profession'] })
  })
  it('requires admin-required chips', () => {
    const r = validateStep(config(), 'direct', 3, {}, { declined: true })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.bad).toContain('budget')
  })
  it('step 4 needs a listed host and consent', () => {
    expect(validateStep(config(), 'direct', 4, { managedBy: 'zzz', consent: '1' }, { declined: true })).toMatchObject({ bad: ['managedBy'] })
    expect(validateStep(config(), 'direct', 4, { managedBy: 'a@x.in' }, { declined: true })).toMatchObject({ message: 'Visitor consent is needed to save the entry.' })
    expect(validateStep(config(), 'direct', 4, { managedBy: 'a@x.in', consent: '1' }, { declined: true }).ok).toBe(true)
  })
})

describe('collect', () => {
  it('sends only visible fields, trimmed, with normalised phones and consent boolean', () => {
    const out = collect(config(), { ...emptyValues(), name: ' Ravi ', mobile: '+91 98765 43210', company: 'Ignored', consent: '1' }, 'direct')
    expect(out.name).toBe('Ravi')
    expect(out.mobile).toBe('9876543210')
    expect(out.consent).toBe(true)
    expect('company' in out).toBe(false)
  })
  it('maps cp officeLocation to location', () => {
    const out = collect(config(), { name: 'P', officeLocation: ' JP Nagar ' }, 'cp')
    expect(out.location).toBe('JP Nagar')
    expect('officeLocation' in out).toBe(false)
  })
})

describe('applyLookup', () => {
  const reg = { cpName: 'Kiran', cpCompany: 'Zen Realty', date: '2026-12-01' }
  it('marks a returning guest as Revisit and summarises', () => {
    const r = applyLookup(emptyValues(), { returning: { count: 2, lastDate: '2026-12-10', attendedBy: 'Asha', category: 'direct' }, registration: null }, 'direct')
    expect(r.values.visitType).toBe('Revisit')
    expect(r.note?.lines[0]).toContain('2 earlier visits')
  })
  it('does not touch visitType for cp', () => {
    const r = applyLookup(emptyValues(), { returning: { count: 1, lastDate: '', attendedBy: '', category: 'cp' }, registration: null }, 'cp')
    expect(r.values.visitType).toBe('Fresh Visit')
  })
  it('offers the switch for a direct visitor registered by a partner', () => {
    const r = applyLookup({}, { returning: null, registration: reg }, 'direct')
    expect(r.note).toMatchObject({ tone: 'warn', offerSwitch: true })
    expect(r.values.cpName).toBeUndefined()
  })
  it('prefills cp details for a cp customer without overwriting', () => {
    const r = applyLookup({ cpCompany: 'Mine' }, { returning: null, registration: reg }, 'cpCustomer')
    expect(r.values).toMatchObject({ cpName: 'Kiran', cpCompany: 'Mine', leadRegDate: '2026-12-01' })
  })
  it('returns no note for an empty reply', () => {
    expect(applyLookup({}, { returning: null, registration: null }, 'direct').note).toBeNull()
  })
})

describe('collect WhatsApp opt-in', () => {
  it('sends waOptIn only when ticked', () => {
    expect(collect(config(), { name: 'R', waOptIn: '1' }, 'direct').waOptIn).toBe(true)
    expect(collect(config(), { name: 'R', waOptIn: '' }, 'direct')).not.toHaveProperty('waOptIn')
  })
})

describe('idlePhase', () => {
  it('stays active before the idle period and when off', () => {
    expect(idlePhase(10, 120).phase).toBe('active')
    expect(idlePhase(9999, 0).phase).toBe('active')
  })
  it('warns with a 30 second countdown, then clears', () => {
    expect(idlePhase(120, 120)).toEqual({ phase: 'warn', remaining: 30 })
    expect(idlePhase(149.2, 120)).toEqual({ phase: 'warn', remaining: 1 })
    expect(idlePhase(150, 120).phase).toBe('clear')
  })
})
