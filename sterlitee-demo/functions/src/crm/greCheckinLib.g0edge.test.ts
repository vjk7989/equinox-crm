import { describe, expect, it } from 'vitest'
import { CLIP, CSV_HEADERS, MAX_PHOTO_CHARS, NAME_MAX, checkinCsv, entryIdFor, firstDoneStatus, istDate, istTime, lookupSummary, parseCheckin, planLeadCreate, planLeadUpdate, planPartner, planVisit, safeCell, withSuffix, type CheckinValue, type GreOptions } from './greCheckinLib'
import { DEFAULT_GRE, resolveGreOptions, sanitizeGre, type GreSettings } from './greLib'

const options: GreOptions = resolveGreOptions(DEFAULT_GRE, { budgetRanges: [{ label: 'Below ₹4 Cr', active: true }], sources: [{ label: 'Referral', active: true }], configs: [{ label: '4 BHK', active: true }], temperatures: [{ label: 'Hot', active: true }] }, [{ label: 'Riora' }])
// Hosts arrive from hostsFrom, which lowercases emails and never includes gre-desk users.
const hosts = [{ email: 'sudeep@x.com', name: 'Sudeep' }, { email: 'arnab@x.com', name: 'Arnab' }]
const direct = {
  name: 'Asha Rao', mobile: '9876543210', location: 'HSR', residenceStatus: 'Rented', purpose: 'Investment', budget: 'Below ₹4 Cr', possession: 'Flexible', loan: 'No',
  villaType: 'Riora', plotSize: '30 × 50', managedBy: 'sudeep@x.com', consent: true,
}
const cpFields = { name: 'Ravi', mobile: '9000000001', company: 'Acme Realty', cpCategory: 'Firm', empanelment: 'Exploring', managedBy: 'arnab@x.com', consent: true }
const payload = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ category: 'direct', fields: { ...direct, ...over }, photo: { declined: true }, ...extra })
const run = (raw: unknown, gre: GreSettings = DEFAULT_GRE, phoneLength = 10, opts = {}, opt: GreOptions = options) => parseCheckin(raw, gre, opt, hosts, phoneLength, opts)
const ok = (raw: unknown, gre: GreSettings = DEFAULT_GRE, phoneLength = 10, opts = {}) => {
  const result = run(raw, gre, phoneLength, opts)
  if (!('ok' in result)) throw new Error(result.error)
  return result.value
}
const err = (raw: unknown, gre: GreSettings = DEFAULT_GRE, phoneLength = 10, opt: GreOptions = options) => {
  const result = run(raw, gre, phoneLength, {}, opt)
  return 'error' in result ? result : { error: 'NO ERROR', field: undefined }
}
const jpeg = (chars: number) => 'data:image/jpeg;base64,' + 'A'.repeat(Math.max(0, chars - 'data:image/jpeg;base64,'.length))

describe('G0.2 parseCheckin: name', () => {
  it('rejects blank, whitespace-only, missing and non-string names with the source message', () => {
    for (const name of ['', '   ', '\t\n ', undefined, null, {}, ['Asha']]) expect(err(payload({ name }))).toMatchObject({ error: 'Name is required.', field: 'name' })
  })
  it('trims and clips at NAME_MAX (119/120/121)', () => {
    expect(ok(payload({ name: '  Asha  ' })).name).toBe('Asha')
    expect(ok(payload({ name: 'n'.repeat(NAME_MAX - 1) })).name).toHaveLength(NAME_MAX - 1)
    expect(ok(payload({ name: 'n'.repeat(NAME_MAX) })).name).toHaveLength(NAME_MAX)
    expect(ok(payload({ name: 'n'.repeat(NAME_MAX + 1) })).name).toHaveLength(NAME_MAX)
  })
})

describe('G0.2 parseCheckin: mobile and phoneLength', () => {
  it('normalises +91, spaces, dashes and brackets to the last 10 digits (digits_ port)', () => {
    for (const mobile of ['+91 98765 43210', '+919876543210', '98765 43210', '(98765)-43210', '098765 43210']) expect(ok(payload({ mobile })).mobile).toBe('9876543210')
  })
  it('9 digits fails, 10 passes (both sides of the limit)', () => {
    expect(err(payload({ mobile: '987654321' }))).toMatchObject({ error: 'Please enter a 10-digit mobile number.', field: 'mobile' })
    expect(ok(payload({ mobile: '9876543210' })).mobile).toBe('9876543210')
  })
  it('11 digits keep the last 10, as Code_1.gs digits_ does', () => expect(ok(payload({ mobile: '19876543210' })).mobile).toBe('9876543210'))
  it('letters never reach the stored number; letters only is rejected', () => {
    expect(err(payload({ mobile: 'abcdefghij' })).error).toBe('Please enter a 10-digit mobile number.')
    expect(err(payload({ mobile: '98765abcd' })).error).toBe('Please enter a 10-digit mobile number.')
    const value = ok(payload({ mobile: '98765x43210' }))
    expect(value.mobile).toMatch(/^\d{10}$/)
  })
  it('a numeric mobile (not a string) is accepted', () => expect(ok(payload({ mobile: 9876543210 })).mobile).toBe('9876543210'))
  it('uses phoneLength from settings in the check and the message', () => {
    expect(ok(payload({ mobile: '12345678' }), DEFAULT_GRE, 8).mobile).toBe('12345678')
    expect(err(payload({ mobile: '1234567' }), DEFAULT_GRE, 8).error).toBe('Please enter a 8-digit mobile number.')
    expect(ok(payload({ mobile: '+91 98765 43210' }), DEFAULT_GRE, 12).mobile).toBe('919876543210')
  })
  it('an out-of-range or non-integer phoneLength falls back to 10', () => {
    for (const length of [5, 16, 0, -10, 10.5, NaN, Infinity]) {
      expect(err(payload({ mobile: '123456789' }), DEFAULT_GRE, length).error).toBe('Please enter a 10-digit mobile number.')
      expect(ok(payload({ mobile: '9876543210' }), DEFAULT_GRE, length).mobile).toBe('9876543210')
    }
    expect(ok(payload({ mobile: '123456' }), DEFAULT_GRE, 6).mobile).toBe('123456')
    expect(ok(payload({ mobile: '123456789012345' }), DEFAULT_GRE, 15).mobile).toBe('123456789012345')
  })
  it('an optional phone that is half-typed is rejected; blank is fine', () => {
    expect(err(payload({ altMobile: '12345' }))).toMatchObject({ error: 'Mobile numbers need 10 digits.', field: 'altMobile' })
    expect(ok(payload({ altMobile: '' })).altMobile).toBe('')
  })
})

describe('G0.2 parseCheckin: consent', () => {
  it('needs consent === true exactly', () => {
    for (const consent of [false, 'true', 1, 'yes', undefined, null, {}]) expect(err(payload({ consent }))).toMatchObject({ error: 'Visitor consent is needed to save the entry.', field: 'consent' })
  })
  it('cannot be inherited through a JSON __proto__ key', () => {
    const fields = JSON.stringify({ ...direct, consent: undefined })
    const raw = JSON.parse(`{"category":"direct","photo":{"declined":true},"fields":${fields.slice(0, -1)},"__proto__":{"consent":true}}}`)
    expect(err(raw).error).toBe('Visitor consent is needed to save the entry.')
  })
  it('stays required when the admin tries to unlock it', () => {
    const gre = sanitizeGre({ fields: { consent: { enabled: false, required: false } } })
    expect(err(payload({ consent: false }), gre).field).toBe('consent')
  })
})

describe('G0.2 parseCheckin: hosts', () => {
  it('matches the host email case-insensitively and trims it', () => {
    expect(ok(payload({ managedBy: '  SUDEEP@X.COM ' })).host).toEqual(hosts[0])
  })
  it('rejects an email that is not a valid host, using the admin label', () => {
    expect(err(payload({ managedBy: 'desk@x.com' }))).toMatchObject({ error: 'Attended by: please pick someone from the list.', field: 'managedBy' })
    const gre = sanitizeGre({ fields: { managedBy: { label: 'Host' } } })
    expect(err(payload({ managedBy: 'nobody@x.com' }), gre).error).toBe('Host: please pick someone from the list.')
  })
  it('rejects a host name in place of an email and a near-miss email', () => {
    expect(err(payload({ managedBy: 'Sudeep' })).field).toBe('managedBy')
    expect(err(payload({ managedBy: 'sudeep@x.co' })).field).toBe('managedBy')
  })
  it('a missing host cannot be made optional by the admin', () => {
    const gre = sanitizeGre({ fields: { managedBy: { enabled: false, required: false } } })
    expect(err(payload({ managedBy: '' }), gre)).toMatchObject({ error: 'Please complete the highlighted fields.', field: 'managedBy' })
  })
  it('an empty hosts list blocks every check-in', () => {
    const result = parseCheckin(payload(), DEFAULT_GRE, options, [], 10)
    expect('error' in result && result.field).toBe('managedBy')
  })
  it('cp: an optional host picker still has to be a real host', () => {
    expect(err({ category: 'cp', fields: { ...cpFields, appointmentBy: 'stranger@x.com' }, photo: { declined: true } }).field).toBe('appointmentBy')
    expect(err({ category: 'cp', fields: { ...cpFields, groupCreatedBy: 'stranger@x.com' }, photo: { declined: true } }).field).toBe('groupCreatedBy')
  })
})

describe('G0.2 parseCheckin: admin toggles', () => {
  it('checkIn off refuses before anything else', () => {
    expect(err(null, sanitizeGre({ permissions: { checkIn: false } })).error).toBe('Check-in is disabled by admin.')
    expect(err(payload(), sanitizeGre({ permissions: { checkIn: false } })).error).toBe('Check-in is disabled by admin.')
  })
  it('a disabled category is refused; the others still work', () => {
    const gre = sanitizeGre({ categories: { direct: { enabled: false } } })
    expect(err(payload(), gre)).toMatchObject({ error: 'That visitor category is disabled.', field: 'category' })
    expect(ok({ category: 'cp', fields: cpFields, photo: { declined: true } }, gre).category).toBe('cp')
  })
  it('unknown and prototype category ids are refused', () => {
    for (const category of ['vip', 'Direct', 'DIRECT', '__proto__', 'constructor', 'toString', '', 0, null]) expect(err(payload({}, { category })).error).toBe('Please choose a visitor category.')
  })
  it('a disabled field is ignored even if junk is sent; a field made required is enforced', () => {
    const off = sanitizeGre({ fields: { budget: { enabled: false } } })
    expect(ok(payload({ budget: 'Not on any list' }), off).budget).toBe('')
    const req = sanitizeGre({ fields: { email: { required: true } } })
    expect(err(payload({ email: '' }), req)).toMatchObject({ error: 'Please complete the highlighted fields.', field: 'email' })
  })
  it('extra payload keys never become lead-owner or server fields', () => {
    const value = ok(payload({ exec: 'Hacker', execEmail: 'h@x.com', status: 'won', leadId: 'L-1', entryId: 'X', slNo: 9 })) as unknown as Record<string, unknown>
    for (const key of ['exec', 'execEmail', 'status', 'leadId', 'entryId', 'slNo']) expect(value).not.toHaveProperty(key)
  })
  it('deskVisitType keeps only the two known chips', () => {
    expect(ok(payload({ visitType: 'Revisit' })).deskVisitType).toBe('Revisit')
    expect(ok(payload({ visitType: 'revisit' })).deskVisitType).toBe('')
    expect(ok(payload({ visitType: '<b>VIP</b>' })).deskVisitType).toBe('')
  })
})

describe('G0.2 parseCheckin: photo', () => {
  const photosOff = sanitizeGre({ permissions: { photos: false } })
  it('photos off: any data is refused, a missing photo is fine', () => {
    expect(err(payload({}, { photo: { data: jpeg(100) } }), photosOff)).toMatchObject({ error: 'Photos are turned off for this desk.', field: 'photo' })
    expect(ok(payload({}, { photo: undefined }), photosOff).photo).toEqual({ data: '', declined: false })
  })
  it('non-JPEG and lookalike data URLs are refused', () => {
    for (const data of ['data:image/png;base64,AAAA', 'data:image/jpg;base64,AAAA', 'DATA:IMAGE/JPEG;BASE64,AAAA', 'data:image/jpeg,AAAA', 'data:text/html;base64,PHNjcmlwdD4=', ' data:image/jpeg;base64,AAAA', 'https://evil/x.jpg']) {
      expect(err(payload({}, { photo: { data } })).error).toBe('The portrait could not be read. Please retake it.')
    }
  })
  it('size boundary: MAX_PHOTO_CHARS passes, one more fails', () => {
    expect(ok(payload({}, { photo: { data: jpeg(MAX_PHOTO_CHARS) } })).photo.data).toHaveLength(MAX_PHOTO_CHARS)
    expect(err(payload({}, { photo: { data: jpeg(MAX_PHOTO_CHARS + 1) } })).field).toBe('photo')
  })
  it('§3: the accepted portrait is at most 1.5 MB decoded', () => {
    const header = 'data:image/jpeg;base64,'.length
    expect(((MAX_PHOTO_CHARS - header) * 3) / 4).toBeLessThanOrEqual(1.5 * 1024 * 1024)
  })
  it('photos on: neither a photo nor a decline is refused; non-string data counts as none', () => {
    expect(err(payload({}, { photo: { declined: 'yes' } })).field).toBe('photo')
    expect(err(payload({}, { photo: { data: 123 } })).field).toBe('photo')
    expect(ok(payload({}, { photo: { data: 123, declined: true } })).photo).toEqual({ data: '', declined: true })
  })
})

describe('G0.2 parseCheckin: option lists', () => {
  it('a chip value must be on the admin list exactly (case and spelling)', () => {
    expect(err(payload({ residenceStatus: 'rented' }))).toMatchObject({ error: 'Current residence status: that choice is not on the list.', field: 'residenceStatus' })
    expect(err(payload({ budget: '₹6 Cr +' })).field).toBe('budget')
    expect(ok(payload({ residenceStatus: '  Rented  ' })).residenceStatus).toBe('Rented')
  })
  it('an item the admin hid is refused', () => {
    const narrowed: GreOptions = { ...options, residenceStatus: options.residenceStatus.filter(item => item !== 'Rented') }
    expect(err(payload(), DEFAULT_GRE, 10, narrowed).field).toBe('residenceStatus')
  })
  it('a required chip row whose list is empty does not block; a value sent for it is still refused', () => {
    const empty: GreOptions = { ...options, budget: [] }
    expect(err(payload({ budget: '' }), DEFAULT_GRE, 10, empty).error).toBe('NO ERROR')
    expect(err(payload({ budget: 'Below ₹4 Cr' }), DEFAULT_GRE, 10, empty).field).toBe('budget')
  })
  it('a missing option array for a field is treated as empty, not as a crash', () => {
    const { budget: _drop, ...rest } = options
    expect(() => run(payload({ budget: 'x' }), DEFAULT_GRE, 10, {}, rest as GreOptions)).not.toThrow()
  })
  it('dates must be real ISO days', () => {
    for (const followUp of ['2026-02-30', '2026-13-01', '30-12-2026', '2026-12-30T10:00', '2026/12/30']) expect(err(payload({ followUp })).field).toBe('followUp')
    expect(ok(payload({ followUp: '2028-02-29' })).followUp).toBe('2028-02-29')
  })
  it('email format', () => {
    for (const email of ['a@b', 'a b@c.d', '@b.co', 'a@.co x']) expect(err(payload({ email })).field).toBe('email')
  })
})

describe('G0.2 parseCheckin: injection in text', () => {
  it('stores HTML and formula text verbatim (trimmed, clipped); escaping is the renderer and CSV job', () => {
    const value = ok(payload({ name: '<img src=x onerror=alert(1)>', remarks: '=HYPERLINK("http://evil","x")', organisation: '@SUM(A1)' }))
    expect(value.name).toBe('<img src=x onerror=alert(1)>')
    expect(value.remarks).toBe('=HYPERLINK("http://evil","x")')
  })
  it('clips free text at CLIP', () => expect(ok(payload({ remarks: 'r'.repeat(CLIP + 50) })).remarks).toHaveLength(CLIP))
  it('a parsed formula never reaches the CSV as a live formula', () => {
    const value = ok(payload({ remarks: '=1+1', organisation: '+cmd', name: '-2+3' }))
    const csv = checkinCsv([{ ...value }])
    const row = csv.split('\n')[1]
    expect(row).toContain("'=1+1")
    expect(row).toContain("'+cmd")
    expect(row).toContain("'-2+3")
  })
})

describe('G0.2 entry ids and IST time', () => {
  it('format is SRP-{D|C|P}-yyMMdd-HHmmss', () => {
    for (const category of ['direct', 'cpCustomer', 'cp'] as const) expect(entryIdFor(category, new Date('2026-06-01T00:00:00Z'))).toMatch(/^SRP-[DCP]-\d{6}-\d{6}$/)
  })
  it('IST midnight: 18:29:59Z is still today, 18:30:00Z is tomorrow', () => {
    const before = new Date('2026-12-19T18:29:59Z')
    const after = new Date('2026-12-19T18:30:00Z')
    expect([istDate(before), istTime(before), entryIdFor('direct', before)]).toEqual(['2026-12-19', '23:59', 'SRP-D-261219-235959'])
    expect([istDate(after), istTime(after), entryIdFor('direct', after)]).toEqual(['2026-12-20', '00:00', 'SRP-D-261220-000000'])
  })
  it('rolls over the year and the leap day in IST', () => {
    expect(entryIdFor('cp', new Date('2026-12-31T18:30:00Z'))).toBe('SRP-P-270101-000000')
    expect(istDate(new Date('2028-02-28T18:30:00Z'))).toBe('2028-02-29')
  })
  it('UTC midnight is 05:30 IST the same day', () => expect([istDate(new Date('2026-12-19T00:00:00Z')), istTime(new Date('2026-12-19T00:00:00Z'))]).toEqual(['2026-12-19', '05:30']))
  it('two check-ins in the same second collide; the suffix makes them unique', () => {
    const at = new Date('2026-12-19T10:00:00.100Z')
    const twin = new Date('2026-12-19T10:00:00.900Z')
    const id = entryIdFor('direct', at)
    expect(entryIdFor('direct', twin)).toBe(id)
    const ids = [1, 2, 3, 4].map(attempt => withSuffix(id, attempt))
    expect(new Set(ids).size).toBe(4)
    expect(ids).toEqual([id, `${id}-2`, `${id}-3`, `${id}-4`])
    expect(entryIdFor('cp', at)).not.toBe(id)
  })
  it('attempt 0 or below is the plain id', () => {
    expect(withSuffix('SRP-D-1', 0)).toBe('SRP-D-1')
    expect(withSuffix('SRP-D-1', -1)).toBe('SRP-D-1')
  })
})

describe('G0.2 planLeadCreate / planLeadUpdate (owner keeps the lead)', () => {
  const value: CheckinValue = ok(payload({ email: 'New@Mail.co', altMobile: '9000000009', temperature: 'Hot', configuration: '4 BHK', source: 'Referral', followUp: '2026-12-30' }))
  const ctx = { today: '2026-12-19', nowIso: '2026-12-19T10:00:00.000Z', project: 'Sterlitee Regal Park', defaultConfig: 'Villa', revisit: true }
  const SERVER_ONLY = ['exec', 'execEmail', 'visitHandledBy', 'status', 'name', 'phone', 'phoneKey', 'created', 'firstSource', 'firstSourceAt', 'project', 'budget', 'archived', 'id', 'registrations']
  const ALLOWED = ['altPhone', 'email', 'emailKey', 'budgetRange', 'city', 'temperature', 'followUpDate', 'cpName', 'cpPhone', 'partner', 'config', 'source', 'revisitDate']

  it('a new lead (also the archived-only case) belongs to the host', () => {
    const lead = planLeadCreate(value, { ...ctx, revisit: false })
    expect(lead).toMatchObject({ exec: 'Sudeep', execEmail: 'sudeep@x.com', visitHandledBy: 'Sudeep', status: 'sm-fresh-visit-done', phoneKey: '9876543210', budget: 0 })
    expect(lead).not.toHaveProperty('revisitDate')
  })
  it('update never touches exec or server-only fields, even on a lead with all of them blank', () => {
    const blankLead = Object.fromEntries(SERVER_ONLY.map(key => [key, '']))
    for (const existing of [{}, blankLead, { exec: 'Owner', execEmail: 'owner@x.com', status: 'sm-negotiation' }]) {
      const patch = planLeadUpdate(existing, value, ctx)
      for (const key of SERVER_ONLY) expect(patch).not.toHaveProperty(key)
      for (const key of Object.keys(patch)) expect(ALLOWED).toContain(key)
    }
  })
  it('the host on a lead owned by someone else changes nothing about ownership', () => {
    const patch = planLeadUpdate({ exec: 'Owner', execEmail: 'owner@x.com', visitHandledBy: 'Owner' }, value, ctx)
    expect(patch.exec).toBeUndefined()
    expect(patch.execEmail).toBeUndefined()
    expect(patch.visitHandledBy).toBeUndefined()
  })
  it('0, false and whitespace on the lead count as filled and are never overwritten', () => {
    const patch = planLeadUpdate({ altPhone: 0, temperature: false, city: ' ', budgetRange: 'Old band' }, value, ctx)
    expect(patch).not.toHaveProperty('altPhone')
    expect(patch).not.toHaveProperty('temperature')
    expect(patch).not.toHaveProperty('city')
    expect(patch).not.toHaveProperty('budgetRange')
  })
  it('emailKey is never filled for a different email than the one the lead keeps', () => {
    const patch = planLeadUpdate({ email: 'owner.kept@mail.co' }, value, ctx)
    expect(patch).not.toHaveProperty('email')
    if ('emailKey' in patch) expect(patch.emailKey).toBe('owner.kept@mail.co')
  })
  it('revisitDate only on a revisit, and it is the only overwrite', () => {
    expect(planLeadUpdate({ revisitDate: '2026-01-01' }, value, ctx).revisitDate).toBe('2026-12-19')
    expect(planLeadUpdate({ revisitDate: '2026-01-01' }, value, { ...ctx, revisit: false })).not.toHaveProperty('revisitDate')
  })
  it('a bare check-in fills only the fields it carries', () => {
    const bare = ok(payload())
    expect(planLeadUpdate({}, bare, { ...ctx, revisit: false })).toEqual({ budgetRange: 'Below ₹4 Cr', city: 'HSR' })
  })
})

describe('G0.2 planVisit / firstDoneStatus', () => {
  const value = ok(payload({ remarks: 'Liked the corner plot' }))
  const vctx = { leadId: 'L-1', leadName: 'Asha Rao', project: 'P', nowIso: '2026-12-19T10:00:00.000Z', deskEmail: 'gre1@desk.sterlitee.com' }
  it('no done status configured gives null (greSubmit refuses)', () => {
    for (const list of [undefined, null, 'x', [], [{ label: 'Scheduled', state: 'open' }], [{ label: 'Done', state: 'done', active: false }], [{ label: '', state: 'done' }], [{ label: 5, state: 'done' }], [{ label: 'Done' }], [null, 'Done']]) {
      expect(firstDoneStatus(list)).toBeNull()
    }
  })
  it('picks the first active done item in admin order', () => {
    expect(firstDoneStatus([{ label: 'Old done', state: 'done', active: false }, { label: 'Scheduled', state: 'open' }, { label: 'Visited', state: 'done' }, { label: 'Done', state: 'done' }])).toBe('Visited')
  })
  it('the visit belongs to the host and carries the desk and the status given', () => {
    const visit = planVisit('Visited', value, vctx)
    expect(visit).toMatchObject({ status: 'Visited', exec: 'Sudeep', execEmail: 'sudeep@x.com', checkInBy: 'gre1@desk.sterlitee.com', feedback: 'Liked the corner plot', when: vctx.nowIso, checkedInAt: vctx.nowIso, leadId: 'L-1' })
  })
})

describe('G0.2 planPartner: merge by phone key', () => {
  const now = { nowIso: '2026-12-19T10:00:00.000Z', entryId: 'SRP-P-261219-153000' }
  const cp = (over: Record<string, unknown> = {}) => ok({ category: 'cp', fields: { ...cpFields, ...over }, photo: { declined: true } })

  it('the doc id is the last 10 digits, so +91 and plain numbers merge into one record', () => {
    expect(planPartner(null, cp({ mobile: '+91 90000 00001' }), [], now)!.id).toBe('9000000001')
    expect(planPartner(null, cp({ mobile: '9000000001' }), [], now)!.id).toBe('9000000001')
  })
  it('keeps the stored profile where the new check-in is blank and overrides where it is filled', () => {
    const existing = { name: 'Ravi K', company: 'Acme Realty', rera: 'PRM/1', teamSize: 'Solo', focus: 'Plots', email: 'r@acme.in', firstVisitAt: '2026-01-01T00:00:00.000Z', visitCount: 3 }
    const next = planPartner(existing, cp({ teamSize: '2 – 5' }), [], now)!.data
    expect(next).toMatchObject({ rera: 'PRM/1', focus: 'Plots', email: 'r@acme.in', teamSize: '2 – 5', firstVisitAt: '2026-01-01T00:00:00.000Z', lastVisitAt: now.nowIso, visitCount: 4, name: 'Ravi' })
  })
  it('corrupt counters restart at zero', () => {
    for (const visitCount of ['3', NaN, Infinity, null, {}]) expect(planPartner({ visitCount }, cp(), [], now)!.data.visitCount).toBe(1)
  })
  it('cpCustomer counts a client against the partner and does not touch their own visit fields', () => {
    const cc = ok({ category: 'cpCustomer', fields: { ...direct, cpName: 'Ravi', cpCompany: 'Acme Realty', cpMobile: '+91 90000 00001' }, photo: { declined: true } })
    const existing = { visitCount: 2, clientCheckins: 5, firstVisitAt: 'a', lastVisitAt: 'b', rera: 'PRM/1' }
    const plan = planPartner(existing, cc, [], now)!
    expect(plan.id).toBe('9000000001')
    expect(plan.data).toMatchObject({ visitCount: 2, clientCheckins: 6, firstVisitAt: 'a', lastVisitAt: 'b', lastClientCheckinAt: now.nowIso, rera: 'PRM/1', lastHost: 'Sudeep' })
  })
  it('cpCustomer with no CP mobile (optional after a lookup match) records nothing', () => {
    const cc = ok({ category: 'cpCustomer', fields: { ...direct, cpName: 'Ravi', cpCompany: 'Acme' }, photo: { declined: true } }, DEFAULT_GRE, 10, { cpMobileOptional: true })
    expect(planPartner(null, cc, [], now)).toBeNull()
  })
  it('inCpList is case- and space-insensitive and never matches a blank company', () => {
    expect(planPartner(null, cp({ company: '  ACME realty ' }), ['Acme Realty'], now)!.data.inCpList).toBe(true)
    expect(planPartner(null, cp({ company: 'Acme' }), ['Acme Realty'], now)!.data.inCpList).toBe(false)
    const cc = ok({ category: 'cpCustomer', fields: { ...direct, cpName: 'R', cpCompany: '', cpMobile: '9000000002' }, photo: { declined: true } }, sanitizeGre({ fields: { cpCompany: { required: false } } }))
    expect(planPartner(null, cc, ['', '  '], now)!.data.inCpList).toBe(false)
  })
})

describe('G0.2 lookupSummary: summary only', () => {
  const on = { returningSummary: true, cpMatch: true }
  const leaky = {
    checkins: [{ date: '2026-12-01', time: '10:00', category: 'direct', host: { name: 'Sudeep', email: 'sudeep@x.com' }, mobile: '9876543210', budget: 'Below ₹4 Cr', remarks: 'secret' }],
    lead: { name: 'Asha', phone: '9876543210', altPhone: '9000000009', budgetRange: '₹6 Cr +', budget: 60000000, notes: 'private', cpName: 'Ravi', partner: 'Acme', firstSourceAt: '2026-11-01T00:00:00Z', exec: 'Owner' },
    doneVisits: [{ when: '2026-11-02T10:00:00Z', exec: 'Arnab', feedback: 'private' }],
  }
  const keysDeep = (value: unknown): string[] => (value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => [key, ...keysDeep(item)]) : [])

  it('returns only returning and registration, with no phone, budget or note keys or values', () => {
    const reply = lookupSummary(leaky, on)
    expect(Object.keys(reply).sort()).toEqual(['registration', 'returning'])
    for (const key of keysDeep(reply)) expect(key).not.toMatch(/phone|mobile|budget|note|remark|feedback|email|leads?$/i)
    const text = JSON.stringify(reply)
    for (const secret of ['9876543210', '9000000009', '₹', 'private', 'secret', '60000000', 'sudeep@x.com']) expect(text).not.toContain(secret)
  })
  it('each toggle hides its half', () => {
    expect(lookupSummary(leaky, { returningSummary: false, cpMatch: true }).returning).toBeNull()
    expect(lookupSummary(leaky, { returningSummary: true, cpMatch: false }).registration).toBeNull()
    expect(lookupSummary(leaky, { returningSummary: false, cpMatch: false })).toEqual({ returning: null, registration: null })
  })
  it('picks the latest check-in by date and time, not array order', () => {
    const checkins = [{ date: '2026-12-01', time: '09:00', host: { name: 'A' } }, { date: '2026-12-01', time: '18:00', host: { name: 'B' } }, { date: '2026-11-30', time: '23:59', host: { name: 'C' } }]
    expect(lookupSummary({ checkins }, on).returning).toMatchObject({ count: 3, lastDate: '2026-12-01', attendedBy: 'B' })
  })
  it('junk rows are ignored, and nothing returns nothing', () => {
    expect(lookupSummary({ checkins: [null, 'x', 5] as never, doneVisits: [null] as never }, on)).toEqual({ returning: null, registration: null })
    expect(lookupSummary({}, on)).toEqual({ returning: null, registration: null })
  })
})

describe('G0.2 checkinCsv / safeCell', () => {
  it('prefixes = + - @ with an apostrophe', () => {
    for (const lead of ['=', '+', '-', '@']) expect(safeCell(`${lead}SUM(A1)`)).toBe(`'${lead}SUM(A1)`)
  })
  it('does not prefix a formula character that is not first', () => expect(safeCell('a=b')).toBe('a=b'))
  it('quotes commas, quotes, CR and LF, doubling inner quotes', () => {
    expect(safeCell('a,b')).toBe('"a,b"')
    expect(safeCell('say "hi"')).toBe('"say ""hi"""')
    expect(safeCell('a\rb')).toBe('"a\rb"')
    expect(safeCell('a\nb')).toBe('"a\nb"')
  })
  it('combines the prefix and the quoting', () => expect(safeCell('=HYPERLINK("http://evil","x")')).toBe('"\'=HYPERLINK(""http://evil"",""x"")"'))
  it('neutralises a formula hidden behind a leading tab or CR', () => {
    for (const cell of ['\t=1+1', '\r=1+1']) {
      const out = safeCell(cell)
      expect(out.replace(/^"/, '').startsWith("'")).toBe(true)
    }
  })
  it('null, undefined and numbers', () => {
    expect(safeCell(null)).toBe('')
    expect(safeCell(undefined)).toBe('')
    expect(safeCell(-5)).toBe("'-5")
    expect(safeCell(42)).toBe('42')
  })
  it('neutralises formulas inside nested objects (cp, partner, host)', () => {
    const csv = checkinCsv([{ cp: { name: '=evil()' }, partner: { company: '@cmd' }, host: { name: '+x' }, consent: { given: true, at: '=now()' } }])
    const row = csv.split('\n')[1]
    expect(row).toContain("'=evil()")
    expect(row).toContain("'@cmd")
    expect(row).toContain("'+x")
    expect(row).not.toMatch(/(^|,)[=+\-@]/)
  })
  it('empty input gives the header line only; junk rows give blank rows of the right width', () => {
    expect(checkinCsv([])).toBe(CSV_HEADERS.join(',') + '\n')
    const lines = checkinCsv([null, 'x', 5] as never).trimEnd().split('\n')
    expect(lines).toHaveLength(4)
    for (const line of lines.slice(1)) expect(line.split(',')).toHaveLength(CSV_HEADERS.length)
  })
})
