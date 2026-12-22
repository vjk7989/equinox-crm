// Scheduled reports by email (R6.3). Who may receive what is decided at each send, not when the schedule is made.
import '../options'
import { createHash } from 'node:crypto'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { requireActor, type Actor } from '../hr/auth'
import { emailKey } from '../mailLib'
import { sanitizeMail } from '../mailSettings'
import { roleMayExport, watermark } from '../security/exportPermitLib'
import { securitySettings } from '../security/securitySettingsLib'
import { goneEmails } from '../tasks/access'
import { istDate, type Block } from './commandLib'
import { accessStamp, logRefusals, staffActor, type ReportRef } from './reportAccess'
import { dueRun, parseSchedule, tablesOf, toCsv, toPdf, type Due, type Schedule } from './reportLib'
import { buildSummary } from './summary'

type Row = Record<string, unknown>
type Stored = Schedule & { createdAt?: number; version?: number }

const crmDoc = async (db: Firestore): Promise<Row> => ((await db.doc('shared_documents/crm_settings').get()).data()?.doc ?? {}) as Row

// Returns '' once queued or already queued, else why nothing was sent.
async function sendTo(db: Firestore, id: string, schedule: Stored, due: Due, email: string, gone: Set<string>, now: Date): Promise<string> {
  const { date } = due
  const key = `report:${id}:${date}:${email}`
  const outbox = db.doc(`mail_outbox/${createHash('sha1').update(key).digest('hex')}`)
  if ((await outbox.get()).exists) return ''
  const at = now.toISOString()
  const actor = await staffActor(db, email, gone)
  if (!actor) {
    await logRefusals(db, { by: email, role: '', at }, id, date, schedule.blocks.map(block => ({ block, rows: 0 })))
    return gone.has(email) ? 'left' : 'no access'
  }
  // A send made just after midnight reports on the date it was due.
  const data = await buildSummary(db, actor, date === istDate(now.getTime()) ? now : new Date(due.at), schedule.blocks) as Row
  const security = securitySettings((await crmDoc(db)).security)
  const all = tablesOf(data)
  const tables = all.filter(table => roleMayExport(security, `report-${table.block}`, actor))
  const rowsOf = (block: Block) => all.filter(table => table.block === block).reduce((sum, table) => sum + table.rows.length, 0)
  const sent = schedule.blocks.filter(block => tables.some(table => table.block === block))
  await logRefusals(db, { by: email, role: actor.role, at }, id, date, schedule.blocks.filter(block => !sent.includes(block)).map(block => ({ block, rows: rowsOf(block) })))
  if (!sent.length) return all.length ? 'role may not export' : 'no access'
  const report: ReportRef = { scheduleId: id, date, blocks: sent, access: await accessStamp(db, actor, sent) }

  const heading = `${schedule.name}, ${date}${data.capped ? ' (partial totals)' : ''}`
  const footer = watermark('', email, now)
  const file = schedule.format === 'pdf' ? await toPdf(heading, tables, footer) : toCsv(heading, tables, footer)
  const contentType = schedule.format === 'pdf' ? 'application/pdf' : 'text/csv'
  const path = `report_files/${id}/${date}/${emailKey(email)}.${schedule.format}`
  await getStorage().bucket().file(path).save(file, { contentType })
  const logs = sent.map(block => ({ ref: db.collection('export_log').doc(), entry: { by: email, role: actor.role, dataset: `report-${block}`, rows: rowsOf(block), at, permitted: true } }))
  await db.runTransaction(async tx => {
    if ((await tx.get(outbox)).exists) return
    tx.set(outbox, {
      leadId: '', staff: true, to: email, category: 'utility', subject: heading, body: `Your scheduled report "${schedule.name}" is attached.`, context: {},
      attachment: { path, filename: `${schedule.name.replace(/[^\w -]+/g, '').trim() || 'report'} ${date}.${schedule.format}`, contentType },
      report, dedupeKey: key, status: 'queued', sendAfter: 0, createdAt: at,
    })
    for (const log of logs) tx.set(log.ref, log.entry)
  })
  return ''
}

export async function runReports(db: Firestore, now = new Date()): Promise<void> {
  // With email off nothing is built, so it can still go later the same day.
  if (!sanitizeMail((await crmDoc(db)).mail).enabled) return
  const found = await db.collection('report_schedules').where('enabled', '==', true).get()
  const runs = found.docs.flatMap(doc => {
    const schedule = doc.data() as Stored
    const due = dueRun(schedule, now.getTime())
    return due ? [{ id: doc.id, schedule, due }] : []
  })
  if (!runs.length) return
  const gone = await goneEmails(db)
  for (const { id, schedule, due } of runs) {
    const run = db.doc(`report_runs/${id}_${due.date}`)
    if ((await run.get()).exists) continue
    const skipped: { email: string; reason: string }[] = []
    let failed = false
    for (const email of schedule.recipients) {
      try {
        const reason = await sendTo(db, id, schedule, due, email, gone, now)
        if (reason) skipped.push({ email, reason })
      } catch (error) {
        failed = true
        console.error('report failed', id, error)
      }
    }
    // A failure leaves no run record, so the next tick tries again; the mail ids stop a second send.
    if (!failed) await run.set({ scheduleId: id, date: due.date, at: now.toISOString(), skipped })
  }
}

const LAST_RUNS = 5

async function requireAdmin(db: Firestore, request: CallableRequest<unknown>): Promise<Actor> {
  const actor = await requireActor(db, request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Only the admin manages scheduled reports')
  return actor
}

// Request: the Schedule fields, with { id, version } to change one. `enabled: false` stops it.
export const reportScheduleSave = onCall(async request => {
  const db = getFirestore()
  const actor = await requireAdmin(db, request)
  const schedule = parseSchedule(request.data)
  const id = String((request.data as Row | null)?.id ?? '')
  if (id && !/^[\w-]{1,100}$/.test(id)) throw new HttpsError('invalid-argument', 'Schedule is not valid')
  const ref = id ? db.doc(`report_schedules/${id}`) : db.collection('report_schedules').doc()
  return db.runTransaction(async tx => {
    const before = id ? (await tx.get(ref)).data() as Stored | undefined : undefined
    if (id && !before) throw new HttpsError('not-found', 'Schedule not found')
    // The whole schedule is written, so a save from an old screen would undo someone's edits.
    if (before && Number((request.data as Row).version ?? 0) !== (before.version ?? 0)) throw new HttpsError('aborted', 'This report was changed by someone else. Reload and try again.')
    const version = (before?.version ?? 0) + 1
    tx.set(ref, { ...schedule, version, createdAt: before?.createdAt ?? Date.now(), updatedBy: actor.email, updatedAt: Date.now() })
    return { id: ref.id, version }
  })
})

export const reportScheduleList = onCall(async request => {
  const db = getFirestore()
  await requireAdmin(db, request)
  const found = await db.collection('report_schedules').get()
  // ponytail: reads every run of a schedule (one a day at most); add an index and a limit if that gets slow.
  const schedules = await Promise.all(found.docs.map(async doc => {
    const runs = (await db.collection('report_runs').where('scheduleId', '==', doc.id).get()).docs.map(run => run.data() as { date: string; at: string; skipped: { email: string; reason: string }[] })
    const last = runs.sort((a, b) => b.date.localeCompare(a.date)).slice(0, LAST_RUNS).map(({ date, at, skipped }) => ({ date, at, skipped }))
    return { ...doc.data(), id: doc.id, runs: last }
  }))
  return { schedules }
})

export const reportsDue = onSchedule({ schedule: 'every 15 minutes', timeZone: 'Asia/Kolkata', concurrency: 1, maxInstances: 1, timeoutSeconds: 540, memory: '512MiB', retryCount: 0 }, async () => {
  await runReports(getFirestore())
})
