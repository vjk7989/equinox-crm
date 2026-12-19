import { describe, expect, it } from 'vitest'
import { CSV_HEADERS, checkinCsv, entryIdFor, firstDoneStatus, istDate, istTime, leadNote, lookupSummary, parseCheckin, planLeadCreate, planLeadUpdate, planPartner, planVisit, safeCell, withSuffix, type CheckinValue, type GreOptions } from './greCheckinLib'
import { DEFAULT_GRE, resolveGreOptions, sanitizeGre } from './greLib'

const options: GreOptions = resolveGreOptions(DEFAULT_GRE, { budgetRanges: [{ label: 'Below ₹4 Cr', active: true }], sources: [{ label: 'Referral', active: true }], configs: [{ label: '4 BHK', active: true }], temperatures: [{ label: 'Hot', active: true }] }, [{ label: 'Riora' }])
const hosts = [{ email: 'sudeep@x.com', name: 'Sudeep' }, { email: 'arnab@x.com', name: 'Arnab' }]
const direct = {
  name: ' Asha Rao ', mobile: '+91 98765-43210', location: 'HSR', residenceStatus: 'Rented', purpose: 'Investment', budget: 'Below ₹4 Cr', possession: 'Flexible', loan: 'No',
  villaType: 'Riora', plotSize: '30 × 50', managedBy: 'sudeep@x.com', consent: true,
}
const payload = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ category: 'direct', fields: { ...direct, ...over }, photo: { declined: true }, ...extra })
const ok = (raw: unknown, gre = DEFAULT_GRE, opts = {}) => {
  const result = parseCheckin(raw, gre, options, hosts, 10, opts)
  if (!('ok' in result)) throw new Error(result.error)
  return result.value
}
const err = (raw: unknown, gre = DEFAULT_GRE) => {
  const result = parseCheckin(raw, gre, options, hosts, 10)
  return 'error' in result ? result.error : 'NO ERROR'
}

describe('ids and time', () => {
  const at = new Date('2026-12-19T20:00:05Z') // 01:30:05 on the 20th in India
  it('formats India time', () => {
    expect(istDate(at)).toBe('2026-12-20')
    expect(istTime(at)).toBe('01:30')
  })
  it('builds the entry id with a collision suffix', () => {
    expect(entryIdFor('direct', at)).toBe('SRP-D-261220-013005')
    expect(entryIdFor('cp', at)).toBe('SRP-P-261220-013005')
    expect(entryIdFor('cpCustomer', at)).toBe('SRP-C-261220-013005')
    expect(withSuffix('SRP-D-1', 1)).toBe('SRP-D-1')
    expect(withSuffix('SRP-D-1', 3)).toBe('SRP-D-1-3')
  })
})

describe('parseCheckin', () => {
  it('accepts a direct check-in and normalises it', () => {
    const value = ok(payload())
    expect(value).toMatchObject({ category: 'direct', name: 'Asha Rao', mobile: '9876543210', host: hosts[0], appointmentBy: null, photo: { data: '', declined: true } })
  })
  it('uses the source messages', () => {
    expect(err(payload({ name: '  ' }))).toBe('Name is required.')
    expect(err(payload({ mobile: '12345' }))).toBe('Please enter a 10-digit mobile number.')
    expect(err(payload({ consent: false }))).toBe('Visitor consent is needed to save the entry.')
    expect(err({ ...payload(), category: 'x' })).toBe('Please choose a visitor category.')
  })
  it('clips to 1000 (name 120)', () => {
    expect(ok(payload({ remarks: 'r'.repeat(2000), name: 'n'.repeat(500) })).remarks).toHaveLength(1000)
    expect(ok(payload({ name: 'n'.repeat(500) })).name).toHaveLength(120)
  })
  it('requires visible required fields and checks chips against the list', () => {
    expect(err(payload({ budget: '' }))).toMatch(/choose an option/)
    expect(err(payload({ budget: 'Cheap' }))).toMatch(/not on the list/)
    expect(err(payload({ managedBy: 'nobody@x.com' }))).toMatch(/pick someone/)
    expect(err(payload({ managedBy: '' }))).toMatch(/complete/)
  })
  it('ignores fields that are not shown for the category', () => {
    expect(ok(payload({ company: 'Acme' })).company).toBe('')
  })
  it('validates email, dates and phones', () => {
    expect(err(payload({ email: 'bad' }))).toMatch(/email/)
    expect(err(payload({ followUp: '2026-02-30' }))).toMatch(/date/)
    expect(err(payload({ altMobile: '123' }))).toMatch(/10 digits/)
    expect(ok(payload({ followUp: '2026-12-25', email: 'a@b.co' })).followUp).toBe('2026-12-25')
  })
  it('honours admin toggles', () => {
    const gre = sanitizeGre({ fields: { budget: { required: false }, loan: { enabled: false } } })
    expect(ok(payload({ budget: '', loan: '' }), gre).budget).toBe('')
    expect(ok(payload({ loan: 'Maybe' }), gre).loan).toBe('')
    expect(err(payload(), sanitizeGre({ permissions: { checkIn: false } }))).toMatch(/disabled/)
    expect(err(payload(), sanitizeGre({ categories: { direct: { enabled: false } } }))).toMatch(/disabled/)
  })
  it('handles photos by permission', () => {
    expect(err({ ...payload(), photo: {} })).toMatch(/portrait/)
    expect(err({ ...payload(), photo: { data: 'data:image/jpeg;base64,AAAA' } }, sanitizeGre({ permissions: { photos: false } }))).toMatch(/turned off/)
    expect(err({ ...payload(), photo: { data: 'data:image/png;base64,AAAA' } })).toMatch(/could not be read/)
    expect(ok({ ...payload(), photo: {} }, sanitizeGre({ permissions: { photos: false } })).photo).toEqual({ data: '', declined: false })
    expect(ok({ ...payload(), photo: { data: 'data:image/jpeg;base64,AAAA', declined: true } }).photo).toEqual({ data: 'data:image/jpeg;base64,AAAA', declined: false })
  })
  it('cp: partner fields and optional hosts; cpCustomer cpMobile can be optional', () => {
    const cp = { category: 'cp', fields: { name: 'Ravi', mobile: '9000000001', company: 'Acme Realty', cpCategory: 'Firm', empanelment: 'Exploring', managedBy: 'arnab@x.com', appointmentBy: 'sudeep@x.com', consent: true }, photo: { declined: true } }
    const value = ok(cp)
    expect(value).toMatchObject({ company: 'Acme Realty', appointmentBy: hosts[0], groupCreatedBy: null })
    const cc = { category: 'cpCustomer', fields: { ...direct, cpName: 'R', cpCompany: 'Acme' }, photo: { declined: true } }
    expect(err(cc)).toMatch(/10 digits/)
    expect(ok(cc, DEFAULT_GRE, { cpMobileOptional: true }).cpMobile).toBe('')
  })
  it('cp office location may arrive as `location`', () => {
    const cp = { category: 'cp', fields: { name: 'Ravi', mobile: '9000000001', company: 'Acme', cpCategory: 'Firm', empanelment: 'Exploring', managedBy: 'arnab@x.com', location: 'Indiranagar', consent: true }, photo: { declined: true } }
    expect(ok(cp).officeLocation).toBe('Indiranagar')
  })
  it('never trusts non-object payloads', () => {
    for (const raw of [null, 5, 'x', [], {}]) expect(err(raw)).toBe('Please choose a visitor category.')
  })
})

describe('lead, visit and note planning', () => {
  const value: CheckinValue = ok(payload({ email: 'A@B.co', altMobile: '9000000009', temperature: 'Hot', configuration: '4 BHK', source: 'Referral', followUp: '2026-12-30' }))
  const ctx = { today: '2026-12-19', nowIso: '2026-12-19T10:00:00.000Z', project: 'Sterlitee Regal Park', defaultConfig: 'Villa', revisit: false }
  it('creates a lead owned by the host', () => {
    const lead = planLeadCreate(value, ctx)
    expect(lead).toMatchObject({ name: 'Asha Rao', phone: '9876543210', phoneKey: '9876543210', emailKey: 'a@b.co', source: 'Referral', budget: 0, budgetRange: 'Below ₹4 Cr', config: '4 BHK', status: 'sm-fresh-visit-done', exec: 'Sudeep', execEmail: 'sudeep@x.com', altPhone: '9000000009', followUpDate: '2026-12-30', city: 'HSR', firstSource: 'GRE desk' })
    expect(lead).not.toHaveProperty('revisitDate')
    expect(planLeadCreate({ ...value, configuration: '', source: '' }, ctx)).toMatchObject({ config: 'Villa', source: 'Walk-in' })
    expect(planLeadCreate({ ...value, category: 'cpCustomer' }, ctx).source).toBe('Channel Partner')
  })
  it('updates blank fields only and stamps revisitDate', () => {
    const patch = planLeadUpdate({ budgetRange: '₹5 Cr', altPhone: '', city: 'BLR', exec: 'Other', execEmail: 'o@x.com' }, value, { ...ctx, revisit: true })
    expect(patch).toMatchObject({ altPhone: '9000000009', revisitDate: '2026-12-19', temperature: 'Hot' })
    expect(patch).not.toHaveProperty('budgetRange')
    expect(patch).not.toHaveProperty('city')
    expect(patch).not.toHaveProperty('exec')
    expect(planLeadUpdate({ altPhone: 'x', email: 'e', emailKey: 'e', budgetRange: 'b', city: 'c', temperature: 't', followUpDate: 'f', config: 'c', source: 's' }, value, ctx)).toEqual({})
  })
  it('plans a done visit', () => {
    expect(planVisit('Completed', value, { leadId: 'L-1', leadName: 'Asha Rao', project: 'P', nowIso: ctx.nowIso, deskEmail: 'gre1@desk.x' })).toEqual({
      leadId: 'L-1', lead: 'Asha Rao', project: 'P', when: ctx.nowIso, status: 'Completed', feedback: '', exec: 'Sudeep', execEmail: 'sudeep@x.com', checkedInAt: ctx.nowIso, checkInBy: 'gre1@desk.x',
    })
  })
  it('finds the first active done status', () => {
    expect(firstDoneStatus([{ label: 'Scheduled', state: 'open', active: true }, { label: 'Old', state: 'done', active: false }, { label: 'Completed', state: 'done', active: true }])).toBe('Completed')
    expect(firstDoneStatus([{ label: 'x', state: 'open', active: true }])).toBeNull()
    expect(firstDoneStatus(undefined)).toBeNull()
  })
  it('writes the KYC note with admin labels', () => {
    const note = leadNote(value, sanitizeGre({ fields: { purpose: { label: 'Why buy' } } }), 'SRP-D-1')
    expect(note).toContain('SRP-D-1')
    expect(note).toContain('Why buy: Investment')
    expect(note).toContain('Attended by Sudeep')
    expect(note).not.toContain('Organisation')
  })
})

describe('planPartner', () => {
  const now = { nowIso: '2026-12-19T10:00:00.000Z', entryId: 'SRP-P-1' }
  const cp = ok({ category: 'cp', fields: { name: 'Ravi', mobile: '9000000001', company: 'Acme Realty', cpCategory: 'Firm', empanelment: 'Exploring', managedBy: 'arnab@x.com', consent: true }, photo: { declined: true } })
  it('creates and increments a cp visit', () => {
    const first = planPartner(null, cp, ['acme realty'], now)!
    expect(first.id).toBe('9000000001')
    expect(first.data).toMatchObject({ name: 'Ravi', visitCount: 1, clientCheckins: 0, inCpList: true, lastHost: 'Arnab', firstVisitAt: now.nowIso, cpCategory: 'Firm' })
    const again = planPartner({ ...first.data, rera: 'R1', teamSize: 'Solo' }, cp, [], { ...now, nowIso: '2027-01-01T00:00:00.000Z' })!
    expect(again.data).toMatchObject({ visitCount: 2, firstVisitAt: now.nowIso, lastVisitAt: '2027-01-01T00:00:00.000Z', rera: 'R1', teamSize: 'Solo', inCpList: false })
  })
  it('counts a client check-in against the partner', () => {
    const cc = ok({ category: 'cpCustomer', fields: { ...direct, cpName: 'Ravi', cpCompany: 'Acme', cpMobile: '9000000001' }, photo: { declined: true } })
    const plan = planPartner({ visitCount: 3, clientCheckins: 1, name: 'Ravi' }, cc, [], now)!
    expect(plan.data).toMatchObject({ visitCount: 3, clientCheckins: 2, lastClientCheckinAt: now.nowIso, lastCheckinId: 'SRP-P-1' })
  })
  it('records nothing for a direct visitor', () => expect(planPartner(null, ok(payload()), [], now)).toBeNull())
})

describe('lookupSummary', () => {
  const on = { returningSummary: true, cpMatch: true }
  const checkins = [{ date: '2026-12-01', time: '10:00', host: { name: 'Old' }, category: 'direct', mobile: '9876543210' }, { date: '2026-12-10', time: '11:00', host: { name: 'Sudeep' }, category: 'cp', mobile: '9876543210' }]
  it('summarises check-ins without leaking phones or budgets', () => {
    const reply = lookupSummary({ checkins, lead: { cpName: 'R', partner: 'Acme', phone: '9876543210', budgetRange: 'X', firstSourceAt: '2026-11-01T00:00:00Z' } }, on)
    expect(reply).toEqual({ returning: { count: 2, lastDate: '2026-12-10', attendedBy: 'Sudeep', category: 'cp' }, registration: { cpName: 'R', cpCompany: 'Acme', date: '2026-11-01' } })
    const keys = JSON.stringify(reply)
    expect(keys).not.toMatch(/phone|budget|mobile|9876/i)
  })
  it('falls back to done visits, then partners', () => {
    expect(lookupSummary({ lead: { name: 'x' }, doneVisits: [{ when: '2026-12-02T10:00:00Z', exec: 'A' }, { when: '2026-12-05T10:00:00Z', exec: 'B' }] }, on).returning).toEqual({ count: 2, lastDate: '2026-12-05', attendedBy: 'B', category: '' })
    expect(lookupSummary({ category: 'cp', partner: { visitCount: 4, lastVisitAt: '2026-12-09T01:00:00Z', lastHost: 'Arnab' } }, on).returning).toEqual({ count: 4, lastDate: '2026-12-09', attendedBy: 'Arnab', category: 'cp' })
    expect(lookupSummary({ doneVisits: [{ when: '2026-12-02', exec: 'A' }] }, on).returning).toBeNull()
  })
  it('returns nothing when the toggles are off', () => {
    expect(lookupSummary({ checkins, lead: { cpName: 'R' } }, { returningSummary: false, cpMatch: false })).toEqual({ returning: null, registration: null })
  })
  it('has no registration for a lead without a partner', () => expect(lookupSummary({ lead: { name: 'x' } }, on).registration).toBeNull())
})

describe('checkinCsv', () => {
  it('escapes formulas and quotes', () => {
    expect(safeCell('=1+1')).toBe("'=1+1")
    expect(safeCell('+91')).toBe("'+91")
    expect(safeCell('-5')).toBe("'-5")
    expect(safeCell('@x')).toBe("'@x")
    expect(safeCell('a,"b"')).toBe('"a,""b"""')
    expect(safeCell(null)).toBe('')
  })
  it('writes headers and rows', () => {
    const csv = checkinCsv([{ slNo: 1, entryId: 'SRP-D-1', name: '=cmd', host: { name: 'Sudeep' }, consent: { given: true, at: 'now' }, photo: { status: 'taken' }, remarks: 'a\nb' }])
    const [header, ...rest] = csv.trimEnd().split('\n')
    expect(header.split(',')).toEqual(CSV_HEADERS)
    expect(rest.join('\n')).toContain("'=cmd")
    expect(rest.join('\n')).toContain('Sudeep')
    expect(rest.join('\n')).toContain('"a\nb"')
  })
})
