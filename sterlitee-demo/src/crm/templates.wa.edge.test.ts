import { describe, expect, it } from 'vitest'
import { approvedBodyEdited, BLANK_API, isValidApiName, MAX_API_NAME, metaApproval, NEEDS_RESUBMIT, triggerBlocked, validateTemplate, WILL_NOT_SEND, type ApiLanguage, type TemplateInput } from './templates'
import { friendlyWaError, parseWaTemplate, waTemplateKey, type WaTemplateMap } from './waTemplatesClient'

const input = (apiName: string, enabled = false): TemplateInput => ({ name: 'Welcome', channel: 'whatsapp', subject: '', body: 'Hi {{name}}', api: { ...BLANK_API, enabled, name: apiName }, triggers: [] })
const doc = (name: string, language: string, status: string, reason = '') => parseWaTemplate({ name, language, category: 'UTILITY', status, reason })
// Same lookup the Templates page does for a template's api name and language.
const approvalFor = (docs: WaTemplateMap, name: string, language: ApiLanguage) => metaApproval(name ? docs[waTemplateKey(name, language)] : undefined)

describe('AC: a badge for each status', () => {
  it.each([
    ['APPROVED', 'Approved', 'green'],
    ['PENDING', 'Pending', 'yellow'],
    ['REJECTED', 'Rejected', 'red'],
    ['PAUSED', 'Paused', 'gray'],
    ['DISABLED', 'Disabled', 'gray'],
  ])('%s', (status, label, color) => {
    expect(metaApproval({ status, reason: '' })).toMatchObject({ label, color, status })
  })

  it('shows Not submitted for a missing doc or a blank status', () => {
    expect(metaApproval(undefined)).toEqual({ label: 'Not submitted', color: 'gray', status: '', reason: '' })
    expect(metaApproval({ status: '', reason: '' }).label).toBe('Not submitted')
    expect(metaApproval(doc('promo', 'en', undefined as unknown as string)).label).toBe('Not submitted')
  })

  it('reads lowercase and mixed-case statuses', () => {
    expect(metaApproval({ status: 'approved', reason: '' })).toMatchObject({ label: 'Approved', status: 'APPROVED' })
    expect(metaApproval({ status: 'Rejected', reason: 'TAG_CONTENT_MISMATCH' })).toMatchObject({ label: 'Rejected', reason: 'TAG_CONTENT_MISMATCH' })
    expect(metaApproval({ status: 'in_appeal', reason: '' }).label).toBe('Pending')
    expect(doc('promo', 'en', 'paused').status).toBe('PAUSED')
  })

  it('keeps an unknown status gray and never treats it as approved', () => {
    const approval = metaApproval({ status: 'LIMIT_EXCEEDED', reason: 'x' })
    expect(approval.color).toBe('gray')
    expect(approval.label).toBe('Limit_exceeded')
    expect(triggerBlocked(1, approval)).toBe(true)
  })

  it('drops a stale reason once the template is approved or pending', () => {
    expect(metaApproval({ status: 'APPROVED', reason: 'old rejection' }).reason).toBe('')
    expect(metaApproval({ status: 'PENDING', reason: 'old rejection' }).reason).toBe('')
  })

  it('finds the doc keyed <name>_<lang> and ignores the same name in another language', () => {
    const docs: WaTemplateMap = { [waTemplateKey('promo', 'en')]: doc('promo', 'en', 'APPROVED') }
    expect(approvalFor(docs, 'promo', 'en').label).toBe('Approved')
    expect(approvalFor(docs, 'promo', 'hi').label).toBe('Not submitted')
    expect(triggerBlocked(1, approvalFor(docs, 'promo', 'hi'))).toBe(true)
    expect(approvalFor(docs, '', 'en').label).toBe('Not submitted')
  })
})

describe('AC: a trigger on a template that is not approved will not send', () => {
  it('uses the agreed wording', () => {
    expect(WILL_NOT_SEND).toBe('Will not send until Meta approves it')
  })

  it.each(['PENDING', 'REJECTED', 'PAUSED', 'DISABLED', 'SOMETHING_NEW'])('blocks a trigger when the status is %s', status => {
    expect(triggerBlocked(1, metaApproval({ status, reason: '' }))).toBe(true)
  })

  it('blocks when the template was never submitted', () => {
    expect(triggerBlocked(3, metaApproval(undefined))).toBe(true)
  })

  it('does not warn with zero or nonsense trigger counts', () => {
    expect(triggerBlocked(0, metaApproval(undefined))).toBe(false)
    expect(triggerBlocked(-1, metaApproval(undefined))).toBe(false)
    expect(triggerBlocked(NaN, metaApproval(undefined))).toBe(false)
  })

  it('lets a lowercase approved status send', () => {
    expect(triggerBlocked(2, metaApproval({ status: 'approved', reason: '' }))).toBe(false)
  })
})

describe('AC: editing an approved body warns about resubmission', () => {
  const approved = metaApproval({ status: 'APPROVED', reason: '' })

  it('says it must be resubmitted', () => {
    expect(NEEDS_RESUBMIT).toMatch(/resubmitted/)
  })

  it('does not warn when only leading or trailing whitespace changed', () => {
    expect(approvedBodyEdited(approved, 'Hi {{name}}', '  Hi {{name}}\n\n')).toBe(false)
    expect(approvedBodyEdited(approved, ' \n', '')).toBe(false)
  })

  it('warns when whitespace inside the text changed, because Meta compares the exact text', () => {
    expect(approvedBodyEdited(approved, 'Hi {{name}}', 'Hi  {{name}}')).toBe(true)
    expect(approvedBodyEdited(approved, 'Line 1\nLine 2', 'Line 1\n\nLine 2')).toBe(true)
  })

  it('warns on a case change or clearing the body', () => {
    expect(approvedBodyEdited(approved, 'Hi', 'hi')).toBe(true)
    expect(approvedBodyEdited(approved, 'Hi', '')).toBe(true)
  })

  it('never warns for a template that is not approved', () => {
    for (const meta of [undefined, { status: 'PENDING', reason: '' }, { status: 'REJECTED', reason: '' }, { status: 'PAUSED', reason: '' }]) {
      expect(approvedBodyEdited(metaApproval(meta), 'Hi', 'Bye')).toBe(false)
    }
  })
})

describe('AC: api name is lower_snake and at most 512 characters', () => {
  it('limit is 512', () => {
    expect(MAX_API_NAME).toBe(512)
  })

  it.each(['a', 'a__b', 'a_', 'promo_2026', 'a1'])('accepts %s', name => {
    expect(isValidApiName(name)).toBe(true)
    expect(validateTemplate(input(name), []).apiName).toBeUndefined()
  })

  it.each(['_a', '1a', 'A', 'Promo', 'promo-2026', 'promo 2026', 'promo.v2', 'café', 'नमस्ते', 'ａ', ' promo', 'promo\n'])('rejects %j', name => {
    expect(isValidApiName(name)).toBe(false)
    expect(validateTemplate(input(name), []).apiName).toBe('Use lowercase letters, numbers and underscores, starting with a letter')
  })

  it('accepts 512 characters and rejects 513', () => {
    const at = 'a'.repeat(512)
    const over = 'a'.repeat(513)
    expect(isValidApiName(at)).toBe(true)
    expect(isValidApiName(over)).toBe(false)
    expect(validateTemplate(input(at), []).apiName).toBeUndefined()
    expect(validateTemplate(input(over), []).apiName).toBeDefined()
  })

  it('requires a name only when API sending is on', () => {
    expect(isValidApiName('')).toBe(false)
    expect(validateTemplate(input('', false), []).apiName).toBeUndefined()
    expect(validateTemplate(input('', true), []).apiName).toBe('The provider-approved template name is required to enable API sending')
  })
})

describe('AC: callable errors read as plain text', () => {
  it('permission-denied names WhatsApp templates', () => {
    expect(friendlyWaError({ code: 'functions/permission-denied', message: 'PERMISSION_DENIED' })).toBe('You do not have permission to manage WhatsApp templates.')
    expect(friendlyWaError({ code: 'permission-denied' })).toBe('You do not have permission to manage WhatsApp templates.')
  })

  it('failed-precondition passes the Meta text through', () => {
    expect(friendlyWaError({ code: 'functions/failed-precondition', message: 'Meta: Template name does not exist in the translation' })).toBe('Meta: Template name does not exist in the translation')
  })

  // BUG: with no message, failed-precondition falls back to the Meta Pages text ("add the Page id first"), wrong for WhatsApp templates.
  it('failed-precondition without a message does not talk about a Page id', () => {
    expect(friendlyWaError({ code: 'functions/failed-precondition', message: '' })).not.toMatch(/Page id/)
  })

  it('unavailable reads as a retry hint, or the server text when it has one', () => {
    expect(friendlyWaError({ code: 'functions/unavailable', message: '' })).toBe('Meta could not be reached. Try again in a moment.')
    expect(friendlyWaError({ code: 'functions/unavailable', message: 'Meta is down' })).toBe('Meta is down')
  })

  it('maps the other known codes', () => {
    expect(friendlyWaError({ code: 'functions/unauthenticated', message: 'x' })).toBe('Please sign in again.')
    expect(friendlyWaError({ code: 'functions/deadline-exceeded', message: 'x' })).toBe('Meta took too long to answer. Try again.')
    expect(friendlyWaError({ code: 'functions/internal', message: 'internal' })).toBe('Something went wrong. Try again.')
    expect(friendlyWaError({ code: 'functions/invalid-argument', message: '' })).toBe('Check the values and try again.')
  })

  it('keeps the message for an unknown code', () => {
    expect(friendlyWaError({ code: 'functions/resource-exhausted', message: 'Too many submissions today' })).toBe('Too many submissions today')
    expect(friendlyWaError({ code: 'functions/resource-exhausted', message: '' })).toBe('Something went wrong. Try again.')
  })

  it('handles non-Error throws', () => {
    for (const thrown of ['boom', 42, null, undefined, true, {}, [], { code: 403, message: 7 }]) {
      expect(friendlyWaError(thrown)).toBe('Something went wrong. Try again.')
    }
    expect(friendlyWaError(new Error('Network request failed'))).toBe('Network request failed')
  })
})
