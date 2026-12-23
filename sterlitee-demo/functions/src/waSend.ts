import { createHash } from 'node:crypto'
import { nothingDue } from './lapsed'
import { type Firestore } from 'firebase-admin/firestore'
import { isArchivedLead } from './archived'
import { GraphError, graph } from './graphClient'
import { istDate } from './googleAdsLib'
import { scrubToken } from './metaLib'
import { BOT_LIMITS } from './waBotLib'
import { sanitizeWhatsApp, type WhatsAppSettings } from './waSettings'

// wa_outbox/{id}: written by triggers and callables, owned by this module after creation.
export type OutboxStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'held'
export type TemplateHeader = { type: 'document'; link: string; filename: string } | { type: 'image'; link: string } | { type: 'location'; latitude: number; longitude: number; name: string; address: string }
export type Outbox = {
  dues?: string[] // payment rows the message asks for; nothing is sent once none of them is owed
  leadId: string
  category?: 'marketing' | 'utility' | 'service' // defaults to 'service'
  ignoreOptOut?: boolean // the STOP confirmation reply: skips the opt-out hold
  template?: { name: string; language: string; params: string[]; header?: TemplateHeader; buttons?: { index: number; payload: string }[] }
  seq?: number // position inside one multi-part reply
  after?: string // outbox id that must settle before this item is sent
  source?: 'bot' // written by the WhatsApp bot: its messages carry bot: true on the timeline
  text?: string
  interactive?: { type: 'list' | 'button' | 'cta_url'; header?: string; body: string; footer?: string; button?: string; section?: string; rows?: { id: string; title: string; description?: string }[]; buttons?: { id: string; title: string }[]; cta?: { label: string; url: string } }
  media?: { type: 'document' | 'image' | 'video'; link: string; filename?: string; caption?: string }
  body?: string // rendered text for the lead timeline
  to?: string // defaults to the lead phone
  dedupeKey?: string
  human?: boolean // a person pressed send (service text replies count too): bypasses quiet hours and the daily cap
  status: OutboxStatus
  sendAfter?: number // ms epoch, set by quiet hours, caps and retries
  attempts?: number
  claimedAt?: number // ms epoch of the claim; flushDue recovers 'sending' items older than STUCK_MS
  reserved?: boolean // caps already counted, so a retry does not count twice
  reason?: string
  error?: string
  wamid?: string
}
export type WaEnv = { token: string; phoneNumberId: string; base?: string; now?: number }

const BACKOFF_SECONDS = [30, 120, 600, 3600, 21600]
const WINDOW_MS = 24 * 3600_000
const WEEK_MS = 7 * 24 * 3600_000
const IST_OFFSET_MS = 5.5 * 3600_000
const DAY_MS = 24 * 3600_000
const STUCK_MS = 10 * 60_000
const MISSING = new Set(['', 'not-set'])

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))

// Returns when quiet hours end, or null if now is outside them.
export function quietUntil(now: number, quiet: WhatsAppSettings['quietHours']): number | null {
  if (!quiet.enabled) return null
  const start = toMinutes(quiet.start)
  const end = toMinutes(quiet.end)
  if (start === end) return null
  const ist = new Date(now + IST_OFFSET_MS)
  const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes()
  const inside = start < end ? minute >= start && minute < end : minute >= start || minute < end
  if (!inside) return null
  const delta = end - minute > 0 ? end - minute : end - minute + 1440
  return Math.floor(now / 60_000) * 60_000 + delta * 60_000
}

const millis = (value: unknown): number => {
  if (typeof value === 'number') return value
  if (typeof value === 'string') return Date.parse(value) || 0
  if (value && typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function') return Number(value.toMillis()) || 0
  return 0
}

const waId = (raw: string): string => {
  const digits = raw.replace(/\D/g, '')
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`
  return digits.length === 10 ? `91${digits}` : digits
}

const nextIstMidnight = (now: number) => Math.floor((now + IST_OFFSET_MS) / DAY_MS + 1) * DAY_MS - IST_OFFSET_MS

async function loadSettings(db: Firestore): Promise<WhatsAppSettings> {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { whatsapp?: unknown } | undefined
  return sanitizeWhatsApp(doc?.whatsapp)
}

const dedupePath = (key: string) => `wa_dedupe/${createHash('sha1').update(key).digest('hex')}`

// Claims one queued item exactly once; returns it, or null if it is not ours to send.
async function claim(db: Firestore, id: string, now: number): Promise<Outbox | null> {
  const ref = db.doc(`wa_outbox/${id}`)
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref)
    const item = snap.data() as Outbox | undefined
    if (!item || item.status !== 'queued' || (item.sendAfter ?? 0) > now) return null
    if (item.after) {
      const previous = (await tx.get(db.doc(`wa_outbox/${item.after}`))).data() as Outbox | undefined
      // Still queued (maybe in retry backoff) or sending: wait; its own settle hands over to this item.
      if (previous && (previous.status === 'queued' || previous.status === 'sending')) return null
    }
    if (item.dedupeKey) {
      const dedupe = db.doc(dedupePath(item.dedupeKey))
      const seen = await tx.get(dedupe)
      if (seen.exists && !seen.data()?.released && seen.data()?.outboxId !== id) {
        tx.update(ref, { status: 'held', reason: 'duplicate' })
        return null
      }
      tx.set(dedupe, { outboxId: id, at: now })
    }
    tx.update(ref, { status: 'sending', claimedAt: now })
    return item
  })
}

type Reservation = 'ok' | 'daily_cap' | 'weekly_cap'

// Counts the recipient against the daily cap and a marketing send against the lead's weekly cap, atomically.
async function reserve(db: Firestore, id: string, item: Outbox, to: string, settings: WhatsAppSettings, now: number): Promise<Reservation> {
  const stats = db.doc(`wa_stats/${istDate(new Date(now))}`)
  const lead = db.doc(`crm_leads/${item.leadId}`)
  const ref = db.doc(`wa_outbox/${id}`)
  return db.runTransaction(async tx => {
    const [statsSnap, leadSnap] = await Promise.all([tx.get(stats), tx.get(lead)])
    const recipients = (statsSnap.data()?.recipients ?? {}) as Record<string, true>
    const recent = ((leadSnap.data()?.waMarketingAt ?? []) as number[]).filter(at => at > now - WEEK_MS)
    const marketing = item.category === 'marketing'
    const isNew = !item.human && !recipients[to]
    if (isNew && Object.keys(recipients).length >= settings.limits.dailyRecipientCap) return 'daily_cap'
    if (marketing && recent.length >= settings.limits.perLeadMarketingPerWeek) return 'weekly_cap'
    if (isNew) tx.set(stats, { recipients: { ...recipients, [to]: true } }, { merge: true })
    if (marketing) tx.update(lead, { waMarketingAt: [...recent, now] })
    tx.update(ref, { reserved: true })
    return 'ok'
  })
}

const retry = (previous: number | undefined, now: number, error: string): [OutboxStatus, string, Record<string, unknown>] => {
  const attempts = (previous ?? 0) + 1
  return attempts > BACKOFF_SECONDS.length
    ? ['failed', 'retries_exhausted', { attempts, error }]
    : ['queued', 'retry', { attempts, error, sendAfter: now + BACKOFF_SECONDS[attempts - 1] * 1000 }]
}

// Meta rejects malformed interactive and media payloads, and an http link would go out unencrypted: refuse them locally.
function validPayload(item: Outbox): boolean {
  const header = item.template?.header
  if (header && header.type !== 'location' && !/^https:\/\//i.test(header.link)) return false
  if (header?.type === 'location' && !(Number.isFinite(header.latitude) && Number.isFinite(header.longitude))) return false
  const ui = item.interactive
  if ((ui?.footer?.length ?? 0) > BOT_LIMITS.header) return false
  if (ui?.type === 'cta_url') return (ui.header?.length ?? 0) <= BOT_LIMITS.header && !!ui.body && ui.body.length <= BOT_LIMITS.interactiveText && !!ui.cta?.label && ui.cta.label.length <= 20 && /^https:\/\/\S+$/i.test(ui.cta.url ?? '')
  if (ui) {
    if ((ui.section?.length ?? 0) > BOT_LIMITS.rowTitle) return false
    const options = ui.type === 'list' ? ui.rows : ui.buttons
    const max = ui.type === 'list' ? BOT_LIMITS.children : BOT_LIMITS.buttons
    const titleMax = ui.type === 'list' ? BOT_LIMITS.rowTitle : BOT_LIMITS.buttonTitle
    if (!ui.body || ui.body.length > BOT_LIMITS.interactiveText || (ui.header?.length ?? 0) > BOT_LIMITS.header) return false
    if (!options?.length || options.length > max || options.some(option => !option.id || !option.title || option.title.length > titleMax)) return false
  }
  return !item.media || /^https:\/\//i.test(item.media.link)
}

const headerParameter = (header: TemplateHeader) => header.type === 'document' ? { type: 'document', document: { link: header.link, filename: header.filename } }
  : header.type === 'image' ? { type: 'image', image: { link: header.link } }
  : { type: 'location', location: { latitude: header.latitude, longitude: header.longitude, name: header.name, address: header.address } }

function payload(item: Outbox, to: string): Record<string, unknown> {
  if (item.template) {
    const { name, language, params, header, buttons } = item.template
    const components = [
      ...(header ? [{ type: 'header', parameters: [headerParameter(header)] }] : []),
      ...(params?.length ? [{ type: 'body', parameters: (params ?? []).map(text => ({ type: 'text', text: text == null ? '' : String(text) })) }] : []),
      ...(buttons ?? []).map(({ index, payload }) => ({ type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload }] })),
    ]
    return { messaging_product: 'whatsapp', to, type: 'template', template: { name, language: { code: language }, ...(components.length ? { components } : {}) } }
  }
  const ui = item.interactive
  if (ui) {
    const action = ui.type === 'cta_url'
      ? { name: 'cta_url', parameters: { display_text: ui.cta?.label ?? '', url: ui.cta?.url ?? '' } }
      : ui.type === 'list'
      ? { button: ui.button ?? 'Choose', sections: [{ title: ui.section || 'Options', rows: (ui.rows ?? []).map(({ id, title, description }) => ({ id, title, ...(description ? { description } : {}) })) }] }
      : { buttons: (ui.buttons ?? []).map(({ id, title }) => ({ type: 'reply', reply: { id, title } })) }
    return {
      messaging_product: 'whatsapp', to, type: 'interactive',
      interactive: { type: ui.type, ...(ui.header ? { header: { type: 'text', text: ui.header } } : {}), body: { text: ui.body }, ...(ui.footer ? { footer: { text: ui.footer } } : {}), action },
    }
  }
  const media = item.media
  if (media) {
    const { type, link, filename, caption } = media
    return { messaging_product: 'whatsapp', to, type, [type]: { link, ...(caption ? { caption } : {}), ...(type === 'document' && filename ? { filename } : {}) } }
  }
  const text = item.text ?? ''
  return { messaging_product: 'whatsapp', to, type: 'text', text: { body: text, preview_url: /https?:\/\//i.test(text) } }
}

const timelineBody = (item: Outbox): string => {
  if (item.body ?? item.text) return item.body ?? item.text ?? ''
  const ui = item.interactive
  if (ui) return [ui.body, ...(ui.cta ? [`• ${ui.cta.label}`] : (ui.rows ?? ui.buttons ?? []).map(row => `• ${row.title}`))].join('\n')
  return item.media?.caption || item.media?.filename || (item.media ? `[${item.media.type}]` : '')
}

// Sends one outbox item through the claim, consent, template/window, quiet hours, caps and Graph steps. Returns the final status.
export async function processOutbox(db: Firestore, id: string, env: WaEnv): Promise<OutboxStatus | null> {
  const status = await processOne(db, id, env)
  // Sent, failed for good or held: the next part of the same reply may go now.
  if (status === 'sent' || status === 'failed' || status === 'held') {
    try {
      const next = await db.collection('wa_outbox').where('after', '==', id).limit(1).get()
      for (const doc of next.docs) await processOutbox(db, doc.id, env)
    } catch (error) {
      console.warn('waSend: could not release the next part of a reply', error)
    }
  }
  return status
}

async function processOne(db: Firestore, id: string, env: WaEnv): Promise<OutboxStatus | null> {
  const now = env.now ?? Date.now()
  const claimed = await claim(db, id, now)
  if (!claimed) return null
  const item: Outbox = { ...claimed, category: claimed.category ?? 'service', human: claimed.human || claimed.ignoreOptOut || (claimed.category === 'service' && !!(claimed.text || claimed.interactive || claimed.media)) }
  const ref = db.doc(`wa_outbox/${id}`)
  const settle = async (status: OutboxStatus, reason: string, extra: Record<string, unknown> = {}): Promise<OutboxStatus> => {
    await ref.update({ status, reason, ...extra })
    // A failed item gives its key back so an admin re-send can go out.
    if (status === 'failed' && item.dedupeKey) await db.doc(dedupePath(item.dedupeKey)).set({ outboxId: id, released: true, at: now })
    return status
  }

  if (MISSING.has(env.token) || MISSING.has(env.phoneNumberId)) return settle('failed', 'not_configured')
  const settings = await loadSettings(db)
  if (!settings.enabled) return settle('held', 'disabled')
  const leadSnap = await db.doc(`crm_leads/${item.leadId}`).get()
  const lead = leadSnap.data()
  if (!lead) return settle('failed', 'lead_not_found')
  if (isArchivedLead(lead)) return settle('failed', 'lead_archived')
  const to = waId(item.to ?? String(lead.phone ?? ''))
  if (to.length < 10) return settle('failed', 'no_phone')

  if ((lead.waOptOut === true || lead.waOptOut === 'true') && !item.ignoreOptOut) return settle('held', 'opted_out')
  if (item.category === 'marketing' && settings.optInRequiredForMarketing && lead.waOptIn !== true) return settle('held', 'not_opted_in')

  if (item.template) {
    const template = (await db.doc(`wa_templates/${item.template.name}_${item.template.language}`).get()).data()
    if (template?.status !== 'APPROVED') return settle('failed', 'template_not_approved')
  } else if (now - millis(lead.waLastInboundAt) > WINDOW_MS) {
    return settle('failed', 'session_closed')
  }

  const quiet = settings.quietHours.appliesTo === 'all' ? !(item.human && !item.template) : !item.human
  const until = quiet ? quietUntil(now, settings.quietHours) : null
  if (until) return settle('queued', 'quiet_hours', { sendAfter: until })

  if (!item.template && !item.text && !item.interactive && !item.media) return settle('failed', 'empty_message')
  if (!validPayload(item)) return settle('failed', 'invalid_payload')

  if (await nothingDue(db, item.dues)) return settle('held', 'nothing_due')

  if (!item.reserved) {
    const outcome = await reserve(db, id, item, to, settings, now)
    if (outcome === 'daily_cap') return settle('queued', 'daily_cap', { sendAfter: nextIstMidnight(now) })
    if (outcome === 'weekly_cap') return settle('held', 'weekly_cap')
  }

  let wamid: string
  try {
    const out = await graph<{ messages?: { id?: string }[] }>(`${env.phoneNumberId}/messages`, { method: 'POST', token: env.token, base: env.base, body: payload(item, to) })
    wamid = out.messages?.[0]?.id ?? ''
    if (!wamid) return settle('failed', 'no_wamid')
  } catch (error) {
    const message = scrubToken(error instanceof Error ? error.message : String(error), env.token).slice(0, 300)
    if (error instanceof GraphError && error.retryable) {
      const [status, reason, extra] = retry(item.attempts, now, message)
      return settle(status, reason, extra)
    }
    const code = error instanceof GraphError ? error.code : 0
    return settle('failed', code ? `graph_${code}` : 'send_error', { error: message })
  }

  const at = new Date(now).toISOString()
  // The status webhook can arrive first; never move a message back from delivered, read or failed.
  await db.runTransaction(async tx => {
    const messageRef = db.doc(`wa_messages/${wamid}`)
    const existing = (await tx.get(messageRef)).data()?.status
    const status = ['delivered', 'read', 'failed'].includes(String(existing)) ? String(existing) : 'sent'
    const body = timelineBody(item)
    tx.set(messageRef, { leadId: item.leadId, to, direction: 'out', status, template: item.template?.name ?? null, category: item.category, outboxId: id, body, at, ...(item.source === 'bot' ? { bot: true } : {}) }, { merge: true })
    tx.set(db.collection('lead_activities').doc(), { lead_id: item.leadId, at, kind: 'whatsapp', author_email: 'whatsapp@sterlitee.com', author_name: 'WhatsApp', body: body || item.template?.name || '', meta: { direction: 'out', wamid, via: 'WhatsApp Cloud', status, template: item.template?.name ?? '', category: item.category, outboxId: id }, edited_at: null })
    tx.update(ref, { status: 'sent', wamid, reason: '' })
  })
  return 'sent'
}

// Items stuck in 'sending' past STUCK_MS (crash between claim and settle) are requeued as a retry.
// A crash after the Graph call but before the commit can therefore double-send once; the alternative is losing the message.
async function recoverStuck(db: Firestore, now: number, limit: number): Promise<void> {
  const stuck = await db.collection('wa_outbox').where('status', '==', 'sending').where('claimedAt', '<=', now - STUCK_MS).limit(limit).get()
  for (const doc of stuck.docs) {
    const ref = db.doc(`wa_outbox/${doc.id}`)
    await db.runTransaction(async tx => {
      const item = (await tx.get(ref)).data() as Outbox | undefined
      if (!item || item.status !== 'sending' || (item.claimedAt ?? 0) > now - STUCK_MS) return
      const [status, reason, extra] = retry(item.attempts, now, 'stuck in sending')
      tx.update(ref, { status, reason, ...extra })
    })
  }
}

// Needs composite indexes on wa_outbox: (status, sendAfter) and (status, claimedAt). Enqueuers should write sendAfter: 0 so a missed item matches the range query.
export async function flushDue(db: Firestore, env: WaEnv, limit = 100): Promise<number> {
  const now = env.now ?? Date.now()
  await recoverStuck(db, now, limit)
  const due = await db.collection('wa_outbox').where('status', '==', 'queued').where('sendAfter', '<=', now).orderBy('sendAfter').limit(limit).get()
  let sent = 0
  for (const doc of due.docs) if ((await processOutbox(db, doc.id, env)) === 'sent') sent++
  return sent
}
