import { createHmac } from 'node:crypto'
import { normalisePhone } from './googleAdsLib'
import { sameKey } from './leadIntake'
import { hasOwn as has, isRecord, type FieldTarget } from './metaSettings'
export * from './metaSettings'


// Removes the token in every form it can appear in an error message or URL.
export const scrubToken = (message: string, token: string): string => {
  let out = message
  for (const form of [token, encodeURIComponent(token), new URLSearchParams({ t: token }).toString().slice(2)]) if (form) out = out.split(form).join('***')
  return out.replace(/access_token=[^&\s"]+/g, 'access_token=***')
}

export type Leadgen = { leadgenId: string; formId: string; pageId: string; adId: string }

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')

// Only leadgen changes on page entries matter; anything else in a delivery is ignored.
export function parseLeadgens(body: unknown): Leadgen[] {
  if (!isRecord(body) || body.object !== 'page' || !Array.isArray(body.entry)) return []
  const out: Leadgen[] = []
  for (const entry of body.entry) {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) continue
    for (const change of entry.changes) {
      if (!isRecord(change) || change.field !== 'leadgen' || !isRecord(change.value)) continue
      const leadgenId = str(change.value.leadgen_id)
      if (leadgenId) out.push({ leadgenId, formId: str(change.value.form_id), pageId: str(change.value.page_id) || str(entry.id), adId: str(change.value.ad_id) })
    }
  }
  return out
}

export function verifySignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header || !appSecret) return false
  return sameKey(header, 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex'))
}

export type MetaLead = {
  id: string
  created_time?: string
  form_id?: string
  ad_id?: string
  ad_name?: string
  campaign_id?: string
  campaign_name?: string
  adset_id?: string
  adset_name?: string
  platform?: string
  field_data?: { name?: string; values?: string[] }[]
  // Optional consent checkboxes come back here, not in field_data.
  custom_disclaimer_responses?: { checkbox_key?: string; is_checked?: boolean | string }[]
}

const BUILT_IN: Record<string, FieldTarget | 'firstName' | 'lastName'> = { full_name: 'name', first_name: 'firstName', last_name: 'lastName', phone_number: 'phone', email: 'email', city: 'city' }

// A consent answer counts as yes for: yes, true, 1, y, on, checked, agree, or any answer starting "I agree" / "I consent" (custom disclaimers).
export const isConsentAnswer = (value: string): boolean => /^(yes|true|1|y|on|checked|agree|ok)$/i.test(value.trim()) || /^i (agree|consent)\b/i.test(value.trim())

export function mapFieldData(fieldData: MetaLead['field_data'], fieldMap: Record<string, FieldTarget>, phoneLength = 10, disclaimerResponses?: MetaLead['custom_disclaimer_responses']) {
  const got = { name: '', firstName: '', lastName: '', phone: '', email: '', city: '' }
  const notes: { q: string; a: string }[] = []
  let waOptIn = false
  for (const field of Array.isArray(fieldData) ? fieldData : []) {
    const key = str(field?.name).toLowerCase()
    const value = (Array.isArray(field?.values) ? field.values : []).map(str).filter(Boolean).join(', ')
    if (!key || !value) continue
    const target = has(fieldMap, key) ? fieldMap[key] : has(BUILT_IN, key) ? BUILT_IN[key] : 'note'
    if (target === 'waOptIn') waOptIn = waOptIn || isConsentAnswer(value)
    else if (target === 'note') notes.push({ q: str(field.name).replace(/_/g, ' '), a: value })
    else if (!got[target]) got[target] = value
  }
  for (const response of Array.isArray(disclaimerResponses) ? disclaimerResponses : []) {
    const key = str(response?.checkbox_key).toLowerCase()
    const checked = response?.is_checked === true || (typeof response?.is_checked === 'string' && /^(true|1)$/i.test(response.is_checked.trim()))
    if (checked && key && has(fieldMap, key) && fieldMap[key] === 'waOptIn') waOptIn = true
  }
  const digits = normalisePhone(got.phone, '91', phoneLength)
  // Same bounds as the website path; a bad number still makes a lead, with the original kept for correction.
  const phone = digits.length >= 8 && digits.length <= 15 ? digits : ''
  const flags: string[] = []
  if (got.phone && !phone) flags.push(`Phone needs correction (was ${got.phone})`)
  const email = got.email.toLowerCase()
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  if (email && !emailOk) flags.push(`Email given: ${got.email}`)
  const name = got.name || [got.firstName, got.lastName].filter(Boolean).join(' ') || (phone ? `Meta lead ${phone.slice(-4)}` : 'Meta lead')
  return { name, phone, email: emailOk ? email : '', city: got.city, notes, flags, waOptIn }
}
