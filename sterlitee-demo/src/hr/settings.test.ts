import { describe, expect, it } from 'vitest'
import { DEFAULT_CHAINS, DEFAULT_COMPOFF, DEFAULT_INCENTIVES, DEFAULT_REGULARIZE, sanitizeChains, sanitizeCompOff, sanitizeRegularize } from '../../functions/src/hr/policyDefaults'
import { DEFAULT_ENTITY, DEFAULT_EXIT_CLEARANCES, DEFAULT_HR_SETTINGS, HR_SETTINGS_SPEC, MAX_LETTER_BODY, sanitizeHrSettings } from './settings'

const GOOD_SHIFT = { id: 'field', name: 'Field', start: '10:00', end: '19:00', graceMinutes: 10, halfDayMinutes: 240, fullDayMinutes: 480, weeklyOffs: [0, 6], latesPerHalfDay: 3 }

describe('round-2 defaults', () => {
  it('leave: CL 12 + SL 12 monthly without carry; EL 15 monthly, carry cap 30, encashable; only SL during probation', () => {
    expect(DEFAULT_HR_SETTINGS.leaveTypes).toEqual([
      { id: 'casual', name: 'Casual leave', perYear: 12, accrual: 'monthly', carryForwardCap: 0, paid: true, probationAllowed: false },
      { id: 'sick', name: 'Sick leave', perYear: 12, accrual: 'monthly', carryForwardCap: 0, paid: true, probationAllowed: true },
      { id: 'earned', name: 'Earned leave', perYear: 15, accrual: 'monthly', carryForwardCap: 30, paid: true, encashable: true, probationAllowed: false },
    ])
  })

  it('shift: Mon-Sat 09:30-18:30, Sunday off, grace 15, half day from 4h, 3 lates = half day', () => {
    expect(DEFAULT_HR_SETTINGS.shifts).toEqual([{ id: 'general', name: 'General (Mon-Sat)', start: '09:30', end: '18:30', graceMinutes: 15, halfDayMinutes: 240, fullDayMinutes: 480, weeklyOffs: [0], latesPerHalfDay: 3 }])
    expect(DEFAULT_HR_SETTINGS.defaultShiftId).toBe('general')
    expect(DEFAULT_HR_SETTINGS.roleShiftDefaults).toEqual({})
  })

  it('probation 6 months (180 days, reminder 15 days before); notice 30, 15 in probation', () => {
    expect([DEFAULT_HR_SETTINGS.probationDays, DEFAULT_HR_SETTINGS.probationReminderDays, DEFAULT_HR_SETTINGS.noticeDays, DEFAULT_HR_SETTINGS.probationNoticeDays]).toEqual([180, 15, 30, 15])
  })

  it('salary: basic 50% of gross, HRA 40% of basic; payroll on the 28th, payslip email on the 1st', () => {
    expect(DEFAULT_HR_SETTINGS.salaryDefaults).toEqual({ basicPercent: 50, hraPercentOfBasic: 40 })
    expect([DEFAULT_HR_SETTINGS.payrollDay, DEFAULT_HR_SETTINGS.payslipEmailDay]).toEqual([28, 1])
  })

  it("exit clearances are manager, accounts, hr", () => {
    expect(DEFAULT_EXIT_CLEARANCES.map(item => item.id)).toEqual(['manager', 'accounts', 'hr'])
    expect(DEFAULT_HR_SETTINGS.exitClearances).toBe(DEFAULT_EXIT_CLEARANCES)
  })

  it('sender is info@sterlitee.com', () => {
    expect(DEFAULT_HR_SETTINGS.senderEmail).toBe('info@sterlitee.com')
  })

  it('entity defaults to the Sterlitee letterhead with an editable address', () => {
    expect(DEFAULT_HR_SETTINGS.entities).toEqual([DEFAULT_ENTITY])
    expect(DEFAULT_ENTITY).toMatchObject({ id: 'company', name: 'Sterlitee Developers' })
    expect(DEFAULT_ENTITY.address).toBeTruthy()
  })

  it('statutory starts unverified with the engine defaults', () => {
    expect(DEFAULT_HR_SETTINGS.statutory).toMatchObject({ verified: false, verifiedBy: '', verifiedAt: 0, epf: { wageCap: 15000 }, esi: { grossLimit: 21000 } })
  })
})

describe('sanitizeHrSettings', () => {
  it.each([null, undefined, 'x', 42, []])('non-object %p -> defaults', raw => {
    expect(sanitizeHrSettings(raw)).toBe(DEFAULT_HR_SETTINGS)
  })

  it('round-trips through the spec: fromRemote(toRemote(defaults)) equals defaults, with version 1', () => {
    const remote = HR_SETTINGS_SPEC.toRemote(DEFAULT_HR_SETTINGS) as Record<string, unknown>
    expect(remote.version).toBe(1)
    expect(typeof remote.updatedAt).toBe('number')
    expect(HR_SETTINGS_SPEC.fromRemote(remote)).toEqual(DEFAULT_HR_SETTINGS)
  })

  it('an empty object falls back to default shifts, leave types, entity, clearances, stages and sender', () => {
    const result = sanitizeHrSettings({})
    expect(result.shifts).toEqual(DEFAULT_HR_SETTINGS.shifts)
    expect(result.leaveTypes).toEqual(DEFAULT_HR_SETTINGS.leaveTypes)
    expect(result.entities).toEqual([DEFAULT_ENTITY])
    expect(result.exitClearances.map(item => item.id)).toEqual(['manager', 'accounts', 'hr'])
    expect(result.candidateStages).toEqual(DEFAULT_HR_SETTINGS.candidateStages)
    expect(result.senderEmail).toBe('info@sterlitee.com')
    expect(result.statutory).toEqual(DEFAULT_HR_SETTINGS.statutory)
  })

  it('sender email is trimmed and lower-cased; blank falls back', () => {
    expect(sanitizeHrSettings({ senderEmail: '  HR@Sterlitee.com ' }).senderEmail).toBe('hr@sterlitee.com')
    expect(sanitizeHrSettings({ senderEmail: '   ' }).senderEmail).toBe('info@sterlitee.com')
    expect(sanitizeHrSettings({ senderEmail: 7 }).senderEmail).toBe('info@sterlitee.com')
  })

  it('exit clearances: custom list kept, invalid rows dropped, duplicate ids removed, at most 10', () => {
    const result = sanitizeHrSettings({ exitClearances: [{ id: 'it', label: 'IT assets' }, { id: 'it', label: 'Dup' }, { id: '', label: 'No id' }, { id: 'x' }, 'junk'] })
    expect(result.exitClearances).toEqual([{ id: 'it', label: 'IT assets' }])
    const many = Array.from({ length: 15 }, (_, i) => ({ id: `c${i}`, label: `C${i}` }))
    expect(sanitizeHrSettings({ exitClearances: many }).exitClearances).toHaveLength(10)
  })

  it('an all-invalid clearance list falls back to the defaults', () => {
    expect(sanitizeHrSettings({ exitClearances: [{ id: '' }] }).exitClearances).toEqual(DEFAULT_EXIT_CLEARANCES)
  })

  it('entities: name required; optional phone/website/rera only when set; address clipped to 300', () => {
    const result = sanitizeHrSettings({ entities: [{ id: 'llp', name: ' Sterlitee LLP ', address: 'a'.repeat(400), phone: '' }, { id: 'noname', name: '' }] })
    expect(result.entities).toEqual([{ id: 'llp', name: 'Sterlitee LLP', address: 'a'.repeat(300) }])
  })

  it('shifts: bad times are dropped; weekly offs filtered and de-duplicated; out-of-range minutes fall back', () => {
    const result = sanitizeHrSettings({ shifts: [{ ...GOOD_SHIFT, weeklyOffs: [0, 0, 7, -1, 1.5, 6], graceMinutes: 500 }, { id: 'bad', start: '24:00', end: '18:00' }, { id: 'bad2', start: '9:30', end: '18:00' }] })
    expect(result.shifts).toEqual([{ ...GOOD_SHIFT, weeklyOffs: [0, 6], graceMinutes: 15 }])
  })

  it('a midnight shift (22:00-06:00) is accepted', () => {
    expect(sanitizeHrSettings({ shifts: [{ ...GOOD_SHIFT, id: 'night', start: '22:00', end: '06:00' }] }).shifts[0]).toMatchObject({ start: '22:00', end: '06:00' })
  })

  it('defaultShiftId must name a kept shift, else the first shift', () => {
    expect(sanitizeHrSettings({ shifts: [GOOD_SHIFT], defaultShiftId: 'general' }).defaultShiftId).toBe('field')
    expect(sanitizeHrSettings({ shifts: [GOOD_SHIFT, { ...GOOD_SHIFT, id: 'night' }], defaultShiftId: 'night' }).defaultShiftId).toBe('night')
  })

  it('role shift defaults pointing at a missing shift are dropped', () => {
    const result = sanitizeHrSettings({ shifts: [GOOD_SHIFT], roleShiftDefaults: { executive: 'field', accounts: 'gone', manager: 5 } })
    expect(result.roleShiftDefaults).toEqual({ executive: 'field' })
    expect(sanitizeHrSettings({ roleShiftDefaults: 'x' }).roleShiftDefaults).toEqual({})
  })

  it('leave types: unknown accrual becomes monthly, paid defaults true, encashable only when true', () => {
    const result = sanitizeHrSettings({ leaveTypes: [{ id: 'cl', name: 'CL', perYear: 12, accrual: 'weekly', carryForwardCap: 0, encashable: 'yes' }, { id: 'lop', name: 'LOP', perYear: 0, accrual: 'yearly', paid: false }] })
    expect(result.leaveTypes).toEqual([
      { id: 'cl', name: 'CL', perYear: 12, accrual: 'monthly', carryForwardCap: 0, paid: true, probationAllowed: false },
      { id: 'lop', name: 'LOP', perYear: 0, accrual: 'yearly', carryForwardCap: 0, paid: false, probationAllowed: false },
    ])
  })

  it('probationAllowed: an explicit true or false is kept, whatever the id', () => {
    const result = sanitizeHrSettings({ leaveTypes: [{ id: 'casual', name: 'CL', probationAllowed: true }, { id: 'sick', name: 'SL', probationAllowed: false }] })
    expect(result.leaveTypes.map(type => [type.id, type.probationAllowed])).toEqual([['casual', true], ['sick', false]])
  })

  it.each([undefined, null, 'true', 1, 0, {}])('probationAllowed %p (not a boolean) falls back to id === "sick"', value => {
    const result = sanitizeHrSettings({ leaveTypes: [{ id: 'sick', name: 'SL', probationAllowed: value }, { id: 'casual', name: 'CL', probationAllowed: value }, { id: 'earned', name: 'EL', probationAllowed: value }] })
    expect(result.leaveTypes.map(type => [type.id, type.probationAllowed])).toEqual([['sick', true], ['casual', false], ['earned', false]])
  })

  it('a stored doc without leave types gets the defaults, where only sick is allowed in probation', () => {
    expect(sanitizeHrSettings({}).leaveTypes.filter(type => type.probationAllowed).map(type => type.id)).toEqual(['sick'])
  })

  it.each([
    ['probationDays', 730, 730], ['probationDays', 731, 180], ['probationDays', 0, 0], ['probationDays', -1, 180],
    ['noticeDays', 365, 365], ['noticeDays', 366, 30], ['probationNoticeDays', 7, 7],
    ['probationReminderDays', 90, 90], ['probationReminderDays', 91, 15],
    ['payrollDay', 28, 28], ['payrollDay', 29, 28], ['payrollDay', 1, 1], ['payrollDay', 0, 28],
    ['payslipEmailDay', 5, 5], ['payslipEmailDay', 31, 1],
  ] as const)('%s = %p -> %p', (key, value, expected) => {
    expect(sanitizeHrSettings({ [key]: value })[key]).toBe(expected)
  })

  it('non-numeric day settings fall back', () => {
    expect(sanitizeHrSettings({ noticeDays: '45', probationDays: Number.NaN }).noticeDays).toBe(30)
    expect(sanitizeHrSettings({ probationDays: Number.NaN }).probationDays).toBe(180)
  })

  it('salary defaults: basic 1..100%, HRA 0..100% of basic', () => {
    expect(sanitizeHrSettings({ salaryDefaults: { basicPercent: 40, hraPercentOfBasic: 50 } }).salaryDefaults).toEqual({ basicPercent: 40, hraPercentOfBasic: 50 })
    expect(sanitizeHrSettings({ salaryDefaults: { basicPercent: 0, hraPercentOfBasic: 101 } }).salaryDefaults).toEqual({ basicPercent: 50, hraPercentOfBasic: 40 })
  })

  it('holidays: valid dates only, one per date, sorted', () => {
    const result = sanitizeHrSettings({ holidays: [{ date: '2026-12-25', name: 'Christmas' }, { date: '2026-01-26', name: 'Republic Day' }, { date: '2026-12-25', name: 'Dup' }, { date: '26/01/2026', name: 'Bad' }, { date: '2026-08-15', name: '' }] })
    expect(result.holidays).toEqual([{ date: '2026-01-26', name: 'Republic Day' }, { date: '2026-12-25', name: 'Christmas' }])
  })

  it('letter template bodies are clipped to 5,000 characters', () => {
    const result = sanitizeHrSettings({ letterTemplates: [{ id: 'offer', name: 'Offer', body: 'x'.repeat(MAX_LETTER_BODY + 50) }, { id: 'nobody', name: 'No body' }] })
    expect(result.letterTemplates).toHaveLength(1)
    expect(result.letterTemplates[0].body).toHaveLength(5000)
  })

  it('statutory: rates outside 0..1 fall back; verified only when exactly true; PT slabs sorted with bad "to" dropped', () => {
    const result = sanitizeHrSettings({ statutory: { epf: { rate: 1.2, wageCap: 20000 }, verified: 'yes', ptSlabs: [{ from: 25000, amount: 200, febAmount: 300 }, { from: 0, to: 0, amount: 0 }] } })
    expect(result.statutory.epf).toMatchObject({ rate: 0.12, wageCap: 20000 })
    expect(result.statutory.verified).toBe(false)
    expect(result.statutory.ptSlabs).toEqual([{ from: 0, amount: 0 }, { from: 25000, amount: 200, febAmount: 300 }])
    expect(sanitizeHrSettings({ statutory: { verified: true, verifiedBy: 'ca@firm.in', verifiedAt: 5 } }).statutory).toMatchObject({ verified: true, verifiedBy: 'ca@firm.in', verifiedAt: 5 })
  })
})

describe('phase 2 settings: everything admin-editable', () => {
  it('defaults: celebrations and HR tiles for admin + hr; no extra payroll viewers; interviews on calendar with position', () => {
    expect(DEFAULT_HR_SETTINGS.visibility).toEqual({ celebrationsRoles: ['admin', 'hr'], hrTilesRoles: ['admin', 'hr'], payrollViewerRoles: [] })
    expect(DEFAULT_HR_SETTINGS.interviews).toEqual({ addToCalendar: true, showPosition: true })
  })

  it('defaults reuse the engine policy defaults', () => {
    expect(DEFAULT_HR_SETTINGS.compOff).toEqual(DEFAULT_COMPOFF)
    expect(DEFAULT_HR_SETTINGS.regularize).toEqual(DEFAULT_REGULARIZE)
    expect(DEFAULT_HR_SETTINGS.incentives).toEqual(DEFAULT_INCENTIVES)
    expect(DEFAULT_HR_SETTINGS.approvalChains).toEqual(DEFAULT_CHAINS)
  })

  it('the sanitizer delegates comp-off, regularize, incentives and chains to the engine sanitizers', () => {
    const raw = { compOff: { claimWindowDays: 999, enabled: false }, regularize: { maxDaysBack: -3 }, incentives: { label: '  Bonus ' }, approvalChains: { leave: ['hr', 'bogus'], incentive: ['role:accounts'] } }
    const result = sanitizeHrSettings(raw)
    expect(result.compOff).toEqual(sanitizeCompOff(raw.compOff))
    expect(result.compOff).toMatchObject({ claimWindowDays: 365, enabled: false })
    expect(result.regularize).toEqual(sanitizeRegularize(raw.regularize))
    expect(result.incentives.label).toBe('Bonus')
    expect(result.approvalChains).toEqual(sanitizeChains(raw.approvalChains))
    expect(result.approvalChains.leave).toEqual(['hr'])
    expect(result.approvalChains.incentive).toEqual(['role:accounts'])
  })

  it('missing policy blocks fall back to defaults', () => {
    const result = sanitizeHrSettings({})
    expect([result.compOff, result.regularize, result.incentives, result.approvalChains]).toEqual([DEFAULT_COMPOFF, DEFAULT_REGULARIZE, DEFAULT_INCENTIVES, DEFAULT_CHAINS])
  })

  it('role lists: trimmed, de-duplicated, blanks and non-strings dropped, at most 30, ids clipped to 60', () => {
    const roles = [' hr ', 'hr', '', 7, null, 'accounts', 'x'.repeat(70), ...Array.from({ length: 40 }, (_, i) => `r${i}`)]
    const result = sanitizeHrSettings({ visibility: { celebrationsRoles: roles } }).visibility.celebrationsRoles
    expect(result.slice(0, 3)).toEqual(['hr', 'accounts', 'x'.repeat(60)])
    expect(result).toHaveLength(30)
  })

  it('an admin may clear a role list (empty stays empty); a non-array falls back', () => {
    const result = sanitizeHrSettings({ visibility: { celebrationsRoles: [], hrTilesRoles: 'hr', payrollViewerRoles: ['accounts'] } }).visibility
    expect(result).toEqual({ celebrationsRoles: [], hrTilesRoles: ['admin', 'hr'], payrollViewerRoles: ['accounts'] })
    expect(sanitizeHrSettings({ visibility: 'all' }).visibility).toEqual(DEFAULT_HR_SETTINGS.visibility)
  })

  it('interview flags kept when boolean, true otherwise', () => {
    expect(sanitizeHrSettings({ interviews: { addToCalendar: false, showPosition: false } }).interviews).toEqual({ addToCalendar: false, showPosition: false })
    expect(sanitizeHrSettings({ interviews: { addToCalendar: 'no', showPosition: 0 } }).interviews).toEqual({ addToCalendar: true, showPosition: true })
    expect(sanitizeHrSettings({ interviews: null }).interviews).toEqual({ addToCalendar: true, showPosition: true })
  })

  it('the phase 2 blocks survive the spec round trip', () => {
    const edited = { ...DEFAULT_HR_SETTINGS, compOff: { ...DEFAULT_COMPOFF, expiryDays: 60 }, visibility: { celebrationsRoles: [], hrTilesRoles: ['admin'], payrollViewerRoles: ['accounts'] }, interviews: { addToCalendar: false, showPosition: false }, approvalChains: { ...DEFAULT_CHAINS, leave: ['role:site-lead', 'hr'] as typeof DEFAULT_CHAINS.leave } }
    expect(HR_SETTINGS_SPEC.fromRemote(HR_SETTINGS_SPEC.toRemote(edited))).toEqual(edited)
  })
})
