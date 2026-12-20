import { FIELD_DEFS, fieldLabel, type GreCategoryId, type GreFieldDef, type GreListedField } from '../../functions/src/crm/greLib'
import type { GreConfig, GreLookupReply } from './greApi'

// Pure form rules for the desk. Messages match the server (greCheckinLib) and Index_2.html:591-605.
export type GreValues = Record<string, string> // consent is '1' when ticked
export type GrePhotoState = { data?: string; declined: boolean; notPermitted?: boolean }

export type VisibleField = { def: GreFieldDef; label: string; required: boolean; options: string[] }
export type StepResult = { ok: true } | { ok: false; message: string; bad: string[] }
export type LookupNote = { tone: 'info' | 'warn' | 'ok'; lines: string[]; offerSwitch: boolean }

export const MSG = {
  category: 'Please choose the visitor category.',
  photo: 'Please capture a portrait, or mark that the visitor prefers no photo.',
  name: 'Name is required.',
  required: 'Please complete the highlighted fields.',
  chips: 'Please choose an option in each highlighted row.',
  email: 'Please check the email address.',
  date: 'Please check the date.',
  consent: 'Visitor consent is needed to save the entry.',
} as const
const phoneMessage = (length: number) => `Please enter a ${length}-digit mobile number.`

export const isoDay = (value: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value

const digits = (s: string | undefined) => (s ?? '').replace(/\D/g, '')
const lastDigits = (s: string | undefined, length: number) => digits(s).slice(-length)

export function visibleFields(config: GreConfig, category: GreCategoryId, step: number, opts: { cpMatched?: boolean } = {}): VisibleField[] {
  return FIELD_DEFS.filter(def => def.step === step && def.categories.includes(category))
    .filter(def => def.locked || config.fields[def.key]?.enabled !== false)
    .map(def => {
      const setting = config.fields[def.key]
      let required = def.locked ? def.defaultRequired : (setting?.required ?? def.defaultRequired)
      if (def.key === 'cpMobile' && opts.cpMatched) required = false
      return {
        def,
        label: fieldLabel({ fields: config.fields } as Parameters<typeof fieldLabel>[0], def.key, category),
        required: required && def.kind !== 'readonly',
        options: def.list ? (config.options[def.key as GreListedField] ?? []) : [],
      }
    })
}

export function validateStep(
  config: GreConfig, category: GreCategoryId | '', step: number, values: GreValues, photo: GrePhotoState, opts: { cpMatched?: boolean } = {},
): StepResult {
  const bad: string[] = []
  let message = ''
  const fail = (key: string, text: string) => {
    bad.push(key)
    if (!message) message = text
  }
  if (step === 1) {
    if (!category) fail('category', MSG.category)
    else if (config.permissions.photos && !photo.data && !photo.declined) fail('photo', MSG.photo)
  }
  if (category) {
    for (const { def, required, options, label } of visibleFields(config, category, step, opts)) {
      const value = (values[def.key] ?? '').trim()
      const key = def.key
      if (def.kind === 'consent') {
        if (values.consent !== '1') fail(key, MSG.consent)
      } else if (def.kind === 'category' || def.kind === 'readonly') {
        continue
      } else if (!value) {
        if (required && !(def.kind === 'chips' && !options.length)) fail(key, key === 'name' ? MSG.name : def.kind === 'chips' ? MSG.chips : MSG.required)
      } else if (def.kind === 'phone') {
        if (lastDigits(value, config.phoneLength).length < config.phoneLength) fail(key, key === 'mobile' ? phoneMessage(config.phoneLength) : `Mobile numbers need ${config.phoneLength} digits.`)
      } else if (def.kind === 'email') {
        if (!/^\S+@\S+\.\S+$/.test(value)) fail(key, MSG.email)
      } else if (def.kind === 'date') {
        if (!isoDay(value)) fail(key, MSG.date)
      } else if (def.kind === 'chips') {
        if (!options.includes(value)) fail(key, `${label}: that choice is not on the list.`)
      } else if (def.kind === 'host') {
        if (!config.hosts.some(host => host.email === value)) fail(key, `${label}: please pick someone from the list.`)
      }
    }
  }
  return bad.length ? { ok: false, message, bad } : { ok: true }
}

// The payload fields: only what this category shows, trimmed; cp office location travels as `location`.
export function collect(config: GreConfig, values: GreValues, category: GreCategoryId): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {}
  for (const step of [1, 2, 3, 4]) {
    for (const { def } of visibleFields(config, category, step)) {
      if (def.kind === 'category') continue
      if (def.kind === 'consent') {
        out.consent = values.consent === '1'
        continue
      }
      const raw = (values[def.key] ?? '').trim()
      out[def.key] = def.kind === 'phone' && raw ? lastDigits(raw, config.phoneLength) : raw
    }
  }
  if (values.waOptIn === '1') out.waOptIn = true
  if (category === 'cp') {
    out.location = (out.officeLocation as string) ?? ''
    delete out.officeLocation
  }
  return out
}

export const FRESH_VISIT = 'Fresh Visit'
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

// Returning-visitor and CP-registration reply -> values to merge and the note to show (Index_2.html:672-707).
export function applyLookup(values: GreValues, reply: GreLookupReply | null, category: GreCategoryId): { values: GreValues; note: LookupNote | null } {
  const next: GreValues = { ...values }
  const lines: string[] = []
  let tone: LookupNote['tone'] = 'ok'
  let offerSwitch = false
  const returning = reply?.returning
  if (returning && returning.count > 0) {
    tone = 'info'
    lines.push(
      `Returning ${category === 'cp' ? 'partner' : 'guest'} · ${plural(returning.count, 'earlier visit')}. Last: ${returning.lastDate || '—'}` +
        (returning.attendedBy ? ` · host ${returning.attendedBy}` : '') + '.',
    )
    if (category !== 'cp') next.visitType = 'Revisit'
  } else if (next.visitType === 'Revisit') next.visitType = FRESH_VISIT
  const reg = reply?.registration
  if (reg && category !== 'cp') {
    const who = (reg.cpName || 'a partner') + (reg.cpCompany ? `, ${reg.cpCompany}` : '')
    if (category === 'direct') {
      tone = 'warn'
      offerSwitch = true
      lines.push(`Registered by a channel partner · ${who} on ${reg.date || '—'}.`)
    } else {
      lines.push(`CP registration found · ${who} on ${reg.date || '—'}. Partner details filled in below.`)
      if (!next.cpName && reg.cpName) next.cpName = reg.cpName
      if (!next.cpCompany && reg.cpCompany) next.cpCompany = reg.cpCompany
      if (!next.leadRegDate && isoDay(reg.date)) next.leadRegDate = reg.date
    }
  }
  return { values: next, note: lines.length ? { tone, lines, offerSwitch } : null }
}

export const emptyValues = (): GreValues => ({ visitType: FRESH_VISIT })

export const IDLE_WARNING_SECONDS = 30

// 'active' until the idle period passes, then 'warn' with the seconds left, then 'clear'. 0 turns it off.
export function idlePhase(elapsedSeconds: number, idleSeconds: number): { phase: 'active' | 'warn' | 'clear'; remaining: number } {
  if (!(idleSeconds > 0) || elapsedSeconds < idleSeconds) return { phase: 'active', remaining: 0 }
  const remaining = Math.ceil(idleSeconds + IDLE_WARNING_SECONDS - elapsedSeconds)
  return remaining > 0 ? { phase: 'warn', remaining } : { phase: 'clear', remaining: 0 }
}
