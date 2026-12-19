import './options'
import { getFirestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { onRequest } from 'firebase-functions/v2/https'
import { sameKey } from './leadIntake'
import { parseLeadgens, verifySignature } from './metaLib'
import { loadMetaSettings, processLeadgen } from './metaProcess'

const META_APP_SECRET = defineSecret('META_APP_SECRET')
const META_PAGE_TOKEN = defineSecret('META_PAGE_TOKEN')

// Meta calls GET once to verify the subscription and POSTs each lead notification, signed with the app secret.
export const metaLead = onRequest({ secrets: [META_APP_SECRET, META_PAGE_TOKEN] }, async (req, res) => {
  try {
    const db = getFirestore()
    if (req.method === 'GET') {
      const expected = (await db.doc('integrations/meta').get()).data()?.verifyToken
      const { 'hub.mode': mode, 'hub.verify_token': sent, 'hub.challenge': challenge } = req.query
      // Repeated or nested query parameters arrive as arrays or objects; only a single string is accepted.
      if (mode === 'subscribe' && typeof expected === 'string' && expected && typeof sent === 'string' && typeof challenge === 'string' && sameKey(sent, expected)) {
        res.status(200).type('text/plain').send(challenge)
        return
      }
      res.status(403).send('Forbidden')
      return
    }
    if (req.method !== 'POST') { res.status(405).json({ message: 'GET or POST only' }); return }
    if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'), META_APP_SECRET.value())) { res.status(401).json({ message: 'Unauthorized' }); return }

    const settings = await loadMetaSettings(db)
    let failed = false
    const configuredPage = String((await db.doc('integrations/meta').get()).data()?.pageId ?? '')
    for (const change of parseLeadgens(req.body)) {
      try {
        await processLeadgen(db, settings, { ...change, pageId: change.pageId || configuredPage }, META_PAGE_TOKEN.value())
      } catch (error) {
        // Only infrastructure faults land here (Graph failures are stored); a 500 makes Meta redeliver and the dedupe doc keeps that safe.
        failed = true
        console.error('metaLead failed', change.leadgenId, error)
      }
    }
    if (failed) { res.status(500).json({ message: 'Internal error' }); return }
    res.status(200).json({ ok: true })
  } catch (error) {
    console.error('metaLead failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})
