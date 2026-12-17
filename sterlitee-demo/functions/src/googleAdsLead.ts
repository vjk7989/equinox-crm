import './options'
import { createHash, timingSafeEqual } from 'node:crypto'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onRequest } from 'firebase-functions/v2/https'
import { awayToday, istDate, mapColumns, normalisePhone, parsePayload, pickAssignee, sanitizeGoogleAds, type GoogleAdsSettings } from './googleAdsLib'

const MAX_LEADS = 2000
const AUTHOR = 'googleads@sterlitee.com'

const sameKey = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// Never blocks lead capture: if the HR data cannot be read, nobody is treated as away.
async function awayNames(db: Firestore, today: string): Promise<Set<string>> {
  try {
    const [leave, attendance, staff] = await Promise.all([
      db.collection('hr_requests').where('type', '==', 'leave').get(),
      db.collection('hr_attendance').where('date', '==', today).get(),
      db.collection('hr_employees').get(),
    ])
    return awayToday(today, leave.docs.map(item => item.data()), attendance.docs.map(item => item.data()), staff.docs.map(item => ({ id: item.id, ...item.data() })))
  } catch (error) {
    console.warn('googleAdsLead: could not read HR availability', error)
    return new Set()
  }
}

// The webhook key is already checked when this runs; a missing or unreadable setting means today's behaviour.
async function loadSettings(db: Firestore): Promise<GoogleAdsSettings> {
  try {
    const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { googleAds?: unknown } | undefined
    return sanitizeGoogleAds(doc?.googleAds)
  } catch (error) {
    console.warn('googleAdsLead: could not read CRM settings, using defaults', error)
    return sanitizeGoogleAds(undefined)
  }
}

export const googleAdsLead = onRequest(async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ message: 'POST only' }); return }
  try {
    const db = getFirestore()
    const lead = parsePayload(req.body)
    const integRef = db.doc('integrations/googleAds')
    const integ = (await integRef.get()).data()
    const expected = typeof integ?.key === 'string' ? integ.key : ''
    if (!expected || !lead || !sameKey(lead.googleKey, expected)) {
      res.status(lead ? 403 : 400).json({ message: lead ? 'Forbidden' : 'Bad payload' })
      return
    }
    const settings = await loadSettings(db)
    if (!settings.enabled && settings.pausedBehaviour === 'refuse') {
      // 503 makes Google retry later, so a paused integration loses no leads.
      res.status(503).json({ message: 'Lead intake is paused' })
      return
    }
    const m = mapColumns(lead.columns, settings.columns, { countryCode: settings.countryCode, phoneLength: settings.phoneLength })
    const id = 'L-GA-' + createHash('sha1').update(lead.leadId).digest('hex').slice(0, 10)
    const leadsRef = db.doc('shared_documents/leads')
    const now = new Date().toISOString()
    const parsedSubmit = new Date(lead.submitTime)
    const submitted = lead.submitTime && !isNaN(parsedSubmit.getTime()) ? parsedSubmit : new Date()
    const header = `Google Ads lead (form ${lead.formId}, campaign ${lead.campaignId})`
    const activity = (leadId: string, body: string) => ({
      lead_id: leadId, at: now, kind: 'note', author_email: AUTHOR, author_name: 'Google Ads', body,
      meta: { googleAds: true, leadId: lead.leadId, isTest: lead.isTest }, edited_at: null,
    })

    const away = settings.skipAway ? await awayNames(db, istDate(new Date())) : new Set<string>()

    await db.runTransaction(async tx => {
      const [snap, integSnap] = await Promise.all([tx.get(leadsRef), tx.get(integRef)])
      const data = snap.data() ?? {}
      const doc = (data.doc ?? {}) as Record<string, unknown>
      const added = Array.isArray(doc.added) ? (doc.added as Record<string, unknown>[]) : []
      const overlay = { version: 1, updated: {}, removed: [], ...doc, added }
      const writeLeads = (list: Record<string, unknown>[]) =>
        tx.set(leadsRef, { ...data, doc: { ...overlay, added: list, updatedAt: now }, updatedAt: now })

      if (added.some(l => l.id === id)) return
      const dup = m.phone.length === settings.phoneLength ? added.find(l => normalisePhone(String(l.phone ?? ''), settings.countryCode, settings.phoneLength) === m.phone) : undefined
      if (dup) {
        tx.create(db.collection('lead_activities').doc(), activity(String(dup.id), `Google Ads enquiry again (form ${lead.formId}, campaign ${lead.campaignId})`))
        return
      }
      if (added.length >= MAX_LEADS) { console.warn('googleAdsLead: lead cap reached, refusing', lead.leadId); return }
      const paused = !settings.enabled
      const pick = paused ? { exec: '', nextIndex: Number(integSnap.data()?.nextIndex) || 0 } : pickAssignee(settings.assignees ?? integSnap.data()?.assignees, integSnap.data()?.nextIndex, away)
      const newLead = {
        id, name: (lead.isTest ? '[TEST] ' : '') + m.name, phone: m.phone, email: m.email, source: 'Google Ads', budget: 0,
        project: settings.defaultProject, status: settings.defaultStatus, exec: pick.exec, ...(m.city ? { city: m.city } : {}), created: istDate(submitted),
      }
      writeLeads([...added, newLead])
      tx.set(integRef, { nextIndex: pick.nextIndex }, { merge: true })
      const body = ['New ' + header, ...m.custom.map(c => `${c.q}: ${c.a}`)].join('\n')
      tx.create(db.collection('lead_activities').doc(), activity(id, body))
    })
    res.status(200).json({})
  } catch (error) {
    console.error('googleAdsLead failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})
