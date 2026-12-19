import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { normalisePhone } from './googleAdsLib'
import { DEFAULT_META, GRAPH_VERSION, mapFieldData, parseLeadgens, sanitizeMeta, verifySignature } from './metaLib'

// Edge cases for the pure Meta helpers: payload parsing, signature, field mapping, settings sanitizer.
const SECRET = 'app-secret-xyz'
const RAW = '{"object":"page","entry":[{"id":"P-1","changes":[]}]}'
const hex = (raw: string | Buffer, secret = SECRET) => createHmac('sha256', secret).update(raw).digest('hex')
const field = (name: string, ...values: unknown[]) => ({ name, values: values as string[] })

describe('verifySignature', () => {
  it('accepts sha256=<hex> over the raw bytes', () => {
    expect(verifySignature(Buffer.from(RAW), 'sha256=' + hex(RAW), SECRET)).toBe(true)
  })

  it.each([
    ['missing header', undefined],
    ['empty header', ''],
    ['no prefix', hex(RAW)],
    ['sha1 prefix', 'sha1=' + hex(RAW)],
    ['upper-case prefix', 'SHA256=' + hex(RAW)],
    ['upper-case hex', 'sha256=' + hex(RAW).toUpperCase()],
    ['truncated hex', 'sha256=' + hex(RAW).slice(0, 63)],
    ['extra char', 'sha256=' + hex(RAW) + '0'],
    ['garbled hex', 'sha256=' + 'z'.repeat(64)],
    ['trailing space', 'sha256=' + hex(RAW) + ' '],
    ['wrong secret', 'sha256=' + hex(RAW, 'other')],
    ['multi-byte chars of the same length', 'sha256=' + 'é'.repeat(32)],
  ])('%s → false without throwing', (_label, header) => {
    expect(() => verifySignature(Buffer.from(RAW), header, SECRET)).not.toThrow()
    expect(verifySignature(Buffer.from(RAW), header, SECRET)).toBe(false)
  })

  it('a signature over re-serialised JSON does not match the raw body', () => {
    const raw = '{ "object": "page",\n  "entry": [] }'
    const reserialised = JSON.stringify(JSON.parse(raw))
    expect(verifySignature(Buffer.from(raw), 'sha256=' + hex(reserialised), SECRET)).toBe(false)
  })

  it('missing raw body or empty secret → false', () => {
    expect(verifySignature(undefined, 'sha256=' + hex(RAW), SECRET)).toBe(false)
    expect(verifySignature(Buffer.from(RAW), 'sha256=' + hex(RAW, ''), '')).toBe(false)
  })

  it('an empty raw body still verifies when signed', () => {
    expect(verifySignature(Buffer.alloc(0), 'sha256=' + hex(''), SECRET)).toBe(true)
  })
})

describe('parseLeadgens', () => {
  const change = (value: unknown, fieldName = 'leadgen') => ({ field: fieldName, value })

  it.each([
    ['null', null],
    ['array', []],
    ['string', 'page'],
    ['object user', { object: 'user', entry: [{ changes: [change({ leadgen_id: '1' })] }] }],
    ['object instagram', { object: 'instagram', entry: [{ changes: [change({ leadgen_id: '1' })] }] }],
    ['no entry', { object: 'page' }],
    ['entry not array', { object: 'page', entry: {} }],
    ['empty entry', { object: 'page', entry: [] }],
    ['entry without changes', { object: 'page', entry: [{ id: 'P' }] }],
    ['feed change', { object: 'page', entry: [{ changes: [change({ leadgen_id: '1' }, 'feed')] }] }],
    ['missing leadgen_id', { object: 'page', entry: [{ changes: [change({ form_id: 'F' })] }] }],
    ['blank leadgen_id', { object: 'page', entry: [{ changes: [change({ leadgen_id: '   ' })] }] }],
    ['value not object', { object: 'page', entry: [{ changes: [change('x')] }] }],
  ])('%s → nothing', (_label, body) => {
    expect(parseLeadgens(body)).toEqual([])
  })

  it('collects every leadgen across entries and changes, skipping junk in between', () => {
    const body = {
      object: 'page',
      entry: [
        { id: 'P-1', changes: [change({ leadgen_id: 'A', form_id: 'F1' }), change({ item: 'x' }, 'feed'), null] },
        null,
        { id: 'P-2', changes: [change({ leadgen_id: 123, form_id: 9, ad_id: 'AD' })] },
      ],
    }
    expect(parseLeadgens(body)).toEqual([
      { leadgenId: 'A', formId: 'F1', pageId: 'P-1', adId: '' },
      { leadgenId: '123', formId: '9', pageId: 'P-2', adId: 'AD' },
    ])
  })

  it('keeps duplicates in one delivery (dedupe happens downstream) and trims ids', () => {
    const body = { object: 'page', entry: [{ id: 'P', changes: [change({ leadgen_id: ' A ' }), change({ leadgen_id: 'A' })] }] }
    expect(parseLeadgens(body).map(item => item.leadgenId)).toEqual(['A', 'A'])
  })
})

describe('mapFieldData', () => {
  it('full_name wins over first/last name', () => {
    expect(mapFieldData([field('first_name', 'A'), field('last_name', 'B'), field('full_name', 'Full Name')], {}).name).toBe('Full Name')
  })

  it('first_name + last_name are joined when there is no full_name, either alone works', () => {
    expect(mapFieldData([field('first_name', 'Asha'), field('last_name', 'Rao')], {}).name).toBe('Asha Rao')
    expect(mapFieldData([field('last_name', 'Rao')], {}).name).toBe('Rao')
  })

  it.each([
    ['+91 98765 43210'],
    ['0091 98765 43210'],
    ['+91-98765-43210'],
    ['98765-43210'],
    ['09876543210'],
    ['p:+919876543210'],
    ['919876543210'],
  ])('phone %s → 9876543210, same as the website path', raw => {
    expect(mapFieldData([field('phone_number', raw)], {}).phone).toBe('9876543210')
    expect(mapFieldData([field('phone_number', raw)], {}).phone).toBe(normalisePhone(raw, '91'))
  })

  it('numbers outside 8-15 digits are blanked and flagged; foreign numbers in range pass', () => {
    const short = mapFieldData([field('phone_number', '12345')], {})
    expect(short.phone).toBe('')
    expect(short.flags).toEqual(['Phone needs correction (was 12345)'])
    expect(mapFieldData([field('phone_number', '1'.repeat(16))], {}).phone).toBe('')
    expect(mapFieldData([field('phone_number', '+44 7911 123456')], {}).phone).toBe('447911123456')
  })

  it('email is lower-cased and trimmed', () => {
    expect(mapFieldData([field('email', '  Asha@Example.COM ')], {}).email).toBe('asha@example.com')
  })

  it('an invalid email is not stored as email; the raw value goes to the flags', () => {
    const mapped = mapFieldData([field('email', 'not an email')], {})
    expect(mapped.email).toBe('')
    expect(mapped.flags).toEqual(['Email given: not an email'])
  })

  it('city, and unknown fields become notes with underscores spaced', () => {
    const mapped = mapFieldData([field('city', 'Pune'), field('budget_range', '80L', '1Cr')], {})
    expect(mapped.city).toBe('Pune')
    expect(mapped.notes).toEqual([{ q: 'budget range', a: '80L, 1Cr' }])
  })

  it('field names are matched case-insensitively', () => {
    expect(mapFieldData([field('EMAIL', 'A@B.CO'), field('Full_Name', 'X')], {})).toMatchObject({ email: 'a@b.co', name: 'X' })
  })

  it('admin fieldMap overrides the built-in targets', () => {
    const mapped = mapFieldData([field('mobile', '9876543210'), field('email', 'a@b.co'), field('your_city', 'Pune')], { mobile: 'phone', email: 'note', your_city: 'city' })
    expect(mapped).toMatchObject({ phone: '9876543210', email: '', city: 'Pune', notes: [{ q: 'email', a: 'a@b.co' }] })
  })

  it('empty and whitespace values are ignored; the first non-empty value wins', () => {
    const mapped = mapFieldData([field('full_name', '   '), field('full_name', 'Real'), field('email', ''), field('city'), field('note_q', '  ')], {})
    expect(mapped).toMatchObject({ name: 'Real', email: '', city: '', notes: [] })
  })

  it('prototype-ish field names do not hit Object.prototype', () => {
    const mapped = mapFieldData([field('constructor', 'x'), field('__proto__', 'y'), field('toString', 'z')], {})
    expect(mapped.notes.map(note => note.a)).toEqual(['x', 'y', 'z'])
  })

  it('junk field_data is tolerated', () => {
    expect(mapFieldData(undefined, {})).toMatchObject({ name: 'Meta lead', phone: '', email: '', notes: [] })
    expect(mapFieldData([null, { name: 'x' }, { values: ['y'] }] as never, {})).toMatchObject({ name: 'Meta lead', notes: [] })
  })

  it('no name falls back to the phone tail, or a bare "Meta lead" when phone and email are both missing', () => {
    expect(mapFieldData([field('phone_number', '9876543210')], {}).name).toBe('Meta lead 3210')
    expect(mapFieldData([field('city', 'Pune')], {})).toMatchObject({ name: 'Meta lead', phone: '', email: '' })
  })
})

describe('sanitizeMeta', () => {
  it.each([[undefined], [null], ['x'], [[]], [42]])('%s → defaults', raw => {
    expect(sanitizeMeta(raw)).toEqual(DEFAULT_META)
  })

  it('defaults: enabled, refuse when paused, skip away, Meta/Instagram labels, no assignees key', () => {
    const value = sanitizeMeta({})
    expect(value).toMatchObject({ enabled: true, pausedBehaviour: 'refuse', skipAway: true, sourceLabel: 'Meta Lead Ad', instagramSourceLabel: 'Instagram Lead Ad', defaultStatus: 'pre-fresh' })
    expect('assignees' in value).toBe(false)
  })

  it('only literal false disables; other falsy values keep it on', () => {
    expect(sanitizeMeta({ enabled: false, skipAway: false })).toMatchObject({ enabled: false, skipAway: false })
    expect(sanitizeMeta({ enabled: 0, skipAway: 'false' })).toMatchObject({ enabled: false, skipAway: true })
  })

  it('unknown pausedBehaviour falls back to refuse', () => {
    expect(sanitizeMeta({ pausedBehaviour: 'keepUnassigned' }).pausedBehaviour).toBe('keepUnassigned')
    expect(sanitizeMeta({ pausedBehaviour: 'KEEPUNASSIGNED' }).pausedBehaviour).toBe('refuse')
  })

  it('assignees: non-strings and blanks dropped, trimmed, capped at 100; an empty list stays empty', () => {
    expect(sanitizeMeta({ assignees: [' Ravi ', '', '  ', 3, null, 'Meera'] }).assignees).toEqual(['Ravi', 'Meera'])
    expect(sanitizeMeta({ assignees: Array.from({ length: 150 }, (_, i) => `P${i}`) }).assignees).toHaveLength(100)
    expect(sanitizeMeta({ assignees: [] }).assignees).toEqual([])
    expect(sanitizeMeta({ assignees: 'Ravi' }).assignees).toBeUndefined()
  })

  it('text fields are trimmed, clipped, and blank/non-string values fall back', () => {
    const value = sanitizeMeta({ defaultProject: '  P  ', defaultStatus: 's'.repeat(100), sourceLabel: '   ', instagramSourceLabel: 7 })
    expect(value.defaultProject).toBe('P')
    expect(value.defaultStatus).toHaveLength(60)
    expect(value.sourceLabel).toBe('Meta Lead Ad')
    expect(value.instagramSourceLabel).toBe('Instagram Lead Ad')
    expect(sanitizeMeta({ sourceLabel: 'x'.repeat(41) }).sourceLabel).toHaveLength(40)
  })

  it('formProjects: blank keys/values and non-strings dropped, at most 50 rows', () => {
    expect(sanitizeMeta({ formProjects: { ' F1 ': ' Proj ', '': 'x', F2: '', F3: 9 } }).formProjects).toEqual({ F1: 'Proj' })
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`F${i}`, 'P']))
    expect(Object.keys(sanitizeMeta({ formProjects: many }).formProjects)).toHaveLength(50)
    expect(sanitizeMeta({ formProjects: ['a'] }).formProjects).toEqual({})
  })

  it('fieldMap: keys lower-cased/trimmed, only known targets kept', () => {
    expect(sanitizeMeta({ fieldMap: { ' Mobile ': 'phone', x: 'budget', y: 'NAME', z: null } }).fieldMap).toEqual({ mobile: 'phone' })
  })
})

it('GRAPH_VERSION is a vNN.N constant', () => {
  expect(GRAPH_VERSION).toMatch(/^v\d+\.\d+$/)
})

describe('mapFieldData custom_disclaimer_responses', () => {
  const map = { wa_opt_in: 'waOptIn' } as const
  it('a checked mapped checkbox sets waOptIn', () => {
    expect(mapFieldData([], map, 10, [{ checkbox_key: 'wa_opt_in', is_checked: true }]).waOptIn).toBe(true)
    expect(mapFieldData([], map, 10, [{ checkbox_key: 'WA_OPT_IN', is_checked: 'true' }]).waOptIn).toBe(true)
  })
  it('unchecked, unmapped or junk responses never set it', () => {
    expect(mapFieldData([], map, 10, [{ checkbox_key: 'wa_opt_in', is_checked: false }]).waOptIn).toBe(false)
    expect(mapFieldData([], map, 10, [{ checkbox_key: 'other', is_checked: true }]).waOptIn).toBe(false)
    expect(mapFieldData([], {}, 10, [{ checkbox_key: 'wa_opt_in', is_checked: true }]).waOptIn).toBe(false)
    expect(mapFieldData([], { wa_opt_in: 'note' }, 10, [{ checkbox_key: 'wa_opt_in', is_checked: true }]).waOptIn).toBe(false)
    expect(mapFieldData([], map, 10, [null, {}, { checkbox_key: 'wa_opt_in' }] as never).waOptIn).toBe(false)
    expect(mapFieldData([], map, 10, 'x' as never).waOptIn).toBe(false)
  })
  it('an unchecked checkbox does not cancel a yes from field_data', () => {
    expect(mapFieldData([field('wa_opt_in', 'yes')], map, 10, [{ checkbox_key: 'wa_opt_in', is_checked: false }]).waOptIn).toBe(true)
  })
})
