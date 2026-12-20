import { describe, expect, it } from 'vitest'
import { blankContext, buildOutbox, categoryOf, matchTemplates, type Candidate, type TemplateLite } from './waTriggerLib'

const tpl = (extra: Partial<TemplateLite> = {}): TemplateLite => ({ id: 't', name: 't', channel: 'whatsapp', body: 'Hi {{first_name}}', api: { enabled: true, name: 'n_t', language: 'en' }, ...extra })
const cand = (template: TemplateLite): Candidate => ({ dedupeKey: 'k', template, event: 'new_lead', leadId: 'L1', context: blankContext({ name: 'Asha Rao' }) })
const centre = { name: 'Regal Park Sales Centre', address: 'Electronic City', latitude: '12.84', longitude: 77.66 }
const build = (template: TemplateLite, brand?: Parameters<typeof buildOutbox>[2]) => buildOutbox(cand(template), 5, brand).data
const header = (data: Record<string, unknown>) => (data.template as { header?: unknown }).header
const buttons = (data: Record<string, unknown>) => (data.template as { buttons?: unknown }).buttons

describe('buildOutbox header', () => {
  it('no header and no buttons leave the payload as before', () => {
    const data = build(tpl())
    expect(data.template).toEqual({ name: 'n_t', language: 'en', params: ['Asha'] })
    expect(data).toMatchObject({ status: 'queued', sendAfter: 0 })
    expect(data).not.toHaveProperty('reason')
  })
  it('a document header carries the link and the last path segment as filename', () => {
    expect(header(build(tpl({ header: { type: 'document', mediaUrl: 'https://cdn.x.io/files/Regal%20Park%20Brochure.pdf?alt=media&token=1' } })))).toEqual({ type: 'document', link: 'https://cdn.x.io/files/Regal%20Park%20Brochure.pdf?alt=media&token=1', filename: 'Regal Park Brochure.pdf' })
  })
  it('an image header carries the link only', () => {
    expect(header(build(tpl({ header: { type: 'image', mediaUrl: 'https://cdn.x.io/a.png' } })))).toEqual({ type: 'image', link: 'https://cdn.x.io/a.png' })
  })
  it('an image or document header with no url is held as no_media, never sent without its header', () => {
    for (const type of ['image', 'document'] as const) expect(build(tpl({ header: { type, mediaUrl: '  ' } }))).toMatchObject({ status: 'held', reason: 'no_media' })
  })
  it('a media header with no url, and a text header, add nothing', () => {
    expect(header(build(tpl({ header: { type: 'image' } })))).toBeUndefined()
    expect(header(build(tpl({ header: { type: 'text', text: 'Hello' } })))).toBeUndefined()
  })
  it('a location header comes from the brand centre, with numeric coordinates', () => {
    const data = build(tpl({ header: { type: 'location' } }), { centre })
    expect(header(data)).toEqual({ type: 'location', latitude: 12.84, longitude: 77.66, name: 'Regal Park Sales Centre', address: 'Electronic City' })
    expect(data.status).toBe('queued')
  })
  it.each([
    ['no brand', undefined],
    ['no centre', {}],
    ['blank latitude', { centre: { ...centre, latitude: '' } }],
    ['non-numeric longitude', { centre: { ...centre, longitude: 'east' } }],
  ])('a location header with %s is held as no_centre and not sent', (_label, brand) => {
    const data = build(tpl({ header: { type: 'location' } }), brand as never)
    expect(data).toMatchObject({ status: 'held', reason: 'no_centre', dedupeKey: 'k' })
    expect(header(data)).toBeUndefined()
  })
})

describe('buildOutbox buttons', () => {
  it('quick replies with a value get n: payloads at their array position', () => {
    const data = build(tpl({ buttons: [{ type: 'quick_reply', label: 'Book a visit', value: 'visit' }, { type: 'quick_reply', label: 'No value', value: '' }, { type: 'quick_reply', label: 'Call', value: ' call ' }, { type: 'url', label: 'Site', value: 'https://x.io' }, { type: 'phone', label: 'Ring', value: '+919876543210' }] }))
    expect(buttons(data)).toEqual([{ index: 0, payload: 'n:visit' }, { index: 2, payload: 'n:call' }])
  })
  it('url and phone buttons produce no payload entries, and no buttons means no key', () => {
    expect(buttons(build(tpl({ buttons: [{ type: 'url', label: 'Site', value: 'https://x.io' }] })))).toBeUndefined()
    expect(buttons(build(tpl({ buttons: [] })))).toBeUndefined()
    expect(buttons(build(tpl({ buttons: 'junk' as never })))).toBeUndefined()
  })
})

describe('missed_call trigger', () => {
  const missed = tpl({ id: 'm', triggers: [{ id: 'x', kind: 'missed_call' }] })
  it('matches only the missed_call event, only for missed_call triggers', () => {
    const other = tpl({ id: 'n', triggers: [{ id: 'y', kind: 'new_lead', source: '' }, { id: 'z', kind: 'cp_registration' }] })
    expect(matchTemplates([missed, other], 'missed_call').map(t => t.id)).toEqual(['m'])
    expect(matchTemplates([missed, other], 'new_lead').map(t => t.id)).toEqual(['n'])
    expect(matchTemplates([missed, other], 'cp_registration').map(t => t.id)).toEqual(['n'])
    expect(matchTemplates([missed], 'site_visit_scheduled')).toEqual([])
  })
  it('is utility by default, and an explicit category still wins', () => {
    expect(categoryOf(missed, 'missed_call')).toBe('utility')
    expect(categoryOf(tpl({ api: { enabled: true, name: 'n', category: 'Marketing' } }), 'missed_call')).toBe('marketing')
  })
  it('respects the channel', () => {
    const email: TemplateLite = { id: 'e', name: 'e', channel: 'email', subject: 's', body: 'b', triggers: [{ id: 'x', kind: 'missed_call' }] }
    expect(matchTemplates([missed, email], 'missed_call', '', 'email').map(t => t.id)).toEqual(['e'])
  })
})
