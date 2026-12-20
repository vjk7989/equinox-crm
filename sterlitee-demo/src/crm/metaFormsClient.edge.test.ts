import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ functions: {} }))

import { DEFAULT_META_MANAGE } from '../../functions/src/metaManageSettings'
import { buildFormPayload, parseFormInput } from '../../functions/src/metaFormsLib'
import { MetaFormBuilder } from '../pages/MetaFormBuilder'
import {
  buildCreateRequest, buildEditRequest, draftFromForm, initialDraft, moveQuestion, newQuestion, setQuestionLabel, slugKey, validateDraft,
  type FormDraft, type QuestionDraft,
} from './metaFormsClient'

const defaults = DEFAULT_META_MANAGE.forms
const valid = (): FormDraft => ({ ...initialDraft(defaults), name: 'Villas' })
const errorsOf = (changes: Partial<FormDraft>) => validateDraft({ ...valid(), ...changes }).join(' | ')
const custom = (label: string, extra: Partial<QuestionDraft> = {}): QuestionDraft => ({ ...setQuestionLabel(newQuestion('CUSTOM'), label), ...extra })
const handKey = (label: string, key: string) => custom(label, { key, keyTouched: true })
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

// The real server path for createForm: callable data -> parseFormInput -> buildFormPayload.
const serverError = (draft: FormDraft, settings: typeof defaults = defaults): string | null => {
  try {
    buildFormPayload(parseFormInput(JSON.parse(JSON.stringify(buildCreateRequest(draft)))), settings)
    return null
  } catch (failure) {
    return (failure as Error).message
  }
}

describe('slugKey edges', () => {
  it('emoji-only, Devanagari and empty labels give an empty key', () => {
    expect(slugKey('🎉🏠')).toBe('')
    expect(slugKey('आपका बजट क्या है?')).toBe('')
    expect(slugKey('')).toBe('')
  })
  it('an empty key from a Devanagari label is caught by validation (user must type a key)', () => {
    expect(errorsOf({ questions: [newQuestion('PHONE'), custom('आपका बजट')] })).toContain('Question key ""')
  })
  it('a label that slugs to the opt-in key is reserved only when opt-in is on', () => {
    const question = custom('WA opt-in')
    expect(question.key).toBe('wa_opt_in')
    expect(errorsOf({ questions: [newQuestion('PHONE'), question] })).toBe('')
    expect(errorsOf({ questions: [newQuestion('PHONE'), question], waOptIn: { enabled: true, text: 'Yes', required: false } })).toContain('reserved')
  })
  it('two labels that slug to the same key are flagged as duplicates', () => {
    const first = custom('Budget?')
    const second = custom('budget!!')
    expect(first.key).toBe(second.key)
    expect(errorsOf({ questions: [newQuestion('PHONE'), first, second] })).toContain('"budget" is used twice')
  })
  it('caps a very long label at 40 characters and the result passes the key rule', () => {
    const key = slugKey('What is the budget you have in mind for this property purchase')
    expect(key.length).toBeLessThanOrEqual(40)
    expect(key).toMatch(/^[a-z0-9_]{1,40}$/)
  })
  it('the 40-char cap is applied after trimming, so a key can end in an underscore', () => {
    // Cosmetic only: still a valid key for both client and server.
    expect(slugKey(`${'a'.repeat(39)} b`)).toBe(`${'a'.repeat(39)}_`)
  })
  it('a digits-only label keeps its digits', () => {
    expect(slugKey('2024')).toBe('2024')
    expect(errorsOf({ questions: [newQuestion('PHONE'), custom('2024')] })).toBe('')
  })
})

describe('newQuestion / setQuestionLabel edges', () => {
  it('ids are unique and prefill questions get no key', () => {
    const a = newQuestion('PHONE')
    const b = newQuestion('PHONE')
    expect(a.id).not.toBe(b.id)
    expect(a).toMatchObject({ key: '', label: '', optionsText: '', keyTouched: false })
    expect(newQuestion('CUSTOM', 'Size (sq ft)').key).toBe('size_sq_ft')
  })
  it('after the key is edited by hand, later label edits leave it alone', () => {
    let question = custom('Budget')
    question = { ...question, key: 'my_key', keyTouched: true }
    question = setQuestionLabel(question, 'Something else')
    question = setQuestionLabel(question, '')
    expect(question).toMatchObject({ key: 'my_key', label: '', keyTouched: true })
  })
  it('does not mutate its input', () => {
    const question = custom('A')
    const frozen = Object.freeze({ ...question })
    expect(() => setQuestionLabel(frozen, 'B')).not.toThrow()
    expect(frozen.label).toBe('A')
  })
})

describe('moveQuestion edges', () => {
  const three = () => [newQuestion('FULL_NAME'), newQuestion('PHONE'), newQuestion('EMAIL')]
  it('moving past either end returns the same array', () => {
    const questions = three()
    expect(moveQuestion(questions, 0, -1)).toBe(questions)
    expect(moveQuestion(questions, 2, 1)).toBe(questions)
    expect(moveQuestion([], 0, 1)).toEqual([])
  })
  it('does not mutate the input on a real move', () => {
    const questions = three()
    const before = questions.map(question => question.type)
    moveQuestion(questions, 0, 1)
    expect(questions.map(question => question.type)).toEqual(before)
  })
  it('an index of NaN returns the questions unchanged (same array)', () => {
    const questions = three()
    expect(moveQuestion(questions, Number.NaN, 1)).toBe(questions)
  })
  it('an out-of-range source index (-1 or length) never inserts undefined', () => {
    const questions = three()
    expect(moveQuestion(questions, -1, 1)).toEqual(questions)
    expect(moveQuestion(questions, 3, -1)).toEqual(questions)
  })
})

describe('initialDraft / draftFromForm edges', () => {
  it('initialDraft copies nested objects so edits do not leak into the settings', () => {
    const draft = initialDraft(defaults)
    draft.thankYou.title = 'changed'
    draft.waOptIn.text = 'changed'
    expect(defaults.thankYou.title).toBe('Thank you!')
    expect(defaults.waOptIn.text).not.toBe('changed')
  })
  it('initialDraft with no default questions gives an empty list that fails the PHONE rule', () => {
    const draft = { ...initialDraft({ ...defaults, defaultQuestions: [] }), name: 'X' }
    expect(draft.questions).toEqual([])
    expect(validateDraft(draft).join()).toContain('phone number')
  })
  it('draftFromForm keeps existing custom keys verbatim and marks them hand-edited', () => {
    const draft = draftFromForm({ name: 'F', questions: [{ key: 'phone_number', label: 'Phone', type: 'PHONE' }, { key: 'size', label: 'Size', type: 'CUSTOM' }] }, defaults)
    expect(draft.questions[0]).toMatchObject({ type: 'PHONE', key: '' })
    expect(draft.questions[1]).toMatchObject({ key: 'size', keyTouched: true })
    expect(setQuestionLabel(draft.questions[1], 'Area').key).toBe('size')
  })
  it('a form made in Ads Manager with a "?" in a custom key cannot be saved without retyping the key (client and server agree)', () => {
    const draft = draftFromForm({ name: 'F', questions: [{ key: 'PHONE', label: '', type: 'PHONE' }, { key: 'when_do_you_want_to_buy?', label: 'When?', type: 'CUSTOM' }] }, defaults)
    expect(validateDraft(draft).join()).toContain('must be lowercase')
    expect(serverError(draft)).toContain('must be lowercase')
  })
})

describe('validateDraft edges', () => {
  const customs = (count: number) => Array.from({ length: count }, (_, index) => custom(`Q ${index}`))
  it('15 questions pass, 16 fail', () => {
    expect(errorsOf({ questions: [newQuestion('PHONE'), ...customs(14)] })).toBe('')
    expect(errorsOf({ questions: [newQuestion('PHONE'), ...customs(15)] })).toContain('at most 15')
  })
  it('name of exactly 200 passes, 201 fails, padding is ignored', () => {
    expect(errorsOf({ name: ` ${'x'.repeat(200)} ` })).toBe('')
    expect(errorsOf({ name: 'x'.repeat(201) })).toContain('at most 200')
  })
  it('a custom question keyed "phone" does not count as the PHONE prefill', () => {
    expect(errorsOf({ questions: [handKey('Phone', 'phone')] })).toContain('phone number')
    expect(errorsOf({ questions: [newQuestion('PHONE'), handKey('Phone', 'phone')] })).toBe('')
  })
  it('a prefill added twice is flagged once per repeat', () => {
    expect(errorsOf({ questions: [newQuestion('PHONE'), newQuestion('EMAIL'), newQuestion('EMAIL')] })).toContain('EMAIL is added twice')
  })
  it('URL inputs: http, javascript:, spaces in host fail; HTTPS in capitals and padding pass', () => {
    expect(errorsOf({ privacyUrl: 'http://a.com' })).toContain('Privacy policy link')
    expect(errorsOf({ privacyUrl: 'javascript:alert(1)' })).toContain('Privacy policy link')
    expect(errorsOf({ privacyUrl: 'https://a b.com' })).toContain('Privacy policy link')
    expect(errorsOf({ privacyUrl: '' })).toContain('Privacy policy link')
    expect(errorsOf({ privacyUrl: 'HTTPS://A.COM/privacy' })).toBe('')
    expect(errorsOf({ privacyUrl: '  https://a.com  ' })).toBe('')
    expect(errorsOf({ thankYou: { ...defaults.thankYou, websiteUrl: 'javascript:alert(1)' } })).toContain('Thank-you website link')
    expect(errorsOf({ thankYou: { ...defaults.thankYou, websiteUrl: 'http://a.com' } })).toContain('Thank-you website link')
    expect(errorsOf({ thankYou: { ...defaults.thankYou, websiteUrl: 'HTTPS://a.com' } })).toBe('')
  })
  it('link text of exactly 70 passes, 71 fails, padding not counted', () => {
    expect(errorsOf({ privacyLinkText: 'x'.repeat(70) })).toBe('')
    expect(errorsOf({ privacyLinkText: ` ${'x'.repeat(70)} ` })).toBe('')
    expect(errorsOf({ privacyLinkText: 'x'.repeat(71) })).toContain('at most 70')
  })
  it('a whitespace-only title (spaces, tabs, newlines) fails', () => {
    expect(errorsOf({ thankYou: { ...defaults.thankYou, title: ' \t\n ' } })).toContain('title is required')
  })
  it('a whitespace-only custom label fails; a key with spaces or capitals fails', () => {
    expect(errorsOf({ questions: [newQuestion('PHONE'), handKey('   ', 'k')] })).toContain('needs a label')
    expect(errorsOf({ questions: [newQuestion('PHONE'), handKey('A', ' k ')] })).toContain('must be lowercase')
    expect(errorsOf({ questions: [newQuestion('PHONE'), handKey('A', 'K')] })).toContain('must be lowercase')
    expect(errorsOf({ questions: [newQuestion('PHONE'), handKey('A', 'k'.repeat(41))] })).toContain('must be lowercase')
  })
  it('opt-in text is only required when opt-in is on; the reserved key follows the admin setting', () => {
    expect(errorsOf({ waOptIn: { enabled: false, text: '', required: false } })).toBe('')
    const draft = { ...valid(), waOptIn: { enabled: true, text: 'Yes', required: false }, questions: [newQuestion('PHONE'), handKey('A', 'consent')] }
    expect(validateDraft(draft, 'consent').join()).toContain('"consent" is reserved')
    expect(validateDraft(draft).join()).not.toContain('reserved')
  })
  it('custom options: blanks and exact duplicates are dropped before sending', () => {
    const request = buildCreateRequest({ ...valid(), questions: [newQuestion('PHONE'), custom('Size', { optionsText: ' , 2 BHK,,\n2 BHK , 3 BHK, ' })] })
    expect(request.questions[1]).toEqual({ type: 'CUSTOM', key: 'size', label: 'Size', options: [{ value: '2 BHK', key: '2_bhk' }, { value: '3 BHK', key: '3_bhk' }] })
    const blanks = buildCreateRequest({ ...valid(), questions: [newQuestion('PHONE'), custom('Size', { optionsText: ' ,\n, ' })] })
    expect(blanks.questions[1]).toEqual({ type: 'CUSTOM', key: 'size', label: 'Size' })
  })
  it('an option that slugs to nothing falls back to its lowercased text as key', () => {
    const request = buildCreateRequest({ ...valid(), questions: [newQuestion('PHONE'), custom('Size', { optionsText: 'हाँ' })] })
    expect(request.questions[1]).toMatchObject({ options: [{ value: 'हाँ', key: 'हाँ' }] })
  })
  it('options whose keys collide ("Yes", "yes" / "1-2 Cr", "1 2 Cr") are flagged or given unique keys', () => {
    const draft = { ...valid(), questions: [newQuestion('PHONE'), custom('Ok?', { optionsText: 'Yes, yes, 1-2 Cr, 1 2 Cr' })] }
    const question = buildCreateRequest(draft).questions[1] as { options: { key: string }[] }
    const keys = question.options.map(option => option.key)
    const unique = new Set(keys).size === keys.length
    expect(unique || validateDraft(draft).length > 0).toBe(true)
  })
  it('returns each message once even if several questions break the same rule', () => {
    const errors = validateDraft({ ...valid(), questions: [newQuestion('PHONE'), handKey('', 'a'), handKey('', 'b')] })
    expect(errors.filter(error => error.includes('needs a label'))).toHaveLength(1)
  })
})

describe('buildCreateRequest edges', () => {
  it('no client-only fields (id, keyTouched, optionsText) leak into the payload', () => {
    const request = buildCreateRequest({ ...valid(), questions: [newQuestion('PHONE'), custom('Size', { optionsText: 'A' }), custom('Area')] })
    const text = JSON.stringify(request)
    for (const field of ['"id"', 'keyTouched', 'optionsText']) expect(text).not.toContain(field)
    expect(Object.keys(request).sort()).toEqual(['locale', 'name', 'privacyLinkText', 'privacyUrl', 'questions', 'thankYou', 'waOptIn'])
    expect(Object.keys(request.waOptIn).sort()).toEqual(['enabled', 'required', 'text'])
    expect(Object.keys(request.thankYou).sort()).toEqual(['body', 'buttonText', 'title', 'websiteUrl'])
    expect(request.questions[2]).toEqual({ type: 'CUSTOM', key: 'area', label: 'Area' })
  })
  it('trims every text field and does not mutate the draft', () => {
    const draft = { ...valid(), name: ' N ', privacyUrl: ' https://a.com ', privacyLinkText: ' P ', thankYou: { title: ' T ', body: ' B ', buttonText: ' X ', websiteUrl: ' https://b.com ' } }
    const snapshot = JSON.stringify(draft)
    expect(buildCreateRequest(draft)).toMatchObject({ name: 'N', privacyUrl: 'https://a.com', privacyLinkText: 'P', thankYou: { title: 'T', body: 'B', buttonText: 'X', websiteUrl: 'https://b.com' } })
    expect(JSON.stringify(draft)).toBe(snapshot)
  })
})

describe('buildEditRequest edges', () => {
  const form = { name: 'Old', questions: [{ key: 'full_name', label: 'Name', type: 'FULL_NAME' }, { key: 'phone_number', label: 'Phone', type: 'PHONE' }, { key: 'size', label: 'Size', type: 'CUSTOM' }] }
  it('no changes gives empty changes, even with whitespace-only edits', () => {
    const initial = draftFromForm(form, defaults)
    expect(buildEditRequest({ ...initial, thankYou: { ...initial.thankYou, title: ` ${initial.thankYou.title} ` } }, initial)).toEqual({ name: 'Old', changes: {} })
  })
  it('a rename alone gives empty changes and the new name', () => {
    const initial = draftFromForm(form, defaults)
    expect(buildEditRequest({ ...initial, name: ' New ' }, initial)).toEqual({ name: 'New', changes: {} })
  })
  it('reordering prefill questions only counts as a change', () => {
    const initial = draftFromForm(form, defaults)
    const out = buildEditRequest({ ...initial, questions: moveQuestion(initial.questions, 0, 1) }, initial)
    expect(Object.keys(out.changes)).toEqual(['questions'])
    expect(out.changes.questions).toEqual(['PHONE', 'FULL_NAME', { type: 'CUSTOM', key: 'size', label: 'Size' }])
  })
  it('editing a custom label is a question change', () => {
    const initial = draftFromForm(form, defaults)
    const questions = initial.questions.map(question => (question.type === 'CUSTOM' ? setQuestionLabel(question, 'Area') : question))
    expect(buildEditRequest({ ...initial, questions }, initial).changes.questions).toContainEqual({ type: 'CUSTOM', key: 'size', label: 'Area' })
  })
  it('turning opt-in off (from on) sends waOptIn with enabled false', () => {
    const base = draftFromForm(form, defaults)
    const initial = { ...base, waOptIn: { enabled: true, text: 'Yes', required: true } }
    const out = buildEditRequest({ ...initial, waOptIn: { ...initial.waOptIn, enabled: false } }, initial)
    expect(Object.keys(out.changes)).toEqual(['waOptIn'])
    expect(out.changes.waOptIn).toMatchObject({ enabled: false })
  })
  it('changing only the thank-you title sends only the title', () => {
    const initial = draftFromForm(form, defaults)
    const out = buildEditRequest({ ...initial, thankYou: { ...initial.thankYou, title: 'Thanks!' } }, initial)
    expect(out.changes.thankYou).toEqual({ title: 'Thanks!' })
  })
  it('an initial with undefined fields throws instead of treating them as empty (unreachable today: listForms normalises)', () => {
    const initial = draftFromForm(form, defaults)
    const broken = { ...initial, thankYou: { ...initial.thankYou, body: undefined as unknown as string }, privacyLinkText: undefined as unknown as string }
    expect(() => buildEditRequest(initial, broken)).toThrow(TypeError)
  })
})

describe('mirror: validateDraft vs server parseFormInput + buildFormPayload', () => {
  const phone = () => newQuestion('PHONE')
  type Fixture = { name: string; draft: FormDraft; client: boolean; server: boolean; settings?: typeof defaults }
  const agree: Fixture[] = [
    { name: 'default draft', draft: valid(), client: true, server: true },
    { name: '16 questions', draft: { ...valid(), questions: [phone(), ...Array.from({ length: 15 }, (_, index) => custom(`Q ${index}`))] }, client: false, server: false },
    { name: 'custom "phone" instead of PHONE', draft: { ...valid(), questions: [handKey('Phone', 'phone')] }, client: false, server: false },
    { name: 'http privacy URL', draft: { ...valid(), privacyUrl: 'http://a.com' }, client: false, server: false },
    { name: 'javascript: thank-you URL', draft: { ...valid(), thankYou: { ...defaults.thankYou, websiteUrl: 'javascript:alert(1)' } }, client: false, server: false },
    { name: 'HTTPS in capitals', draft: { ...valid(), privacyUrl: 'HTTPS://A.COM' }, client: true, server: true },
    { name: 'link text 70', draft: { ...valid(), privacyLinkText: 'x'.repeat(70) }, client: true, server: true },
    { name: 'link text 71', draft: { ...valid(), privacyLinkText: 'x'.repeat(71) }, client: false, server: false },
    { name: 'whitespace title', draft: { ...valid(), thankYou: { ...defaults.thankYou, title: '   ' } }, client: false, server: false },
    { name: 'emoji-only custom label', draft: { ...valid(), questions: [phone(), custom('🎉')] }, client: false, server: false },
    { name: 'label slugs to wa_opt_in with opt-in on', draft: { ...valid(), questions: [phone(), custom('WA opt in')], waOptIn: { enabled: true, text: 'Yes', required: false } }, client: false, server: false },
    { name: 'empty link text (server uses default)', draft: { ...valid(), privacyLinkText: '' }, client: true, server: true },
    { name: 'blank and duplicate options (client drops them)', draft: { ...valid(), questions: [phone(), custom('Size', { optionsText: ' , 2 BHK,, 2 BHK' })] }, client: true, server: true },
    { name: 'name 201', draft: { ...valid(), name: 'x'.repeat(201) }, client: false, server: false },
    { name: 'every locale the builder offers', draft: { ...valid(), locale: 'HI_IN' }, client: true, server: true },
  ]
  for (const fixture of agree) {
    it(`${fixture.name}: both ${fixture.client ? 'accept' : 'reject'}`, () => {
      expect(validateDraft(fixture.draft, defaults.waOptIn.key).length === 0).toBe(fixture.client)
      expect(serverError(fixture.draft) === null).toBe(fixture.server)
    })
  }
  // Client stricter: harmless, the client blocks what the server would accept.
  it('opt-in on with blank text: client rejects, server falls back to the default text (parseFormInput drops blank text)', () => {
    const draft = { ...valid(), waOptIn: { enabled: true, text: '  ', required: false } }
    expect(validateDraft(draft).join()).toContain('opt-in text is required')
    expect(serverError(draft)).toBeNull()
  })
  it('hand-typed key with padding: client rejects, server trims and accepts', () => {
    const draft = { ...valid(), questions: [phone(), handKey('Size', ' size ')] }
    expect(validateDraft(draft).join()).toContain('must be lowercase')
    expect(serverError(draft)).toBeNull()
  })
  it('option keys that collide ("Yes, yes"): client should reject like the server', () => {
    const draft = { ...valid(), questions: [phone(), custom('Ok', { optionsText: 'Yes, yes' })] }
    expect(serverError(draft)).toContain('repeat')
    expect(validateDraft(draft)).not.toEqual([])
  })
  it('a prefill field the admin removed from allowedPrefill: client should reject like the server', () => {
    const settings = { ...defaults, allowedPrefill: ['FULL_NAME', 'PHONE'] }
    const draft = { ...valid(), questions: [phone(), newQuestion('CITY')] }
    expect(serverError(draft, settings)).toContain('not in the allowed prefill fields')
    expect(validateDraft(draft, settings.waOptIn.key, settings.allowedPrefill)).not.toEqual([])
  })
})

describe('Meta.tsx / MetaFormBuilder.tsx by reading', () => {
  const meta = source('../pages/Meta.tsx')
  const builder = source('../pages/MetaFormBuilder.tsx')
  it('no dangerouslySetInnerHTML in either file', () => {
    expect(meta).not.toContain('dangerouslySetInnerHTML')
    expect(builder).not.toContain('dangerouslySetInnerHTML')
  })
  it('archive is reached only through the ConfirmDialog, never straight from the row button', () => {
    expect(meta).not.toContain('window.confirm')
    expect(meta).toMatch(/onClick=\{\(\) => setAsk\(\{ kind: 'archive', form \}\)\}/)
    expect(meta).toMatch(/if \(kind === 'test'\) testLead\(form\); else archive\(form\)/)
    expect(meta.match(/archive\(form\)/g)?.length).toBe(1)
  })
  it('form row buttons are disabled while busy', () => {
    for (const label of ['Duplicate ${form.name}', 'Edit ${form.name}', 'Archive ${form.name}']) {
      const tag = meta.slice(meta.lastIndexOf('<button', meta.indexOf(label)), meta.indexOf(label))
      expect(tag).toContain('disabled={busy')
    }
  })
  it('the builder disables Close, Cancel and submit while busy and wraps the fields in a disabled fieldset', () => {
    const html = renderToStaticMarkup(createElement(MetaFormBuilder, { title: 'T', initial: valid(), defaults, editing: false, busy: true, error: '', onSubmit: () => {}, onClose: () => {} }))
    expect(html).toMatch(/<fieldset disabled=""/)
    expect(html).toMatch(/<button type="button" class="ico dlg-x" aria-label="Close" disabled=""/)
    expect(html).toMatch(/<button class="btn" disabled="">Cancel<\/button>/)
    expect(html).toMatch(/<button class="btn pri" disabled="">Working…<\/button>/)
  })
  it('the submit button is disabled while the draft has problems', () => {
    const html = renderToStaticMarkup(createElement(MetaFormBuilder, { title: 'T', initial: { ...valid(), name: '' }, defaults, editing: false, busy: false, error: '', onSubmit: () => {}, onClose: () => {} }))
    expect(html).toMatch(/<button class="btn pri" disabled="">Create form<\/button>/)
    expect(html).toContain('Form name is required.')
  })
})
