import './options'
import { getFirestore } from 'firebase-admin/firestore'
import { onRequest } from 'firebase-functions/v2/https'
import { sameKey } from './leadIntake'
import { computeSlots, sanitizeWebsite } from './websiteLib'

// Read-only list of bookable site-visit slots for the marketing site; same shared key as websiteLead.
export const websiteSlots = onRequest(async (req, res) => {
  if (req.method !== 'GET') { res.status(405).json({ message: 'GET only' }); return }
  try {
    const db = getFirestore()
    const expected = (await db.doc('integrations/website').get()).data()?.key
    if (typeof expected !== 'string' || !expected) { res.status(503).json({ message: 'Not configured' }); return }
    if (!sameKey(req.get('x-webhook-key') ?? '', expected)) { res.status(401).json({ message: 'Unauthorized' }); return }
    const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { website?: unknown } | undefined
    const { visitSlots } = sanitizeWebsite(doc?.website)
    res.status(200).json({ slots: computeSlots(visitSlots, new Date()) })
  } catch (error) {
    console.error('websiteSlots failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})
