import { describe, expect, it } from 'vitest'
import { awayToday, DEFAULT_COLUMN_MAP, DEFAULT_GOOGLE_ADS, istDate, mapColumns, normalisePhone, parsePayload, pickAssignee, sanitizeGoogleAds } from './googleAdsLib'

const column = (column_id: string, string_value: unknown, column_name = '') => ({ column_id, column_name, string_value })

describe('parsePayload', () => {
  it.each([[null], [undefined], ['x'], [42], [{}], [{ lead_id: '' }], [{ lead_id: '   ' }], [{ lead_id: null }]])('rejects %j', body => {
    expect(parsePayload(body)).toBeNull()
  })

  it('accepts numeric ids and trims string ids', () => {
    expect(parsePayload({ lead_id: 123456789, form_id: 11, campaign_id: 22 })).toMatchObject({ leadId: '123456789', formId: '11', campaignId: '22' })
    expect(parsePayload({ lead_id: '  abc ' })?.leadId).toBe('abc')
  })

  it.each([[true, true], ['true', true], [false, false], ['false', false], [1, false], [undefined, false]])('is_test %j → %s', (value, expected) => {
    expect(parsePayload({ lead_id: 'x', is_test: value })?.isTest).toBe(expected)
  })

  it('upper-cases column ids and drops empty or malformed columns', () => {
    const lead = parsePayload({
      lead_id: 'x',
      user_column_data: [column('full_name', ' Asha '), column('EMAIL', ''), null, 'junk', column('', 'Yes', 'Visit soon?'), column('', 'orphan')],
    })
    expect(lead?.columns).toEqual([{ id: 'FULL_NAME', name: '', value: 'Asha' }, { id: '', name: 'Visit soon?', value: 'Yes' }])
  })

  it('treats a non-array user_column_data as no columns and keeps the key', () => {
    expect(parsePayload({ lead_id: 'x', user_column_data: 'nope', google_key: ' k ' })).toMatchObject({ columns: [], googleKey: 'k' })
  })
})

describe('mapColumns', () => {
  const columns = (...items: Array<[string, string, string?]>) => items.map(([id, value, name = '']) => ({ id, name, value }))

  it('prefers FULL_NAME, else joins FIRST_NAME and LAST_NAME', () => {
    expect(mapColumns(columns(['FULL_NAME', 'Asha Rao'], ['FIRST_NAME', 'X'])).name).toBe('Asha Rao')
    expect(mapColumns(columns(['FIRST_NAME', 'Asha'], ['LAST_NAME', 'Rao'])).name).toBe('Asha Rao')
    expect(mapColumns(columns(['LAST_NAME', 'Rao'])).name).toBe('Rao')
    expect(mapColumns([]).name).toBe('Google Ads lead')
  })

  it('without name columns falls back to "Google Ads lead" plus the last 4 phone digits', () => {
    expect(mapColumns(columns(['PHONE_NUMBER', '+91 98765 43210'])).name).toBe('Google Ads lead 3210')
    expect(mapColumns(columns(['EMAIL', 'a@b.com'], ['FULL_NAME', ''])).name).toBe('Google Ads lead')
  })

  it('normalises phone, lower-cases email and keeps city', () => {
    expect(mapColumns(columns(['PHONE_NUMBER', '+91 98765 43210'], ['EMAIL', 'Asha@Example.COM'], ['CITY', 'Pune']))).toMatchObject({ phone: '9876543210', email: 'asha@example.com', city: 'Pune' })
  })

  it('turns non-standard columns into Q/A lines, falling back to the id as the question', () => {
    expect(mapColumns(columns(['FULL_NAME', 'A'], ['', 'Next month', 'When will you visit?'], ['POSTAL_CODE', '411001'])).custom).toEqual([{ q: 'When will you visit?', a: 'Next month' }, { q: 'POSTAL_CODE', a: '411001' }])
  })
})

describe('normalisePhone', () => {
  it.each([
    ['9876543210', '9876543210'],
    ['+91 98765 43210', '9876543210'],
    ['+91-98765-43210', '9876543210'],
    ['919876543210', '9876543210'],
    ['09876543210', '9876543210'],
    ['(098765) 43210', '9876543210'],
    ['', ''],
    ['abc', ''],
  ])('%j → %j', (raw, expected) => {
    expect(normalisePhone(raw)).toBe(expected)
  })

  it.each([['0919876543210'], ['00919876543210'], ['0091 98765 43210']])('strips the 0 trunk and 00 international prefixes (%j)', raw => {
    expect(normalisePhone(raw)).toBe('9876543210')
  })

  it('leaves a 10-digit number starting with 91 alone', () => {
    expect(normalisePhone('9198765432')).toBe('9198765432')
  })
})

describe('istDate', () => {
  it('converts to the IST calendar date on both sides of IST midnight', () => {
    expect(istDate(new Date('2026-12-16T18:29:59Z'))).toBe('2026-12-16')
    expect(istDate(new Date('2026-12-16T18:30:00Z'))).toBe('2026-12-17')
  })

  it('handles the Google lead_submit_time format', () => {
    expect(istDate(new Date('2026-12-16 20:00:00+0000'))).toBe('2026-12-17')
  })
})

describe('pickAssignee', () => {
  it('rotates through assignees and advances the index', () => {
    expect(pickAssignee(['Ravi', 'Meera'], 0)).toEqual({ exec: 'Ravi', nextIndex: 1 })
    expect(pickAssignee(['Ravi', 'Meera'], 1)).toEqual({ exec: 'Meera', nextIndex: 2 })
    expect(pickAssignee(['Ravi', 'Meera'], 2)).toEqual({ exec: 'Ravi', nextIndex: 3 })
  })

  it('skips non-string and empty entries', () => {
    expect(pickAssignee(['', 7, 'Ravi', null], 5)).toEqual({ exec: 'Ravi', nextIndex: 6 })
  })

  it.each([[undefined], [-3], ['2'], [Number.NaN]])('treats nextIndex %j as 0', nextIndex => {
    expect(pickAssignee(['Ravi', 'Meera'], nextIndex)).toEqual({ exec: 'Ravi', nextIndex: 1 })
  })

  it('floors a fractional index', () => {
    expect(pickAssignee(['Ravi', 'Meera'], 1.7)).toEqual({ exec: 'Meera', nextIndex: 2 })
  })

  it.each([[undefined], [[]], ['Ravi'], [[1, '']]])('with no usable assignees (%j) leaves exec blank and the index unchanged', assignees => {
    expect(pickAssignee(assignees, 4)).toEqual({ exec: '', nextIndex: 4 })
  })
})

describe('pickAssignee with people away', () => {
  const team = ['Ravi', 'Meera', 'Arjun']

  it('skips someone away today and moves the pointer past whoever is chosen', () => {
    expect(pickAssignee(team, 0, new Set(['Ravi']))).toEqual({ exec: 'Meera', nextIndex: 2 })
    expect(pickAssignee(team, 1, new Set(['Meera', 'Arjun']))).toEqual({ exec: 'Ravi', nextIndex: 4 })
  })

  it('wraps around the end of the list', () => {
    expect(pickAssignee(team, 2, new Set(['Arjun']))).toEqual({ exec: 'Ravi', nextIndex: 4 })
  })

  it('everyone away → normal order (fallback), pointer advances by one', () => {
    expect(pickAssignee(team, 1, new Set(team))).toEqual({ exec: 'Meera', nextIndex: 2 })
  })

  it('names not on the rota in the away set change nothing', () => {
    expect(pickAssignee(team, 0, new Set(['Nobody']))).toEqual({ exec: 'Ravi', nextIndex: 1 })
  })

  it('away matching is exact (case-sensitive CRM names)', () => {
    expect(pickAssignee(team, 0, new Set(['ravi']))).toEqual({ exec: 'Ravi', nextIndex: 1 })
  })

  it('consecutive leads keep rotating fairly around an absentee', () => {
    const away = new Set(['Meera'])
    let index = 0
    const picks: string[] = []
    for (let lead = 0; lead < 4; lead++) {
      const pick = pickAssignee(team, index, away)
      picks.push(pick.exec)
      index = pick.nextIndex
    }
    expect(picks).toEqual(['Ravi', 'Arjun', 'Ravi', 'Arjun'])
  })
})

describe('awayToday', () => {
  const today = '2026-12-17'
  const staff = [
    { id: 'E1', email: 'Ravi@Example.com', crmName: 'Ravi', name: 'Ravi Kumar' },
    { id: 'E2', email: 'meera@example.com', name: 'Meera' },
    { id: 'E3', email: 'arjun@example.com', crmName: '  ', name: 'Arjun' },
  ]
  const leave = (email: string, extra: Record<string, unknown> = {}) => ({ type: 'leave', status: 'approved', employeeEmail: email, payload: { from: today, to: today }, ...extra })

  it('approved full-day leave covering today (case-insensitive email) → CRM name, else name', () => {
    expect([...awayToday(today, [leave('ravi@example.com'), leave('meera@example.com')], [], staff)].sort()).toEqual(['Meera', 'Ravi'])
  })

  it('range boundaries are inclusive', () => {
    expect(awayToday(today, [leave('meera@example.com', { payload: { from: '2026-12-10', to: today } })], [], staff)).toEqual(new Set(['Meera']))
    expect(awayToday(today, [leave('meera@example.com', { payload: { from: today, to: '2026-12-20' } })], [], staff)).toEqual(new Set(['Meera']))
    expect(awayToday(today, [leave('meera@example.com', { payload: { from: '2026-12-18', to: '2026-12-20' } })], [], staff).size).toBe(0)
  })

  it('pending/rejected leave, half-day leave and non-leave requests do not count', () => {
    const rows = [
      leave('meera@example.com', { status: 'pending' }),
      leave('meera@example.com', { status: 'rejected' }),
      leave('meera@example.com', { payload: { from: today, to: today, halfDay: true } }),
      leave('meera@example.com', { type: 'advance' }),
      leave('meera@example.com', { payload: { from: 20261217, to: 20261217 } }),
    ]
    expect(awayToday(today, rows, [], staff).size).toBe(0)
  })

  it('HR-marked absent or leave today counts; auto-derived absence does not', () => {
    const attendance = [{ empId: 'E2', status: 'absent', source: 'hr' }, { empId: 'E3', status: 'leave', source: 'hr' }, { empId: 'E1', status: 'absent', source: 'auto' }]
    expect([...awayToday(today, [], attendance, staff)].sort()).toEqual(['Arjun', 'Meera'])
  })

  it('staff without any name are ignored; empty inputs → empty set', () => {
    expect(awayToday(today, [leave('x@example.com')], [], [{ id: 'X', email: 'x@example.com' }]).size).toBe(0)
    expect(awayToday(today, [], [], []).size).toBe(0)
  })
})

describe('sanitizeGoogleAds', () => {
  it.each([undefined, null, 'x', 5, [], {}])('%j → defaults with no assignees key', raw => {
    const result = sanitizeGoogleAds(raw)
    expect(result).toEqual(DEFAULT_GOOGLE_ADS)
    expect(result).not.toHaveProperty('assignees')
  })

  it('assignees: only an array counts; blanks and non-strings are removed; an empty array is kept', () => {
    expect(sanitizeGoogleAds({ assignees: 'Ravi' })).not.toHaveProperty('assignees')
    expect(sanitizeGoogleAds({ assignees: null })).not.toHaveProperty('assignees')
    expect(sanitizeGoogleAds({ assignees: [' Ravi ', '', 7, 'Meera'] }).assignees).toEqual(['Ravi', 'Meera'])
    expect(sanitizeGoogleAds({ assignees: [] }).assignees).toEqual([])
  })

  it('enabled and skipAway are true unless explicitly false', () => {
    expect(sanitizeGoogleAds({ enabled: 'no', skipAway: 0 })).toMatchObject({ enabled: true, skipAway: true })
    expect(sanitizeGoogleAds({ enabled: false, skipAway: false })).toMatchObject({ enabled: false, skipAway: false })
  })

  it('text fields: blank falls back, values trimmed', () => {
    expect(sanitizeGoogleAds({ defaultProject: '  ', defaultStatus: ' pre-interested ' })).toMatchObject({ defaultProject: 'Sterlitee Regal Park', defaultStatus: 'pre-interested' })
  })

  it('countryCode: 1-4 digits only', () => {
    expect(sanitizeGoogleAds({ countryCode: '44' }).countryCode).toBe('44')
    expect(sanitizeGoogleAds({ countryCode: '+44' }).countryCode).toBe('91')
    expect(sanitizeGoogleAds({ countryCode: '12345' }).countryCode).toBe('91')
    expect(sanitizeGoogleAds({ countryCode: 44 }).countryCode).toBe('91')
  })

  it('phoneLength: integer 6..15, both ends', () => {
    expect([6, 15, 5, 16, 10.5, '10'].map(phoneLength => sanitizeGoogleAds({ phoneLength }).phoneLength)).toEqual([6, 15, 10, 10, 10, 10])
  })

  it('columns: upper-cased, deduplicated, empty lists fall back per field', () => {
    const result = sanitizeGoogleAds({ columns: { phone: ['mobile', 'MOBILE', ' work_phone '], email: [], name: 'FULL_NAME' } })
    expect(result.columns).toEqual({ ...DEFAULT_COLUMN_MAP, phone: ['MOBILE', 'WORK_PHONE'] })
  })

  it('pausedBehaviour: only keepUnassigned is kept; anything else is refuse', () => {
    expect(sanitizeGoogleAds({ pausedBehaviour: 'keepUnassigned' }).pausedBehaviour).toBe('keepUnassigned')
    expect(sanitizeGoogleAds({ pausedBehaviour: 'drop' }).pausedBehaviour).toBe('refuse')
  })
})

describe('mapColumns with a custom map', () => {
  const map = { ...DEFAULT_COLUMN_MAP, phone: ['MOBILE', 'PHONE_NUMBER'], city: ['LOCALITY'] }

  it('the first mapped id with a value wins; mapped columns are not repeated as custom answers', () => {
    const result = mapColumns([
      { id: 'FULL_NAME', name: '', value: 'Test Person' },
      { id: 'PHONE_NUMBER', name: '', value: '9876500002' },
      { id: 'MOBILE', name: '', value: '9876500001' },
      { id: 'LOCALITY', name: '', value: 'Test Town' },
      { id: 'BUDGET', name: 'Budget?', value: '1 cr' },
    ], map)
    expect(result).toMatchObject({ name: 'Test Person', phone: '9876500001', city: 'Test Town' })
    expect(result.custom).toEqual([{ q: 'Budget?', a: '1 cr' }])
  })

  it('a mapped entry matches a custom question by its column name, case-insensitively', () => {
    const result = mapColumns([
      { id: '', name: 'Mobile', value: '9876500003' },
      { id: '', name: 'Your Locality', value: 'Test Town' },
    ], { ...DEFAULT_COLUMN_MAP, phone: ['MOBILE'], city: ['YOUR LOCALITY'] })
    expect(result).toMatchObject({ phone: '9876500003', city: 'Test Town' })
    expect(result.custom).toEqual([])
  })

  it('without a map the defaults apply (unchanged behaviour)', () => {
    expect(mapColumns([{ id: 'PHONE_NUMBER', name: '', value: '+91 98765 00004' }]).phone).toBe('9876500004')
  })

  it('phone rules are passed through to normalisation', () => {
    expect(mapColumns([{ id: 'PHONE_NUMBER', name: '', value: '+44 7700 900123' }], DEFAULT_COLUMN_MAP, { countryCode: '44', phoneLength: 10 }).phone).toBe('7700900123')
  })
})

describe('normalisePhone with country rules', () => {
  it.each([
    ['+1 212 555 0100', '1', 10, '2125550100'],
    ['0044 7700 900123', '44', 10, '7700900123'],
    ['07700 900123', '44', 10, '7700900123'],
    ['919876500001', '91', 10, '9876500001'],
    ['91234567', '91', 8, '91234567'],
    ['6591234567', '65', 8, '91234567'],
  ])('%j (code %s, length %d) → %j', (raw, code, length, expected) => {
    expect(normalisePhone(raw, code, length)).toBe(expected)
  })

  it('a number already at the national length is never stripped, even if it starts with the code', () => {
    expect(normalisePhone('9123456789', '91', 10)).toBe('9123456789')
  })

  it('an empty country code strips only trunk prefixes', () => {
    expect(normalisePhone('00919876500001', '', 10)).toBe('919876500001')
  })
})
