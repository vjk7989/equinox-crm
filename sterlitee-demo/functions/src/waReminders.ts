import './options'
import { isClosed } from './crm/taxSnapshot'
import { bookingPaths, runReads } from './lapsed'
import { getFirestore, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { dealContext, leadContext, reminderCandidates, type PaymentInput, type Row, type VisitInput } from './waTriggerLib'
import { enqueue, loadConfig, resolveDealLead } from './waTriggers'

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const MAX_REMINDER_HOURS = 72
const PAYMENT_WINDOW_DAYS = 30
const LIMIT = 500
const MAX_SCANNED = 5000
const IST_OFFSET_MS = 5.5 * HOUR_MS

const istDate = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10)

// Paid rows would crowd out unpaid ones under a single limit, so page through and drop them as we go.
// `due` is either YYYY-MM-DD or an ISO instant whose UTC date can trail the IST date by a day, hence the one-day-earlier lower bound and the \uf8ff upper bound.
async function unpaidPayments(db: Firestore, now: number) {
  const unpaid: QueryDocumentSnapshot[] = []
  let last: QueryDocumentSnapshot | undefined
  for (let scanned = 0; scanned < MAX_SCANNED; scanned += LIMIT) {
    const base = db.collection('crm_payments').where('due', '>=', istDate(now - (PAYMENT_WINDOW_DAYS + 1) * DAY_MS)).where('due', '<=', `${istDate(now + PAYMENT_WINDOW_DAYS * DAY_MS)}\uf8ff`).limit(LIMIT)
    const page = await (last ? base.startAfter(last) : base).get()
    unpaid.push(...page.docs.filter(doc => !isClosed(doc.data())))
    if (page.docs.length < LIMIT) break
    last = page.docs[page.docs.length - 1]
  }
  return unpaid
}

export async function enqueueReminders(db: Firestore, now = Date.now()): Promise<number> {
  const config = await loadConfig(db)
  if (!config) return 0
  const visitSnap = await db.collection('crm_visits').where('when', '>', new Date(now).toISOString()).where('when', '<=', new Date(now + MAX_REMINDER_HOURS * HOUR_MS).toISOString()).limit(LIMIT).get()
  const visits: VisitInput[] = await Promise.all(visitSnap.docs.map(async doc => {
    const visit: Row = { ...doc.data(), id: doc.id }
    const leadId = typeof visit.leadId === 'string' ? visit.leadId : ''
    const lead = leadId ? (await db.doc(`crm_leads/${leadId}`).get()).data() : undefined
    return { visit, lead: lead ? { ...lead, id: leadId } : null }
  }))
  const reads = runReads(db)
  const found = await unpaidPayments(db, now)
  await reads.prime(bookingPaths(found.map(doc => doc.data())))
  const unpaid: QueryDocumentSnapshot[] = []
  for (const doc of found) if (!(await reads.lapsed(doc.data()))) unpaid.push(doc)
  const payments: PaymentInput[] = await Promise.all(unpaid.map(async doc => {
    const payment: Row = { ...doc.data(), id: doc.id }
    if (typeof payment.dealId === 'string' && payment.dealId) {
      const deal = (await db.doc(`crm_deals/${payment.dealId}`).get()).data()
      const leadId = deal ? await resolveDealLead(db, deal) : ''
      return { payment, payer: deal && leadId ? { leadId, context: dealContext(deal) } : null }
    }
    // UI-created payments carry the customer name but no dealId.
    const leadId = await resolveDealLead(db, { customer: payment.customer })
    const lead = leadId ? (await db.doc(`crm_leads/${leadId}`).get()).data() : undefined
    return { payment, payer: lead ? { leadId, context: leadContext(lead) } : null }
  }))
  return enqueue(db, reminderCandidates({ templates: config.templates, visits, payments, now }), now)
}

export const waReminders = onSchedule({ schedule: 'every 15 minutes', timeZone: 'Asia/Kolkata', concurrency: 1, maxInstances: 1, timeoutSeconds: 300, retryCount: 0 }, async () => {
  await enqueueReminders(getFirestore())
})
