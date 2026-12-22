import '../options'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireActor } from '../hr/auth'
import { sanitizeLists } from '../crm/listsLib'
import { assertMarketing, crmDoc, idOf, text, versionCheck, type Row } from './store'

const day = (value: unknown, label: string): string => {
  const given = text(value, 10)
  // Date rolls 30 February into March, so the day must survive the round trip.
  if (given && (!/^\d{4}-\d{2}-\d{2}$/.test(given) || Number.isNaN(Date.parse(given)) || new Date(given).toISOString().slice(0, 10) !== given)) throw new HttpsError('invalid-argument', `${label} must be a date`)
  return given
}

// Request: { id?, version?, name, channelId, projectId?, agencyId?, startDate?, endDate?, note? }. An id updates that campaign.
export const mktCampaignSave = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const doc = await crmDoc(db)
  const settings = assertMarketing(actor, doc)
  const data = (request.data ?? {}) as Row
  const id = data.id ? idOf(data.id, 'Campaign') : ''
  const fields = {
    name: text(data.name, 120), channelId: text(data.channelId, 40), projectId: text(data.projectId), agencyId: data.agencyId ? idOf(data.agencyId, 'Agency') : '',
    startDate: day(data.startDate, 'Start date'), endDate: day(data.endDate, 'End date'), note: text(data.note, 500),
  }
  if (!fields.name) throw new HttpsError('invalid-argument', 'Give the campaign a name')
  if (fields.startDate && fields.endDate && fields.endDate < fields.startDate) throw new HttpsError('invalid-argument', 'End date is before the start date')
  const ref = id ? db.doc(`mkt_campaigns/${id}`) : db.collection('mkt_campaigns').doc()
  await db.runTransaction(async tx => {
    const before = id ? (await tx.get(ref)).data() : undefined
    if (id) {
      if (!before) throw new HttpsError('not-found', 'Campaign not found')
      versionCheck(before, data.version)
      if (before.archived === true) throw new HttpsError('failed-precondition', 'This campaign is archived')
    }
    // An unchanged choice stays valid after the admin retires it.
    if (fields.channelId !== before?.channelId && !settings.channels.some(item => item.id === fields.channelId && item.active)) throw new HttpsError('invalid-argument', 'Choose an active channel')
    if (fields.projectId && fields.projectId !== before?.projectId && !sanitizeLists(doc.lists).projects.some(item => item.id === fields.projectId && item.active)) throw new HttpsError('invalid-argument', 'Choose an active project')
    if (fields.agencyId && fields.agencyId !== before?.agencyId) {
      const agency = (await tx.get(db.doc(`crm_partners/${fields.agencyId}`))).data()
      if (agency?.kind !== 'agency' || agency.archived === true) throw new HttpsError('invalid-argument', 'Choose an agency')
    }
    if (before) tx.update(ref, { ...fields, version: Number(before.version) + 1, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
    else tx.set(ref, { ...fields, version: 1, archived: false, createdBy: actor.email, created: FieldValue.serverTimestamp() })
  })
  return { id: ref.id }
})

// Request: { id, version }. Campaigns are archived, never deleted.
export const mktCampaignArchive = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  assertMarketing(actor, await crmDoc(db))
  const data = (request.data ?? {}) as Row
  const ref = db.doc(`mkt_campaigns/${idOf(data.id, 'Campaign')}`)
  await db.runTransaction(async tx => {
    const before = (await tx.get(ref)).data()
    if (!before) throw new HttpsError('not-found', 'Campaign not found')
    versionCheck(before, data.version)
    if (before.archived === true) return
    tx.update(ref, { archived: true, version: Number(before.version) + 1, archivedBy: actor.email, archivedAt: FieldValue.serverTimestamp() })
  })
  return { id: ref.id }
})
