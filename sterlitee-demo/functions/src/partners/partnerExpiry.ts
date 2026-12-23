import '../options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { istToday } from '../crm/receiptLib'
import { adminEmails } from './partnerStore'
import { partnerSettings } from './partnerSettingsLib'
import { expiryAlerts } from './partnersLib'
import { runDelayAlerts } from '../construction/alerts'

export async function runPartnerExpiry(db: Firestore, now = Date.now()): Promise<number> {
  const settings = partnerSettings((await db.doc('shared_documents/crm_settings').get()).data()?.doc?.partners)
  const partners = (await db.collection('crm_partners').where('status', '==', 'active').get()).docs
  const recipients = await adminEmails(db)
  let created = 0
  for (const doc of partners) {
    if (doc.data().archived === true) continue
    for (const alert of expiryAlerts(doc.id, doc.data(), settings.alertDays, istToday(now))) {
      for (const toEmail of recipients) {
        try {
          await db.doc(`notifications/${alert.id}-${toEmail}`).create({ toEmail, kind: 'partner_expiry', leadId: '', partnerId: doc.id, title: alert.title, at: new Date(now).toISOString(), read: false })
          created += 1
        } catch (error) {
          // Already told on an earlier run.
          if ((error as { code?: unknown }).code !== 6) throw error
        }
      }
    }
  }
  return created
}

export const partnerExpiryDaily = onSchedule({ schedule: '15 9 * * *', timeZone: 'Asia/Kolkata', timeoutSeconds: 300, retryCount: 0 }, async () => {
  // The site alerts run even when the partner ones fail; that failure still fails the run.
  try {
    await runPartnerExpiry(getFirestore())
  } finally {
    await runDelayAlerts(getFirestore(), new Date())
  }
})
