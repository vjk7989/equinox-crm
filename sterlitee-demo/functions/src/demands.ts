import './options'
import { createHash } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { ledgerRowOf } from './crm/approvalsLib'
import { dueReminders, planDemand, type DemandRow } from './crm/demandLib'
import { bookingPaths, runReads, type RunReads } from './lapsed'
import { entityOfProject } from './crm/entityLib'
import { formatDateIst } from './crm/documentLib'
import { pdfRupees } from './crm/moneyLib'
import { istToday } from './crm/receiptLib'
import { requireActor } from './hr/auth'
import { nextNumber } from './numbering'
import { owedPaise, snapshotTax, type TaxSnapshot } from './crm/taxSnapshot'
import { idOf, issueDocumentPdf, loadCollectionSettings, mayDo, unitTag, type CollectionSettings } from './receipts'
import { blankContext } from './waTriggerLib'

type Row = Record<string, unknown>
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
// Both parts are encoded as numberingLib.counterId does, so 'a_b'+'c' and 'a'+'b_c' cannot share an id.
const certId = (projectId: string, rowKey: string) => `milestone_certs/${[projectId, rowKey].map(part => encodeURIComponent(part).replace(/_/g, '%5F')).join('_')}`
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

// milestone_certs/{project}_{key} is written only here. A row whose key needs certification gets no demand without it.
export const certifyMilestone = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadCollectionSettings(db)
  if (!mayDo(actor.role, 'certify', settings)) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as Row
  const projectId = idOf(data.projectId, 'Project')
  const rowKey = idOf(data.rowKey, 'Milestone')
  const ref = db.doc(certId(projectId, rowKey))
  return db.runTransaction(async tx => {
    if ((await tx.get(ref)).exists) return { id: ref.id, already: true }
    tx.set(ref, { projectId, rowKey, certifiedBy: actor.email, certifiedAt: Date.now(), note: text(data.note, 500), archived: false })
    return { id: ref.id, already: false }
  })
})

// Opens a numbered demand for one booking and due date, then renders the letter. A failed letter leaves the demand to be retried by the reminder pass.
async function openDemand(db: Firestore, reads: RunReads, group: { bookingId: string; dueOn: string; rows: { id: string; row: Row; balancePaise: number }[] }, settings: CollectionSettings, now: number): Promise<string> {
  const { bookingId, dueOn, rows } = group
  const projectId = text(rows[0].row.projectId, 200)
  const entity = entityOfProject(settings, projectId)
  const tax = snapshotTax('demand', rows.map(item => ({ rowId: item.id, amountPaise: item.balancePaise })), rows.map(item => ({ id: item.id, data: item.row })), settings.finance, settings.taxableCharges)
  // The demand asks for what the customer owes: the balances plus any GST added on top.
  const amountPaise = tax.grossPaise ?? rows.reduce((sum, item) => sum + item.balancePaise, 0)
  const bookingData = (await reads.get(`crm_bookings/${bookingId}`)).data() ?? {}
  const execEmail = bookingData.execEmail ?? null
  const ref = db.collection('crm_demands').doc()
  const number = await db.runTransaction(async tx => {
    const made = await nextNumber(tx, entity, 'demand', istToday(now), projectId || undefined)
    tx.set(ref, {
      number: made, bookingId, customerId: rows[0].row.customerId ?? null, execEmail, entityId: entity.id, projectId, ...unitTag(bookingData), paymentIds: rows.map(item => item.id), amountPaise, tax, dueOn,
      documentId: null, pdfPath: null, reminders: [], status: 'open', createdAt: now, archived: false,
    })
    return made
  })
  await attachLetter(db, reads, ref.id, settings)
  return number
}

async function attachLetter(db: Firestore, reads: RunReads, demandId: string, settings: CollectionSettings): Promise<string | null> {
  const demandRef = db.doc(`crm_demands/${demandId}`)
  const demand = (await demandRef.get()).data() as Row
  const booking = await reads.get(`crm_bookings/${String(demand.bookingId)}`)
  const tax = demand.tax as TaxSnapshot | undefined
  try {
    const document = await issueDocumentPdf(db, {
      kind: 'demand', booking: { ...(booking.data() ?? {}), id: String(demand.bookingId) }, projectId: String(demand.projectId ?? ''), settings, by: 'system:demand',
      context: { demand: { number: String(demand.number), amountPaise: Number(demand.amountPaise), dueOn: String(demand.dueOn), ...(tax ? { gstPaise: tax.cgst + tax.sgst + tax.igst } : {}) } },
    })
    await demandRef.update({ documentId: document.documentId, pdfPath: document.pdfPath })
    return document.pdfPath
  } catch (error) {
    console.error('demand letter failed', demandId, error)
    return null
  }
}

// Rows due within the longest "before" reminder are demanded: the first reminder then has a letter to attach.
export async function createDemands(db: Firestore, settings: CollectionSettings, now = Date.now(), reads = runReads(db)): Promise<number> {
  const today = istToday(now)
  const horizon = addDays(today, Math.max(0, ...settings.bookings.reminders.before))
  const open = (await db.collection('crm_payments').where('status', 'in', ['Due', 'Partial', 'Overdue']).get()).docs
    .filter(doc => typeof doc.data().bookingId === 'string' && doc.data().bookingId && doc.data().archived !== true)
    .filter(doc => String(doc.data().due ?? '').slice(0, 10) <= horizon && String(doc.data().due ?? '') !== '')
  const demanded = new Set<string>()
  for (const demand of (await db.collection('crm_demands').where('status', '==', 'open').get()).docs) for (const id of (demand.data().paymentIds ?? []) as string[]) demanded.add(id)
  const byId = new Map<string, { row: Row; ledgerBalance: number }>()
  const rows: DemandRow[] = []
  const certified: string[] = []
  const certOf = (row: Row) => (text(row.rowKey, 200) && text(row.projectId, 200) ? certId(text(row.projectId, 200), text(row.rowKey, 200)) : '')
  await reads.prime([...bookingPaths(open.map(doc => doc.data())), ...open.map(doc => certOf(doc.data() as Row)).filter(Boolean)])
  for (const doc of open) {
    const row = doc.data() as Row
    if (await reads.lapsed(row)) continue
    const ledger = ledgerRowOf(doc.id, row)
    const balancePaise = Math.max(0, ledger.amountPaise - (ledger.paidPaise ?? 0))
    const key = text(row.rowKey, 200)
    const needsCertification = row.needsCertification === true || (key !== '' && settings.bookings.rowNeedsCertification[key] === true)
    if (needsCertification && certOf(row) && (await reads.get(certOf(row))).exists) certified.push(doc.id)
    byId.set(doc.id, { row, ledgerBalance: balancePaise })
    rows.push({ id: doc.id, balancePaise, needsCertification })
  }
  const groups = new Map<string, { bookingId: string; dueOn: string; rows: { id: string; row: Row; balancePaise: number }[] }>()
  for (const { id } of planDemand(rows, certified, demanded).eligible) {
    const { row, ledgerBalance } = byId.get(id) as { row: Row; ledgerBalance: number }
    const dueOn = String(row.due).slice(0, 10)
    const key = `${String(row.bookingId)}|${dueOn}`
    const group = groups.get(key) ?? { bookingId: String(row.bookingId), dueOn, rows: [] }
    group.rows.push({ id, row, balancePaise: ledgerBalance })
    groups.set(key, group)
  }
  for (const group of groups.values()) await openDemand(db, reads, group, settings, now)
  return groups.size
}

const sha = (value: string) => createHash('sha1').update(value).digest('hex')

// One mail per offset. Reminders that fell due while nothing ran are marked sent without mailing; only the latest goes out.
// A demand whose rows are all paid or cancelled, or whose booking is cancelled or archived, is closed and sends nothing more.
export async function sendReminders(db: Firestore, settings: CollectionSettings, now = Date.now(), reads = runReads(db)): Promise<number> {
  const today = istToday(now)
  let queued = 0
  // Asked afresh, not from the run's reads: a booking may have been cancelled while the letters were made.
  const bookings = db.collection('crm_bookings')
  const [cancelled, archived] = await Promise.all([bookings.where('status', '==', 'cancelled').get(), bookings.where('archived', '==', true).get()])
  const lapsed = new Set([...cancelled.docs, ...archived.docs].map(doc => doc.id))
  for (const doc of (await db.collection('crm_demands').where('status', '==', 'open').get()).docs) {
    const demand = doc.data() as Row
    const paymentIds = (demand.paymentIds ?? []) as string[]
    const rows = await Promise.all(paymentIds.map(id => db.doc(`crm_payments/${id}`).get()))
    // GST included, as the demand itself: what is left of it after what has been paid since.
    const outstanding = Math.min(Number(demand.amountPaise) || 0, rows.reduce((sum, row) => sum + (row.exists ? owedPaise({ ...row.data(), id: row.id }, settings.finance, settings.taxableCharges) : 0), 0))
    if (outstanding <= 0) {
      const dropped = rows.length > 0 && rows.every(row => row.data()?.status === 'Cancelled')
      await db.doc(`crm_demands/${doc.id}`).update(dropped ? { status: 'cancelled', closedReason: 'Instalment cancelled', closedAt: now } : { status: 'paid', paidAt: now })
      continue
    }
    if (lapsed.has(String(demand.bookingId))) {
      await db.doc(`crm_demands/${doc.id}`).update({ status: 'cancelled', closedReason: 'Booking cancelled', closedAt: now })
      continue
    }
    const sent = (demand.reminders ?? []) as string[]
    const due = dueReminders(doc.id, String(demand.dueOn), settings.bookings.reminders, today, sent)
    if (!due.length) continue
    const send = due[due.length - 1]
    let pdfPath = typeof demand.pdfPath === 'string' ? demand.pdfPath : null
    if (!pdfPath) pdfPath = await attachLetter(db, reads, doc.id, settings)
    const customer = (await db.doc(`crm_customers/${String(demand.customerId ?? '-')}`).get()).data()
    const applicants = (customer?.applicants ?? []) as { name?: string; email?: string }[]
    const to = text(applicants.find(item => text(item.email, 254))?.email, 254).toLowerCase()
    const skipOnly = due.slice(0, -1).map(item => item.key)
    if (!pdfPath || !to) {
      // Nothing to attach or nobody to write to: leave the reminder for the next run rather than lose it.
      if (skipOnly.length) await db.doc(`crm_demands/${doc.id}`).update({ reminders: FieldValue.arrayUnion(...skipOnly) })
      continue
    }
    const name = text(applicants[0]?.name, 100) || 'Customer'
    const body = `Dear {{name}},\n\nThis is a reminder that ${pdfRupees(outstanding)} is due on ${formatDateIst(String(demand.dueOn))} against demand ${String(demand.number)}. The demand letter is attached.\n\nKindly ignore this message if you have already paid.\n\nSterlitee`
    const itemRef = db.doc(`mail_outbox/${sha(send.key)}`)
    try {
      await itemRef.create({
        customerId: String(demand.customerId), to, category: 'utility', subject: `Payment reminder: demand ${String(demand.number)}`, body, context: blankContext({ name }),
        dedupeKey: send.key, dues: paymentIds, status: 'queued', sendAfter: 0, attachment: { path: pdfPath, filename: `${String(demand.number).replace(/[^A-Za-z0-9-]+/g, '-')}.pdf` },
      })
      queued++
    } catch (error) {
      // A repeat of the same key was already queued; only the marker below is missing.
      if ((error as { code?: unknown }).code !== 6) throw error
    }
    await db.doc(`crm_demands/${doc.id}`).update({ reminders: FieldValue.arrayUnion(...skipOnly, send.key) })
  }
  return queued
}

export async function runDemandDaily(db: Firestore, now = Date.now()): Promise<{ demands: number; reminders: number }> {
  const settings = await loadCollectionSettings(db)
  const reads = runReads(db)
  const demands = await createDemands(db, settings, now, reads)
  return { demands, reminders: await sendReminders(db, settings, now, reads) }
}

export const demandDaily = onSchedule({ schedule: '0 8 * * *', timeZone: 'Asia/Kolkata', concurrency: 1, maxInstances: 1, timeoutSeconds: 540, retryCount: 0 }, async () => {
  await runDemandDaily(getFirestore())
})
