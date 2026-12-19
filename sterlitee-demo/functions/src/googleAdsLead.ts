import './options'
import { createHash } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onRequest } from 'firebase-functions/v2/https'
import { chooseAssignee } from './assignStore'
import { awayNames, execEmailFor, phoneKey, sameKey } from './leadIntake'
import { istDate, mapColumns, parsePayload, sanitizeGoogleAds, type GoogleAdsSettings } from './googleAdsLib'

const AUTHOR = 'googleads@sterlitee.com'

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
    const leadsCol = db.collection('crm_leads')
    const now = new Date().toISOString()
    const header = `Google Ads lead (form ${lead.formId}, campaign ${lead.campaignId})`
    const activity = (leadId: string, body: string) => ({
      lead_id: leadId, at: now, kind: 'note', author_email: AUTHOR, author_name: 'Google Ads', body,
      meta: { googleAds: true, leadId: lead.leadId, isTest: lead.isTest }, edited_at: null,
    })

    const away = settings.skipAway ? await awayNames(db, istDate(new Date()), 'googleAdsLead') : new Set<string>()

    await db.runTransaction(async tx => {
      const isValidPhone = m.phone.length === settings.phoneLength
      const [existing, integSnap, accessSnap, dupSnap] = await Promise.all([tx.get(leadsCol.doc(id)), tx.get(integRef), tx.get(db.doc('shared_documents/access')), isValidPhone ? tx.get(leadsCol.where('phoneKey', '==', phoneKey(m.phone))) : null])
      if (existing.exists) return
      const dup = dupSnap?.docs[0]
      if (dup) {
        tx.create(db.collection('lead_activities').doc(), activity(dup.id, `Google Ads enquiry again (form ${lead.formId}, campaign ${lead.campaignId})`))
        return
      }
      const paused = !settings.enabled
      const pick = paused ? { exec: '', nextIndex: Number(integSnap.data()?.nextIndex) || 0 } : await chooseAssignee(db, settings.assignees ?? integSnap.data()?.assignees, integSnap.data()?.nextIndex, away, accessSnap.data())
      const newLead = {
        id, name: (lead.isTest ? '[TEST] ' : '') + m.name, phone: m.phone, phoneKey: phoneKey(m.phone), email: m.email, source: 'Google Ads', budget: 0,
        project: settings.defaultProject, status: settings.defaultStatus, exec: pick.exec, execEmail: execEmailFor(accessSnap.data(), pick.exec, true), ...(m.city ? { city: m.city } : {}), created: FieldValue.serverTimestamp(),
      }
      tx.create(leadsCol.doc(id), newLead)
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
