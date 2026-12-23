import './options'
import { FieldValue, getFirestore, type DocumentReference, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { sanitizeLists } from './crm/listsLib'
import { sanitizeScheduling } from './crm/schedulingLib'
import { sanitizeFieldDefs } from './crm/customFieldsLib'
import { isArchivedLead } from './archived'
import { isOwnerEmail, normaliseEmail } from './lib'
import { reassignBody, reassignment } from './crm/assignLib'
import { pinBody, pinChange, planScore, type Row as ScoreRow } from './crm/scoringLib'
import { leadSignals, loadScoring, scoreUpdate } from './rescore'
import { CANCELLED_VISIT_STATUS, REVERT_MARK, planCustomRevert, revertBody, changeBody, isOpenTask, parseStatusRules, planFieldChanges, planFirstSource, planLeadChange, planVisitDone, sanitizeHistory, type Row, type VisitStates } from './crm/leadTriggersLib'

const ALREADY_EXISTS = 6
const ABORTED = 10

async function loadRules(db: Firestore) {
  return parseStatusRules((await db.doc('shared_documents/lead_settings').get()).data())
}

async function loadScheduling(db: Firestore) {
  return sanitizeScheduling(((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { scheduling?: unknown } } | undefined)?.doc?.scheduling)
}

async function loadVisitStates(db: Firestore): Promise<VisitStates> {
  const lists = sanitizeLists(((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { lists?: unknown } } | undefined)?.doc?.lists)
  return Object.fromEntries(lists.visitStatuses.map(item => [item.id, item.state]))
}

// A trigger can run late: what it would put back may have been erased since. An erase after the write it reports leaves a
// newer eraseMark on the lead. False: there was one, or the lead was too busy to tell, and nothing was written. Giving up
// there must not fail the trigger: the work after it matters more than this write.
const unlessErased = (db: Firestore, leadId: string, after: Row | null, write: (tx: Transaction) => void): Promise<boolean> => db.runTransaction(async tx => {
  if ((await tx.get(db.doc(`crm_leads/${leadId}`))).data()?.eraseMark !== after?.eraseMark) return false
  write(tx)
  return true
}).catch((error: unknown) => {
  if ((error as { code?: unknown }).code !== ABORTED) throw error
  console.warn(`leadTriggers: lead ${leadId} was too busy, a history write was skipped`)
  return false
})

// Firestore rules cannot check per-field edit roles, so a change to a custom value the editor may not make is put back here.
async function revertForbiddenCustom(db: Firestore, leadId: string, before: Row | null, after: Row, at: Date, ref: DocumentReference) {
  if (!before || after.updatedBy === REVERT_MARK) return
  const settings = (await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { fields?: unknown } } | undefined
  const defs = sanitizeFieldDefs(settings?.doc?.fields)
  const email = typeof after.updatedBy === 'string' ? normaliseEmail(after.updatedBy) : ''
  const role = !email ? '' : isOwnerEmail(email) ? 'admin' : String((await db.doc(`allowlist/${email}`).get()).data()?.role ?? '')
  // Only plain keys can be addressed as `custom.<key>`; others cannot come from the app's forms.
  const reverts = planCustomRevert(before, after, defs, role).filter(revert => /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(revert.key))
  if (!reverts.length) return
  if (!await unlessErased(db, leadId, after, tx => tx.update(ref, { ...Object.fromEntries(reverts.map(revert => [`custom.${revert.key}`, revert.value === undefined ? FieldValue.delete() : revert.value])), updatedBy: REVERT_MARK }))) return
  for (const revert of reverts) {
    try {
      await unlessErased(db, leadId, after, tx => tx.create(db.doc(`lead_activities/cr-${leadId}-${at.getTime()}-${encodeURIComponent(revert.key).replace(/%/g, '~')}`), {
        lead_id: leadId, at: at.toISOString(), kind: 'system', author_email: REVERT_MARK, author_name: 'System', body: revertBody(revert, role), meta: { revert: true, field: revert.key, by: email || 'unknown' }, edited_at: null,
      }))
    } catch (error) {
      if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
    }
  }
}

async function recordHistory(db: Firestore, leadId: string, before: Row | null, after: Row | null, at: Date, ref: DocumentReference) {
  const stamp = planFirstSource(after, at)
  if (stamp) await unlessErased(db, leadId, after, tx => tx.update(ref, stamp))
  const settings = (await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { history?: unknown } } | undefined
  const by = typeof after?.updatedBy === 'string' && after.updatedBy ? after.updatedBy : 'system'
  for (const change of planFieldChanges(before, after, sanitizeHistory(settings?.doc?.history).trackedFields, by, at)) {
    try {
      await unlessErased(db, leadId, after, tx => tx.create(db.doc(`lead_activities/hc-${leadId}-${at.getTime()}-${encodeURIComponent(change.field).replace(/%/g, '~')}`), {
        lead_id: leadId, at: change.at, kind: 'system', author_email: by, author_name: by, body: changeBody(change), meta: { history: true, field: change.field, from: change.from, to: change.to, by }, edited_at: null,
      }))
    } catch (error) {
      if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
    }
  }
}

export const leadStatusTriggers = onDocumentWritten('crm_leads/{leadId}', async event => {
  const before = (event.data?.before.data() as Row | undefined) ?? null
  const after = (event.data?.after.data() as Row | undefined) ?? null
  const db = getFirestore()
  // Score and logging are secondary: a failure there must never stop the status automation below.
  await scoreAndLog(event).catch(error => console.warn('score/log failed', error))
  if (after && event.data) await revertForbiddenCustom(db, event.params.leadId, before, after, new Date(event.time), event.data.after.ref)
  if (after && event.data) await recordHistory(db, event.params.leadId, before, after, new Date(event.time), event.data.after.ref)
  const rules = await loadRules(db)
  const plan = planLeadChange(before, after, event.params.leadId, rules, new Date(event.time), (await loadScheduling(db)).followUpWindow)
  // Archived leads get no new follow-up tasks.
  if (plan.task && !isArchivedLead(after)) {
    try {
      // The title carries the name as it was; an erase since then means no task. Not a transaction: a busy lead must not lose it.
      if ((await db.doc(`crm_leads/${event.params.leadId}`).get()).data()?.eraseMark === after?.eraseMark) await db.doc(`crm_tasks/${plan.task.id}`).create({ ...plan.task.data, created: FieldValue.serverTimestamp() })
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

async function logOnce(db: Firestore, id: string, leadId: string, at: Date, by: string, body: string, meta: Row) {
  try {
    await db.doc(`lead_activities/${id}`).create({ lead_id: leadId, at: at.toISOString(), kind: 'system', author_email: by, author_name: by, body, meta, edited_at: null })
  } catch (error) {
    if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
  }
}

type LeadEvent = { data?: { before: { data(): unknown }; after: { data(): unknown; ref: { update(data: Row): Promise<unknown> } } }; params: { leadId: string }; time: string }

// Keeps score/scoreBand current, logs a manager's band pin, and logs a manual reassignment with its reason.
// It shares the one lead handler because the lead trigger is registered once per path. The score is always recomputed from the lead and written only when it differs, which ends any loop and corrects a stale write.
async function scoreAndLog(event: LeadEvent) {
  const before = (event.data?.before.data() as Row | undefined) ?? null
  const after = (event.data?.after.data() as Row | undefined) ?? null
  if (!after || !event.data) return
  const db = getFirestore()
  const at = new Date(event.time)
  const leadId = event.params.leadId
  const pin = pinChange(before, after)
  if (pin) await logOnce(db, `sp-${leadId}-${at.getTime()}`, leadId, at, pin.by, pinBody(pin), { scorePin: true, from: pin.from, to: pin.to, by: pin.by })
  const moved = reassignment(before, after)
  if (moved) {
    await logOnce(db, `ra-${leadId}-${at.getTime()}`, leadId, at, moved.by, reassignBody(moved), { reassign: true, from: moved.from, to: moved.to, by: moved.by, reason: moved.reason })
    // The reason belongs to this one change; clearing it keeps a later unrelated reassignment from inheriting it.
    if (after.reassignReason !== undefined) await event.data.after.ref.update({ reassignReason: FieldValue.delete() })
  }
  if (isArchivedLead(after)) return
  const settings = await loadScoring(db)
  if (!settings.enabled) return
  const next = planScore(after as ScoreRow, settings, await leadSignals(db, leadId), at)
  if (next) await event.data.after.ref.update(scoreUpdate(next))
}
