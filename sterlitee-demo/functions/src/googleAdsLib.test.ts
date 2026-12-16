import { describe, expect, it } from 'vitest'
import { istDate, mapColumns, normalisePhone, parsePayload, pickAssignee } from './googleAdsLib'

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
