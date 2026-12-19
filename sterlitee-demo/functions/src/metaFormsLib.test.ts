import { describe, expect, it } from 'vitest'
import { applyChanges, buildFormPayload, copyName, formInputFromGraph, parseFormInput } from './metaFormsLib'
import { DEFAULT_META_MANAGE } from './metaManageSettings'

const defaults = DEFAULT_META_MANAGE.forms
const build = (input: object) => buildFormPayload(input as never, defaults)
const fails = (input: object, text: RegExp) => expect(() => build(input)).toThrow(text)

describe('buildFormPayload', () => {
  it('builds the default form body from the settings', () => {
    expect(build({ name: ' Villas ' })).toEqual({
      name: 'Villas',
      questions: [{ type: 'FULL_NAME' }, { type: 'PHONE' }, { type: 'EMAIL' }, { type: 'CITY' }],
      privacy_policy: { url: defaults.privacyUrl, link_text: 'Privacy policy' },
      locale: 'EN_US',
      thank_you_page: { title: 'Thank you!', body: 'Our team will call you shortly.', button_type: 'VIEW_WEBSITE', button_text: 'Visit website', website_url: 'https://sterlitee-website.web.app' },
    })
  })

  it('supports custom questions with options and the WhatsApp opt-in checkbox', () => {
    const body = build({
      name: 'F',
      questions: ['phone', { type: 'CUSTOM', key: 'budget', label: 'Budget?', options: ['Under 1 Cr', { value: 'Above', key: 'above' }] }],
      waOptIn: { enabled: true, required: true },
    })
    expect(body.questions).toEqual([{ type: 'PHONE' }, { type: 'CUSTOM', key: 'budget', label: 'Budget?', options: [{ value: 'Under 1 Cr', key: 'under_1_cr' }, { value: 'Above', key: 'above' }] }])
    expect(body.custom_disclaimer).toMatchObject({ checkboxes: [{ key: 'wa_opt_in', is_required: true, is_checked_by_default: false }] })
  })

  it('rejects invalid forms with clear text', () => {
    fails({ name: '' }, /name is required/)
    fails({ name: 'x'.repeat(201) }, /at most 200/)
    fails({ name: 'F', questions: ['FULL_NAME', 'EMAIL'] }, /phone number/)
    fails({ name: 'F', questions: ['PHONE', 'PHONE'] }, /Duplicate question type PHONE/)
    fails({ name: 'F', questions: ['PHONE', { type: 'CUSTOM', key: 'a', label: 'A' }, { type: 'CUSTOM', key: 'a', label: 'B' }] }, /Duplicate question key "a"/)
    fails({ name: 'F', questions: ['PHONE', { type: 'CUSTOM', key: 'Bad Key', label: 'A' }] }, /key/)
    fails({ name: 'F', questions: ['PHONE', ...Array.from({ length: 15 }, (_, i) => ({ type: 'CUSTOM', key: `k${i}`, label: 'L' }))] }, /at most 15/)
    fails({ name: 'F', privacyUrl: 'http://x.com/p' }, /https/)
    fails({ name: 'F', thankYou: { websiteUrl: 'ftp://x' } }, /https/)
    fails({ name: 'F', thankYou: { title: ' ' } }, /title is required/)
    fails({ name: 'F', privacyLinkText: 'x'.repeat(71) }, /at most 70/)
    fails({ name: 'F', questions: ['PHONE', { type: 'CUSTOM', key: 'wa_opt_in', label: 'L' }], waOptIn: { enabled: true } }, /already used/)
  })
})

describe('form conversion', () => {
  it('round-trips a Graph form and applies changes', () => {
    const graphForm = {
      name: 'Old', locale: 'en_GB', privacy_policy_url: 'https://a.com/p',
      questions: [{ type: 'PHONE', key: 'phone_number', label: 'Phone' }, { type: 'CUSTOM', key: 'size', label: 'Size', options: [{ key: 's', value: 'Small' }] }],
      thank_you_page: { title: 'Thanks', body: 'B', button_text: 'Go', website_url: 'https://a.com' },
    }
    const input = applyChanges(formInputFromGraph(graphForm), parseFormInput({ locale: 'en_us', thankYou: { title: 'New' } }))
    const body = buildFormPayload({ ...input, name: copyName('Old') }, defaults)
    expect(body).toMatchObject({ name: 'Old (copy)', locale: 'EN_US', privacy_policy: { url: 'https://a.com/p' }, thank_you_page: { title: 'New', body: 'B', button_text: 'Go' } })
    expect(body.questions).toEqual([{ type: 'PHONE' }, { type: 'CUSTOM', key: 'size', label: 'Size', options: [{ key: 's', value: 'Small' }] }])
  })

  it('parseFormInput drops wrong types', () => {
    expect(parseFormInput({ name: 5, privacyUrl: ' https://x.com ', thankYou: { title: 3, body: 'b' }, waOptIn: { enabled: 'yes', required: true } })).toEqual({ privacyUrl: 'https://x.com', thankYou: { body: 'b' }, waOptIn: { required: true } })
    expect(copyName('x'.repeat(250))).toHaveLength(200)
  })
})
