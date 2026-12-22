import './options'
import { createHash } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { isErasedLead, unerasedLeadId } from './archived'
import { onRequest } from 'firebase-functions/v2/https'
import { chooseAssignee } from './assignStore'
import { istDate, sanitizeGoogleAds } from './googleAdsLib'
import { awayNames, execEmailFor, phoneKey, sameKey } from './leadIntake'
import { OWNER_EMAIL } from './lib'
import { coerceBody, durationSec, elapsedSec, isAnswered, istToIso, loadTelephony, parseEvent, tenDigits, type McubeEvent, type Telephony } from './mcubeLib'

const AUTHOR = 'mcube@sterlitee.com'
const TASK_MINUTES = 15
type Data = Record<string, unknown>
export type EventOutcome = 'ignored' | 'ringing' | 'duplicate' | 'recorded'

const agentEmailFor = (tel: Telephony, number: string): string => {
  const wanted = tenDigits(number)
  return wanted ? Object.keys(tel.agents).find(email => tel.agents[email] === wanted) ?? '' : ''
}

function nameForEmail(accessDoc: unknown, email: string): string {
  if (email === OWNER_EMAIL) return 'Admin'
  const users = (accessDoc as { doc?: { users?: unknown } } | undefined)?.doc?.users
  const hit = (Array.isArray(users) ? users : []).find(user => typeof user?.email === 'string' && user.email.trim().toLowerCase() === email)
  return typeof hit?.name === 'string' ? hit.name.trim() : ''
}

const MINUTES = (seconds: number) => `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`

// One On Call / On Hangup delivery. The hang-up path is a single transaction on crm_calls/MC-<callid>, so redelivery never duplicates the activity, lead or task.
export async function handleMcubeEvent(db: Firestore, tel: Telephony, event: McubeEvent, now: Date = new Date()): Promise<EventOutcome> {
  if (!event.callid || !tel.enabled) return 'ignored'
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(event.callid)) {
    console.warn('mcubeEvent: ignoring an event with an unusable callid')
    return 'ignored'
  }
  const callRef = db.doc(`crm_calls/MC-${event.callid}`)
  const customer = tenDigits(event.customer)
  const agentEmail = agentEmailFor(tel, event.empPhone)
  // A zero or unparsable endtime means the call is still live.
  const hangup = istToIso(event.endtime) !== ''
  const answered = isAnswered(event.dialstatus)
  const nowIso = now.toISOString()

  let initiated: { id: string; data: Data } | null = null
  if (event.refid) {
    const snap = await db.doc(`crm_calls/${event.refid}`).get()
    if (snap.exists && !event.refid.startsWith('MC-')) initiated = { id: event.refid, data: snap.data() ?? {} }
  }
  if (!initiated) {
    const found = (await db.collection('crm_calls').where('mcubeCallId', '==', event.callid).get()).docs.find(item => !item.id.startsWith('MC-'))
    if (found) initiated = { id: found.id, data: found.data() }
  }

  let leadId = typeof initiated?.data.leadId === 'string' ? initiated.data.leadId : ''
  let lead: Data | null = null
  if (leadId) lead = (await db.doc(`crm_leads/${leadId}`).get()).data() ?? null
  const erasedLead = isErasedLead(lead)
  if (erasedLead) { lead = null; leadId = '' }
  if (!lead && customer) {
    const kept = async (field: string, value: string) => (await db.collection('crm_leads').where(field, '==', value).get()).docs.find(item => !isErasedLead(item.data()))
    const match = await kept('phoneKey', phoneKey(customer)) ?? await kept('phone', customer)
    if (match) { leadId = match.id; lead = match.data() }
  }
  const createsLead = !lead && event.direction === 'inbound' && tel.inbound.createLeads && customer !== ''
  const assignees = createsLead && !agentEmail && hangup ? await loadAssignees(db) : undefined
  const away = createsLead && !agentEmail && hangup ? await awayNames(db, istDate(now), 'mcubeEvent') : new Set<string>()

  const recordingsHidden = tel.recordingsVisibleTo === 'managers'
  const status = hangup ? (answered ? 'completed' : event.direction === 'inbound' ? 'missed' : 'no-answer') : answered ? 'in-progress' : 'ringing'
  const duration = hangup ? durationSec(event.answeredtime, event.starttime, event.endtime, answered) : 0

  const outcome = await db.runTransaction(async tx => {
    // The lead was chosen outside this transaction and may have been erased since.
    const chosen = leadId ? (await tx.get(db.doc(`crm_leads/${leadId}`))).data() : undefined
    if (isErasedLead(chosen)) return 'erased-meanwhile' as const
    const newId = createsLead ? await unerasedLeadId(async id => (await tx.get(db.doc(`crm_leads/${id}`))).data(), newLeadId(customer)) : ''
    const [callSnap, accessSnap, integSnap, adsSnap, newLeadSnap] = await Promise.all([
      tx.get(callRef), tx.get(db.doc('shared_documents/access')),
      createsLead ? tx.get(db.doc('integrations/mcube')) : null, createsLead ? tx.get(db.doc('integrations/googleAds')) : null,
      createsLead ? tx.get(db.doc(`crm_leads/${newId}`)) : null,
    ])
    const prior = callSnap.data() ?? {}
    if (prior.activityWritten === true) return 'duplicate'
    // A late On Call must not pull a finished call back to ringing.
    if (!hangup && typeof prior.endedAt === 'string') return 'duplicate'

    let exec = typeof initiated?.data.exec === 'string' ? initiated.data.exec : ''
    let execEmail = typeof initiated?.data.execEmail === 'string' ? initiated.data.execEmail : ''
    if (!execEmail && agentEmail) { execEmail = agentEmail; exec = nameForEmail(accessSnap.data(), agentEmail) || event.agentname || agentEmail }
    if (!execEmail && lead) { exec = typeof lead.exec === 'string' ? lead.exec : ''; execEmail = typeof lead.execEmail === 'string' ? lead.execEmail : '' }

    let leadName = typeof lead?.name === 'string' ? lead.name : typeof initiated?.data.lead === 'string' && !erasedLead ? initiated.data.lead : ''
    let project = typeof lead?.project === 'string' ? lead.project : tel.inbound.project
    if (hangup && createsLead && !newLeadSnap?.exists) {
      const id = newId
      if (!agentEmail) {
        const nextIndex = Number(integSnap?.data()?.nextIndex) || 0
        const pick = await chooseAssignee(db, assignees ?? adsSnap?.data()?.assignees, nextIndex, away, accessSnap.data())
        exec = pick.exec
        execEmail = execEmailFor(accessSnap.data(), pick.exec, true)
        tx.set(db.doc('integrations/mcube'), { nextIndex: pick.nextIndex }, { merge: true })
      }
      leadId = id
      leadName = `Inbound caller ${customer.slice(-4)}`
      project = tel.inbound.project
      tx.create(db.doc(`crm_leads/${id}`), {
        id, name: leadName, phone: customer, phoneKey: phoneKey(customer), email: '', source: tel.inbound.source, budget: 0, project, status: tel.inbound.status,
        exec, execEmail, created: FieldValue.serverTimestamp(),
      })
      tx.create(db.collection('lead_activities').doc(), {
        lead_id: id, at: nowIso, kind: 'note', author_email: AUTHOR, author_name: 'MCube', body: `New ${tel.inbound.source} lead from an inbound call`, meta: { mcube: true, mcubeCallId: event.callid }, edited_at: null,
      })
    } else if (hangup && createsLead && newLeadSnap?.exists) {
      leadId = newId
      leadName = String(newLeadSnap.data()?.name ?? leadName)
    }

    const startedAt = istToIso(event.starttime)
    const endedAt = istToIso(event.endtime) || (hangup ? nowIso : '')
    const record: Data = {
      callId: event.callid, mcubeCallId: event.callid, leadId, lead: leadName, exec, execEmail, direction: event.direction, status, dialstatus: event.dialstatus,
      customerNumber: customer || event.customer, agentNumber: tenDigits(event.empPhone) || event.empPhone, did: event.did, startedAt, groupName: event.groupname, agentName: event.agentname,
      recordingUrl: event.filename, updatedAt: nowIso, ...(initiated ? { initiatedId: initiated.id } : {}),
      ...(hangup ? { endedAt, durationSec: duration, ringSec: elapsedSec(event.starttime, event.endtime), disconnectedBy: event.disconnectedby, activityWritten: true } : {}),
    }
    tx.set(callRef, callSnap.exists ? record : { ...record, createdAt: nowIso, created: FieldValue.serverTimestamp() }, { merge: true })
    if (initiated) tx.set(db.doc(`crm_calls/${initiated.id}`), { status, mergedInto: callRef.id, mcubeCallId: event.callid }, { merge: true })
    if (!hangup) return 'ringing'

    if (leadId) {
      const body = `${event.direction === 'inbound' ? 'Inbound' : 'Outbound'} call ${answered ? `answered, ${MINUTES(duration)}` : `not answered (${event.dialstatus || 'no status'})`}`
      tx.create(db.collection('lead_activities').doc(), {
        lead_id: leadId, at: nowIso, kind: 'call', author_email: AUTHOR, author_name: 'MCube', body,
        meta: { mcubeCallId: event.callid, direction: event.direction, dialstatus: event.dialstatus, durationSec: duration, ...(recordingsHidden ? {} : { recordingUrl: event.filename }), disconnectedby: event.disconnectedby, agent: exec || event.agentname },
        edited_at: null,
      })
    }
    if (event.direction === 'inbound' && !answered && tel.missedCallTask.enabled) {
      const due = new Date(now.getTime() + tel.missedCallTask.dueInHours * 3_600_000)
      tx.create(db.doc(`crm_tasks/mc-${event.callid}`), {
        title: `Call back: ${leadName || customer}`.trim(), kind: 'call', leadId, lead: leadName, exec, execEmail, project,
        start: due.toISOString(), end: new Date(due.getTime() + TASK_MINUTES * 60_000).toISOString(), status: 'Open', notes: 'Missed inbound call', created: FieldValue.serverTimestamp(),
      })
    }
    return 'recorded'
  })
  // Start again: the erased lead is now passed over.
  return outcome === 'erased-meanwhile' ? handleMcubeEvent(db, tel, event, now) : outcome
}

async function loadAssignees(db: Firestore): Promise<string[] | undefined> {
  try {
    return sanitizeGoogleAds(((await db.doc('shared_documents/crm_settings').get()).data()?.doc as { googleAds?: unknown } | undefined)?.googleAds).assignees
  } catch (error) {
    console.warn('mcubeEvent: could not read CRM settings', error)
    return undefined
  }
}

const newLeadId = (customer: string) => 'L-MC-' + createHash('sha1').update(customer).digest('hex').slice(0, 10)

// MCube posts On Call and On Hangup events to ?key=<webhookKey>; JSON or form encoded.
export const mcubeEvent = onRequest(async (req, res) => {
  try {
    const db = getFirestore()
    const expected = (await db.doc('integrations/mcube').get()).data()?.webhookKey
    const sent = req.query.key
    if (typeof expected !== 'string' || !expected || typeof sent !== 'string' || !sameKey(sent, expected)) { res.status(401).json({ message: 'Unauthorized' }); return }
    const outcome = await handleMcubeEvent(db, await loadTelephony(db), parseEvent(coerceBody(req.body, req.rawBody)))
    res.status(200).json({ ok: true, outcome })
  } catch (error) {
    console.error('mcubeEvent failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})
