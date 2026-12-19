import './options'
import { randomUUID } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { isArchivedLead } from './archived'
import {
  entryIdFor, firstDoneStatus, istDate, istTime, leadNote, parseCheckin, phoneKeyOf, planLeadCreate, planLeadUpdate, planPartner, planVisit, withSuffix,
  type CheckinValue, type PlanContext, type Row,
} from './crm/greCheckinLib'
import { resolveGreOptions, type GreListsInput } from './crm/greLib'
import { registrationEntry } from './leadIntake'
import { loadDeskContext, requireDesk, type DeskContext } from './greDesk'

const MAX_ENTRY_ATTEMPTS = 5
const CLIENT_REF = /^[A-Za-z0-9_-]{8,100}$/
const JPEG_MAGIC = [0xff, 0xd8, 0xff]

export type SubmitResult = { entryId: string; slNo: number; categoryLabel: string; hostName: string; refreshment: string; leadOutcome: 'created' | 'existing' | 'none' }
export type SubmitDeps = { db: Firestore; save: (path: string, data: Buffer) => Promise<void>; now?: Date }

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const tail = () => randomUUID().replace(/-/g, '').slice(0, 10)
const portraitPath = (entryId: string) => `gre-portraits/${entryId}/portrait.jpg`

const SCALARS = ['name', 'mobile', 'altMobile', 'email', 'organisation', 'profession', 'location', 'residenceStatus', 'purpose', 'budget', 'possession', 'villaType', 'configuration', 'plotSize', 'facing', 'loan', 'source', 'temperature', 'refreshment', 'remarks', 'followUp'] as const

// The register row. cp check-ins keep the partner's office as `location`, as the original sheet did.
function checkinDoc(value: CheckinValue, meta: { entryId: string; slNo: number; nowIso: string; now: Date; deskEmail: string; clientRef: string; visitType: string; photoStatus: string }): Row {
  const doc: Row = {
    entryId: meta.entryId, slNo: meta.slNo, category: value.category, createdAt: FieldValue.serverTimestamp(), date: istDate(meta.now), time: istTime(meta.now),
    deskEmail: meta.deskEmail, clientRef: meta.clientRef,
  }
  for (const key of SCALARS) doc[key] = value[key]
  if (value.category === 'cp') {
    doc.location = value.officeLocation
    doc.partner = { company: value.company, officeLocation: value.officeLocation, rera: value.rera, cpCategory: value.cpCategory, teamSize: value.teamSize, focus: value.focus, empanelment: value.empanelment, cpStatus: value.cpStatus }
  }
  if (value.category === 'cpCustomer') doc.cp = { name: value.cpName, company: value.cpCompany, mobile: value.cpMobile, leadRegDate: value.leadRegDate }
  doc.visitType = meta.visitType
  doc.deskVisitType = value.deskVisitType
  doc.host = value.host
  if (value.appointmentBy) doc.appointmentBy = value.appointmentBy
  if (value.groupCreatedBy) doc.groupCreatedBy = value.groupCreatedBy
  doc.consent = { given: true, at: meta.nowIso }
  doc.photo = { status: meta.photoStatus, ...(meta.photoStatus === 'taken' ? { path: portraitPath(meta.entryId) } : {}) }
  return doc
}

const createdMs = (value: unknown): number => {
  if (typeof value === 'number') return value
  if (typeof value === 'string') return Date.parse(value) || 0
  if (isRecord(value) && typeof value.toMillis === 'function') return (value.toMillis as () => number)()
  return 0
}

// Two live leads can share a phone: the most recently created wins, then the lower id, so the choice is stable.
const activeLead = (docs: { id: string; data: () => unknown }[]): Row | null => {
  const live = docs.map((item): Row => ({ ...(item.data() as Row), id: item.id })).filter(item => !isArchivedLead(item))
  live.sort((a, b) => createdMs(b.created) - createdMs(a.created) || String(a.id).localeCompare(String(b.id)))
  return live[0] ?? null
}

export async function runCheckin(deps: SubmitDeps, actor: { email: string }, ctx: DeskContext, raw: unknown): Promise<SubmitResult> {
  const { db } = deps
  const data = isRecord(raw) ? raw : {}
  const clientRef = text(data.clientRef)
  if (!CLIENT_REF.test(clientRef)) throw new HttpsError('invalid-argument', 'Missing check-in reference')
  const { gre, lists } = ctx
  const options = resolveGreOptions(gre, lists as unknown as GreListsInput, ctx.villaTypes)

  // A CP customer's partner details can come from the lead the partner registered, so the CP mobile is optional when that lead exists.
  let registered: Row | null = null
  if (data.category === 'cpCustomer' && isRecord(data.fields)) {
    const key = phoneKeyOf(text(data.fields.mobile))
    if (key.length === 10) registered = activeLead((await db.collection('crm_leads').where('phoneKey', '==', key).get()).docs)
  }
  const registeredPhone = registered ? text(registered.cpPhone) : ''
  const parsed = parseCheckin(data, gre, options, ctx.hosts, ctx.phoneLength, { cpMobileOptional: registeredPhone !== '' })
  if ('error' in parsed) throw new HttpsError('invalid-argument', parsed.error)
  const value = parsed.value
  if (registered) {
    if (!value.cpMobile) value.cpMobile = registeredPhone.replace(/\D/g, '').slice(-ctx.phoneLength)
  }
  const visitsNeeded = value.category !== 'cp'
  const doneStatus = visitsNeeded ? firstDoneStatus((lists as unknown as Row).visitStatuses) : null
  if (visitsNeeded && !doneStatus) throw new HttpsError('failed-precondition', 'No completed visit status is set up in the CRM lists')

  const now = deps.now ?? new Date()
  const nowIso = now.toISOString()
  // Only when the desk showed the box, and only ever turns WhatsApp opt-in on; an unticked box says nothing about an earlier opt-in.
  const waOptIn = gre.waOptIn.show && isRecord(data.fields) && data.fields.waOptIn === true
  const optInStamp = { waOptIn: true, waOptInAt: nowIso, waOptInSource: 'gre_desk' }
  const phoneKey = phoneKeyOf(value.mobile)
  const leadId = 'L-GRE-' + tail()
  const visitId = 'V-GRE-' + tail()
  const photoStatus = value.photo.data ? 'taken' : value.photo.declined ? 'declined' : 'not-permitted'
  const baseId = entryIdFor(value.category, now)
  const categoryLabel = gre.categories[value.category].label

  const out = await db.runTransaction(async tx => {
    const requestRef = db.doc(`gre_requests/${clientRef}`)
    const earlier = await tx.get(requestRef)
    if (earlier.exists) {
      const stored = earlier.data() as Row
      if (stored.deskEmail !== actor.email) throw new HttpsError('already-exists', 'That check-in reference is already used')
      return { result: stored.result as SubmitResult, replayed: true, entryId: text(stored.entryId) }
    }
    const counterRef = db.doc(`gre_counters/${value.category}`)
    const counter = await tx.get(counterRef)
    const slNo = Number((counter.data() as Row | undefined)?.next) || 1
    let entryId = baseId
    let free = false
    for (let attempt = 1; attempt <= MAX_ENTRY_ATTEMPTS && !free; attempt++) {
      entryId = withSuffix(baseId, attempt)
      free = !(await tx.get(db.doc(`gre_checkins/${entryId}`))).exists
    }
    if (!free) throw new HttpsError('aborted', 'Could not allocate an entry id, please try again')

    const priorCheckins = await tx.get(db.collection('gre_checkins').where('mobile', '==', value.mobile).limit(1))
    const lead = visitsNeeded ? activeLead((await tx.get(db.collection('crm_leads').where('phoneKey', '==', phoneKey))).docs) : null
    const doneVisits = lead ? (await tx.get(db.collection('crm_visits').where('leadId', '==', lead.id))).docs.filter(item => (item.data() as Row).status === doneStatus).length : 0
    const partnerPlanKey = value.category === 'cp' ? phoneKey : phoneKeyOf(value.cpMobile)
    const partnerSnap = value.category !== 'direct' && partnerPlanKey ? await tx.get(db.doc(`crm_channel_partners/${partnerPlanKey}`)) : null
    const partnerDoc = partnerSnap?.exists ? (partnerSnap.data() as Row) : null

    const returning = !priorCheckins.empty || doneVisits > 0 || (value.category === 'cp' && Number(partnerDoc?.visitCount) > 0)
    const visitType = returning ? 'Revisit' : 'Fresh Visit'
    const plan: PlanContext = { today: istDate(now), nowIso, project: ctx.defaultProject, defaultConfig: options.configuration[0] ?? '', revisit: returning }
    const doc = checkinDoc(value, { entryId, slNo, nowIso, now, deskEmail: actor.email, clientRef, visitType, photoStatus })
    const execEmail = lead ? text(lead.execEmail).toLowerCase() : value.host.email
    let leadOutcome: SubmitResult['leadOutcome'] = 'none'
    let linkedLead = ''
    const notify = (email: string, title: string, leadRef = '') => {
      if (!email) return
      tx.set(db.doc(`notifications/gre-${entryId}-${email}`), { toEmail: email, kind: 'gre_checkin', ...(leadRef ? { leadId: leadRef } : {}), title, at: nowIso, read: false })
    }
    const activity = (id: string, body: string) => tx.create(db.collection('lead_activities').doc(), {
      lead_id: id, at: nowIso, kind: 'note', author_email: actor.email, author_name: 'GRE desk', body, meta: { gre: true, entryId }, edited_at: null,
    })

    if (visitsNeeded) {
      let leadName = value.name
      if (lead) {
        leadOutcome = 'existing'
        linkedLead = String(lead.id)
        leadName = text(lead.name) || value.name
        tx.update(db.doc(`crm_leads/${linkedLead}`), { ...planLeadUpdate(lead, value, plan), ...(waOptIn && lead.waOptIn !== true ? optInStamp : {}), registrations: FieldValue.arrayUnion(registrationEntry(nowIso, 'GRE desk', '', value.category)) })
        const title = `${leadName} checked in at the GRE desk (host ${value.host.name})`
        if (execEmail && execEmail !== value.host.email) notify(execEmail, title, linkedLead)
        notify(value.host.email, title, linkedLead)
      } else {
        leadOutcome = 'created'
        linkedLead = leadId
        tx.create(db.doc(`crm_leads/${leadId}`), { id: leadId, ...planLeadCreate(value, plan), ...(waOptIn ? optInStamp : {}), created: FieldValue.serverTimestamp() })
      }
      tx.create(db.doc(`crm_visits/${visitId}`), { id: visitId, ...planVisit(doneStatus as string, value, { leadId: linkedLead, leadName, project: plan.project, nowIso, deskEmail: actor.email }) })
      activity(linkedLead, leadNote(value, gre, entryId))
      doc.leadId = linkedLead
      doc.visitId = visitId
    } else {
      notify(value.host.email, `Channel partner ${value.name} checked in at the GRE desk`)
    }
    const partner = planPartner(partnerDoc, value, (ctx.lists.channelPartners ?? []).filter(item => item.active).map(item => item.label), { nowIso, entryId })
    if (partner) {
      tx.set(db.doc(`crm_channel_partners/${partner.id}`), partner.data, { merge: true })
      doc.partnerId = partner.id
    }
    doc.leadOutcome = leadOutcome
    doc.execEmail = execEmail

    const result: SubmitResult = { entryId, slNo, categoryLabel, hostName: value.host.name, refreshment: value.refreshment, leadOutcome }
    tx.create(db.doc(`gre_checkins/${entryId}`), doc)
    tx.set(counterRef, { next: slNo + 1 })
    tx.create(requestRef, { entryId, result, at: nowIso, deskEmail: actor.email })
    return { result, replayed: false, entryId }
  })

  if (!out.replayed && photoStatus === 'taken') {
    try {
      const bytes = Buffer.from(value.photo.data.slice(value.photo.data.indexOf(',') + 1), 'base64')
      if (!JPEG_MAGIC.every((byte, index) => bytes[index] === byte)) throw new Error('Not a JPEG')
      await deps.save(portraitPath(out.entryId), bytes)
    } catch (error) {
      console.error('greSubmit: portrait upload failed', out.entryId, error)
      await db.doc(`gre_checkins/${out.entryId}`).update({ 'photo.status': 'upload-failed', 'photo.path': FieldValue.delete() }).catch(() => undefined)
    }
  }
  return out.result
}

export const greSubmit = onCall(async request => {
  const db = getFirestore()
  const actor = await requireDesk(db, request)
  const ctx = await loadDeskContext(db)
  if (!ctx.gre.permissions.checkIn) throw new HttpsError('permission-denied', 'Check-in is disabled by admin')
  return runCheckin({ db, save: (path, bytes) => getStorage().bucket().file(path).save(bytes, { contentType: 'image/jpeg' }) }, actor, ctx, request.data)
})
