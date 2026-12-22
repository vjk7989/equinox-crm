import '../options'
import { createHash } from 'node:crypto'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { emailsWithRole } from '../crm/notifyLib'
import { quietSendAfter } from '../collectionAlerts'
import { sanitizeWhatsApp } from '../waSettings'
import { addMonths, buildReport, istMonthOf, sanitizeMarketing } from './mktLib'
import { crmDoc, loadReportInput, type Row } from './store'

const sha1 = (value: string) => createHash('sha1').update(value).digest('hex')
const exists = (error: unknown) => (error as { code?: unknown }).code === 6
const rupees = (paise: number) => `Rs ${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

type Alert = { id: string; title: string }

// Current and previous India month, so spend entered or synced on the last day is still checked.
async function due(db: Firestore, doc: Row, now: Date): Promise<Alert[]> {
  const settings = sanitizeMarketing(doc.marketing)
  const { budgetPercents, cplPaise } = settings.alerts
  const current = istMonthOf(now)
  const months = [addMonths(current, -1), current]
  const [input, budgets] = await Promise.all([
    loadReportInput(db, doc, settings, months[0], current, ''),
    db.collection('mkt_budgets').where('month', 'in', months).get(),
  ])
  const budgetOf = new Map(budgets.docs.map(row => [`${row.data().month}_${row.data().channelId}`, Number(row.data().paise) || 0]))
  const out: Alert[] = []
  for (const month of months) {
    for (const channel of buildReport({ ...input, from: month, to: month }).channels) {
      const budget = budgetOf.get(`${month}_${channel.channelId}`) ?? 0
      for (const percent of budgetPercents) {
        if (budget > 0 && channel.spendPaise * 100 >= budget * percent) {
          out.push({ id: `mkt-budget-${month}-${channel.channelId}-${percent}`, title: `${channel.label}: ${percent}% of the ${month} budget spent (${rupees(channel.spendPaise)} of ${rupees(budget)})` })
        }
      }
      if (cplPaise > 0 && channel.cplPaise !== null && channel.cplPaise > cplPaise) {
        out.push({ id: `mkt-cpl-${month}-${channel.channelId}-${cplPaise}`, title: `${channel.label}: cost per lead for ${month} is ${rupees(channel.cplPaise)}, above ${rupees(cplPaise)}` })
      }
    }
  }
  return out
}

// The ids carry month, channel and threshold, so each alert reaches a person once: spend lowered and raised again does not repeat it.
export async function runMarketingAlerts(db: Firestore, now: Date = new Date()): Promise<number> {
  const doc = await crmDoc(db)
  const { inApp, email } = sanitizeMarketing(doc.marketing).alerts
  if (!inApp && !email) return 0
  const alerts = await due(db, doc, now)
  if (!alerts.length) return 0
  const access = (await db.doc('shared_documents/access').get()).data()
  const roles = (doc.permissions as { marketingRoles?: unknown } | undefined)?.marketingRoles
  const people = [...new Set(['admin', ...(Array.isArray(roles) ? roles.filter((role): role is string => typeof role === 'string' && role.trim() !== '') : [])].flatMap(role => emailsWithRole(access, role)))]
  const sendAfter = quietSendAfter(now.getTime(), sanitizeWhatsApp(doc.whatsapp).quietHours)
  let created = 0
  const once = async (path: string, data: Row) => {
    try {
      await db.doc(path).create(data)
      created += 1
    } catch (error) {
      if (!exists(error)) throw error
    }
  }
  for (const alert of alerts) {
    for (const person of people) {
      if (inApp) await once(`notifications/${alert.id}-${sha1(person).slice(0, 12)}`, { toEmail: person, kind: 'marketing_alert', leadId: '', title: alert.title, at: now.toISOString(), read: false })
      // The outbox's switches and caps apply.
      const key = `${alert.id}:${person}`
      if (email) await once(`mail_outbox/${sha1(`mail:${key}`)}`, { leadId: '', staff: true, to: person, category: 'utility', subject: alert.title, body: alert.title, context: {}, dedupeKey: key, status: 'queued', sendAfter, createdAt: now.getTime() })
    }
  }
  return created
}

// 07:00 IST, after the 06:30 Meta spend sync.
export const marketingAlertsDaily = onSchedule({ schedule: '0 7 * * *', timeZone: 'Asia/Kolkata', timeoutSeconds: 300, retryCount: 0 }, async () => {
  await runMarketingAlerts(getFirestore())
})
