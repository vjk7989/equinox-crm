import '../options'
import { FieldValue } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { emiSchedule, type EmiRow } from '../crm/cashFlowLib'
import { istDate } from '../crm/moneyLib'
import { docId, isoDate, paise, requireFinance, str, type Row } from './treasuryCommon'

const MAX_MONTHS = 600

function manualSchedule(raw: unknown, principalPaise: number): EmiRow[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_MONTHS) throw new HttpsError('invalid-argument', 'Schedule needs 1 to 600 rows')
  let balance = principalPaise
  let previous = ''
  const rows = raw.map((item, index) => {
    const r = (item ?? {}) as Row
    const dueOn = isoDate(r.dueOn, `Row ${index + 1} date`)
    if (dueOn < previous) throw new HttpsError('invalid-argument', 'Schedule dates must be in order')
    previous = dueOn
    const principal = paise(r.principalPaise, `Row ${index + 1} principal`, { min: 0 })
    const interest = paise(r.interestPaise, `Row ${index + 1} interest`, { min: 0 })
    balance -= principal
    if (balance < 0) throw new HttpsError('invalid-argument', 'Schedule principal is more than the loan')
    return { n: index + 1, dueOn, emiPaise: principal + interest, interestPaise: interest, principalPaise: principal, balancePaise: balance }
  })
  if (balance !== 0) throw new HttpsError('invalid-argument', 'Schedule principal must add up to the loan amount')
  return rows
}

// Create or edit a loan (schedule from EMI inputs or manual rows). Entries and outstanding are never touched here.
export const loanSave = onCall({ timeoutSeconds: 60 }, async request => {
  const { db, actor } = await requireFinance(request, 'loans')
  const data = (request.data ?? {}) as Row
  const lender = str(data.lender, 120)
  if (!lender) throw new HttpsError('invalid-argument', 'Lender is required')
  const entityId = docId(data.entityId, 'Entity')
  const principalPaise = paise(data.principalPaise, 'Loan amount')
  let schedule: EmiRow[]
  let annualRateBp: number | undefined
  if (data.schedule !== undefined) schedule = manualSchedule(data.schedule, principalPaise)
  else {
    annualRateBp = data.annualRateBp as number
    const months = data.months as number
    if (!Number.isInteger(months) || months < 1 || months > MAX_MONTHS) throw new HttpsError('invalid-argument', 'Months must be 1 to 600')
    try {
      schedule = emiSchedule({ principalPaise, annualRateBp, months, firstDueOn: isoDate(data.firstDueOn, 'First due date') })
    } catch (error) {
      throw new HttpsError('invalid-argument', error instanceof Error ? error.message : 'Loan is not valid')
    }
  }
  const body = { entityId, projectId: str(data.projectId, 200), lender, principalPaise, schedule, ...(annualRateBp !== undefined ? { annualRateBp } : {}), note: str(data.note, 500) }
  const id = str(data.id, 200)
  if (id) {
    const ref = db.doc(`crm_loans/${docId(id, 'Loan')}`)
    if (!(await ref.get()).exists) throw new HttpsError('not-found', 'Loan not found')
    await ref.update({ ...body, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
    return { id: ref.id }
  }
  const ref = db.collection('crm_loans').doc()
  await ref.set({ ...body, entries: [], disbursedPaise: 0, repaidPaise: 0, outstandingPaise: 0, archived: false, createdBy: actor.email, created: FieldValue.serverTimestamp() })
  return { id: ref.id }
})

export const loanArchive = onCall(async request => {
  const { db, actor } = await requireFinance(request, 'loans')
  const data = (request.data ?? {}) as Row
  const ref = db.doc(`crm_loans/${docId(data.id, 'Loan')}`)
  if (!(await ref.get()).exists) throw new HttpsError('not-found', 'Loan not found')
  const archived = data.archived !== false
  await ref.update({ archived, archivedAt: archived ? FieldValue.serverTimestamp() : null, archivedBy: archived ? actor.email : null })
  return { id: ref.id, archived }
})

// Appends a disbursement or a repayment; outstanding = disbursed - principal repaid, updated in the same transaction.
export const loanEntryAdd = onCall({ timeoutSeconds: 60 }, async request => {
  const { db, actor } = await requireFinance(request, 'loans')
  const data = (request.data ?? {}) as Row
  const kind = data.kind
  if (kind !== 'disbursement' && kind !== 'repayment') throw new HttpsError('invalid-argument', 'Kind must be disbursement or repayment')
  const amountPaise = paise(data.amountPaise, 'Amount')
  const on = isoDate(data.on, 'Date')
  if (on > istDate()) throw new HttpsError('invalid-argument', 'The date cannot be in the future')
  const interestPaise = kind === 'repayment' && data.interestPaise !== undefined ? paise(data.interestPaise, 'Interest', { min: 0 }) : 0
  const ref = db.doc(`crm_loans/${docId(data.loanId, 'Loan')}`)
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref)
    if (!snap.exists) throw new HttpsError('not-found', 'Loan not found')
    const loan = snap.data() as Row
    if (loan.archived === true) throw new HttpsError('failed-precondition', 'The loan is archived')
    const entries = Array.isArray(loan.entries) ? (loan.entries as Row[]) : []
    let disbursed = Number(loan.disbursedPaise) || 0
    let repaid = Number(loan.repaidPaise) || 0
    if (kind === 'disbursement') disbursed += amountPaise
    else repaid += amountPaise
    if (repaid > disbursed) throw new HttpsError('failed-precondition', 'Repayment is more than the amount outstanding')
    const entry = { id: `E${entries.length + 1}`, kind, amountPaise, interestPaise, on, reference: str(data.reference, 100), by: actor.email, at: Date.now() }
    tx.update(ref, { entries: [...entries, entry], disbursedPaise: disbursed, repaidPaise: repaid, outstandingPaise: disbursed - repaid })
    return { entryId: entry.id, outstandingPaise: disbursed - repaid }
  })
})

// Planned one-off outflows (and inflows are receivables, not here). Archive instead of delete.
export const cashItemSave = onCall(async request => {
  const { db, actor } = await requireFinance(request, 'loans')
  const data = (request.data ?? {}) as Row
  const id = str(data.id, 200)
  if (id && data.archived !== undefined) {
    const ref = db.doc(`crm_cash_items/${docId(id, 'Item')}`)
    if (!(await ref.get()).exists) throw new HttpsError('not-found', 'Item not found')
    const archived = data.archived === true
    await ref.update({ archived, archivedAt: archived ? FieldValue.serverTimestamp() : null, archivedBy: archived ? actor.email : null })
    return { id: ref.id, archived }
  }
  const label = str(data.label, 120)
  if (!label) throw new HttpsError('invalid-argument', 'Label is required')
  const body = { entityId: docId(data.entityId, 'Entity'), projectId: str(data.projectId, 200), label, dueOn: isoDate(data.dueOn, 'Date'), amountPaise: paise(data.amountPaise, 'Amount'), note: str(data.note, 500) }
  if (id) {
    const ref = db.doc(`crm_cash_items/${docId(id, 'Item')}`)
    if (!(await ref.get()).exists) throw new HttpsError('not-found', 'Item not found')
    await ref.update({ ...body, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
    return { id: ref.id }
  }
  const ref = db.collection('crm_cash_items').doc()
  await ref.set({ ...body, archived: false, createdBy: actor.email, created: FieldValue.serverTimestamp() })
  return { id: ref.id }
})
