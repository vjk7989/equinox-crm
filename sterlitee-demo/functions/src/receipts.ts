import './options'
import { randomUUID } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore, type Query, type QuerySnapshot, type Transaction } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { ledgerRowOf, paymentPatch } from './crm/approvalsLib'
import { BUILTIN_TEMPLATES, sanitizeBookings, type BookingSettings, type RoleKey } from './crm/bookingSettingsLib'
import { isLapsed } from './crm/demandLib'
import { renderDocument, type DocumentContext } from './crm/documentLib'
import { entityOfProject, sanitizeEntities, sanitizeProjectMeta, type Entity, type ProjectMeta } from './crm/entityLib'
import { sanitizeFinance, type FinanceSettings } from './crm/financeSettingsLib'
import { sanitizeLists } from './crm/listsLib'
import { toPaise } from './crm/moneyLib'
import { grossLedger, isClosed, rowEffect, ruleOfRow, snapshotTax, withTaxable } from './crm/taxSnapshot'
import { allocate, istToday, trackSplit, type Allocation, type Track } from './crm/receiptLib'
import { submitServerApproval } from './crmApprovals'
import { renderLetter } from './hr/pdf'
import { requireActor } from './hr/auth'
import { nextNumber } from './numbering'

type Row = Record<string, unknown>
export type CollectionSettings = { bookings: BookingSettings; entities: Entity[]; projectMeta: Record<string, ProjectMeta>; paymentModes: string[]; finance: FinanceSettings; taxableCharges: string[] }

export const TDS_MODE = 'TDS (26QB)'
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
export const unitTag = (booking: Row): { unitId?: string } => (text(booking.unitId, 200) ? { unitId: text(booking.unitId, 200) } : {})

export async function loadCollectionSettings(db: Firestore): Promise<CollectionSettings> {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as Row | undefined
  const entities = sanitizeEntities(doc?.entities)
  const lists = sanitizeLists(doc?.lists)
  // Finance settings come from the same document read; loadFinance would read it twice.
  return {
    bookings: sanitizeBookings(doc?.bookings), entities, projectMeta: sanitizeProjectMeta(doc?.projectMeta, entities), paymentModes: lists.paymentModes.filter(item => item.active).map(item => item.id),
    finance: sanitizeFinance(doc?.finance), taxableCharges: lists.chargeTypes.filter(item => item.taxable).map(item => item.id),
  }
}

// Admin is always allowed; the rest come from the admin-editable role lists.
export const mayDo = (role: string, key: RoleKey, settings: CollectionSettings) => role === 'admin' || settings.bookings.roles[key].includes(role)

export const idOf = (value: unknown, label: string): string => {
  const id = text(value, 201)
  if (!id || id.length > 200 || id.includes('/') || id === '.' || id === '..' || /^__.*__$/.test(id)) throw new HttpsError('invalid-argument', `${label} is required`)
  return id
}

export const validDate = (value: string) => {
  const ms = Date.parse(`${value}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}

export type ReceiptInput = { bookingId: string; amountPaise: number; mode: string; reference: string; receivedOn: string; opening: boolean; track?: Track; targets?: Allocation[] }
const MAX_TARGETS = 100
// modes: the active ids of the admin's paymentModes list; opening receipts use the same list (there is no separate internal mode).
export function parseReceiptInput(raw: unknown, today: string, modes?: string[]): ReceiptInput {
  const data = (raw ?? {}) as Row
  let amountPaise: number
  try {
    amountPaise = toPaise(data.amount as string | number)
  } catch (error) {
    throw new HttpsError('invalid-argument', error instanceof Error ? error.message : 'Amount is not valid')
  }
  if (amountPaise <= 0) throw new HttpsError('invalid-argument', 'Amount must be more than 0')
  const receivedOn = typeof data.receivedOn === 'string' ? data.receivedOn.trim() : ''
  if (!validDate(receivedOn)) throw new HttpsError('invalid-argument', 'Date is required')
  if (receivedOn > today) throw new HttpsError('invalid-argument', 'The date cannot be in the future')
  const mode = text(data.mode, 40)
  if (!mode) throw new HttpsError('invalid-argument', 'Mode is required')
  if (modes && !modes.includes(mode)) throw new HttpsError('invalid-argument', 'Choose a payment mode from the list')
  const reference = text(data.reference, 100)
  if (mode === TDS_MODE && !reference) throw new HttpsError('invalid-argument', 'Enter the challan number for TDS')
  const track = parseTrack(data.track)
  const targets = parseTargets(data.allocations)
  return { bookingId: idOf(data.bookingId, 'Booking'), amountPaise, mode, reference, receivedOn, opening: data.opening === true, ...(track ? { track } : {}), ...(targets ? { targets } : {}) }
}

export function parseTrack(value: unknown): Track | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value !== 'ats' && value !== 'atb') throw new HttpsError('invalid-argument', 'Track must be ats or atb')
  return value
}

// Manual allocation: [{ rowId, amount }] in rupees. Amounts for one row add up; the library checks them against what is outstanding.
export function parseTargets(raw: unknown): Allocation[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw) || raw.length > MAX_TARGETS) throw new HttpsError('invalid-argument', 'Allocations must be a list of up to 100 rows')
  const out: Allocation[] = []
  for (const item of raw) {
    const row = (item ?? {}) as Row
    let amountPaise: number
    try {
      amountPaise = toPaise(row.amount as string | number)
    } catch (error) {
      throw new HttpsError('invalid-argument', error instanceof Error ? error.message : 'Allocation amount is not valid')
    }
    if (amountPaise <= 0) throw new HttpsError('invalid-argument', 'Each allocation must be more than 0')
    out.push({ rowId: idOf(row.rowId, 'Allocation row'), amountPaise })
  }
  return out.length ? out : undefined
}

// Renders the customer letter for a booking, saves the PDF with a download token and writes the crm_documents row.
export async function issueDocumentPdf(db: Firestore, input: { kind: 'demand' | 'receipt'; booking: Row & { id: string }; projectId: string; settings: CollectionSettings; by: string; context: Pick<DocumentContext, 'demand' | 'receipt'> }): Promise<{ documentId: string; pdfPath: string }> {
  const { kind, booking, projectId, settings, by, context } = input
  const [customer, unit] = await Promise.all([db.doc(`crm_customers/${String(booking.customerId ?? '-')}`).get(), db.doc(`crm_units/${String(booking.unitId ?? '-')}`).get()])
  const entity = entityOfProject(settings, projectId)
  const template = settings.bookings.templates.find(item => item.id === kind) ?? (BUILTIN_TEMPLATES.find(item => item.id === kind) as (typeof BUILTIN_TEMPLATES)[number])
  const { paragraphs } = renderDocument(kind, template.body, {
    entity, project: { name: text(unit.data()?.project, 120) || projectId },
    customer: { applicants: (customer.data()?.applicants ?? []) as { name?: string }[] }, unit: { no: text(unit.data()?.unitNo, 40) },
    booking: { number: text(booking.number, 60) || booking.id, bookedOn: text(booking.bookedOn, 10), agreedValuePaise: Number(booking.agreedValuePaise) || undefined },
    ...context,
  })
  const pdf = await renderLetter(template.title, paragraphs, { name: entity.name, address: entity.address })
  const ref = db.collection('crm_documents').doc()
  const pdfPath = `crm-documents/${booking.id}/${kind}-${ref.id}.pdf`
  const token = randomUUID()
  await getStorage().bucket().file(pdfPath).save(Buffer.from(pdf), { contentType: 'application/pdf', metadata: { metadata: { firebaseStorageDownloadTokens: token } } })
  await ref.set({
    kind, templateId: template.id, bookingId: booking.id, customerId: booking.customerId ?? null, number: kind === 'demand' ? context.demand?.number : context.receipt?.number, version: 1, pdfPath,
    issuedAt: Date.now(), issuedBy: by, portalVisible: template.portalVisible, entityId: entity.id, projectId, archived: false,
  })
  return { documentId: ref.id, pdfPath }
}

export const LAPSED_REFUSAL = 'This booking is cancelled, so no payment can be recorded. Use the refund on the booking file if money is due back.'

// A booking's instalment rows. Rows made before they named their booking are found by its deal. The balance and receipts read the same ones.
export async function rowsOfBooking(db: Firestore, bookingId: string, dealId: unknown, read: (query: Query) => Promise<QuerySnapshot> = query => query.get()) {
  const payments = db.collection('crm_payments')
  const [named, ofDeal] = await Promise.all([read(payments.where('bookingId', '==', bookingId)), dealId ? read(payments.where('dealId', '==', dealId)) : null])
  return [...named.docs, ...(ofDeal?.docs ?? []).filter(row => !row.data().bookingId)]
}

// A row that names a different customer than the booking is left out, not paid.
export async function readOpenRows(tx: Transaction, db: Firestore, bookingId: string, booking: Row) {
  return (await rowsOfBooking(db, bookingId, booking.dealId, query => tx.get(query)))
    .filter(row => row.data().archived !== true && !isClosed(row.data()))
    .filter(row => {
      const owner = row.data().customerId
      const mismatch = !!owner && !!booking.customerId && owner !== booking.customerId
      if (mismatch) console.warn('receipt skips a row of another customer', bookingId, row.id)
      return !mismatch
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1))
}

// One transaction: numbers the receipt (gap-free), allocates it over the booking's open rows and updates them. Reads come first.
export async function bookReceipt(db: Firestore, input: ReceiptInput, by: string, settings: CollectionSettings, now = Date.now()) {
  const today = istToday(now)
  return db.runTransaction(async tx => {
    const bookingSnap = await tx.get(db.doc(`crm_bookings/${input.bookingId}`))
    if (!bookingSnap.exists) throw new HttpsError('not-found', 'Booking not found')
    const booking = bookingSnap.data() as Row
    if (isLapsed(booking)) throw new HttpsError('failed-precondition', LAPSED_REFUSAL)
    const rows = await readOpenRows(tx, db, input.bookingId, booking)
    const ledger = rows.map(row => ledgerRowOf(row.id, row.data() as Row))
    // Rows priced before GST are paid in gross: what is owed is the outstanding plus its GST.
    const rules = new Map(rows.map(row => [row.id, ruleOfRow(row.data() as Row, settings.finance, settings.taxableCharges)]))
    let split: ReturnType<typeof allocate>
    try {
      split = allocate(input.amountPaise, grossLedger(ledger, rules), settings.bookings.allocationOrder, { track: input.track, targets: input.targets })
    } catch (error) {
      throw new HttpsError('invalid-argument', error instanceof Error ? error.message : 'Allocation is not valid')
    }
    const { advancePaise } = split
    const allocations = withTaxable(split.allocations, ledger, rules)
    const projectId = text(booking.projectId, 200) || text(rows[0]?.data().projectId, 200)
    const entity = entityOfProject(settings, projectId)
    const series = input.opening ? 'open' : 'receipt'
    const number = await nextNumber(tx, entity, series, input.receivedOn, projectId || undefined)
    for (const { rowId } of allocations) {
      const index = ledger.findIndex(item => item.id === rowId)
      tx.update(db.doc(`crm_payments/${rowId}`), { ...paymentPatch(ledger[index], rowEffect(allocations), today), mode: input.mode, reference: input.reference, paidOn: new Date(`${input.receivedOn}T12:00:00+05:30`).toISOString(), lastReceiptNumber: number })
    }
    // Opening balances were taxed in earlier books.
    const tax = input.opening ? undefined : snapshotTax('receipt', allocations, rows.map(row => ({ id: row.id, data: row.data() as Row })), settings.finance, settings.taxableCharges, { amountPaise: advancePaise, track: input.track })
    const ref = db.collection('crm_receipts').doc()
    tx.set(ref, {
      number, series, bookingId: input.bookingId, customerId: booking.customerId ?? null, execEmail: booking.execEmail ?? null, entityId: entity.id, projectId, ...unitTag(booking), amountPaise: input.amountPaise, mode: input.mode, reference: input.reference,
      receivedOn: input.receivedOn, allocations, advancePaise, advanceLeftPaise: advancePaise, trackSplit: trackSplit(allocations, ledger), ...(tax ? { tax } : {}), ...(input.track ? { track: input.track } : {}), status: 'active', reconciled: false, reconciledLineId: null, ...(input.opening ? { opening: true } : {}), createdBy: by, created: FieldValue.serverTimestamp(), archived: false,
    })
    return { id: ref.id, number, allocations, advancePaise, tax, projectId, booking: { ...booking, id: input.bookingId } }
  })
}

// Opening-balance receipts are internal and never sent, so they get no PDF.
export const recordReceipt = onCall({ timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadCollectionSettings(db)
  if (!mayDo(actor.role, 'recordReceipt', settings)) throw new HttpsError('permission-denied', 'Not permitted')
  const input = parseReceiptInput(request.data, istToday(), settings.paymentModes)
  const result = await bookReceipt(db, input, actor.email, settings)
  let documentId: string | null = null
  if (!input.opening) {
    try {
      const document = await issueDocumentPdf(db, { kind: 'receipt', booking: result.booking, projectId: result.projectId, settings, by: actor.email, context: { receipt: { number: result.number, amountPaise: input.amountPaise, mode: input.mode, reference: input.reference, receivedOn: input.receivedOn, ...(result.tax ? { taxablePaise: result.tax.taxable, cgstPaise: result.tax.cgst, sgstPaise: result.tax.sgst } : {}) } } })
      await db.doc(`crm_receipts/${result.id}`).update({ documentId: document.documentId, pdfPath: document.pdfPath })
      documentId = document.documentId
    } catch (error) {
      // The receipt stands; the letter can be issued again.
      console.error('recordReceipt pdf failed', result.id, error)
    }
  }
  return { id: result.id, number: result.number, allocations: result.allocations, advancePaise: result.advancePaise, documentId }
})

// A receipt is never deleted: this only asks for approval. On approval crmApprovals writes the reversal and recomputes the rows.
export const cancelReceipt = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadCollectionSettings(db)
  if (!mayDo(actor.role, 'recordReceipt', settings)) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as Row
  const receiptId = idOf(data.receiptId, 'Receipt')
  const reason = text(data.reason, 500)
  if (!reason) throw new HttpsError('invalid-argument', 'Give a reason')
  const receipt = (await db.doc(`crm_receipts/${receiptId}`).get()).data()
  if (!receipt) throw new HttpsError('not-found', 'Receipt not found')
  if (receipt.status !== 'active' || receipt.reversalOf) throw new HttpsError('failed-precondition', 'The receipt is already cancelled')
  return submitServerApproval(db, { type: 'receipt-cancel', subjectId: receiptId, amount: Number(receipt.amountPaise) || 0, requestedBy: actor.email, summary: reason })
})
