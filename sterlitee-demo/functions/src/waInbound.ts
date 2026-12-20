import { createHash } from 'node:crypto'
import { FieldValue, type Firestore } from 'firebase-admin/firestore'
import { chooseAssignee } from './assignStore'
import { istDate } from './googleAdsLib'
import { awayNames, execEmailFor, phoneKey } from './leadIntake'
import { isRecord } from './metaLib'
import { loadMetaSettings } from './metaProcess'
import { sanitizeWhatsApp } from './waSettings'

const AUTHOR = 'whatsapp@sterlitee.com'
const RANK: Record<string, number> = { sent: 1, delivered: 2, failed: 2, read: 3 }

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')
const iso = (seconds: unknown): string => {
  const ms = Number(seconds) * 1000
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : new Date().toISOString()
}

export type WaValue = { messages: Record<string, unknown>[]; statuses: Record<string, unknown>[]; contacts: Record<string, unknown>[] }
export type TemplateEvent = { name: string; language: string; status: string; reason: string }

const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : [])

// Only whatsapp_business_account deliveries matter; unknown fields are ignored.
export function parseWhatsApp(body: unknown): { values: WaValue[]; templates: TemplateEvent[] } {
  const out = { values: [] as WaValue[], templates: [] as TemplateEvent[] }
  if (!isRecord(body) || body.object !== 'whatsapp_business_account') return out
  for (const entry of records(body.entry)) {
    for (const change of records(entry.changes)) {
      const value = change.value
      if (!isRecord(value)) continue
      if (change.field === 'messages') out.values.push({ messages: records(value.messages), statuses: records(value.statuses), contacts: records(value.contacts) })
      else if (change.field === 'message_template_status_update' && str(value.message_template_name)) {
        out.templates.push({ name: str(value.message_template_name), language: str(value.message_template_language), status: str(value.event).toUpperCase(), reason: str(value.reason) })
      }
    }
  }
  return out
}

// Text, button and interactive replies carry the user's words; media becomes a placeholder plus any caption.
const fieldOf = (message: Record<string, unknown>, key: string) => (isRecord(message[key]) ? (message[key] as Record<string, unknown>) : {})

function pickedReply(message: Record<string, unknown>): Record<string, unknown> {
  const reply = fieldOf(message, 'interactive')
  return isRecord(reply.button_reply) ? reply.button_reply : isRecord(reply.list_reply) ? reply.list_reply : {}
}

export function messageText(message: Record<string, unknown>): string {
  const type = str(message.type) || 'unknown'
  const field = (key: string) => fieldOf(message, key)
  if (type === 'text') return str(field('text').body)
  if (type === 'button') return str(field('button').text)
  if (type === 'interactive') return str(pickedReply(message).title)
  const caption = str(field(type).caption)
  return `[${type}]${caption ? ' ' + caption : ''}`
}

// A wamid becomes a doc id: a slash or an overlong id would make Firestore throw and Meta retry forever.
const badId = (id: string) => id.includes('/') || id.length > 200

function replyFields(message: Record<string, unknown>): { replyId?: string; replyTitle?: string } {
  const type = str(message.type)
  // A template quick reply arrives as type 'button' with the payload we put on it; an interactive reply carries its row id.
  const picked = type === 'interactive' ? pickedReply(message) : type === 'button' ? { id: fieldOf(message, 'button').payload, title: fieldOf(message, 'button').text } : null
  if (!picked) return {}
  const replyId = str(picked.id)
  return { ...(replyId && !badId(replyId) ? { replyId } : {}), replyTitle: str(picked.title) }
}

const rank = (status: string) => RANK[status] ?? 0

// Status never moves backwards; a failure keeps its code and title. A replay changes nothing.
export async function applyStatus(db: Firestore, status: Record<string, unknown>): Promise<void> {
  const wamid = str(status.id)
  const next = str(status.status)
  if (!wamid || !rank(next)) return
  if (badId(wamid)) { console.warn('waWebhook: skipped status with invalid id'); return }
  const ref = db.doc(`wa_messages/${wamid}`)
  const error = records(status.errors)[0]
  const applied: string | false = await db.runTransaction(async tx => {
    const current = str((await tx.get(ref)).data()?.status)
    if (rank(next) <= rank(current)) return false as const
    tx.set(ref, {
      status: next, statusAt: iso(status.timestamp),
      ...(next === 'failed' ? { error: { code: Number(error?.code) || 0, title: str(error?.title) || str(error?.message) } } : current === 'failed' ? { error: null } : {}),
    }, { merge: true })
    return current
  })
  if (applied === false) return
  const activities = await db.collection('lead_activities').where('meta.wamid', '==', wamid).get()
  await Promise.all(activities.docs.map(doc => doc.ref.update({ 'meta.status': next, ...(next === 'failed' ? { 'meta.error': str(error?.title) || str(error?.message) } : applied === 'failed' ? { 'meta.error': null } : {}) })))
}

export async function applyTemplateStatus(db: Firestore, event: TemplateEvent): Promise<void> {
  const id = `${event.name}_${event.language}`
  await db.doc(`wa_templates/${id}`).set({ name: event.name, language: event.language, status: event.status, reason: event.reason === 'NONE' ? '' : event.reason, statusAt: new Date().toISOString() }, { merge: true })
}

// One inbound message. The wa_messages doc is the idempotency record: a second delivery of the same wamid finds it and stops.
export async function ingestInbound(db: Firestore, message: Record<string, unknown>, profileName: string): Promise<'created' | 'skipped'> {
  const wamid = str(message.id)
  const from = str(message.from).replace(/\D/g, '')
  if (!wamid || !from) return 'skipped'
  if (badId(wamid)) { console.warn('waWebhook: skipped message with invalid id'); return 'skipped' }
  const key = phoneKey(from)
  const at = iso(message.timestamp)
  const text = messageText(message)
  const reply = replyFields(message)
  const word = text.toUpperCase().replace(/[^\p{L}\p{N} ]/gu, '').trim()
  const config = sanitizeWhatsApp(((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { whatsapp?: unknown } } | undefined)?.doc?.whatsapp)
  const optOut = config.optOutKeywords.includes(word)
  const optIn = !optOut && config.optInKeywords.includes(word)
  const settings = await loadMetaSettings(db)
  const away = settings.meta.skipAway ? await awayNames(db, istDate(new Date()), 'waWebhook') : new Set<string>()
  const leadsCol = db.collection('crm_leads')
  const msgRef = db.doc(`wa_messages/${wamid}`)
  const integRef = db.doc('integrations/whatsapp')

  return db.runTransaction(async tx => {
    const [seen, found, integ, ads, access, optedOut] = await Promise.all([
      tx.get(msgRef), tx.get(leadsCol.where('phoneKey', '==', key)), tx.get(integRef), tx.get(db.doc('integrations/googleAds')), tx.get(db.doc('shared_documents/access')), tx.get(db.doc(`wa_optouts/${key}`)),
    ])
    if (seen.exists) return 'skipped'
    const existing = found.docs[0]
    let leadId: string | null = existing?.id ?? null
    const now = new Date().toISOString()
    if (!existing && config.inbound.createLeadsFromUnknown) {
      leadId = 'L-WA-' + createHash('sha1').update(key).digest('hex').slice(0, 10)
      const nextIndex = Number(integ.data()?.nextIndex) || 0
      const pick = await chooseAssignee(db, settings.meta.assignees ?? settings.googleAdsAssignees ?? ads.data()?.assignees, nextIndex, away, access.data())
      tx.create(leadsCol.doc(leadId), {
        id: leadId, name: profileName || '+' + from, phone: '+' + from, phoneKey: key, email: '', source: config.inbound.source, budget: 0, project: config.inbound.project,
        status: config.inbound.status, exec: pick.exec, execEmail: execEmailFor(access.data(), pick.exec, true), created: FieldValue.serverTimestamp(),
        waLastInboundAt: at, ...(optOut ? { waOptOut: true } : {}),
      })
      tx.set(integRef, { nextIndex: pick.nextIndex }, { merge: true })
    } else if (leadId) {
      const previous = str(existing?.data().waLastInboundAt)
      tx.update(leadsCol.doc(leadId), { ...(previous > at ? {} : { waLastInboundAt: at }), ...(optOut ? { waOptOut: true } : {}), ...(optIn ? { waOptOut: false } : {}) })
    }
    tx.create(msgRef, { direction: 'in', leadId, phoneKey: key, type: str(message.type), text, at, status: 'received', ...reply })
    if (leadId) {
      tx.create(db.collection('lead_activities').doc(), {
        lead_id: leadId, at: now, kind: 'whatsapp', body: text, author_email: AUTHOR, author_name: 'WhatsApp', edited_at: null,
        meta: { direction: 'in', wamid, via: 'WhatsApp Cloud', status: 'received', ...(reply.replyId ? { replyId: reply.replyId } : {}) },
      })
    }
    if (optOut) {
      tx.set(db.doc(`wa_optouts/${key}`), { phoneKey: key, leadId, at: now, source: 'inbound' })
      if (!optedOut.exists) tx.create(db.doc(`wa_outbox/optout-${wamid}`), {
        leadId, category: 'service', text: config.optOutReply, to: '+' + from, ignoreOptOut: true, dedupeKey: `optout:${wamid}`, status: 'queued', sendAfter: 0, createdAt: now,
      })
    } else if (optIn) tx.delete(db.doc(`wa_optouts/${key}`))
    return 'created'
  })
}
