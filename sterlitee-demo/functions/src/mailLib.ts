import type { Firestore } from 'firebase-admin/firestore'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { blankContext, renderBody, type Context } from './waTriggerLib'
import { MAIL_DOMAIN, isEmail } from './mailSettings'
import type { MailSettings } from './mailSettings'

export { DEFAULT_MAIL, MAIL_DOMAIN, isEmail, sanitizeMail, type MailSettings } from './mailSettings'

const MAX_SUBJECT = 200
export type MailTemplate = { subject: string; body: string }

export const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

// mail_optouts / mail_stats key: the address is never stored in an id.
export const emailKey = (email: string): string => createHash('sha1').update(email.trim().toLowerCase()).digest('hex')

export const newUnsubscribeKey = (): string => randomBytes(32).toString('hex')

const UNSUB_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const mac = (key: string, payload: string): Buffer => createHmac('sha256', key).update(payload).digest()

// The token carries the opt-out key (sha1 of the lowercased address), never the address itself.
export type UnsubscribeInput = { email: string; leadId: string }
export type UnsubscribePayload = { emailKey: string; leadId: string }

export function signUnsubscribe(key: string, input: UnsubscribeInput): string {
  const body = Buffer.from(JSON.stringify({ e: emailKey(input.email), l: input.leadId }), 'utf8').toString('base64url')
  return `${body}.${mac(key, body).toString('base64url')}`
}

export function verifyUnsubscribe(key: string, token: unknown): UnsubscribePayload | null {
  if (!key || typeof token !== 'string' || token.length > 1000 || !UNSUB_TOKEN.test(token)) return null
  const [body, signature] = token.split('.')
  const given = Buffer.from(signature, 'base64url')
  const expected = mac(key, body)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { e?: unknown; l?: unknown }
    return typeof parsed.e === 'string' && /^[0-9a-f]{40}$/.test(parsed.e) && typeof parsed.l === 'string' ? { emailKey: parsed.e, leadId: parsed.l } : null
  } catch {
    return null
  }
}

const escapedContext = (context: Context): Context => ({ ...context, name: escapeHtml(context.name), phone: escapeHtml(context.phone), project: escapeHtml(context.project), config: escapeHtml(context.config), exec: escapeHtml(context.exec), city: escapeHtml(context.city), siteVisitDate: escapeHtml(context.siteVisitDate), unit: escapeHtml(context.unit) })

// Only values of the field's own type are kept: a queued row can hold anything.
function contextOf(stored: Context): Context {
  const full = blankContext()
  const given = (stored ?? {}) as Record<string, unknown>
  for (const key of Object.keys(full) as (keyof Context)[]) {
    const value = given[key]
    if (typeof value === typeof full[key] && (typeof value !== 'number' || Number.isFinite(value))) Object.assign(full, { [key]: value })
  }
  return full
}

// Merge values are HTML-escaped; the template itself is plain text, so it is escaped too and newlines become <br>.
export function renderEmail(template: MailTemplate, context: Context, unsubscribeUrl: string, settings: Pick<MailSettings, 'footerHtml' | 'unsubscribeText'> = { footerHtml: '', unsubscribeText: 'Unsubscribe' }): { subject: string; html: string } {
  const url = escapeHtml(unsubscribeUrl)
  // Staff alerts are queued with no lead fields at all.
  const full = contextOf(context)
  const merged = renderBody(escapeHtml(template.body).replace(/\{\{\s*unsubscribe_url\s*\}\}/g, url), escapedContext(full))
  const subject = renderBody(template.subject.replace(/\{\{\s*unsubscribe_url\s*\}\}/g, ''), full).replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_SUBJECT)
  const footer = `<p style="font-size:12px;color:#666">${settings.footerHtml ? `${settings.footerHtml}<br>` : ''}<a href="${url}">${escapeHtml(settings.unsubscribeText)}</a></p>`
  return { subject, html: `<div>${merged.replace(/\r?\n/g, '<br>')}</div>${footer}` }
}

export const isCompanySender = (email: string): boolean => isEmail(email) && email.toLowerCase().endsWith(`@${MAIL_DOMAIN}`)

// The HMAC key lives server-side in integrations/mail and is created on first use, once, even if two sends race.
export async function getUnsubscribeKey(db: Firestore, create: boolean): Promise<string> {
  const ref = db.doc('integrations/mail')
  const existing = (await ref.get()).data()?.unsubscribeKey
  if (typeof existing === 'string' && existing) return existing
  if (!create) return ''
  return db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data()?.unsubscribeKey
    if (typeof current === 'string' && current) return current
    const key = newUnsubscribeKey()
    tx.set(ref, { unsubscribeKey: key }, { merge: true })
    return key
  })
}
