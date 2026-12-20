import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onRequest } from 'firebase-functions/v2/https'
import { getUnsubscribeKey, verifyUnsubscribe } from './mailLib'

export type UnsubscribeResult = { status: 200 | 400 | 405; html: string }

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head><body style="font-family:sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">${title}</h1>${body}</body></html>`

const BAD = page('This link is not valid', '<p>The unsubscribe link is invalid or has expired. Please use the link in a recent email, or reply to the email and ask us to stop.</p>')
const DONE = page('You are unsubscribed', '<p>You will not receive further emails from us.</p>')
const confirmPage = (token: string): string => page('Unsubscribe from emails?', `<form method="post" action="?t=${encodeURIComponent(token)}"><button type="submit" style="padding:.6rem 1.2rem">Yes, unsubscribe me</button></form>`)

const ALREADY_EXISTS = 6
const isAlreadyExists = (error: unknown) => (error as { code?: unknown }).code === ALREADY_EXISTS || /ALREADY_EXISTS/.test(String((error as Error)?.message))

async function createOnce(ref: { create: (data: Record<string, unknown>) => Promise<unknown> }, data: Record<string, unknown>): Promise<void> {
  try {
    await ref.create(data)
  } catch (error) {
    if (!isAlreadyExists(error)) throw error
  }
}

// GET only asks for confirmation, because mail scanners prefetch links. POST (the one-click header or the button) records the opt-out, idempotently.
// The page never repeats the address.
export async function handleUnsubscribe(db: Firestore, method: string, token: unknown, now = Date.now()): Promise<UnsubscribeResult> {
  if (method !== 'GET' && method !== 'POST') return { status: 405, html: page('Method not allowed', '') }
  const payload = verifyUnsubscribe(await getUnsubscribeKey(db, false), token)
  if (!payload) return { status: 400, html: BAD }
  if (method === 'GET') return { status: 200, html: confirmPage(String(token)) }

  const key = payload.emailKey
  // create(): a mail client retrying the one-click POST must not move the first opt-out time.
  await createOnce(db.doc(`mail_optouts/${key}`), { at: now, leadId: payload.leadId })
  const leadRef = db.doc(`crm_leads/${payload.leadId}`)
  if ((await leadRef.get()).exists) await leadRef.update({ emailOptOut: true })
  await createOnce(db.doc(`lead_activities/mail-optout-${key}`), { lead_id: payload.leadId, at: new Date(now).toISOString(), kind: 'email', author_email: 'email@sterlitee.com', author_name: 'Email', body: 'Unsubscribed from emails', meta: { direction: 'in', unsubscribe: true }, edited_at: null })
  return { status: 200, html: DONE }
}

export const mailUnsubscribe = onRequest(async (req, res) => {
  const token = typeof req.query.t === 'string' ? req.query.t : ''
  const result = await handleUnsubscribe(getFirestore(), req.method, token)
  if (result.status === 405) res.set('Allow', 'GET, POST')
  res.set({ 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" })
  res.status(result.status).type('html').send(result.html)
})
