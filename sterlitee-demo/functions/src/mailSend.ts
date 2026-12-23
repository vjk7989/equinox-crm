import { type Firestore } from 'firebase-admin/firestore'
import { nothingDue } from './lapsed'
import { getStorage } from 'firebase-admin/storage'
import { isArchivedLead } from './archived'
import { CalendarError } from './calendarApi'
import { mayStillReceive, type ReportRef } from './command/reportAccess'
import { istDate } from './googleAdsLib'
import { sendMail } from './gmailApi'
import { emailKey, getUnsubscribeKey, isEmail, renderEmail, sanitizeMail, signUnsubscribe, type MailSettings } from './mailLib'
import type { Context } from './waTriggerLib'

// mail_outbox/{id}: written by triggers (id = sha1 of the dedupe key, so a repeat cannot queue twice), owned by this module after creation.
export type MailStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'held'
export type MailItem = {
  leadId?: string // optional when to is set with customerId (customer mail) or staff (staff alerts)
  staff?: boolean
  dues?: string[] // payment rows the mail asks for; nothing is sent once none of them is owed
  customerId?: string
  attachment?: { path: string; filename: string; contentType?: string } // a file in Storage, attached at send time; a PDF unless it says
  report?: ReportRef // a scheduled report: the recipient's access is checked again before it goes
  category: 'marketing' | 'utility'
  subject: string
  body: string
  context: Context
  to?: string // defaults to the lead email
  dedupeKey?: string
  status: MailStatus
  sendAfter?: number
  attempts?: number
  claimedAt?: number
  reserved?: boolean // caps already counted, so a retry does not count twice
  reason?: string
  error?: string
  messageId?: string
}
export type MailEnv = { now?: number; send?: typeof sendMail }

export const UNSUBSCRIBE_URL = 'https://asia-south1-regal-park-crm.cloudfunctions.net/mailUnsubscribe'
export const BACKOFF_SECONDS = [60, 300, 1800, 7200, 21600]
const STUCK_MS = 10 * 60_000
const WEEK_MS = 7 * 24 * 3600_000
const DAY_MS = 24 * 3600_000
const IST_OFFSET_MS = 5.5 * 3600_000

const nextIstMidnight = (now: number) => Math.floor((now + IST_OFFSET_MS) / DAY_MS + 1) * DAY_MS - IST_OFFSET_MS

// Provider errors can quote the address or a bearer token; neither may reach a document or a log.
export const scrubMail = (message: string): string => message.replace(/Bearer\s+\S+/gi, 'Bearer [token]').replace(/[^\s<>"'@,;]+@[^\s<>"'@,;]+/g, '[address]').replace(/[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, '[token]').slice(0, 300)

async function loadSettings(db: Firestore): Promise<MailSettings> {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { mail?: unknown } | undefined
  return sanitizeMail(doc?.mail)
}

async function claim(db: Firestore, id: string, now: number): Promise<MailItem | null> {
  const ref = db.doc(`mail_outbox/${id}`)
  return db.runTransaction(async tx => {
    const item = (await tx.get(ref)).data() as MailItem | undefined
    if (!item || item.status !== 'queued' || (item.sendAfter ?? 0) > now) return null
    tx.update(ref, { status: 'sending', claimedAt: now })
    return item
  })
}

type Reservation = 'ok' | 'daily_cap' | 'weekly_cap'

// Counts the send against today's cap and, for marketing, the lead's weekly cap, atomically.
async function reserve(db: Firestore, id: string, item: MailItem, settings: MailSettings, now: number): Promise<Reservation> {
  const stats = db.doc(`mail_stats/${istDate(new Date(now))}`)
  const lead = item.leadId ? db.doc(`crm_leads/${item.leadId}`) : null
  const ref = db.doc(`mail_outbox/${id}`)
  return db.runTransaction(async tx => {
    const [statsSnap, leadSnap] = await Promise.all([tx.get(stats), lead ? tx.get(lead) : null])
    const count = Number(statsSnap.data()?.count ?? 0)
    const recent = ((leadSnap?.data()?.emailMarketingAt ?? []) as number[]).filter(at => at > now - WEEK_MS)
    const marketing = item.category === 'marketing'
    if (count >= settings.dailyCap) return 'daily_cap'
    if (marketing && recent.length >= settings.perLeadMarketingPerWeek) return 'weekly_cap'
    tx.set(stats, { count: count + 1 }, { merge: true })
    if (marketing && lead) tx.update(lead, { emailMarketingAt: [...recent, now] })
    tx.update(ref, { reserved: true })
    return 'ok'
  })
}

const retry = (previous: number | undefined, now: number, error: string): [MailStatus, string, Record<string, unknown>] => {
  const attempts = (previous ?? 0) + 1
  return attempts > BACKOFF_SECONDS.length
    ? ['failed', 'retries_exhausted', { attempts, error }]
    : ['queued', 'retry', { attempts, error, sendAfter: now + BACKOFF_SECONDS[attempts - 1] * 1000 }]
}

// Sends one queued item: claim, hold checks, daily/weekly caps, Gmail. Returns the final status, or null if it was not ours to send.
export async function processMail(db: Firestore, id: string, env: MailEnv = {}): Promise<MailStatus | null> {
  const now = env.now ?? Date.now()
  const item = await claim(db, id, now)
  if (!item) return null
  const ref = db.doc(`mail_outbox/${id}`)
  const settle = async (status: MailStatus, reason: string, extra: Record<string, unknown> = {}): Promise<MailStatus> => {
    await ref.update({ status, reason, ...extra })
    return status
  }

  const settings = await loadSettings(db)
  if (!settings.enabled) return settle('held', 'email_disabled')
  // staff only lets a mail with no lead or customer through this check; the opt-out check below runs on the address either way.
  if (!item.leadId && !(item.to && (item.customerId || item.staff))) return settle('failed', 'no_recipient')
  if (!item.leadId && item.category === 'marketing') return settle('failed', 'marketing_needs_lead')
  const lead = item.leadId ? (await db.doc(`crm_leads/${item.leadId}`).get()).data() : {}
  if (!lead) return settle('failed', 'lead_not_found')
  if (item.leadId && isArchivedLead(lead)) return settle('held', 'lead_archived')
  const to = String(item.to ?? lead.email ?? '').trim().toLowerCase()
  if (!isEmail(to)) return settle('held', 'bad_email')
  if (lead.emailOptOut === true || (await db.doc(`mail_optouts/${emailKey(to)}`).get()).exists) return settle('held', 'opted_out')
  // The file may have waited days for the daily cap or a retry.
  if (item.report && !(await mayStillReceive(db, to, item.report, now))) return settle('failed', 'access_lost')

  if (await nothingDue(db, item.dues)) return settle('held', 'nothing_due')

  if (!item.reserved) {
    const outcome = await reserve(db, id, item, settings, now)
    if (outcome === 'daily_cap') return settle('queued', 'daily_cap', { sendAfter: nextIstMidnight(now) })
    if (outcome === 'weekly_cap') return settle('held', 'weekly_cap')
  }

  let messageId: string
  try {
    // The unsubscribe handler works on a lead, so mail with no lead carries no unsubscribe link.
    const url = item.leadId ? `${UNSUBSCRIBE_URL}?t=${signUnsubscribe(await getUnsubscribeKey(db, true), { email: to, leadId: item.leadId })}` : ''
    const { subject, html } = renderEmail(item, item.context, url, item.leadId ? settings : { ...settings, unsubscribeText: '' })
    const attachments = item.attachment ? [{ filename: item.attachment.filename, contentType: item.attachment.contentType ?? 'application/pdf', data: (await getStorage().bucket().file(item.attachment.path).download())[0] }] : []
    messageId = await (env.send ?? sendMail)(settings.sender, to, subject, html, attachments, {
      fromName: settings.senderName,
      replyTo: settings.replyTo || undefined,
      ...(url ? { headers: { 'List-Unsubscribe': `<${url}>, <mailto:${settings.sender}?subject=unsubscribe>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
    })
  } catch (error) {
    const message = scrubMail(error instanceof Error ? error.message : String(error))
    if (error instanceof CalendarError && error.permanent) return settle('failed', error.status ? `gmail_${error.status}` : 'send_error', { error: message })
    const [status, reason, extra] = retry(item.attempts, now, message)
    return settle(status, reason, extra)
  }

  await db.runTransaction(async tx => {
    if (item.leadId) tx.set(db.doc(`lead_activities/mail-${id}`), { lead_id: item.leadId, at: new Date(now).toISOString(), kind: 'email', author_email: 'email@sterlitee.com', author_name: 'Email', body: item.subject, meta: { direction: 'out', via: 'Gmail', category: item.category, outboxId: id, messageId }, edited_at: null })
    tx.update(ref, { status: 'sent', messageId, reason: '' })
  })
  return 'sent'
}

// Needs composite indexes on mail_outbox: (status, sendAfter) and (status, claimedAt). Enqueuers write sendAfter: 0.
export async function flushMail(db: Firestore, env: MailEnv = {}, limit = 50): Promise<number> {
  const now = env.now ?? Date.now()
  const stuck = await db.collection('mail_outbox').where('status', '==', 'sending').where('claimedAt', '<=', now - STUCK_MS).limit(limit).get()
  for (const doc of stuck.docs) {
    await db.runTransaction(async tx => {
      const ref = db.doc(`mail_outbox/${doc.id}`)
      const item = (await tx.get(ref)).data() as MailItem | undefined
      if (!item || item.status !== 'sending' || (item.claimedAt ?? 0) > now - STUCK_MS) return
      const [status, reason, extra] = retry(item.attempts, now, 'stuck in sending')
      tx.update(ref, { status, reason, ...extra })
    })
  }
  const due = await db.collection('mail_outbox').where('status', '==', 'queued').where('sendAfter', '<=', now).orderBy('sendAfter').limit(limit).get()
  let sent = 0
  for (const doc of due.docs) if ((await processMail(db, doc.id, env)) === 'sent') sent++
  return sent
}
