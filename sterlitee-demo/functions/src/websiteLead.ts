import './options'
import { randomUUID } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onRequest } from 'firebase-functions/v2/https'
import { istDate, pickAssignee, sanitizeGoogleAds } from './googleAdsLib'
import { awayNames, execEmailFor, phoneKey, sameKey } from './leadIntake'
import { DEFAULT_WEBSITE, enquiryNote, isSlotOpen, originFields, parseEnquiry, sanitizeWebsite, slotInstant, visitNote, type WebsiteSettings } from './websiteLib'

const AUTHOR = 'website@sterlitee.com'
const SOURCE = 'Website'
const VISIT_SCHEDULED_STATUS = 'sm-sv-scheduled'

async function loadSettings(db: Firestore): Promise<{ website: WebsiteSettings; googleAdsAssignees?: string[] }> {
  try {
    const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { website?: unknown; googleAds?: unknown } | undefined
    return { website: sanitizeWebsite(doc?.website), googleAdsAssignees: sanitizeGoogleAds(doc?.googleAds).assignees }
  } catch (error) {
    console.warn('websiteLead: could not read CRM settings, using defaults', error)
    return { website: DEFAULT_WEBSITE }
  }
}

// Server-to-server: the marketing site posts each enquiry with a shared key kept only in integrations/website.
export const websiteLead = onRequest(async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ message: 'POST only' }); return }
  try {
    const db = getFirestore()
    const integRef = db.doc('integrations/website')
    const expected = (await integRef.get()).data()?.key
    if (typeof expected !== 'string' || !expected) { res.status(503).json({ message: 'Not configured' }); return }
    const sent = req.get('x-webhook-key') ?? ''
    if (!sameKey(sent, expected)) { res.status(401).json({ message: 'Unauthorized' }); return }
    const enquiry = parseEnquiry(req.body)
    if ('error' in enquiry) { res.status(400).json({ message: enquiry.error }); return }

    const { website, googleAdsAssignees } = await loadSettings(db)
    if (!website.enabled && website.pausedBehaviour === 'refuse') { res.status(503).json({ message: 'Enquiries are paused' }); return }
    const away = website.skipAway ? await awayNames(db, istDate(new Date()), 'websiteLead') : new Set<string>()
    const leadsCol = db.collection('crm_leads')
    const visitsCol = db.collection('crm_visits')
    const now = new Date().toISOString()
    const id = 'L-WS-' + randomUUID().replace(/-/g, '').slice(0, 10)
    const activity = (leadId: string, body: string) => ({
      lead_id: leadId, at: now, kind: 'note', author_email: AUTHOR, author_name: 'Website', body, meta: { website: true }, edited_at: null,
    })

    const result = await db.runTransaction(async tx => {
      const [dupSnap, integSnap, adsSnap, accessSnap] = await Promise.all([tx.get(leadsCol.where('phoneKey', '==', phoneKey(enquiry.rawMobile))), tx.get(integRef), tx.get(db.doc('integrations/googleAds')), tx.get(db.doc('shared_documents/access'))])
      const dup = dupSnap.docs[0]
      const wanted = enquiry.visit ? slotInstant(enquiry.visit.date, enquiry.visit.time) : null
      const open = !!enquiry.visit && !!wanted && isSlotOpen(website.visitSlots, enquiry.visit.date, enquiry.visit.time, new Date())
      const book = (leadId: string, lead: { name: string; exec: string; execEmail: string }) => {
        const visitId = 'V-WS-' + randomUUID().replace(/-/g, '').slice(0, 10)
        tx.create(visitsCol.doc(visitId), { id: visitId, leadId, lead: lead.name, project: website.defaultProject, when: wanted!.toISOString(), status: 'Scheduled', feedback: '', exec: lead.exec, execEmail: lead.execEmail })
        tx.create(db.collection('lead_activities').doc(), activity(leadId, visitNote(enquiry.visit!.date, enquiry.visit!.time)))
        return visitId
      }
      if (dup) {
        tx.create(db.collection('lead_activities').doc(), activity(dup.id, enquiryNote('Website enquiry again', enquiry)))
        const found = dup.data()
        if (!open) return { leadId: dup.id, visit: enquiry.visit ? 'unavailable' : undefined }
        if (String(found.status).startsWith('pre-')) tx.set(leadsCol.doc(dup.id), { status: VISIT_SCHEDULED_STATUS }, { merge: true })
        return { leadId: dup.id, visit: 'booked', visitId: book(dup.id, { name: String(found.name ?? enquiry.name), exec: String(found.exec ?? ''), execEmail: String(found.execEmail ?? '') }) }
      }
      const paused = !website.enabled
      const nextIndex = Number(integSnap.data()?.nextIndex) || 0
      const pick = paused ? { exec: '', nextIndex } : pickAssignee(website.assignees ?? googleAdsAssignees ?? adsSnap.data()?.assignees, nextIndex, away)
      const execEmail = execEmailFor(accessSnap.data(), pick.exec, true)
      const lead = { id, name: enquiry.name, phone: enquiry.phone, phoneKey: phoneKey(enquiry.phone), email: enquiry.email, source: SOURCE, budget: 0, project: website.defaultProject, status: open ? VISIT_SCHEDULED_STATUS : website.defaultStatus, exec: pick.exec, execEmail, ...originFields(enquiry.origin), firstSourceAt: now, created: FieldValue.serverTimestamp() }
      tx.create(leadsCol.doc(id), lead)
      tx.set(integRef, { nextIndex: pick.nextIndex }, { merge: true })
      tx.create(db.collection('lead_activities').doc(), activity(id, enquiryNote('New website enquiry', enquiry)))
      if (!open) return { leadId: id, visit: enquiry.visit ? 'unavailable' : undefined }
      return { leadId: id, visit: 'booked', visitId: book(id, { name: enquiry.name, exec: pick.exec, execEmail }) }
    })
    res.status(200).json({ ok: true, ...result })
  } catch (error) {
    console.error('websiteLead failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})
