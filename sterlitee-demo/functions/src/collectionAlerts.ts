import { paymentName } from './crm/listsLib'
import './options'
import { bookingPaths, certOf, damagedPayment, dueDay, errorCode, needsCertification, runReads } from './lapsed'
import { isClosed, owedPaise } from './crm/taxSnapshot'
import { loadCollectionSettings } from './receipts'
import { createHash } from 'node:crypto'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { istDate, pdfRupees, rupeesToPaise } from './crm/moneyLib'
import { emailsWithRole, inactiveEmails } from './crm/notifyLib'
import { isValidEmail } from './lib'
import { loadPhase4Settings } from './crmDocuments'
import type { WhatsAppSettings } from './waSettings'

const IST_OFFSET_MS = 330 * 60_000
const sha1 = (value: string) => createHash('sha1').update(value).digest('hex')
const isExists = (error: unknown) => (error as { code?: unknown }).code === 6 || /ALREADY_EXISTS/.test(String((error as Error)?.message))
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))

// ms epoch when the admin's quiet hours (IST) end, or 0 when messages may go now.
export function quietSendAfter(now: number, quiet: WhatsAppSettings['quietHours']): number {
  if (!quiet.enabled) return 0
  const start = minutes(quiet.start)
  const end = minutes(quiet.end)
  if (start === end) return 0
  const ist = new Date(now + IST_OFFSET_MS)
  const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes()
  const inside = start < end ? minute >= start && minute < end : minute >= start || minute < end
  if (!inside) return 0
  const wait = end - minute > 0 ? end - minute : end - minute + 1440
  return Math.floor(now / 60_000) * 60_000 + wait * 60_000
}

// Admin lists hold either an address or a role id; roles are expanded from the access document.
export function resolveRecipients(accessDoc: unknown, entries: readonly string[]): string[] {
  const out = new Set<string>()
  for (const entry of entries) {
    const value = entry.trim().toLowerCase()
    if (value.includes('@')) { if (isValidEmail(value)) out.add(value) }
    else if (value) emailsWithRole(accessDoc, value).forEach(email => out.add(email))
  }
  return [...out]
}

export type StaffAlert = { id: string; emails: string[]; title: string; body: string; kind: string; extra?: Record<string, unknown>; customerId?: string; dues?: string[]; now: number; sendAfter: number }

// One in-app notification and one email per recipient. Ids derive from alert.id, so a repeat creates nothing. Returns notifications created.
export async function alertStaff(db: Firestore, alert: StaffAlert): Promise<number> {
  let created = 0
  for (const email of alert.emails) {
    const key = `${alert.id}:${email}`
    try {
      await db.doc(`notifications/${alert.id}-${sha1(email).slice(0, 12)}`).create({ toEmail: email, kind: alert.kind, leadId: '', customerId: alert.customerId ?? '', title: alert.title, at: new Date(alert.now).toISOString(), read: false, ...alert.extra })
      created += 1
    } catch (error) {
      if (!isExists(error)) throw error
    }
    try {
      // sendAfter holds the email until quiet hours end; the in-app note is passive and goes at once.
      await db.doc(`mail_outbox/${sha1(`mail:${key}`)}`).create({ leadId: '', customerId: alert.customerId ?? '', staff: true, to: email, category: 'utility', subject: alert.title, body: alert.body, context: {}, ...(alert.dues ? { dues: alert.dues } : {}), dedupeKey: key, status: 'queued', sendAfter: alert.sendAfter, createdAt: alert.now })
    } catch (error) {
      if (!isExists(error)) throw error
    }
  }
  return created
}

// Rows past due (and, where needed, certified) tell the deal owner and the admin's recipients, once per row per IST day.
export async function runCollectionAlerts(db: Firestore, nowDate: Date = new Date()): Promise<number> {
  const now = nowDate.getTime()
  const today = istDate(now)
  const settings = await loadPhase4Settings(db)
  const access = (await db.doc('shared_documents/access').get()).data()
  const inactive = inactiveEmails(access)
  const extra = resolveRecipients(access, settings.bookings.overdueRecipients)
  const sendAfter = quietSendAfter(now, settings.quietHours)
  const open = await db.collection('crm_payments').where('status', '!=', 'Paid').get()
  // Erased people stay named on their kept payment rows; the erase log says which customers and deals were theirs.
  const gone = new Set((await db.collection('privacy_log').get()).docs.flatMap(log => (log.data().erasedIds ?? []) as string[]))
  let created = 0
  const { finance, taxableCharges } = await loadCollectionSettings(db)
  const reads = runReads(db)
  // Only a warm-up: a row that cannot be read fails in its own turn below.
  await reads.prime(bookingPaths(open.docs.map(item => item.data()))).catch(() => {})
  for (const item of open.docs) try {
    const row = item.data() ?? {}
    if (row.archived === true || isClosed(row)) continue
    if (damagedPayment(row)) {
      console.error('damaged payment skipped', item.id)
      continue
    }
    const balancePaise = owedPaise({ ...row, id: item.id }, finance, taxableCharges)
    const due = dueDay(row.due)
    if (balancePaise <= 0 || !due || due >= today || await reads.lapsed(row)) continue
    // A milestone row that needs certification is not demandable, so not overdue, until it is certified.
    if (needsCertification(row, settings.bookings.rowNeedsCertification) && !(certOf(row) && (await reads.get(certOf(row))).exists)) continue
    const owner = typeof row.execEmail === 'string' ? row.execEmail.trim().toLowerCase() : ''
    const emails = [...new Set([...(owner && !inactive.has(owner) ? [owner] : []), ...extra])]
    if (!emails.length) continue
    const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / 86_400_000)
    const booking = gone.size && row.bookingId ? (await reads.get(`crm_bookings/${row.bookingId}`)).data() : undefined
    if (gone.has(String(row.customerId || booking?.customerId)) || gone.has(String(row.dealId || booking?.dealId))) continue
    const who = String(row.customer || row.booking || item.id)
    created += await alertStaff(db, {
      id: `coll-overdue-${item.id}-${today}`, emails, kind: 'collection_overdue', now, sendAfter, customerId: typeof row.customerId === 'string' ? row.customerId : '',
      title: `Overdue payment: ${who}`,
      body: `${who}: "${paymentName(row, settings.lists.chargeTypes)}" of ${pdfRupees(balancePaise)} including GST was due on ${due} (${days} day${days === 1 ? '' : 's'} overdue).`,
      dues: [item.id], extra: { paymentId: item.id, bookingId: row.bookingId ?? '' },
    })
  } catch (error) {
    // One bad payment must not cost everyone else their alerts.
    console.error('overdue alert failed', item.id, errorCode(error))
  }
  return created
}

// 09:30 IST, inside the quiet-hours window's end, so the first run of the day reaches people at once.
export const collectionAlertsDaily = onSchedule({ schedule: '30 9 * * *', timeZone: 'Asia/Kolkata', timeoutSeconds: 300, retryCount: 0 }, async () => {
  await runCollectionAlerts(getFirestore())
})
