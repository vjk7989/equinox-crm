import { HttpsError } from 'firebase-functions/v2/https'
import type { MetaManageSettings } from './metaManageDefaults'

export type FormsDefaults = MetaManageSettings['forms']
export type QuestionInput = string | { type: string; key?: string; label?: string; options?: (string | { value: string; key?: string })[] }
export type FormInput = {
  name?: string
  questions?: QuestionInput[]
  privacyUrl?: string
  privacyLinkText?: string
  locale?: string
  thankYou?: Partial<FormsDefaults['thankYou']>
  waOptIn?: Partial<Pick<FormsDefaults['waOptIn'], 'enabled' | 'text' | 'required'>>
}

export const MAX_QUESTIONS = 15
const MAX_NAME = 200
const MAX_LINK_TEXT = 70
const TYPE = /^[A-Z0-9_]{1,40}$/
const KEY = /^[a-z0-9_]{1,40}$/

const invalid = (message: string): never => {
  throw new HttpsError('invalid-argument', message)
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : undefined)
const isHttps = (value: string) => {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)

// Callable data is untrusted: keep only well-typed fields; buildFormPayload does the validation.
export function parseFormInput(raw: unknown): FormInput {
  const rec = isRecord(raw) ? raw : {}
  const out: FormInput = {}
  const name = str(rec.name, 400)
  if (name !== undefined) out.name = name
  if (Array.isArray(rec.questions)) {
    out.questions = rec.questions.slice(0, 100).map((item): QuestionInput => {
      if (typeof item === 'string') return item
      const q = isRecord(item) ? item : {}
      return {
        type: str(q.type, 40) ?? '',
        key: str(q.key, 80),
        label: str(q.label, 300),
        options: Array.isArray(q.options)
          ? q.options.slice(0, 100).flatMap((option): (string | { value: string; key?: string })[] =>
            typeof option === 'string' ? [option] : isRecord(option) ? [{ value: str(option.value, 200) ?? '', key: str(option.key, 80) }] : [])
          : undefined,
      }
    })
  }
  for (const field of ['privacyUrl', 'privacyLinkText', 'locale'] as const) {
    const value = str(rec[field], 300)
    if (value !== undefined) out[field] = value
  }
  if (isRecord(rec.thankYou)) {
    const t = rec.thankYou
    out.thankYou = { title: str(t.title, 200), body: str(t.body, 500), buttonText: str(t.buttonText, 100), websiteUrl: str(t.websiteUrl, 300) }
    for (const key of Object.keys(out.thankYou) as (keyof NonNullable<FormInput['thankYou']>)[]) if (out.thankYou[key] === undefined) delete out.thankYou[key]
  }
  if (isRecord(rec.waOptIn)) {
    const w = rec.waOptIn
    out.waOptIn = {
      ...(typeof w.enabled === 'boolean' ? { enabled: w.enabled } : {}),
      ...(typeof w.required === 'boolean' ? { required: w.required } : {}),
      ...(str(w.text, 200) ? { text: str(w.text, 200) } : {}),
    }
  }
  return out
}

type Question = { type: string; key?: string; label?: string; options?: { value: string; key: string }[] }

function normaliseQuestion(item: QuestionInput, allowed: ReadonlySet<string>): Question {
  const rawType = typeof item === 'string' ? item : item.type
  const type = rawType.trim().toUpperCase()
  if (!TYPE.test(type)) return invalid(`Question type "${rawType}" is not valid`)
  if (type !== 'CUSTOM') return allowed.has(type) ? { type } : invalid(`Question type ${type} is not in the allowed prefill fields`)
  const custom: Exclude<QuestionInput, string> = typeof item === 'string' ? { type } : item
  const key = (custom.key ?? '').trim()
  if (!KEY.test(key)) return invalid(`Custom question key "${key}" must be lowercase letters, digits or underscores (up to 40)`)
  const label = (custom.label ?? '').trim()
  if (!label) return invalid(`Custom question "${key}" needs a label`)
  const options = (custom.options ?? []).map(option => {
    const value = (typeof option === 'string' ? option : option.value).trim()
    const optionKey = typeof option === 'string' ? slug(value) : (option.key?.trim() || slug(value))
    if (!value || !optionKey) return invalid(`Custom question "${key}" has an empty option`)
    return { value, key: optionKey }
  })
  if (new Set(options.map(option => option.key)).size !== options.length) return invalid(`Custom question "${key}" has options that repeat`)
  return { type, key, label, ...(options.length ? { options } : {}) }
}

// Body for POST {pageId}/leadgen_forms. Throws invalid-argument with a plain message when the form cannot be valid.
export function buildFormPayload(input: FormInput, defaults: FormsDefaults): Record<string, unknown> {
  // PHONE is mandatory, so it is allowed even if settings leave it off the list.
  const allowed = new Set([...defaults.allowedPrefill, 'PHONE'])
  const name = (input.name ?? '').trim()
  if (!name) invalid('Form name is required')
  if (name.length > MAX_NAME) invalid(`Form name must be at most ${MAX_NAME} characters`)

  const questions = (input.questions ?? defaults.defaultQuestions).map(item => normaliseQuestion(item, allowed))
  if (questions.length > MAX_QUESTIONS) invalid(`A form can have at most ${MAX_QUESTIONS} questions`)
  const seen = new Set<string>()
  for (const question of questions) {
    const id = question.type === 'CUSTOM' ? `custom:${question.key}` : question.type
    if (seen.has(id)) invalid(question.type === 'CUSTOM' ? `Duplicate question key "${question.key}"` : `Duplicate question type ${question.type}`)
    seen.add(id)
  }
  if (!questions.some(question => question.type === 'PHONE')) invalid('The form must ask for a phone number (PHONE)')

  const privacyUrl = (input.privacyUrl ?? defaults.privacyUrl).trim()
  if (!isHttps(privacyUrl)) invalid('Privacy policy link must be an https:// URL')
  const thank = { ...defaults.thankYou, ...input.thankYou }
  if (!thank.title.trim()) invalid('Thank-you page title is required')
  if (!isHttps(thank.websiteUrl)) invalid('Thank-you website link must be an https:// URL')

  // Meta's locale enum is uppercase (EN_US); a form read back from Graph may carry either case.
  const locale = (input.locale ?? defaults.locale).trim().replace(/-/g, '_').toUpperCase() || defaults.locale
  if (!/^[A-Z]{2}_[A-Z]{2}$/.test(locale)) invalid(`Language "${input.locale}" is not valid (use a code like EN_US)`)
  const linkText = (input.privacyLinkText ?? defaults.privacyLinkText).trim() || defaults.privacyLinkText
  if (linkText.length > MAX_LINK_TEXT) invalid(`Privacy link text must be at most ${MAX_LINK_TEXT} characters`)

  const optIn = { ...defaults.waOptIn, ...input.waOptIn }
  if (optIn.enabled) {
    if (questions.some(question => question.key === optIn.key)) invalid(`Question key "${optIn.key}" is already used by the WhatsApp opt-in`)
    if (!optIn.text.trim()) invalid('WhatsApp opt-in text is required')
  }

  return {
    name,
    questions: questions.map(({ type, key, label, options }) => (type === 'CUSTOM' ? { type, key, label, ...(options ? { options } : {}) } : { type })),
    privacy_policy: { url: privacyUrl, link_text: linkText },
    locale,
    thank_you_page: { title: thank.title, body: thank.body, button_type: 'VIEW_WEBSITE', button_text: thank.buttonText, website_url: thank.websiteUrl },
    ...(optIn.enabled
      ? { custom_disclaimer: { title: 'Consent', body: { text: optIn.text }, checkboxes: [{ key: optIn.key, text: optIn.text, is_required: optIn.required, is_checked_by_default: false }] } }
      : {}),
  }
}

// VERIFY: readable LeadgenForm fields in v23 (privacy_policy_url, thank_you_page, locale, questions).
export const FORM_READ_FIELDS = 'name,questions,privacy_policy_url,thank_you_page,locale'

// Turns a form read from Graph into the input that would recreate it.
export function formInputFromGraph(form: Record<string, unknown>): FormInput {
  const input: FormInput = {}
  if (typeof form.name === 'string') input.name = form.name
  if (Array.isArray(form.questions)) {
    input.questions = (form.questions as Record<string, unknown>[]).map(q => {
      const type = String(q.type ?? '')
      if (type !== 'CUSTOM') return type
      const options = Array.isArray(q.options) ? (q.options as Record<string, unknown>[]).map(o => ({ value: String(o.value ?? ''), key: String(o.key ?? '') })) : []
      return { type, key: String(q.key ?? ''), label: String(q.label ?? ''), ...(options.length ? { options } : {}) }
    })
  }
  if (typeof form.privacy_policy_url === 'string' && isHttps(form.privacy_policy_url)) input.privacyUrl = form.privacy_policy_url
  if (typeof form.locale === 'string' && form.locale) input.locale = form.locale
  const page = isRecord(form.thank_you_page) ? form.thank_you_page : null
  if (page) {
    input.thankYou = {
      ...(typeof page.title === 'string' && page.title ? { title: page.title } : {}),
      ...(typeof page.body === 'string' && page.body ? { body: page.body } : {}),
      ...(typeof page.button_text === 'string' && page.button_text ? { buttonText: page.button_text } : {}),
      ...(typeof page.website_url === 'string' && isHttps(page.website_url) ? { websiteUrl: page.website_url } : {}),
    }
  }
  return input
}

// Applies the admin's edits over the form as it is on Meta; thankYou and waOptIn merge field by field.
export function applyChanges(base: FormInput, changes: FormInput): FormInput {
  return {
    ...base,
    ...changes,
    thankYou: { ...base.thankYou, ...changes.thankYou },
    waOptIn: { ...base.waOptIn, ...changes.waOptIn },
  }
}

export const copyName = (name: string) => `${name.slice(0, MAX_NAME - 7)} (copy)`
