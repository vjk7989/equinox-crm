import './options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { sanitizeLists } from './crm/listsLib'
import { CANCELLED_VISIT_STATUS, isOpenTask, parseStatusRules, planLeadChange, planVisitDone, type Row, type VisitStates } from './crm/leadTriggersLib'

const ALREADY_EXISTS = 6

async function loadRules(db: Firestore) {
  return parseStatusRules((await db.doc('shared_documents/lead_settings').get()).data())
}

async function loadVisitStates(db: Firestore): Promise<VisitStates> {
  const lists = sanitizeLists(((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { lists?: unknown } } | undefined)?.doc?.lists)
  return Object.fromEntries(lists.visitStatuses.map(item => [item.id, item.state]))
}

export const leadStatusTriggers = onDocumentWritten('crm_leads/{leadId}', async event => {
  const before = (event.data?.before.data() as Row | undefined) ?? null
  const after = (event.data?.after.data() as Row | undefined) ?? null
  const db = getFirestore()
  const rules = await loadRules(db)
  const plan = planLeadChange(before, after, event.params.leadId, rules, new Date(event.time))
  if (plan.task) {
    try {
      await db.doc(`crm_tasks/${plan.task.id}`).create({ ...plan.task.data, created: FieldValue.serverTimestamp() })
    } catch (error) {
      if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
    }
  }
  if (!plan.cancelOpenWork) return
  const states = await loadVisitStates(db)
  const [tasks, visits] = await Promise.all([db.collection('crm_tasks').where('leadId', '==', event.params.leadId).get(), db.collection('crm_visits').where('leadId', '==', event.params.leadId).get()])
  const batch = db.batch()
  for (const task of tasks.docs) if (isOpenTask(task.data())) batch.update(task.ref, { status: 'Cancelled' })
  for (const visit of visits.docs) if (states[String(visit.data().status)] === 'open') batch.update(visit.ref, { status: CANCELLED_VISIT_STATUS })
  await batch.commit()
})

export const visitDoneTrigger = onDocumentWritten('crm_visits/{visitId}', async event => {
  const before = (event.data?.before.data() as Row | undefined) ?? null
  const after = (event.data?.after.data() as Row | undefined) ?? null
  const leadId = typeof after?.leadId === 'string' ? after.leadId : ''
  if (!after || !leadId || after.legacy === true) return
  const db = getFirestore()
  const states = await loadVisitStates(db)
  if (states[String(after.status)] !== 'done' || (before && states[String(before.status)] === 'done')) return
  const [leadSnap, siblings, rules] = await Promise.all([db.doc(`crm_leads/${leadId}`).get(), db.collection('crm_visits').where('leadId', '==', leadId).get(), loadRules(db)])
  if (!leadSnap.exists) return
  const otherDone = siblings.docs.filter(visit => visit.id !== event.params.visitId && states[String(visit.data().status)] === 'done').length
  const next = planVisitDone(before, after, states, otherDone, leadSnap.data()?.status, rules)
  if (next) await leadSnap.ref.update({ status: next })
})
