import '../options'
import { FieldValue, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { applyFormat, lineHash, parseCsv, suggestMatches, type BankLine, type MatchCandidate } from '../crm/bankImportLib'
import { TDS_MODE } from '../receipts'
import { docId, requireFinance, str, type Row } from './treasuryCommon'

export const MAX_LINES = 5000
export const BATCH_SIZE = 400
const WINDOW_DAYS = 3
const MAX_CSV_CHARS = 5_000_000

type Account = { id: string; entityId: string }
type Source = { collection: string; direction: 'debit' | 'credit'; dateField: string; amountField: string; ok: (row: Row) => boolean }
// Money in = customer receipts; money out = vendor payments, refunds and commission payouts that are recorded as paid.
const SOURCES: Source[] = [
  { collection: 'crm_receipts', direction: 'credit', dateField: 'receivedOn', amountField: 'amountPaise', ok: r => r.status === 'active' && !r.reversalOf && r.mode !== TDS_MODE },
  { collection: 'crm_vendor_payments', direction: 'debit', dateField: 'paidOn', amountField: 'amountPaise', ok: r => r.status === 'paid' },
  { collection: 'crm_refunds', direction: 'debit', dateField: 'paidOn', amountField: 'amountPaise', ok: r => r.status === 'paid' },
  { collection: 'crm_commission_payouts', direction: 'debit', dateField: 'paidOn', amountField: 'netPaise', ok: r => r.status === 'paid' },
]

async function candidatesOf(db: Firestore, entityId: string): Promise<MatchCandidate[]> {
  const out: MatchCandidate[] = []
  for (const source of SOURCES) {
    const snap = await db.collection(source.collection).where('entityId', '==', entityId).get()
    for (const doc of snap.docs) {
      const row = doc.data() as Row
      if (row.archived === true || row.reconciled === true || !source.ok(row)) continue
      const amountPaise = Number(row[source.amountField])
      const date = String(row[source.dateField] ?? '')
      if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || !date) continue
      out.push({ id: `${source.collection}/${doc.id}`, direction: source.direction, amountPaise, date, reference: typeof row.reference === 'string' ? row.reference : undefined })
    }
  }
  return out
}

// Writes `suggestion` onto the given unmatched lines (null when nothing fits). Does not match anything.
async function suggestInto(db: Firestore, account: Account, lines: { id: string; line: BankLine }[]): Promise<number> {
  const candidates = await candidatesOf(db, account.entityId)
  const suggestions = suggestMatches(lines.map((item, index) => ({ ...item.line, rowNo: index })), candidates, WINDOW_DAYS)
  const byRow = new Map(suggestions.map(s => [s.rowNo, s]))
  for (let from = 0; from < lines.length; from += BATCH_SIZE) {
    const batch = db.batch()
    lines.slice(from, from + BATCH_SIZE).forEach((item, offset) => {
      const s = byRow.get(from + offset)
      batch.update(db.doc(`crm_bank_lines/${item.id}`), { suggestion: s ? { candidateId: s.candidateId, score: s.score, daysApart: s.daysApart, referenceHit: s.referenceHit } : null })
    })
    await batch.commit()
  }
  return suggestions.length
}

const lineOf = (row: Row): BankLine => ({ rowNo: Number(row.rowNo) || 0, date: String(row.date), narration: String(row.narration ?? ''), reference: String(row.reference ?? ''), direction: row.direction as BankLine['direction'], amountPaise: Number(row.amountPaise) })

// The CSV is parsed and revalidated here; the browser's preview is never trusted.
export const bankImport = onCall({ timeoutSeconds: 300, memory: '512MiB' }, async request => {
  const { db, actor, settings } = await requireFinance(request, 'bankImport')
  const data = (request.data ?? {}) as Row
  const account = settings.bankAccounts.find(a => a.id === data.accountId && !a.archived)
  if (!account) throw new HttpsError('invalid-argument', 'Choose a bank account')
  const format = settings.bankFormats.find(f => f.id === data.formatId && !f.archived)
  if (!format) throw new HttpsError('invalid-argument', 'Choose a statement format')
  const csv = typeof data.csv === 'string' ? data.csv : ''
  if (!csv.trim() || csv.length > MAX_CSV_CHARS) throw new HttpsError('invalid-argument', 'The statement is empty or too large')
  const { lines, errors } = applyFormat(parseCsv(csv), format)
  if (errors.length) throw new HttpsError('invalid-argument', `Fix ${errors.length} row(s): ${errors.slice(0, 3).map(e => `row ${e.rowNo}: ${e.message}`).join('; ')}`)
  if (!lines.length) throw new HttpsError('invalid-argument', 'No lines found in the statement')
  if (lines.length > MAX_LINES) throw new HttpsError('invalid-argument', `At most ${MAX_LINES} lines per import`)

  const seen = new Map<string, number>()
  const hashed = lines.map(line => {
    const key = lineHash(account.id, line, 0)
    const seq = seen.get(key) ?? 0
    seen.set(key, seq + 1)
    return { line, id: `${account.id}_${lineHash(account.id, line, seq)}` }
  })
  const existing = new Set<string>()
  for (let from = 0; from < hashed.length; from += BATCH_SIZE) {
    const snaps = await db.getAll(...hashed.slice(from, from + BATCH_SIZE).map(h => db.doc(`crm_bank_lines/${h.id}`)))
    snaps.forEach(s => { if (s.exists) existing.add(s.id) })
  }
  const fresh = hashed.filter(h => !existing.has(h.id))

  const statementRef = db.collection('crm_bank_statements').doc()
  await statementRef.set({
    accountId: account.id, entityId: account.entityId, formatId: format.id, fileName: str(data.fileName, 200),
    lineCount: lines.length, importedCount: fresh.length, duplicateCount: lines.length - fresh.length, archived: false,
    createdBy: actor.email, created: FieldValue.serverTimestamp(),
  })
  for (let from = 0; from < fresh.length; from += BATCH_SIZE) {
    const batch = db.batch()
    for (const item of fresh.slice(from, from + BATCH_SIZE)) {
      batch.set(db.doc(`crm_bank_lines/${item.id}`), {
        hash: item.id, accountId: account.id, entityId: account.entityId, statementId: statementRef.id, ...item.line,
        status: 'unmatched', suggestion: null, match: null, log: [{ at: Date.now(), by: actor.email, action: 'imported' }], archived: false, created: FieldValue.serverTimestamp(),
      })
    }
    await batch.commit()
  }
  const suggested = await suggestInto(db, account, fresh.map(item => ({ id: item.id, line: item.line })))
  return { statementId: statementRef.id, imported: fresh.length, duplicates: lines.length - fresh.length, suggested }
})

// Re-run suggestions for every unmatched line of an account (after new receipts or payments are recorded).
export const bankSuggest = onCall({ timeoutSeconds: 300 }, async request => {
  const { db, settings } = await requireFinance(request, 'bankImport')
  const data = (request.data ?? {}) as Row
  const account = settings.bankAccounts.find(a => a.id === data.accountId)
  if (!account) throw new HttpsError('invalid-argument', 'Choose a bank account')
  const snap = await db.collection('crm_bank_lines').where('accountId', '==', account.id).where('status', '==', 'unmatched').get()
  const lines = snap.docs.filter(d => d.data().archived !== true).slice(0, MAX_LINES).map(d => ({ id: d.id, line: lineOf(d.data() as Row) }))
  return { lines: lines.length, suggested: await suggestInto(db, account, lines) }
})

const SOURCE_BY_COLLECTION = new Map(SOURCES.map(s => [s.collection, s]))

// Stamps both sides inside one transaction; a record already reconciled to another line is refused.
export const bankLineConfirm = onCall(async request => {
  const { db, actor, settings } = await requireFinance(request, 'bankImport')
  const data = (request.data ?? {}) as Row
  const lineId = docId(data.lineId, 'Line')
  const candidateId = str(data.candidateId, 300)
  const [collection, recordId, ...rest] = candidateId.split('/')
  const source = SOURCE_BY_COLLECTION.get(collection)
  if (!source || !recordId || rest.length) throw new HttpsError('invalid-argument', 'Choose a record to match')
  const lineRef = db.doc(`crm_bank_lines/${lineId}`)
  const recordRef = db.doc(candidateId)
  return db.runTransaction(async tx => {
    const [lineSnap, recordSnap] = await Promise.all([tx.get(lineRef), tx.get(recordRef)])
    if (!lineSnap.exists) throw new HttpsError('not-found', 'Line not found')
    if (!recordSnap.exists) throw new HttpsError('not-found', 'Record not found')
    const line = lineSnap.data() as Row
    const record = recordSnap.data() as Row
    if (line.status !== 'unmatched') throw new HttpsError('failed-precondition', 'The line is already matched or ignored')
    if (record.reconciled === true) throw new HttpsError('failed-precondition', 'The record is already reconciled')
    const account = settings.bankAccounts.find(a => a.id === line.accountId)
    if (!account || record.entityId !== account.entityId) throw new HttpsError('failed-precondition', 'The record belongs to another entity')
    if (line.direction !== source.direction || Number(line.amountPaise) !== Number(record[source.amountField])) throw new HttpsError('failed-precondition', 'Amount or direction does not match')
    if (!source.ok(record)) throw new HttpsError('failed-precondition', 'The record is not eligible to match')
    const log = Array.isArray(line.log) ? (line.log as Row[]) : []
    tx.update(lineRef, { status: 'matched', match: candidateId, log: [...log, { at: Date.now(), by: actor.email, action: 'matched', candidateId }] })
    tx.update(recordRef, { reconciled: true, reconciledLineId: lineId, reconciledBy: actor.email, reconciledAt: FieldValue.serverTimestamp() })
    return { lineId, candidateId }
  })
})

// Undo a match or ignore; the line goes back to unmatched and the history keeps both steps.
export const bankLineUndo = onCall(async request => {
  const { db, actor } = await requireFinance(request, 'bankImport')
  const lineRef = db.doc(`crm_bank_lines/${docId(((request.data ?? {}) as Row).lineId, 'Line')}`)
  return db.runTransaction(async tx => {
    const lineSnap = await tx.get(lineRef)
    if (!lineSnap.exists) throw new HttpsError('not-found', 'Line not found')
    const line = lineSnap.data() as Row
    if (line.status === 'unmatched') throw new HttpsError('failed-precondition', 'Nothing to undo')
    const log = Array.isArray(line.log) ? (line.log as Row[]) : []
    if (line.status === 'matched' && typeof line.match === 'string') {
      const recordRef = db.doc(line.match)
      if ((await tx.get(recordRef)).exists) tx.update(recordRef, { reconciled: false, reconciledLineId: FieldValue.delete(), reconciledBy: FieldValue.delete(), reconciledAt: FieldValue.delete() })
    }
    tx.update(lineRef, { status: 'unmatched', match: null, log: [...log, { at: Date.now(), by: actor.email, action: 'undone', was: line.status }] })
    return { lineId: lineRef.id }
  })
})

export const bankLineIgnore = onCall(async request => {
  const { db, actor } = await requireFinance(request, 'bankImport')
  const data = (request.data ?? {}) as Row
  const lineRef = db.doc(`crm_bank_lines/${docId(data.lineId, 'Line')}`)
  return db.runTransaction(async tx => {
    const snap = await tx.get(lineRef)
    if (!snap.exists) throw new HttpsError('not-found', 'Line not found')
    const line = snap.data() as Row
    if (line.status !== 'unmatched') throw new HttpsError('failed-precondition', 'Only an unmatched line can be ignored')
    const log = Array.isArray(line.log) ? (line.log as Row[]) : []
    tx.update(lineRef, { status: 'ignored', log: [...log, { at: Date.now(), by: actor.email, action: 'ignored', reason: str(data.reason, 300) }] })
    return { lineId: lineRef.id }
  })
})
