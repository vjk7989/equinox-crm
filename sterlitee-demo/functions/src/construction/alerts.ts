// R10.7. No job of its own: an existing daily job calls runDelayAlerts, which never throws.
import type { Firestore } from 'firebase-admin/firestore'
import { istDate } from '../crm/greCheckinLib'
import { emailsWithRole } from '../crm/notifyLib'
import { sanitizeLists } from '../crm/listsLib'
import { crmSettingsDoc, goneEmails } from '../tasks/access'
import { lateActivities, sanitizeConSettings, type Activity } from './constructionLib'

// As many names as fit, then how many are left.
function titleOf(site: string, names: string[]): string {
  let shown = names.length
  const text = () => `Delay at ${site}: ${names.slice(0, shown).join(', ')}${shown < names.length ? ` and ${names.length - shown} more. See the schedule.` : ''}`
  while (shown > 1 && text().length > 300) shown -= 1
  return text().slice(0, 300)
}

export async function runDelayAlerts(db: Firestore, now: Date): Promise<number> {
  try {
    const settings = sanitizeConSettings((await db.doc('con_settings/main').get()).data())
    if (!settings.alertDays) return 0
    const today = istDate(now)
    const [schedules, access, gone, crm] = await Promise.all([db.collection('con_schedules').get(), db.doc('shared_documents/access').get(), goneEmails(db), crmSettingsDoc(db)])
    const people = [...new Set(['admin', ...settings.manageRoles].flatMap(role => emailsWithRole(access.data(), role)))].filter(email => !gone.has(email))
    if (!people.length) return 0
    const projects = sanitizeLists(crm.lists).projects
    let sent = 0
    const tell = async (snap: (typeof schedules.docs)[number]) => {
      // One broken plan is logged and passed over; the other sites are still told.
      try {
        const { projectId, unitId, activities } = snap.data() as { projectId: string; unitId: string; activities: Activity[] }
        const late = lateActivities(activities ?? [], today, settings.alertDays)
        if (!late.length) return
        const villa = unitId ? `Villa ${(await db.doc(`crm_units/${unitId}`).get()).data()?.unitNo ?? unitId}` : 'common works'
        const site = `${projects.find(row => row.id === projectId)?.label ?? projectId}, ${villa}`
        // One notice per site and run; an activity is told once for each planned finish it had.
        const told = await db.runTransaction(async tx => {
          const markers = late.map(row => db.doc(`con_alerts/${snap.id}-${row.id}-${row.plannedEnd}`))
          const seen = await Promise.all(markers.map(marker => tx.get(marker)))
          const fresh = late.filter((_, index) => !seen[index].exists)
          if (!fresh.length) return 0
          const title = titleOf(site, fresh.map(row => row.name))
          // Named after what it tells first, so a later run the same day adds a notice and overwrites none.
          const key = `con-${snap.id}-${today}-${fresh[0].id}-${fresh[0].plannedEnd}`
          for (const toEmail of people) tx.set(db.doc(`notifications/${key}-${toEmail}`), { toEmail, kind: 'construction_delay', leadId: '', title, at: now.toISOString(), read: false })
          markers.forEach((marker, index) => { if (!seen[index].exists) tx.set(marker, { scheduleId: snap.id, sentOn: today }) })
          return 1
        })
        sent += told
      } catch (error) {
        console.error('construction delay alert failed', snap.id, error)
      }
    }
    // A group at a time: one by one, many late sites would outlast the job.
    for (let at = 0; at < schedules.docs.length; at += 10) await Promise.all(schedules.docs.slice(at, at + 10).map(tell))
    return sent
  } catch (error) {
    console.error('construction delay alerts failed', error)
    return 0
  }
}
