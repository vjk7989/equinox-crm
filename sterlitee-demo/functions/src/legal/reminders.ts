// One daily job for obligation and hearing reminders. Task and notification text never carries confidential words.
import '../options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { istDate } from '../crm/greCheckinLib'
import { emailsWithRole } from '../crm/notifyLib'
import { goneEmails } from '../tasks/access'
import { createTask } from '../tasks/create'
import { dayText, isOwnerEmail } from '../lib'
import { PLAIN_TITLE, targetsOf, type Item, type Target } from './followUps'
import { canSee, sanitizeLegalSettings } from './legalLib'

type Row = Record<string, unknown>

const DAY_MS = 86_400_000
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)

// The reminder due today: the nearest step already reached, or the one overdue notice. A missed run is caught up.
// An empty step list switches reminders off altogether.
export function stepOf(date: string, today: string, steps: number[]): number | 'overdue' | null {
  if (!steps.length) return null
  const left = daysBetween(today, date)
  if (left < 0) return 'overdue'
  const reached = steps.filter(step => left <= step)
  return reached.length ? Math.min(...reached) : null
}

async function remind(db: Firestore, target: Target, step: number | 'overdue', today: string, gone: Set<string>): Promise<boolean> {
  const { collection, itemId, sub, date } = target
  return db.runTransaction(async tx => {
    // Read again here: access, owners or the date may have changed since the scan.
    const item = (await tx.get(db.doc(`${collection}/${itemId}`))).data() as (Item & { reopened?: number }) | undefined
    // Once per record, step and date: a moved date, or a reopened obligation, is reminded again.
    const key = `legal-${itemId}-${sub || 'due'}-${date}-${step}${item?.reopened ? `-r${item.reopened}` : ''}`
    const marker = db.doc(`legal_reminders/${key}`)
    if ((await tx.get(marker)).exists) return false
    const settings = sanitizeLegalSettings((await tx.get(db.doc('legal_settings/main'))).data())
    if (!item || !targetsOf(collection, itemId, item, settings).some(row => row.sub === sub && row.date === date)) return false
    const access = (await tx.get(db.doc('shared_documents/access'))).data()
    const owners: string[] = []
    for (const email of item.owners.filter(email => !gone.has(email))) {
      const role = isOwnerEmail(email) ? 'admin' : (await tx.get(db.doc(`allowlist/${email}`))).data()?.role
      if (typeof role === 'string' && canSee({ email, role, isAdmin: role === 'admin' }, settings, item)) owners.push(email)
    }
    const people = owners.length ? owners : emailsWithRole(access, 'admin').filter(email => !gone.has(email)).sort()
    if (!people.length) return false
    const when = step === 'overdue' ? `${target.label}: overdue since ${dayText(date)}` : `${target.label} on ${dayText(date)}`
    // Tasks can be read by CRM staff who have no legal access, so they never name the record, and a restricted one gets none.
    if (!item.restricted) {
      const users = (access as { doc?: { users?: Row[] } } | undefined)?.doc?.users ?? []
      const name = String(users.find(user => String(user.email).toLowerCase() === people[0])?.name || people[0])
      createTask(tx, db, key, { title: when, people, name, due: new Date(`${step === 'overdue' ? today : date}T10:00:00+05:30`), notes: 'Open the legal register for the details.' })
    }
    const title = item.restricted ? PLAIN_TITLE : `${when}: ${item.title}`
    for (const toEmail of people) tx.set(db.doc(`notifications/${key}-${toEmail}`), { toEmail, kind: 'legal_reminder', leadId: '', title, at: new Date().toISOString(), read: false })
    tx.set(marker, { collection, itemId, sub, step, date, sentOn: today, people })
    return true
  })
}

export async function runLegalReminders(db: Firestore, now: Date): Promise<number> {
  const today = istDate(now)
  const settings = sanitizeLegalSettings((await db.doc('legal_settings/main').get()).data())
  const gone = await goneEmails(db)
  let sent = 0
  for (const collection of ['legal_obligations', 'legal_cases'] as const) {
    for (const snap of (await db.collection(collection).get()).docs) {
      for (const target of targetsOf(collection, snap.id, snap.data() as Item, settings)) {
        const step = stepOf(target.date, today, target.steps)
        // One bad record must not stop the rest.
        if (step !== null && await remind(db, target, step, today, gone).catch(error => { console.error('legal reminder failed', snap.id, error); return false })) sent += 1
      }
    }
  }
  return sent
}

export const legalReminderDaily = onSchedule({ schedule: '0 9 * * *', timeZone: 'Asia/Kolkata', timeoutSeconds: 300, retryCount: 0 }, async () => {
  await runLegalReminders(getFirestore(), new Date())
})
