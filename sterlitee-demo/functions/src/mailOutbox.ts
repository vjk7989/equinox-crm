import './options'
import { getFirestore } from 'firebase-admin/firestore'
import { onDocumentCreated } from 'firebase-functions/v2/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { flushMail, processMail } from './mailSend'

export const mailOutbox = onDocumentCreated('mail_outbox/{id}', async event => {
  await processMail(getFirestore(), event.params.id)
})

// Retries deferred (daily cap) and transiently failed items, and recovers ones stuck in 'sending'.
export const mailFlush = onSchedule({ schedule: 'every 15 minutes', timeZone: 'Asia/Kolkata', concurrency: 1, maxInstances: 1, timeoutSeconds: 300, retryCount: 0 }, async () => {
  await flushMail(getFirestore())
})
