// What a signed-in partner or agency may see and send. Everything is scoped to the partner on the login, and logged. There is no export.
import '../options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { sanitizeLists } from '../crm/listsLib'
import { googleBlocked } from '../lib'
import { createClaim } from './claimsLib'
import { isLiveLead, isPartner } from './customerLib'
import { securitySettings } from '../security/securitySettingsLib'
import { partnerSettings } from './partnerSettingsLib'
import { forPartner, registerCustomer } from './registrations'
import { nameKey, unrecordedPending, verifiedPartner, verifiedPath } from './verifiedLib'

type Row = Record<string, unknown>
type PartnerCaller = { uid: string; username: string; partnerId: string; partner: Row }

// Read on every call, so a disabled login, a reset password or an archived partner is refused at once, whatever the ID token says.
export async function partnerSession(db: Firestore, request: CallableRequest<unknown>): Promise<PartnerCaller> {
  const token = request.auth?.token
  const uid = request.auth?.uid
  const partnerId = token?.portalPartnerId
  if (!token || !uid || typeof partnerId !== 'string' || !partnerId || 'portalCustomerId' in token || googleBlocked(token)) throw new HttpsError('permission-denied', 'Partner sign-in required')
  const login = (await db.doc(`partner_logins/${uid}`).get()).data()
  const partner = (await db.doc(`crm_partners/${partnerId}`).get()).data()
  if (login?.active !== true || login.partnerId !== partnerId || partner?.status !== 'active' || partner.archived === true || Number(token.auth_time) <= Number(login.sessionsAfter ?? 0)) throw new HttpsError('unauthenticated', 'Sign in again')
  return { uid, username: String(login.username), partnerId, partner }
}

async function requirePartner(db: Firestore, request: CallableRequest<unknown>): Promise<PartnerCaller> {
  const caller = await partnerSession(db, request)
  if (request.auth?.token.mustChangePassword === true) throw new HttpsError('failed-precondition', 'Change your password first')
  return caller
}

const log = (db: Firestore, caller: PartnerCaller, action: 'view' | 'register' | 'claim') =>
  db.collection('partner_access_log').doc().create({ partnerId: caller.partnerId, uid: caller.uid, username: caller.username, action, at: new Date().toISOString(), created: FieldValue.serverTimestamp() })

const masked = (phone: string): string => {
  const digits = phone.replace(/\D/g, '')
  return `${digits.slice(0, 2)}${'x'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-2)}`
}

const labelled = (items: unknown) => new Map((Array.isArray(items) ? (items as Row[]) : []).map(item => [String(item?.id), String(item?.label ?? item?.id)]))
const rowsWhere = async (db: Firestore, name: string, field: string, value: string) =>
  (await db.collection(name).where(field, '==', value).get()).docs.map(doc => ({ ...(doc.data() as Row), id: doc.id }) as Row)

async function channelPartnerData(db: Firestore, caller: PartnerCaller, doc: Row | undefined) {
  const { partnerId, partner } = caller
  const lists = sanitizeLists(doc?.lists)
  const settings = partnerSettings(doc?.partners)
  const unrecorded = await unrecordedPending(db, doc)
  const stages = labelled((await db.doc('shared_documents/lead_settings').get()).data()?.doc?.statuses)
  const visitStages = labelled(lists.visitStatuses)
  const phoneOf = (value: unknown) => (settings.maskPortalPhones ? masked(String(value)) : String(value))

  const registrations = await rowsWhere(db, 'partner_registrations', 'partnerId', partnerId)
  // A lead is shown only while the verified record still gives it to this partner.
  const mine = new Map<string, { customerName: string; stage: string }>()
  for (const row of registrations) {
    const leadId = String(row.leadId ?? '')
    if (!leadId || mine.has(leadId)) continue
    const lead = (await db.doc(`crm_leads/${leadId}`).get()).data()
    if (!lead || !isLiveLead(lead)) continue
    const owner = verifiedPartner(lead, (await db.doc(verifiedPath(leadId)).get()).data(), lists.channelPartners, unrecorded)
    if (isPartner(owner, partnerId, partner)) mine.set(leadId, { customerName: String(row.customerName), stage: stages.get(String(lead.status)) ?? String(lead.status ?? '') })
  }
  const visits: Row[] = []
  for (const [leadId, lead] of mine) {
    for (const visit of await rowsWhere(db, 'crm_visits', 'leadId', leadId)) {
      if (visit.archived !== true) visits.push({ customerName: lead.customerName, when: String(visit.when ?? ''), status: visitStages.get(String(visit.status)) ?? String(visit.status ?? '') })
    }
  }

  // Older commissions can carry the partner's name; it is matched only when no other partner has that name.
  const namesakes = (await rowsWhere(db, 'crm_partners', 'kind', 'cp')).filter(row => nameKey(row.name) === nameKey(partner.name))
  const values = new Set([partnerId, String(partner.listItemId || partnerId), ...(namesakes.length === 1 ? [String(partner.name)] : [])])
  const commissions: Row[] = []
  for (const value of values) {
    for (const row of await rowsWhere(db, 'crm_commissions', 'partnerId', value)) {
      if (row.archived === true) continue
      const booking = row.bookingId ? (await db.doc(`crm_bookings/${String(row.bookingId)}`).get()).data() : undefined
      const deal = booking?.dealId ? (await db.doc(`crm_deals/${String(booking.dealId)}`).get()).data() : undefined
      const customerName = mine.get(String(deal?.leadId ?? ''))?.customerName ?? registrations.find(item => item.leadId === deal?.leadId)?.customerName ?? ''
      commissions.push({ id: row.id, customerName, kind: row.kind, status: row.status, amountPaise: row.accruedPaise, accruedOn: row.accruedOn ?? '', paidOn: row.paidOn ?? '', disputed: row.disputed === true })
    }
  }

  return {
    registrations: registrations.map(row => {
      const owned = mine.get(String(row.leadId ?? ''))
      const registered = row.status === 'registered' || !!owned
      return { id: row.id, customerName: row.customerName, phone: phoneOf(row.phone), project: row.project, submittedAt: row.at, status: registered ? 'registered' : 'already-registered', protectedUntil: registered ? row.protectedUntil : '', stage: owned?.stage ?? '' }
    }),
    visits, commissions,
  }
}

async function agencyData(db: Firestore, partnerId: string) {
  const claims: Row[] = []
  for (const claim of await rowsWhere(db, 'agency_claims', 'partnerId', partnerId)) {
    const bill = claim.billId ? (await db.doc(`crm_bills/${String(claim.billId)}`).get()).data() : undefined
    claims.push({ id: claim.id, kind: claim.kind, invoiceNo: claim.invoiceNo, invoiceDate: claim.invoiceDate, amountPaise: claim.amountPaise, description: claim.description, status: claim.status, reason: claim.reason ?? '', billStatus: bill?.status ?? '', paidPaise: bill?.paidPaise ?? 0 })
  }
  const contracts = (await rowsWhere(db, 'agency_contracts', 'partnerId', partnerId)).map(({ id, title, from, to, amountPaise, terms, status }) => ({ id, title, from, to, amountPaise, terms, status }))
  const targets = (await rowsWhere(db, 'agency_targets', 'partnerId', partnerId)).map(({ month, leads, visits, bookings }) => ({ month, leads, visits, bookings }))
  return { contracts, targets, claims }
}

export const partnerPortalData = onCall(async request => {
  const db = getFirestore()
  const caller = await requirePartner(db, request)
  // Logged first: a view that cannot be logged is not served.
  await log(db, caller, 'view')
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as Row | undefined
  // The portal signs itself out on the same limits as the staff screens.
  const { idleMinutes, maxHours } = securitySettings(doc?.security)
  const head = { partner: { name: caller.partner.name, kind: caller.partner.kind }, security: { idleMinutes, maxHours } }
  if (caller.partner.kind === 'agency') return { ...head, ...(await agencyData(db, caller.partnerId)) }
  return { ...head, ...(await channelPartnerData(db, caller, doc)) }
})

export const partnerPortalRegister = onCall(async request => {
  const db = getFirestore()
  const caller = await requirePartner(db, request)
  await log(db, caller, 'register')
  return forPartner(await registerCustomer(db, caller.partnerId, (request.data ?? {}) as Row, `partner:${caller.username}`))
})

export const partnerPortalClaim = onCall(async request => {
  const db = getFirestore()
  const caller = await requirePartner(db, request)
  await log(db, caller, 'claim')
  return createClaim(db, caller.partnerId, (request.data ?? {}) as Row, `partner:${caller.username}`)
})
