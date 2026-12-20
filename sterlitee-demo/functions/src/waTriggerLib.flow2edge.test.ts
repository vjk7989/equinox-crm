import { describe, expect, it } from 'vitest'
import { blankContext, buildOutbox, matchTemplates, type Brand, type Candidate, type TemplateLite } from './waTriggerLib'

// Edge cases for B1 (send-time header and quick-reply parameters, missed_call trigger), written from the plan's AC only.
const tpl = (extra: Partial<TemplateLite> = {}): TemplateLite => ({ id: 't', name: 't', channel: 'whatsapp', body: 'Hi {{first_name}}', api: { enabled: true, name: 'n_t', language: 'en' }, ...extra })
const cand = (template: TemplateLite): Candidate => ({ dedupeKey: 'k', template, event: 'new_lead', leadId: 'L1', context: blankContext({ name: 'Asha Rao' }) })
const build = (template: TemplateLite, brand?: Brand) => buildOutbox(cand(template), 5, brand).data
const header = (data: Record<string, unknown>) => (data.template as { header?: Record<string, unknown> }).header
const buttons = (data: Record<string, unknown>) => (data.template as { buttons?: unknown }).buttons
const doc = (mediaUrl: string) => tpl({ header: { type: 'document', mediaUrl } })
const loc = tpl({ header: { type: 'location' } })
const centre = { name: 'Sales Centre', address: 'Electronic City', latitude: 12.84, longitude: 77.66 }

describe('document filename (last path segment)', () => {
  it.each([
    ['plain', 'https://cdn.x.io/a/b/Brochure.pdf', 'Brochure.pdf'],
    ['query and fragment dropped', 'https://cdn.x.io/Brochure.pdf?alt=media&token=x#page=2', 'Brochure.pdf'],
    ['fragment only', 'https://cdn.x.io/Brochure.pdf#p', 'Brochure.pdf'],
    ['percent-encoded unicode', 'https://cdn.x.io/%E0%A4%AC%E0%A5%8D%E0%A4%B0.pdf', 'ब्र.pdf'],
    ['surrounding spaces in the stored link', '  https://cdn.x.io/Brochure.pdf  ', 'Brochure.pdf'],
  ])('%s', (_label, url, filename) => {
    expect(header(build(doc(url)))).toMatchObject({ type: 'document', filename })
  })
  it('the link is trimmed but otherwise sent as stored', () => {
    expect(header(build(doc('  https://cdn.x.io/Brochure.pdf?alt=media  ')))?.link).toBe('https://cdn.x.io/Brochure.pdf?alt=media')
  })
  it('a whitespace-only media link adds no header', () => {
    expect(header(build(doc('   ')))).toBeUndefined()
  })
  // BUG: functions/src/waTriggerLib.ts:142 lastSegment calls decodeURIComponent on raw admin input; a stray '%' (e.g. "50%-off.pdf")
  // throws URIError, so buildOutbox throws and enqueue aborts every later candidate of the same trigger.
  // Fix: wrap the decode: `try { return decodeURIComponent(seg) } catch { return seg }`.
  it('a link with a malformed percent escape still builds (filename kept raw)', () => {
    expect(header(build(doc('https://cdn.x.io/50%-off.pdf')))).toMatchObject({ type: 'document', filename: '50%-off.pdf' })
  })
})

describe('location header from brand.centre', () => {
  it.each([
    ['zero coordinates (numbers)', 0, 0],
    ['zero coordinates (strings)', '0', '0'],
    ['negative coordinates', -33.86, -151.2],
    ['exact limits', 90, 180],
    ['exact negative limits', -90, -180],
  ])('%s are a valid centre', (_label, latitude, longitude) => {
    const data = build(loc, { centre: { ...centre, latitude, longitude } })
    expect(data.status).toBe('queued')
    expect(header(data)).toMatchObject({ type: 'location', latitude: Number(latitude), longitude: Number(longitude) })
  })
  it('a centre with no name or address still sends, with empty strings (never undefined)', () => {
    const data = build(loc, { centre: { latitude: 12.84, longitude: 77.66 } })
    expect(data.status).toBe('queued')
    expect(header(data)).toEqual({ type: 'location', latitude: 12.84, longitude: 77.66, name: '', address: '' })
  })
  it.each([
    ['missing latitude', { longitude: 77.66 }],
    ['missing longitude', { latitude: 12.84 }],
    ['NaN', { latitude: Number.NaN, longitude: 77.66 }],
    ['Infinity', { latitude: Number.POSITIVE_INFINITY, longitude: 77.66 }],
  ])('%s is held as no_centre', (_label, partial) => {
    const data = build(loc, { centre: partial as Brand['centre'] })
    expect(data).toMatchObject({ status: 'held', reason: 'no_centre' })
    expect(header(data)).toBeUndefined()
  })
  // BUG: functions/src/waTriggerLib.ts:151 only rejects '' and non-finite values. Number(null) and Number('  ') are 0, so a cleared
  // admin field (null / spaces) sends a pin at 0,0 (Gulf of Guinea) instead of holding as no_centre.
  // Fix: treat null and blank strings as missing: `const blank = (v: unknown) => v == null || (typeof v === 'string' && !v.trim())`.
  it('a cleared (null) latitude is held as no_centre, not sent as 0', () => {
    expect(build(loc, { centre: { ...centre, latitude: null as unknown as number } })).toMatchObject({ status: 'held', reason: 'no_centre' })
  })
  it('a whitespace-only latitude is held as no_centre, not sent as 0', () => {
    expect(build(loc, { centre: { ...centre, latitude: '  ' } })).toMatchObject({ status: 'held', reason: 'no_centre' })
  })
  // BUG: functions/src/waTriggerLib.ts:151 has no range check; latitude 91 / longitude 181 (e.g. swapped or mistyped) is queued and
  // every send then fails at Meta. Fix: also require `Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180`, else no_centre.
  it.each([
    ['latitude above 90', 90.0001, 77.66],
    ['latitude below -90', -91, 77.66],
    ['longitude above 180', 12.84, 180.5],
    ['longitude below -180', 12.84, -181],
  ])('%s is held as no_centre', (_label, latitude, longitude) => {
    expect(build(loc, { centre: { ...centre, latitude, longitude } })).toMatchObject({ status: 'held', reason: 'no_centre' })
  })
  it('a held item keeps its id, dedupe key and body so a retry after fixing the centre is still deduped', () => {
    const held = buildOutbox(cand(loc), 5)
    const sent = buildOutbox(cand(loc), 5, { centre })
    expect(held.id).toBe(sent.id)
    expect(held.data).toMatchObject({ dedupeKey: 'k', body: 'Hi Asha', status: 'held', reason: 'no_centre' })
    expect(sent.data).not.toHaveProperty('reason')
  })
  it('a non-location template ignores a missing centre', () => {
    expect(build(doc('https://cdn.x.io/a.pdf')).status).toBe('queued')
  })
})

describe('quick-reply payload index', () => {
  const QR = (value: string) => ({ type: 'quick_reply' as const, label: value || 'x', value })
  const URL_ = { type: 'url' as const, label: 'Site', value: 'https://x.io' }
  const PHONE = { type: 'phone' as const, label: 'Call', value: '+919876543210' }
  it('quick replies after two URL buttons keep their position in the full array (2, 3, 4)', () => {
    expect(buttons(build(tpl({ buttons: [URL_, { ...URL_, label: 'Two' }, QR('a'), QR('b'), QR('c')] })))).toEqual([
      { index: 2, payload: 'n:a' }, { index: 3, payload: 'n:b' }, { index: 4, payload: 'n:c' },
    ])
  })
  it('a quick reply without a value keeps the index gap for the next one', () => {
    expect(buttons(build(tpl({ buttons: [URL_, PHONE, QR(''), QR('b')] })))).toEqual([{ index: 3, payload: 'n:b' }])
  })
  it('values are trimmed and whitespace-only values are skipped', () => {
    expect(buttons(build(tpl({ buttons: [QR('  node-1  '), QR('   ')] })))).toEqual([{ index: 0, payload: 'n:node-1' }])
  })
  it('null entries and non-array buttons do not throw', () => {
    expect(buttons(build(tpl({ buttons: [null, QR('a')] as never })))).toEqual([{ index: 1, payload: 'n:a' }])
    expect(buttons(build(tpl({ buttons: 'nope' as never })))).toBeUndefined()
    expect(buttons(build(tpl({ buttons: [] })))).toBeUndefined()
  })
  it('a non-string value is skipped', () => {
    expect(buttons(build(tpl({ buttons: [{ type: 'quick_reply', label: 'a', value: 7 as never }] })))).toBeUndefined()
  })
})

describe('missed_call matching', () => {
  const live = (triggers: unknown) => tpl({ triggers: triggers as TemplateLite['triggers'] })
  it('ignores malformed trigger lists', () => {
    expect(matchTemplates([live(null), live([null, 'missed_call']), live({ kind: 'missed_call' })], 'missed_call')).toEqual([])
  })
  it('a disabled API template does not match', () => {
    expect(matchTemplates([tpl({ api: { enabled: false, name: 'n' }, triggers: [{ id: 'm', kind: 'missed_call' }] })], 'missed_call')).toEqual([])
  })
  it('a missed_call trigger does not fire for other events', () => {
    const t = live([{ id: 'm', kind: 'missed_call' }])
    for (const event of ['new_lead', 'site_visit_scheduled', 'cp_registration'] as const) expect(matchTemplates([t], event)).toEqual([])
  })
})
