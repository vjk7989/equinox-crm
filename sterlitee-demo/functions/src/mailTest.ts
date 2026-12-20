import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { sendMail } from './gmailApi'
import { istDate } from './googleAdsLib'
import { requireActor } from './hr/auth'
import { sanitizeMail } from './mailSettings'

export const DELEGATION_MESSAGE = 'Delegation not authorised (add gmail.send scope)'

type Send = typeof sendMail

// Admin only. { action: 'status' } returns today's sent count and the cap; { action: 'send' } mails a test to the caller and nobody else.
export async function runMailTest(db: Firestore, request: CallableRequest<unknown>, send: Send = sendMail, now = Date.now()) {
  const actor = await requireActor(db, request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admins only')
  const mail = sanitizeMail(((await db.doc('shared_documents/crm_settings').get()).data()?.doc as { mail?: unknown } | undefined)?.mail)
  const action = String(((request.data ?? {}) as { action?: unknown }).action ?? '')
  if (action === 'status') {
    const stats = (await db.doc(`mail_stats/${istDate(new Date(now))}`).get()).data()
    const count = Number(stats?.count ?? 0)
    return { sentToday: Number.isFinite(count) ? count : 0, dailyCap: mail.dailyCap }
  }
  if (action !== 'send') throw new HttpsError('invalid-argument', 'Unknown action')
  try {
    await send(mail.sender, actor.email, 'Test email from Sterlitee CRM', '<p>This is a test email from the CRM. If you can read it, sending works.</p>', [], { fromName: mail.senderName, ...(mail.replyTo ? { replyTo: mail.replyTo } : {}) })
  } catch (error) {
    const status = Number((error as { status?: unknown }).status ?? 0)
    if (status === 401 || status === 403) throw new HttpsError('failed-precondition', DELEGATION_MESSAGE)
    throw new HttpsError('internal', 'Sending the test email failed. Check the sender address and try again.')
  }
  return { sentTo: actor.email }
}

export const mailTest = onCall(async request => runMailTest(getFirestore(), request))
