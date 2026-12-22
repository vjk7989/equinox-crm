import '../options'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireActor } from '../hr/auth'
import { istToday } from '../crm/receiptLib'
import { sanitizeTaskSettings } from './taskSettingsLib'
import { MAX_REVISIONS, daySpan, isDay, MAX_RANGE_DAYS, MAX_TEXT, mayFile, reportsOf, textOf } from './workReportLib'

type Row = Record<string, unknown>

// Request: { date?, done, pending?, version? }. One report per person per day, always the caller's own.
// Saving again replaces the text; earlier text is kept in revisions[].
export const workReportSave = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const today = istToday()
  const date = data.date === undefined || data.date === '' ? today : data.date
  const stored = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { tasks?: unknown } | undefined
  const { reportDaysBack } = sanitizeTaskSettings(stored?.tasks)
  if (!isDay(date) || !mayFile(date, today, reportDaysBack)) throw new HttpsError('invalid-argument', reportDaysBack ? `A report can be filed for today or the ${reportDaysBack} days before` : 'A report can be filed for today only')
  const done = textOf(data.done)
  const pending = textOf(data.pending)
  if (!done) throw new HttpsError('invalid-argument', 'Say what you did')
  if (done.length > MAX_TEXT || pending.length > MAX_TEXT) throw new HttpsError('invalid-argument', `Each part can be up to ${MAX_TEXT} characters`)
  const ref = db.doc(`work_reports/${actor.email}_${date}`)
  await db.runTransaction(async tx => {
    const before = (await tx.get(ref)).data()
    const at = new Date().toISOString()
    if (!before) return void tx.set(ref, { email: actor.email, date, done, pending, version: 1, submittedAt: at, updatedAt: at, revisions: [], created: FieldValue.serverTimestamp() })
    if (before.version !== data.version) throw new HttpsError('aborted', 'This report was changed elsewhere. Reload and try again.')
    const revisions = [...(before.revisions as unknown[]), { at: before.updatedAt, done: before.done, pending: before.pending }]
    const droppedRevisions = Number(before.droppedRevisions ?? 0) + Math.max(0, revisions.length - MAX_REVISIONS)
    tx.update(ref, { done, pending, version: Number(before.version) + 1, updatedAt: at, revisions: revisions.slice(-MAX_REVISIONS), droppedRevisions })
  })
  return { id: ref.id }
})

// Request: { from, to, email?, team? }. Admins read everyone; anyone else reads their own and their direct reports'.
// email narrows to one person, team to a manager and the people reporting to them.
export const workReportList = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const { from, to } = data
  if (!isDay(from) || !isDay(to) || daySpan(from, to) < 1 || daySpan(from, to) > MAX_RANGE_DAYS) throw new HttpsError('invalid-argument', `Choose a range of 1 to ${MAX_RANGE_DAYS} days`)
  const email = textOf(data.email).toLowerCase()
  const team = textOf(data.team).toLowerCase()
  const employees = (await db.collection('hr_employees').get()).docs.map(doc => doc.data())
  const own = new Set([actor.email, ...reportsOf(employees, actor.email)])
  const may = (who: string) => actor.isAdmin || own.has(who)
  if ((email && !may(email)) || (team && !actor.isAdmin && team !== actor.email)) throw new HttpsError('permission-denied', 'You can only read your own and your team’s reports')
  const members = team ? new Set([team, ...reportsOf(employees, team)]) : null
  const found = await db.collection('work_reports').where('date', '>=', from).where('date', '<=', to).get()
  const reports = found.docs.map(doc => ({ id: doc.id, data: doc.data() }))
    .filter(({ data: report }) => may(String(report.email)) && (!email || report.email === email) && (!members || members.has(String(report.email))))
    .map(({ id, data: report }) => ({ id, email: String(report.email), date: String(report.date), done: String(report.done), pending: String(report.pending), version: Number(report.version), submittedAt: String(report.submittedAt), updatedAt: String(report.updatedAt), edits: Number(report.version) - 1, droppedRevisions: Number(report.droppedRevisions ?? 0), revisions: report.revisions ?? [] }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.email.localeCompare(b.email))
  // team tells the page whether to offer person and team filters.
  return { reports, team: [...own].filter(who => who !== actor.email).sort() }
})
