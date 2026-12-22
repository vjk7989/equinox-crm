import './options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { isPortalToken } from './hr/auth'
import { googleBlocked, normaliseEmail, isOwnerEmail } from './lib'
import { EVENT_URL, loadTelephony, placeMcubeCall, tenDigits, type FetchLike } from './mcubeLib'

const MCUBE_TOKEN = defineSecret('MCUBE_TOKEN')
const CALLERS = ['admin', 'manager', 'executive']
const WIDE = ['admin', 'manager']
const LOCK_MS = 30_000

// Starts a click-to-call: MCube rings the agent first, then bridges to the customer.
export async function startCall(db: Firestore, request: CallableRequest<unknown>, token: string, fetchImpl?: FetchLike): Promise<{ ok: true; callId: string }> {
  const auth = request.auth?.token
  const email = normaliseEmail(auth?.email)
  if (!auth || auth.email_verified !== true || !email || isPortalToken(auth) || googleBlocked(auth)) throw new HttpsError('unauthenticated', 'Sign in first')
  const role = isOwnerEmail(email) ? 'admin' : String((await db.doc(`allowlist/${email}`).get()).data()?.role ?? '')
  if (!CALLERS.includes(role)) throw new HttpsError('permission-denied', 'Your role cannot place calls')
  const leadId = typeof (request.data as { leadId?: unknown } | null)?.leadId === 'string' ? (request.data as { leadId: string }).leadId.trim() : ''
  if (!leadId) throw new HttpsError('invalid-argument', 'Lead is required')
  const leadSnap = await db.doc(`crm_leads/${leadId}`).get()
  if (!leadSnap.exists) throw new HttpsError('not-found', 'Unknown lead')
  const lead = leadSnap.data() ?? {}
  if (!WIDE.includes(role) && normaliseEmail(lead.execEmail) !== email) throw new HttpsError('permission-denied', 'This lead is not assigned to you')

  const telephony = await loadTelephony(db)
  if (!telephony.enabled) throw new HttpsError('failed-precondition', 'Calling through MCube is not switched on')
  const agentNumber = telephony.agents[email]
  if (!agentNumber) throw new HttpsError('failed-precondition', 'No MCube phone number is set for you. Ask an admin to add it in Settings > Telephony')
  const customer = tenDigits(typeof lead.phone === 'number' ? String(lead.phone) : typeof lead.phone === 'string' ? lead.phone : '')
  if (!customer) throw new HttpsError('failed-precondition', 'This lead does not have a valid 10-digit phone number')

  if (!token.trim() || token.trim() === 'not-set') throw new HttpsError('failed-precondition', 'MCube is not connected yet — ask your admin')

  // A second click on the same lead within the window is refused; the lock is read and written in one transaction.
  const lock = db.doc(`crm_call_locks/${encodeURIComponent(email)}__${leadId}`)
  await db.runTransaction(async tx => {
    const at = Number((await tx.get(lock)).data()?.at) || 0
    if (Date.now() - at < LOCK_MS) throw new HttpsError('already-exists', 'A call is already being placed')
    tx.set(lock, { at: Date.now() })
  })

  const key = (await db.doc('integrations/mcube').get()).data()?.webhookKey
  const ref = db.collection('crm_calls').doc()
  await ref.set({
    leadId, lead: typeof lead.name === 'string' ? lead.name : '', exec: typeof lead.exec === 'string' ? lead.exec : '', execEmail: email,
    direction: 'outbound', status: 'initiated', customerNumber: customer, agentNumber, createdAt: new Date().toISOString(), created: FieldValue.serverTimestamp(),
  })
  try {
    const refurl = typeof key === 'string' && key ? `${EVENT_URL}?key=${encodeURIComponent(key)}` : '1'
    const { callid } = await placeMcubeCall(token, { exenumber: agentNumber, custnumber: customer, refurl, refid: ref.id }, fetchImpl)
    // MCube is already ringing the agent, so a bookkeeping failure must not make the user retry.
    try {
      await linkMcubeCall(db, ref, callid)
    } catch (linkError) {
      console.error('mcubeCall could not store mcubeCallId', linkError instanceof Error ? linkError.message : 'Unknown error')
    }
    return { ok: true, callId: ref.id }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    console.error('mcubeCall failed', message)
    await ref.update({ status: 'failed', error: message.slice(0, 300) })
    await lock.set({ at: 0 })
    throw new HttpsError('unavailable', `MCube could not start the call: ${message}`)
  }
}

// The event can arrive before this id is stored; if its MC- doc already exists the two are merged now.
async function linkMcubeCall(db: Firestore, ref: { id: string; update: (data: Record<string, unknown>) => Promise<unknown> }, callid: string): Promise<void> {
  const initiated = (await db.doc(`crm_calls/${ref.id}`).get()).data() ?? {}
  const eventRef = db.doc(`crm_calls/MC-${callid}`)
  const event = await eventRef.get()
  if (!event.exists) { await ref.update({ mcubeCallId: callid }); return }
  const seen = event.data() ?? {}
  await eventRef.set({ initiatedId: ref.id, leadId: seen.leadId || initiated.leadId, lead: seen.lead || initiated.lead, exec: initiated.exec, execEmail: initiated.execEmail }, { merge: true })
  await ref.update({ mcubeCallId: callid, mergedInto: eventRef.id, status: seen.status ?? initiated.status })
}

export const mcubeCall = onCall({ secrets: [MCUBE_TOKEN] }, request => startCall(getFirestore(), request, MCUBE_TOKEN.value()))
