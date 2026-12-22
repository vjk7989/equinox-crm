// Channel partner customer registration. Times are the server's; a registration never takes over an existing lead.
import '../options'
import { randomUUID } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { isErasedLead } from '../archived'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { sanitizeLists } from '../crm/listsLib'
import { emailKey, phoneKey } from '../leadIntake'
import { CP_SOURCE } from '../waTriggerLib'
import { sanitizeWebsite } from '../websiteLib'
import { dayOf, enteredAt, isLiveLead, isPartner, leadValueOf, phoneLockPath, protectionEnd } from './customerLib'
import { requireFinance } from '../finance/financeAccess'
import { partnerSettings } from './partnerSettingsLib'
import { idOf, text } from './partnersLib'
import { unrecordedPending, verifiedPartner, verifiedPath } from './verifiedLib'

type Row = Record<string, unknown>

export type RegistrationResult = {
  // duplicate: protected by an earlier registration. review: the customer is already in the CRM and staff decide.
  status: 'registered' | 'duplicate' | 'review'
  registrationId: string
  registeredOn: string
  protectedUntil: string
  leadId: string
  heldBy: string
}

// What the partner may be told: never who else has the customer, nor their lead.
export const forPartner = ({ status, registrationId, registeredOn, protectedUntil }: RegistrationResult) =>
  status === 'registered' ? { status, registrationId, registeredOn, protectedUntil } : { status: 'already-registered' as const, registeredOn }

// Numbers as they are usually typed, for leads that do not have their lookup keys yet.
const typedForms = (key: string): string[] => {
  const [first, last] = [key.slice(0, 5), key.slice(5)]
  return [key, `0${key}`, `91${key}`, `+91${key}`, `+91 ${key}`, `+91-${key}`, `+91 ${first} ${last}`, `${first} ${last}`, `${first}-${last}`]
}

async function erasedRegistration(tx: Transaction, db: Firestore, id: string): Promise<boolean> {
  const leadId = id ? String((await tx.get(db.doc(`partner_registrations/${id}`))).data()?.leadId ?? '') : ''
  return !!leadId && isErasedLead((await tx.get(db.doc(`crm_leads/${leadId}`))).data())
}

// The live lead for a number (main or alternate), following merges to the lead that was kept. Every query is indexed.
async function liveLead(tx: Transaction, db: Firestore, key: string): Promise<Row | undefined> {
  const leads = db.collection('crm_leads')
  const forms = typedForms(key)
  const found = new Map<string, Row>()
  for (const query of [leads.where('phoneKey', '==', key), leads.where('altPhoneKey', '==', key), leads.where('phone', 'in', forms), leads.where('altPhone', 'in', forms)]) {
    for (const doc of (await tx.get(query)).docs) found.set(doc.id, doc.data() as Row)
  }
  const queue = [...found.keys()]
  const live: Row[] = []
  for (const id of queue) {
    const lead = found.get(id) ?? ((await tx.get(db.doc(`crm_leads/${id}`))).data() as Row | undefined)
    if (!lead) continue
    const kept = String(lead.mergedInto ?? '')
    if (kept) { if (!queue.includes(kept)) queue.push(kept) } else if (isLiveLead(lead) && !isErasedLead(lead)) live.push({ ...lead, id })
  }
  return live.sort((a, b) => enteredAt(a).localeCompare(enteredAt(b)))[0]
}

export async function registerCustomer(db: Firestore, partnerId: string, raw: Row, by: string, now = new Date()): Promise<RegistrationResult> {
  const name = text(raw.name, 'Customer name', 120)
  const phone = text(raw.phone, 'Phone', 30)
  const key = phoneKey(phone)
  const email = text(raw.email, 'Email', 120)
  const project = text(raw.project, 'Project', 120)
  if (!name) throw new HttpsError('invalid-argument', 'Customer name is required')
  if (key.length !== 10) throw new HttpsError('invalid-argument', 'Phone is not valid')
  const at = now.toISOString()

  return db.runTransaction(async tx => {
    const doc = (await tx.get(db.doc('shared_documents/crm_settings'))).data()?.doc as { partners?: unknown; website?: unknown; lists?: unknown } | undefined
    const partner = (await tx.get(db.doc(`crm_partners/${partnerId}`))).data()
    if (!partner) throw new HttpsError('not-found', 'Partner not found')
    if (partner.kind !== 'cp' || partner.status !== 'active' || partner.archived === true) throw new HttpsError('failed-precondition', 'Only an active channel partner can register customers')
    // Reading and writing this one document is what lets exactly one of two simultaneous registrations win.
    const lockRef = db.doc(phoneLockPath(key))
    const lock = (await tx.get(lockRef)).data()
    const lead = await liveLead(tx, db, key)

    // A registration whose customer was erased no longer counts: the number is registered as one never seen before.
    const locked = !!lock?.protectedUntil && at < String(lock.protectedUntil) && !await erasedRegistration(tx, db, String(lock.registrationId ?? ''))
    // Asking again while protected is answered as the first time, and nothing is added.
    if (locked && lock.partnerId === partnerId) {
      return { status: 'registered', registrationId: String(lock.registrationId ?? ''), registeredOn: dayOf(String(lock.at)), protectedUntil: String(lock.protectedUntil), leadId: String(lead?.id ?? ''), heldBy: partnerId } satisfies RegistrationResult
    }
    const owner = lead ? verifiedPartner(lead, (await tx.get(db.doc(verifiedPath(String(lead.id))))).data(), sanitizeLists(doc?.lists).channelPartners, await unrecordedPending(db, doc)) : ''
    const status = locked ? 'duplicate' : lead && !isPartner(owner, partnerId, partner) ? 'review' : 'registered'
    const protectedUntil = status === 'registered' ? protectionEnd(now, partnerSettings(doc?.partners).protectionDays) : ''
    const leadId = lead ? String(lead.id) : status === 'registered' ? `L-CP-${randomUUID().replace(/-/g, '').slice(0, 10)}` : ''
    const ref = db.collection('partner_registrations').doc()

    tx.set(ref, { partnerId, partnerName: String(partner.name), customerName: name, phone, phoneKey: key, email, project, leadId, status, at, protectedUntil, by, created: FieldValue.serverTimestamp() })
    if (status === 'registered') {
      tx.set(lockRef, { partnerId, registrationId: ref.id, at, protectedUntil })
      if (!lead) {
        tx.set(db.doc(verifiedPath(leadId)), { partner: leadValueOf(partnerId, partner), how: 'registration', by, at })
        const website = sanitizeWebsite(doc?.website)
        tx.set(db.doc(`crm_leads/${leadId}`), { id: leadId, name, phone, phoneKey: key, email, ...(emailKey(email) ? { emailKey: emailKey(email) } : {}), source: CP_SOURCE, partner: leadValueOf(partnerId, partner), budget: 0, project: project || website.defaultProject, status: website.defaultStatus, exec: '', execEmail: '', firstSource: CP_SOURCE, firstSourceAt: at, created: FieldValue.serverTimestamp() })
      }
    }
    const heldSince = locked ? String(lock.at) : status === 'review' ? enteredAt(lead!) : at
    const heldBy = locked ? String(lock.partnerId) : status === 'review' ? owner : partnerId
    return { status, registrationId: ref.id, registeredOn: dayOf(heldSince), protectedUntil, leadId, heldBy } satisfies RegistrationResult
  })
}

// Staff register on a partner's behalf and see the whole result; the partner portal returns forPartner() of it.
export const partnerRegister = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  return registerCustomer(db, idOf(data.partnerId, 'Partner'), data, actor.email)
})
