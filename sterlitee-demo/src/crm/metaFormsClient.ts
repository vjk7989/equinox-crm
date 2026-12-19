import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import type { MetaManageSettings } from '../../functions/src/metaManageDefaults'
import type { MetaForm } from './metaClient'

export type FormDefaults = MetaManageSettings['forms']
export type QuestionDraft = { id: number; type: string; key: string; label: string; optionsText: string; keyTouched: boolean }
export type FormDraft = {
  name: string
  locale: string
  questions: QuestionDraft[]
  privacyUrl: string
  privacyLinkText: string
  waOptIn: { enabled: boolean; text: string; required: boolean }
  thankYou: { title: string; body: string; buttonText: string; websiteUrl: string }
}
export type QuestionInput = string | { type: 'CUSTOM'; key: string; label: string; options?: { value: string; key: string }[] }
export type FormRequest = {
  name: string
  locale: string
  questions: QuestionInput[]
  privacyUrl: string
  privacyLinkText: string
  waOptIn: { enabled: boolean; text: string; required: boolean }
  thankYou: { title: string; body: string; buttonText: string; websiteUrl: string }
}

export const LOCALES = ['EN_US', 'EN_GB', 'HI_IN'] as const
export const MAX_QUESTIONS = 15
export const MAX_NAME = 200
export const MAX_LINK_TEXT = 70

const call = <TResult,>(data: Record<string, unknown>) => httpsCallable<Record<string, unknown>, TResult>(functions, 'metaAdmin')(data).then(result => result.data)

export const createForm = (request: FormRequest) => call<{ formId: string; fieldMapAdded: boolean }>({ action: 'createForm', ...request })
export const duplicateForm = (formId: string, extra: { name?: string; changes?: FormChanges; archiveOriginal?: boolean } = {}) =>
  call<{ formId: string; archived: boolean; archiveError?: string }>({ action: 'duplicateForm', formId, ...extra })
export const archiveForm = (formId: string) => call<{ archived: boolean }>({ action: 'archiveForm', formId })

// The key a custom question gets from its label: lowercase letters, digits and underscores.
export const slugKey = (label: string): string => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)

let nextId = 1
export const newQuestion = (type: string, label = ''): QuestionDraft => ({ id: nextId++, type, key: type === 'CUSTOM' ? slugKey(label) : '', label, optionsText: '', keyTouched: false })

export function initialDraft(defaults: FormDefaults): FormDraft {
  return {
    name: '',
    locale: defaults.locale,
    questions: defaults.defaultQuestions.map(type => newQuestion(type)),
    privacyUrl: defaults.privacyUrl,
    privacyLinkText: defaults.privacyLinkText,
    waOptIn: { enabled: defaults.waOptIn.enabled, text: defaults.waOptIn.text, required: defaults.waOptIn.required },
    thankYou: { ...defaults.thankYou },
  }
}

// An existing form: its name and questions as listed by Meta; everything else starts from the settings.
export function draftFromForm(form: Pick<MetaForm, 'name' | 'questions'>, defaults: FormDefaults): FormDraft {
  return {
    ...initialDraft(defaults),
    name: form.name,
    questions: form.questions.map(question => (question.type === 'CUSTOM'
      ? { ...newQuestion('CUSTOM', question.label), key: question.key, label: question.label, keyTouched: true }
      : newQuestion(question.type))),
  }
}

// A label with no Latin letters or digits (Hindi, emoji) slugs to nothing; when the other keys are given it gets the first free q_<n>.
export function setQuestionLabel(question: QuestionDraft, label: string, otherKeys?: readonly string[]): QuestionDraft {
  if (question.type !== 'CUSTOM' || question.keyTouched) return { ...question, label }
  let key = slugKey(label)
  if (!key && otherKeys && label.trim()) {
    let n = 1
    while (otherKeys.includes(`q_${n}`)) n++
    key = `q_${n}`
  }
  return { ...question, label, key }
}

export function moveQuestion(questions: QuestionDraft[], index: number, by: -1 | 1): QuestionDraft[] {
  const target = index + by
  if (!Number.isInteger(index) || index < 0 || index >= questions.length || target < 0 || target >= questions.length) return questions
  const next = [...questions]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

const isHttps = (value: string) => {
  try {
    return new URL(value.trim()).protocol === 'https:'
  } catch {
    return false
  }
}
const KEY = /^[a-z0-9_]{1,40}$/

// Same rules as the server, so the dialog can say what is wrong before anything is sent.
export function validateDraft(draft: FormDraft, optInKey = 'wa_opt_in', allowedPrefill?: readonly string[]): string[] {
  const errors: string[] = []
  const name = draft.name.trim()
  if (!name) errors.push('Form name is required.')
  else if (name.length > MAX_NAME) errors.push(`Form name must be at most ${MAX_NAME} characters.`)
  if (draft.questions.length > MAX_QUESTIONS) errors.push(`A form can have at most ${MAX_QUESTIONS} questions.`)
  if (!draft.questions.some(question => question.type === 'PHONE')) errors.push('The form must ask for a phone number.')
  const seen = new Set<string>()
  for (const question of draft.questions) {
    if (question.type === 'CUSTOM') {
      if (!question.label.trim()) errors.push('Every custom question needs a label.')
      if (!KEY.test(question.key)) errors.push(`Question key "${question.key}" must be lowercase letters, digits or underscores.`)
    }
    if (question.type === 'CUSTOM') {
      const keys = optionsOf(question.optionsText).map(option => option.key)
      if (new Set(keys).size !== keys.length) errors.push(`Answer options of "${question.key}" repeat.`)
    } else if (allowedPrefill && question.type !== 'PHONE' && !allowedPrefill.includes(question.type)) errors.push(`${question.type} is not in the allowed prefill fields.`)
    const id = question.type === 'CUSTOM' ? `custom:${question.key}` : question.type
    if (seen.has(id)) errors.push(question.type === 'CUSTOM' ? `Question key "${question.key}" is used twice.` : `${question.type} is added twice.`)
    seen.add(id)
  }
  if (draft.waOptIn.enabled) {
    if (!draft.waOptIn.text.trim()) errors.push('WhatsApp opt-in text is required.')
    if (draft.questions.some(question => question.type === 'CUSTOM' && question.key === optInKey)) errors.push(`Question key "${optInKey}" is reserved for the WhatsApp opt-in.`)
  }
  if (!isHttps(draft.privacyUrl)) errors.push('Privacy policy link must be an https:// URL.')
  if (draft.privacyLinkText.trim().length > MAX_LINK_TEXT) errors.push(`Privacy link text must be at most ${MAX_LINK_TEXT} characters.`)
  if (!draft.thankYou.title.trim()) errors.push('Thank-you title is required.')
  if (!isHttps(draft.thankYou.websiteUrl)) errors.push('Thank-you website link must be an https:// URL.')
  return [...new Set(errors)]
}

function optionsOf(text: string) {
  const values = [...new Set(text.split(/[,\n]/).map(item => item.trim()).filter(Boolean))]
  return values.map(value => ({ value, key: slugKey(value) || value.toLowerCase() }))
}

export function toQuestionInput(question: QuestionDraft): QuestionInput {
  if (question.type !== 'CUSTOM') return question.type
  const options = optionsOf(question.optionsText)
  return { type: 'CUSTOM', key: question.key, label: question.label.trim(), ...(options.length ? { options } : {}) }
}

const clean = (draft: FormDraft): FormRequest => ({
  name: draft.name.trim(),
  locale: draft.locale,
  questions: draft.questions.map(toQuestionInput),
  privacyUrl: draft.privacyUrl.trim(),
  privacyLinkText: draft.privacyLinkText.trim(),
  waOptIn: { enabled: draft.waOptIn.enabled, text: draft.waOptIn.text.trim(), required: draft.waOptIn.required },
  thankYou: { title: draft.thankYou.title.trim(), body: draft.thankYou.body.trim(), buttonText: draft.thankYou.buttonText.trim(), websiteUrl: draft.thankYou.websiteUrl.trim() },
})

export const buildCreateRequest = (draft: FormDraft): FormRequest => clean(draft)

// Edit = copy with changes: only what differs from the starting draft is sent, so everything else stays as on Meta.
// Only the subfields that differ, so an untouched body or button text stays as it is on Meta.
function changedFields<TObject extends Record<string, unknown>>(now: TObject, was: TObject): Partial<TObject> | null {
  const diff = Object.fromEntries(Object.keys(now).filter(key => now[key] !== was[key]).map(key => [key, now[key]])) as Partial<TObject>
  return Object.keys(diff).length ? diff : null
}

export type FormChanges = Partial<Omit<FormRequest, 'thankYou' | 'waOptIn'>> & { thankYou?: Partial<FormRequest['thankYou']>; waOptIn?: Partial<FormRequest['waOptIn']> }

export function buildEditRequest(draft: FormDraft, initial: FormDraft): { name: string; changes: FormChanges } {
  const now = clean(draft)
  const was = clean(initial)
  const changes: FormChanges = {}
  if (JSON.stringify(now.questions) !== JSON.stringify(was.questions)) changes.questions = now.questions
  if (now.locale !== was.locale) changes.locale = now.locale
  if (now.privacyUrl !== was.privacyUrl) changes.privacyUrl = now.privacyUrl
  if (now.privacyLinkText !== was.privacyLinkText) changes.privacyLinkText = now.privacyLinkText
  const waOptIn = changedFields(now.waOptIn, was.waOptIn)
  if (waOptIn) changes.waOptIn = waOptIn
  const thankYou = changedFields(now.thankYou, was.thankYou)
  if (thankYou) changes.thankYou = thankYou
  return { name: now.name, changes }
}

export const sendTestLead = (formId: string) => call<{ leadId: string }>({ action: 'testLead', formId })
export const TEST_LEAD_CONFIRM = 'Sends a test lead from Meta into the CRM. It replaces any earlier test lead for this form.'
export const testLeadOutcome = (result: { leadId?: string }): string =>
  result.leadId ? 'Test lead sent. It should appear in Leads within a minute.' : 'Meta accepted the test lead but did not return its id. Check Leads in a minute.'
