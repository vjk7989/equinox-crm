import './options'
import { getFirestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { onRequest } from 'firebase-functions/v2/https'
import { sameKey } from './leadIntake'
import { verifySignature } from './metaLib'
import { applyStatus, applyTemplateStatus, ingestInbound, parseWhatsApp } from './waInbound'

const META_APP_SECRET = defineSecret('META_APP_SECRET')

// Same shape as metaLead: GET verifies the subscription, POST is signed with the app secret. Every write is keyed by wamid, so Meta retries are safe.
export const waWebhook = onRequest({ secrets: [META_APP_SECRET] }, async (req, res) => {
  try {
    const db = getFirestore()
    if (req.method === 'GET') {
      const expected = (await db.doc('integrations/whatsapp').get()).data()?.verifyToken
      const { 'hub.mode': mode, 'hub.verify_token': sent, 'hub.challenge': challenge } = req.query
      if (mode === 'subscribe' && typeof expected === 'string' && expected && typeof sent === 'string' && typeof challenge === 'string' && sameKey(sent, expected)) {
        res.status(200).type('text/plain').send(challenge)
        return
      }
      res.status(403).send('Forbidden')
      return
    }
    if (req.method !== 'POST') { res.status(405).json({ message: 'GET or POST only' }); return }
    if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'), META_APP_SECRET.value())) { res.status(401).json({ message: 'Unauthorized' }); return }

    const { values, templates } = parseWhatsApp(req.body)
    for (const value of values) {
      for (const status of value.statuses) await applyStatus(db, status)
      for (const message of value.messages) {
        const contact = value.contacts.find(item => item.wa_id === message.from)
        const profile = contact?.profile as { name?: unknown } | undefined
        await ingestInbound(db, message, typeof profile?.name === 'string' ? profile.name.trim() : '')
      }
    }
    for (const event of templates) await applyTemplateStatus(db, event)
    res.status(200).json({ ok: true })
  } catch (error) {
    // Firestore faults only: a 500 makes Meta redeliver, and the wamid-keyed writes make that safe.
    console.error('waWebhook failed', (error as { code?: unknown } | null)?.code ?? 'unknown')
    res.status(500).json({ message: 'Internal error' })
  }
})
