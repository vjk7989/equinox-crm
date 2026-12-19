import './options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { isArchivedLead } from './archived'
import { sanitizeLists } from './crm/listsLib'
import { SCORE_MARK, isConnectedCall, planScore, sanitizeScoring, type Row, type ScoreSignals, type ScoringSettings } from './crm/scoringLib'

const PAGE = 400
const BATCH = 400

export async function loadScoring(db: Firestore): Promise<ScoringSettings> {
  return sanitizeScoring(((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { scoring?: unknown } } | undefined)?.doc?.scoring)
}

async function doneVisitStatuses(db: Firestore): Promise<Set<string>> {
  const lists = sanitizeLists(((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { lists?: unknown } } | undefined)?.doc?.lists)
  return new Set(lists.visitStatuses.filter(item => item.state === 'done').map(item => item.id))
}

// Counts for one lead: finished site visits and answered calls.
export async function leadSignals(db: Firestore, leadId: string): Promise<ScoreSignals> {
  const [done, visits, calls] = await Promise.all([doneVisitStatuses(db), db.collection('crm_visits').where('leadId', '==', leadId).get(), db.collection('lead_activities').where('lead_id', '==', leadId).where('kind', '==', 'call').get()])
  return { visitsDone: visits.docs.filter(item => done.has(String(item.data().status))).length, callsConnected: calls.docs.filter(item => isConnectedCall(item.data())).length }
}

export const scoreUpdate = (next: { score: number; scoreBand: string }) => ({ ...next, scoreAt: FieldValue.serverTimestamp(), updatedBy: SCORE_MARK })

// Decay is the only thing that changes a lead nobody touches, so every night all live leads are scored again; unchanged ones are not written.
export const nightlyRescore = onSchedule({ schedule: 'every day 02:30', timeZone: 'Asia/Kolkata', retryCount: 0, timeoutSeconds: 540 }, async () => {
  const db = getFirestore()
  const settings = await loadScoring(db)
  if (!settings.enabled) return
  const [done, visits, calls] = await Promise.all([doneVisitStatuses(db), db.collection('crm_visits').get(), db.collection('lead_activities').where('kind', '==', 'call').get()])
  const signals = new Map<string, ScoreSignals>()
  const bucket = (id: unknown) => {
    const key = String(id ?? '')
    if (!signals.has(key)) signals.set(key, { visitsDone: 0, callsConnected: 0 })
    return signals.get(key)!
  }
  for (const visit of visits.docs) if (done.has(String(visit.data().status))) bucket(visit.data().leadId).visitsDone++
  for (const call of calls.docs) if (isConnectedCall(call.data() as Row)) bucket(call.data().lead_id).callsConnected++
  const now = new Date()
  let last: FirebaseFirestore.QueryDocumentSnapshot | undefined
  for (;;) {
    let query = db.collection('crm_leads').orderBy('__name__').limit(PAGE)
    if (last) query = query.startAfter(last)
    const page = await query.get()
    if (page.empty) return
    last = page.docs[page.docs.length - 1]
    let batch = db.batch()
    let pending = 0
    for (const lead of page.docs) {
      const data = lead.data() as Row
      if (isArchivedLead(data)) continue
      const next = planScore(data, settings, signals.get(lead.id) ?? { visitsDone: 0, callsConnected: 0 }, now)
      if (!next) continue
      batch.update(lead.ref, scoreUpdate(next))
      if (++pending >= BATCH) {
        await batch.commit()
        batch = db.batch()
        pending = 0
      }
    }
    if (pending) await batch.commit()
  }
})
