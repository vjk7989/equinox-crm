import './options'
import { createHash, randomUUID } from 'node:crypto'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { requireActor } from './hr/auth'
import { normaliseEmail } from './lib'
import { extendPause } from './waBotHandover'
import { loadConfig } from './waTriggers'
import { buildOutbox, categoryOf, type Brand, leadContext, outboxId, templateById, type Row } from './waTriggerLib'

const WINDOW_MS = 24 * 3600_000
const MAX_TEXT = 4096
const WIDE = ['admin', 'manager']
const CALLERS = ['admin', 'manager', 'executive']
const ALREADY_EXISTS = 6
const FUTURE_SKEW_MS = 5 * 60_000
const MAX_LEAD_ID_BYTES = 1500
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g

const str = (value: unknown) => (typeof value === 'string' ? value : '')

const millis = (value: unknown): number => {
  const at = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : value && typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function' ? Number(value.toMillis()) : 0
  return Number.isFinite(at) ? at : 0
}

const windowOpen = (value: unknown, now: number) => {
  const age = now - millis(value)
  return millis(value) > 0 && age >= -FUTURE_SKEW_MS && age <= WINDOW_MS
}

// Cuts at the cap without leaving half of a surrogate pair.
const cut = (text: string) => {
  const out = text.slice(0, MAX_TEXT)
  const last = out.charCodeAt(out.length - 1)
  return out.length === MAX_TEXT && last >= 0xd800 && last <= 0xdbff ? out.slice(0, -1) : out
}

// Sends one WhatsApp message to one lead on behalf of a person. Returns the outbox id.
export async function sendManual(db: Firestore, request: CallableRequest<unknown>, now = Date.now()): Promise<{ outboxId: string }> {
  const actor = await requireActor(db, request)
  if (!CALLERS.includes(actor.role)) throw new HttpsError('permission-denied', 'Your role cannot send WhatsApp messages')
  const data = (request.data ?? {}) as Row
  const leadId = str(data.leadId).trim()
  if (!leadId || leadId.includes('/') || Buffer.byteLength(leadId) > MAX_LEAD_ID_BYTES) throw new HttpsError('invalid-argument', 'Lead is required')
  const leadSnap = await db.doc(`crm_leads/${leadId}`).get()
  // An executive gets the same answer for a missing and a foreign lead, so lead ids cannot be probed.
  if (!leadSnap.exists) throw (WIDE.includes(actor.role) ? new HttpsError('not-found', 'Unknown lead') : new HttpsError('permission-denied', 'This lead is not assigned to you'))
  const lead = (leadSnap.data() ?? {}) as Row
  if (!WIDE.includes(actor.role) && normaliseEmail(lead.execEmail) !== actor.email) throw new HttpsError('permission-denied', 'This lead is not assigned to you')

  const config = await loadConfig(db)
  if (!config) throw new HttpsError('failed-precondition', 'WhatsApp is switched off in Settings')

  const nonce = str(data.nonce).trim()
  const nonceKey = nonce ? createHash('sha1').update(nonce).digest('hex') : randomUUID()
  const dedupeKey = `manual:${leadId}:${actor.email}:${nonceKey}`
  const id = outboxId(dedupeKey)
  let doc: Record<string, unknown>
  if (typeof data.templateId === 'string' && data.templateId) {
    const template = templateById(config.templates, data.templateId)
    if (!template) throw new HttpsError('failed-precondition', 'That template is not an approved WhatsApp template')
    // Same source as enqueue: the sales centre a location header points at.
    const waBot = ((await db.doc('shared_documents/crm_settings').get()).data()?.doc as { waBot?: { brand?: unknown } } | undefined)?.waBot
    const brand = (typeof waBot?.brand === 'object' && waBot.brand !== null ? waBot.brand : {}) as Brand
    const built = buildOutbox({ dedupeKey, template, event: 'lead_status', leadId, context: leadContext(lead) }, now, brand)
    doc = { ...built.data, category: categoryOf(template, 'lead_status'), human: true }
  } else {
    if (!windowOpen(lead.waLastInboundAt, now)) throw new HttpsError('failed-precondition', 'The 24-hour reply window is closed — send an approved template instead')
    const text = cut(str(data.text).trim())
    if (!text.replace(INVISIBLE, '').trim()) throw new HttpsError('invalid-argument', 'Message is empty')
    doc = { leadId, category: 'service', text, body: text, dedupeKey, human: true, status: 'queued', sendAfter: 0, createdAt: now }
  }
  try {
    await db.doc(`wa_outbox/${id}`).create(doc)
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code !== ALREADY_EXISTS && !/ALREADY_EXISTS/.test(String((error as Error).message))) throw error
  }
  // A person has taken over the chat, so the bot stays quiet for a while. A failure here must not lose the message.
  await extendPause(db, { ...lead, id: leadId }, now).catch(error => console.warn('waManual: could not extend the bot pause', error))
  return { outboxId: id }
}

// Request: { leadId, text } or { leadId, templateId }, plus an optional nonce that makes a double click harmless.
export const waSendManual = onCall(async request => sendManual(getFirestore(), request))
