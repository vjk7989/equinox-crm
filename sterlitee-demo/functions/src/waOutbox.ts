import './options'
import { getFirestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { onDocumentCreated } from 'firebase-functions/v2/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { flushDue, processOutbox } from './waSend'

const WA_TOKEN = defineSecret('WA_TOKEN')
const WA_PHONE_NUMBER_ID = defineSecret('WA_PHONE_NUMBER_ID')
const secrets = [WA_TOKEN, WA_PHONE_NUMBER_ID]
const env = () => ({ token: WA_TOKEN.value(), phoneNumberId: WA_PHONE_NUMBER_ID.value() })

export const waOutbox = onDocumentCreated({ document: 'wa_outbox/{id}', secrets }, async event => {
  await processOutbox(getFirestore(), event.params.id, env())
})

export const waFlush = onSchedule({ schedule: 'every 5 minutes', timeZone: 'Asia/Kolkata', secrets, concurrency: 1, maxInstances: 1, timeoutSeconds: 300, retryCount: 0 }, async () => {
  await flushDue(getFirestore(), env())
})
