import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ functions: {} }))

import { DEFAULT_META_MANAGE } from '../../functions/src/metaManageSettings'
import { TEST_LEAD_CONFIRM, testLeadOutcome, buildCreateRequest, buildEditRequest, draftFromForm, initialDraft, moveQuestion, newQuestion, setQuestionLabel, slugKey, validateDraft, type FormDraft } from './metaFormsClient'

const defaults = DEFAULT_META_MANAGE.forms
const valid = (): FormDraft => ({ ...initialDraft(defaults), name: 'Villas' })
const errorsOf = (changes: Partial<FormDraft>) => validateDraft({ ...valid(), ...changes }).join(' | ')

describe('slugKey', () => {
  it('lowercases and joins words with underscores', () => {
    expect(slugKey('What is your budget?')).toBe('what_is_your_budget')
    expect(slugKey('  Café — Size (sq.ft) ')).toBe('caf_size_sq_ft')
    expect(slugKey('???')).toBe('')
    expect(slugKey('x'.repeat(60))).toHaveLength(40)
  })
  it('a custom question follows its label until the key is edited', () => {
    const question = setQuestionLabel(newQuestion('CUSTOM'), 'Budget range')
    expect(question.key).toBe('budget_range')
    expect(setQuestionLabel({ ...question, key: 'mine', keyTouched: true }, 'Other').key).toBe('mine')
    expect(setQuestionLabel(newQuestion('PHONE'), 'x').key).toBe('')
  })
})

describe('initialDraft', () => {
  it('starts from the settings', () => {
    const draft = initialDraft(defaults)
    expect(draft.questions.map(question => question.type)).toEqual(['FULL_NAME', 'PHONE', 'EMAIL', 'CITY'])
    expect(draft).toMatchObject({ locale: 'EN_US', privacyUrl: defaults.privacyUrl, waOptIn: { enabled: false }, thankYou: { title: 'Thank you!' } })
  })
})

describe('validateDraft', () => {
  it('a default draft with a name is valid', () => {
    expect(validateDraft(valid())).toEqual([])
  })
  it('flags each server rule', () => {
    expect(errorsOf({ name: ' ' })).toContain('name is required')
    expect(errorsOf({ name: 'x'.repeat(201) })).toContain('at most 200')
    expect(errorsOf({ questions: [newQuestion('EMAIL')] })).toContain('phone number')
    expect(errorsOf({ questions: [newQuestion('PHONE'), newQuestion('PHONE')] })).toContain('PHONE is added twice')
    expect(errorsOf({ questions: [newQuestion('PHONE'), ...Array.from({ length: 15 }, (_, index) => setQuestionLabel(newQuestion('CUSTOM'), `Q ${index}`))] })).toContain('at most 15')
    expect(errorsOf({ privacyUrl: 'http://a.com' })).toContain('Privacy policy link')
    expect(errorsOf({ privacyLinkText: 'x'.repeat(71) })).toContain('at most 70')
    expect(errorsOf({ thankYou: { ...defaults.thankYou, title: ' ' } })).toContain('title is required')
    expect(errorsOf({ thankYou: { ...defaults.thankYou, websiteUrl: 'ftp://x' } })).toContain('Thank-you website link')
  })
  it('flags custom questions with no label, a bad key, or a repeated key', () => {
    const custom = (label: string, key?: string) => ({ ...setQuestionLabel(newQuestion('CUSTOM'), label), ...(key ? { key, keyTouched: true } : {}) })
    expect(errorsOf({ questions: [newQuestion('PHONE'), custom('')] })).toContain('needs a label')
    expect(errorsOf({ questions: [newQuestion('PHONE'), custom('Hello', 'Bad Key')] })).toContain('must be lowercase')
    expect(errorsOf({ questions: [newQuestion('PHONE'), custom('A', 'k'), custom('B', 'k')] })).toContain('used twice')
  })
  it('the opt-in needs text and its key is reserved', () => {
    const optIn = { enabled: true, text: ' ', required: false }
    expect(errorsOf({ waOptIn: optIn })).toContain('opt-in text is required')
    const clash = { ...setQuestionLabel(newQuestion('CUSTOM'), 'x'), key: 'wa_opt_in', keyTouched: true }
    expect(errorsOf({ waOptIn: { ...optIn, text: 'Yes' }, questions: [newQuestion('PHONE'), clash] })).toContain('reserved')
  })
})

describe('moveQuestion', () => {
  it('swaps neighbours and ignores moves off the ends', () => {
    const questions = [newQuestion('FULL_NAME'), newQuestion('PHONE'), newQuestion('EMAIL')]
    expect(moveQuestion(questions, 1, -1).map(question => question.type)).toEqual(['PHONE', 'FULL_NAME', 'EMAIL'])
    expect(moveQuestion(questions, 1, 1).map(question => question.type)).toEqual(['FULL_NAME', 'EMAIL', 'PHONE'])
    expect(moveQuestion(questions, 0, -1)).toBe(questions)
    expect(moveQuestion(questions, 2, 1)).toBe(questions)
  })
})

describe('buildCreateRequest', () => {
  it('turns the state into the server input, with custom questions and options', () => {
    const custom = { ...setQuestionLabel(newQuestion('CUSTOM'), ' Budget? '), optionsText: 'Under 1 Cr, 1-2 Cr,, Under 1 Cr' }
    const request = buildCreateRequest({ ...valid(), name: ' Villas ', questions: [newQuestion('PHONE'), custom], waOptIn: { enabled: true, text: ' OK ', required: true } })
    expect(request).toMatchObject({ name: 'Villas', locale: 'EN_US', waOptIn: { enabled: true, text: 'OK', required: true } })
    expect(request.questions).toEqual(['PHONE', { type: 'CUSTOM', key: 'budget', label: 'Budget?', options: [{ value: 'Under 1 Cr', key: 'under_1_cr' }, { value: '1-2 Cr', key: '1_2_cr' }] }])
  })
})

describe('buildEditRequest', () => {
  const form = { name: 'Old', questions: [{ key: 'phone_number', label: 'Phone', type: 'PHONE' }, { key: 'size', label: 'Size', type: 'CUSTOM' }] }
  it('sends no changes when nothing was touched, only the name', () => {
    const initial = draftFromForm(form, defaults)
    expect(buildEditRequest({ ...initial, questions: initial.questions.map(question => ({ ...question })) }, initial)).toEqual({ name: 'Old', changes: {} })
  })
  it('keeps existing custom keys and sends only what changed', () => {
    const initial = draftFromForm(form, defaults)
    expect(initial.questions[1]).toMatchObject({ type: 'CUSTOM', key: 'size', label: 'Size', keyTouched: true })
    const edited: FormDraft = { ...initial, name: 'New', locale: 'HI_IN', thankYou: { ...initial.thankYou, title: 'Thanks!' }, questions: moveQuestion(initial.questions, 1, -1) }
    const out = buildEditRequest(edited, initial)
    expect(out.name).toBe('New')
    expect(Object.keys(out.changes).sort()).toEqual(['locale', 'questions', 'thankYou'])
    expect(out.changes.questions).toEqual([{ type: 'CUSTOM', key: 'size', label: 'Size' }, 'PHONE'])
  })
})

describe('test lead text', () => {
  it('confirms and reports as specified', () => {
    expect(TEST_LEAD_CONFIRM).toBe('Sends a test lead from Meta into the CRM. It replaces any earlier test lead for this form.')
    expect(testLeadOutcome({ leadId: '1' })).toBe('Test lead sent. It should appear in Leads within a minute.')
    expect(testLeadOutcome({})).toContain('did not return')
  })
})
