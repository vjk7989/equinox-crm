import '../options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireActor } from '../hr/auth'
import { OWNER_EMAIL } from '../lib'
import { HOUR_MS, parseExport, roleMayExport, watermark } from './exportPermitLib'
import { securitySettings } from './securitySettingsLib'

async function alertAdmins(db: Firestore, logId: string, by: string, title: string, at: string): Promise<void> {
  const admins = (await db.collection('allowlist').where('role', '==', 'admin').get()).docs.map(doc => doc.id)
  const others = [...new Set([OWNER_EMAIL, ...admins])].filter(email => email !== by)
  const results = await Promise.allSettled(others.map(toEmail => db.doc(`notifications/export-${logId}-${toEmail}`).set({ toEmail, kind: 'export_alert', leadId: '', title, at, read: false })))
  results.forEach((result, index) => { if (result.status === 'rejected') console.error('export alert failed', others[index], result.reason) })
}

export const exportPermit = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const { dataset, rows } = parseExport(request.data)
  const settings = securitySettings((await db.doc('shared_documents/crm_settings').get()).data()?.doc?.security)
  const now = new Date()
  const at = now.toISOString()
  const logRef = db.collection('export_log').doc()
  // The count and the log are written in one transaction, so parallel requests cannot pass the hourly limit.
  const refusal = await db.runTransaction(async tx => {
    let refused: 'role' | 'limit' | null = roleMayExport(settings, dataset, actor) ? null : 'role'
    if (!refused && !actor.isAdmin) {
      const limitRef = db.doc(`export_limits/${actor.email}`)
      const stored: unknown = (await tx.get(limitRef)).data()?.at
      const recent = (Array.isArray(stored) ? (stored as string[]) : []).filter(time => Date.parse(time) > now.getTime() - HOUR_MS)
      if (recent.length >= settings.exportPerHour) refused = 'limit'
      else tx.set(limitRef, { at: [...recent, at] })
    }
    tx.set(logRef, { by: actor.email, role: actor.role, dataset, rows, at, permitted: !refused })
    return refused
  })
  if (refusal === 'role') throw new HttpsError('permission-denied', 'Your role cannot export this data')
  if (refusal === 'limit') throw new HttpsError('resource-exhausted', 'Export limit reached. Try again later.')
  const name = typeof request.auth?.token.name === 'string' ? request.auth.token.name : ''
  if (rows > settings.exportAlertRows) {
    // The export is already permitted and logged; a failed alert must not refuse it.
    await alertAdmins(db, logRef.id, actor.email, `${name || actor.email} exported ${rows} rows of ${dataset}`, at).catch(error => console.error('export alert failed', error))
  }
  return { watermark: watermark(name, actor.email, now) }
})
