import { useCallback, useEffect, useState } from 'react'
import { collection, doc, onSnapshot, query, where, type QueryConstraint } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { compressImage } from '../imageCompress'
import { sanitizeBookings, type BookingSettings, type RoleKey } from '../../functions/src/crm/bookingSettingsLib'
import { sanitizeLists, type Lists } from '../../functions/src/crm/listsLib'
import { ageing, allocate, outstandingPaise, type Allocation, type LedgerRow, type Track } from '../../functions/src/crm/receiptLib'
import { sanitizeFinance, type FinanceSettings } from '../../functions/src/crm/financeSettingsLib'
import { grossLedger, isClosed, owedPaise, ruleOfRow, snapshotTax, taxContext, withTaxable, type TaxSnapshot } from '../../functions/src/crm/taxSnapshot'
import { toPaise } from '../../functions/src/crm/moneyLib'
import { refundPolicyOf, refundQuote, type RefundQuote } from '../../functions/src/crm/refundLib'
import type { TaxRule } from '../../functions/src/crm/taxLib'
import { ledgerRowOf } from '../../functions/src/crm/approvalsLib'
import { certifiedBy, needsCertification } from '../../functions/src/lapsed'
import type { ForecastRow } from '../../functions/src/crm/collectionForecastLib'
import { requestKycUpload } from './booking/bookingClient'
import { toCsv, type CsvColumn } from './csvExport'

export type Row = Record<string, any> & { id: string }
/** What the booking panels and the Receivables page need from CRM settings. */
export type PanelSettings = { lists: Lists; bookings: BookingSettings; finance?: FinanceSettings; taxableCharges?: string[]; failed?: boolean }
/** What decides the GST on a row: the admin's finance settings and the charge types marked taxable. */
export type TaxContext = { finance: FinanceSettings; taxableCharges: string[] }
export const TDS_MODE = 'TDS (26QB)'

export const mayDo = (role: string, key: RoleKey, bookings: BookingSettings) => role === 'admin' || (bookings.roles[key] ?? []).includes(role)
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

export function settingsOf(doc: Record<string, any> | undefined): PanelSettings {
  const lists = sanitizeLists(doc?.lists)
  return { lists, bookings: sanitizeBookings(doc?.bookings), finance: sanitizeFinance(doc?.finance), taxableCharges: lists.chargeTypes.filter(item => item.taxable).map(item => item.id) }
}
export const taxContextOf = (settings: PanelSettings): TaxContext => ({ ...taxContext(settings), ...(settings.taxableCharges ? { taxableCharges: settings.taxableCharges } : {}) })

// ---- callables ----
export type CallResult<T = Record<string, any>> = { ok: true; data: T } | { ok: false; error: string }

export async function callFn<T = Record<string, any>>(name: string, data: Record<string, unknown>): Promise<CallResult<T>> {
  try {
    const response = await httpsCallable(functions, name)(data)
    return { ok: true, data: (response.data ?? {}) as T }
  } catch (caught) {
    const { code, message } = (caught && typeof caught === 'object' ? caught : {}) as { code?: unknown; message?: unknown }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    const own = typeof code === 'string' && ['functions/aborted', 'functions/already-exists', 'functions/failed-precondition', 'functions/invalid-argument', 'functions/not-found'].includes(code) && typeof message === 'string' && message.trim()
    return { ok: false, error: own ? (message as string) : 'Request failed. Try again.' }
  }
}

export type ReceiptForm = { bookingId: string; amount: string; mode: string; reference: string; receivedOn: string; opening: boolean; track?: Track; allocations?: { rowId: string; amount: string }[] }
export const recordReceipt = (form: ReceiptForm) => callFn<{ id: string; number: string; allocations: Allocation[]; advancePaise: number }>('recordReceipt', form)
export type ChargeForm = { bookingId: string; chargeType: string; amount: string; dueOn: string; note: string; track?: Track }
export const addCharge = (form: ChargeForm) => callFn<{ id: string }>('addCharge', form)
export const applyAdvance = (form: { receiptId: string; amount?: string; allocations?: { rowId: string; amount: string }[] }) =>
  callFn<{ id: string; appliedPaise: number; advanceLeftPaise: number }>('applyAdvance', form)
export const refundRequest = (form: { bookingId: string; stageKey: string; reason: string; amount?: string }) => callFn<{ id: string; approvalId: string }>('refundRequest', form)
export const refundRecord = (form: { refundId: string; mode: string; reference: string; paidOn: string }) => callFn<{ id: string; number: string }>('refundRecord', form)
export const cancelReceipt = (receiptId: string, reason: string) => callFn('cancelReceipt', { receiptId, reason })
export const certifyMilestone = (projectId: string, rowKey: string, note = '') => callFn('certifyMilestone', { projectId, rowKey, note })
export const MAX_KYC_BYTES = 10 * 1024 * 1024
const KYC_TYPES = ['application/pdf', 'image/jpeg', 'image/png']

/** Checks the file, asks for a signed link, then sends the file to it. */
export async function uploadKyc(bookingId: string, applicant: number, docId: string, file: File): Promise<CallResult<unknown>> {
  if (!KYC_TYPES.includes(file.type)) return { ok: false, error: 'Upload a PDF, JPG or PNG' }
  const upload = await compressImage(file)
  if (upload.size <= 0 || upload.size > MAX_KYC_BYTES) return { ok: false, error: 'File must be 10 MB or smaller' }
  const signed = await requestKycUpload(bookingId, applicant, docId, { name: upload.name, type: upload.type, size: upload.size })
  if (!signed.ok) return signed
  const failed: CallResult<unknown> = { ok: false, error: 'The upload failed. Try again.' }
  if (!signed.data.url) return failed
  try {
    const sent = await fetch(signed.data.url, { method: 'PUT', headers: { 'Content-Type': upload.type, 'x-goog-content-length-range': `0,${upload.size}` }, body: upload })
    return sent.ok ? signed : failed
  } catch {
    return failed
  }
}

// ---- live data ----
export type Live<T> = { rows: T[]; loading: boolean; failed: boolean; retry: () => void }

/** One collection, optionally filtered. `key` must change whenever the constraints do. */
export function useCollection(name: string, key: string, constraints: () => QueryConstraint[], enabled = true): Live<Row> {
  const [state, setState] = useState<{ key: string; rows: Row[]; failed: boolean }>({ key: '', rows: [], failed: false })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    return onSnapshot(query(collection(db, name), ...constraints()), snapshot => setState({ key, rows: snapshot.docs.map(item => ({ ...item.data(), id: item.id })), failed: false }), () => setState({ key, rows: [], failed: true }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, key, enabled, attempt])
  const retry = useCallback(() => setAttempt(count => count + 1), [])
  const current = state.key === key
  return { rows: current ? state.rows : [], loading: enabled && !current, failed: current && state.failed, retry }
}

export function useSettings(): PanelSettings | null {
  const [settings, setSettings] = useState<PanelSettings | null>(null)
  useEffect(() => onSnapshot(doc(db, 'shared_documents', 'crm_settings'), snapshot => setSettings(settingsOf(snapshot.data()?.doc)), () => setSettings({ ...settingsOf(undefined), failed: true })), [])
  return settings
}

/** Executives only see their own bookings, so every list they open is filtered by owner. */
export const ownerFilter = (role: string, email: string): QueryConstraint[] => (role === 'executive' ? [where('execEmail', '==', email.trim().toLowerCase())] : [])

// ---- pure helpers ----
export const paymentLedger = (payment: Row): LedgerRow => ledgerRowOf(payment.id, payment)
const rulesOf = (payments: Row[], tax: TaxContext) => new Map<string, TaxRule>(payments.map(payment => [payment.id, ruleOfRow(payment, tax.finance, tax.taxableCharges)]))
/** What the buyer must still pay on a row. With `tax`, a row stored before GST ("added on top") shows its balance plus GST. */
export function balanceOf(payment: Row, tax?: TaxContext): number {
  const row = paymentLedger(payment)
  if (isClosed(payment)) return 0
  return tax ? owedPaise(payment, tax.finance, tax.taxableCharges) : outstandingPaise(row)
}
/** Billed, received and balance of one row as the buyer sees them (gross with `tax`); billed less received is always the balance. */
export function grossRow(payment: Row, tax?: TaxContext) {
  const row = paymentLedger(payment)
  const balance = balanceOf(payment, tax)
  const onTop = !!tax && rulesOf([payment], tax).get(payment.id)?.mode === 'exclusive'
  if (!onTop) return { billed: row.amountPaise, received: row.paidPaise ?? 0, balance }
  const billed = grossLedger([{ ...row, paidPaise: 0 }], rulesOf([payment], tax))[0].amountPaise
  // Received comes from what was paid, not from the status: a closed row owes nothing whatever it says was paid.
  return { billed, received: Math.max(0, billed - outstandingPaise(grossLedger([row], rulesOf([payment], tax))[0])), balance }
}
export const isOpening = (receipt: Row) => receipt.opening === true
export const receiptLabel = (receipt: Row) => (isOpening(receipt) ? `${text(receipt.number)} (Opening balance)` : text(receipt.number))
export const isReversal = (receipt: Row) => !!receipt.reversalOf

/** Rupees typed per row to manual targets in paise. Blank rows are skipped; a bad or non-positive amount is reported against its row. */
export function targetsOf(manual: Record<string, string> | undefined): { targets: Allocation[]; problems: Record<string, string> } {
  const targets: Allocation[] = []
  const problems: Record<string, string> = {}
  for (const [rowId, typed] of Object.entries(manual ?? {})) {
    if (!typed.trim()) continue
    try {
      const amountPaise = toPaise(typed)
      if (amountPaise <= 0) problems[rowId] = 'Amount must be more than 0'
      else targets.push({ rowId, amountPaise })
    } catch (error) {
      problems[rowId] = error instanceof Error ? error.message : 'Amount is not valid'
    }
  }
  return { targets, problems }
}
export const manualPayload = (targets: Allocation[]) => targets.map(item => ({ rowId: item.rowId, amount: String(item.amountPaise / 100) }))

export type PreviewOptions = { track?: Track; targets?: Allocation[]; tax?: TaxContext }
/** What a receipt of this amount would settle, in the order the admin chose. With `tax`, amounts are gross and `gst` is the split of the cash. */
export function previewAllocation(amountPaise: number, payments: Row[], bookings: BookingSettings, options: PreviewOptions = {}) {
  const open = payments.filter(payment => payment.archived !== true && !isClosed(payment))
  const amount = Math.max(0, Math.round(amountPaise))
  const ledger = open.map(paymentLedger)
  const rules = options.tax ? rulesOf(open, options.tax) : undefined
  let result: ReturnType<typeof allocate>
  let error = ''
  try {
    result = allocate(amount, rules ? grossLedger(ledger, rules) : ledger, bookings.allocationOrder, { track: options.track, targets: options.targets })
  } catch (caught) {
    result = { allocations: [], advancePaise: amount }
    error = caught instanceof Error ? caught.message : 'Allocation is not valid'
  }
  const gst: TaxSnapshot | undefined = options.tax && rules && !error
    ? snapshotTax('receipt', withTaxable(result.allocations, ledger, rules), open.map(payment => ({ id: payment.id, data: payment })), options.tax.finance, options.tax.taxableCharges, { amountPaise: result.advancePaise, track: options.track })
    : undefined
  return { ...result, error, gst, lines: result.allocations.map(item => ({ ...item, label: text(open.find(payment => payment.id === item.rowId)?.milestone) || item.rowId })) }
}

/** Cash a charge costs the buyer: the amount plus GST when its type is taxable. */
export function chargeGross(amountPaise: number, chargeType: string, tax: TaxContext): number {
  const rule = ruleOfRow({ kind: 'charge', chargeType }, tax.finance, tax.taxableCharges)
  return grossLedger([{ id: 'charge', dueOn: '', amountPaise }], new Map([['charge', rule]]))[0].amountPaise
}

/** Money a receipt still holds as advance; cancelled receipts and reversals hold none. */
export function advanceLeftOf(receipt: Row): number {
  if (receipt.status !== 'active' || receipt.reversalOf) return 0
  return Math.max(0, Number.isInteger(receipt.advanceLeftPaise) ? receipt.advanceLeftPaise : num(receipt.advancePaise))
}

export function forecastRows(payments: Row[], certs: Row[], tax?: TaxContext, rowNeedsCertification: Record<string, boolean> = {}): ForecastRow[] {
  const certified = certifiedBy(certs)
  return payments.filter(payment => payment.archived !== true).map(payment => ({
    id: payment.id, dueOn: text(payment.due).slice(0, 10), balancePaise: balanceOf(payment, tax), needsCertification: needsCertification(payment, rowNeedsCertification),
    certified: certified(payment), ownerEmail: text(payment.execEmail),
  }))
}

export function ageingOf(payments: Row[], bookings: BookingSettings, today: string, tax?: TaxContext) {
  const open = payments.filter(payment => payment.archived !== true && payment.due && !isClosed(payment))
  const ledger = open.map(payment => ({ ...paymentLedger(payment), dueOn: text(payment.due).slice(0, 10) }))
  return ageing(tax ? grossLedger(ledger, rulesOf(open, tax)) : ledger, today, bookings.ageingBuckets)
}

/** Billed (ATS and ATB) against received, in paise; gross like `balanceOf` when `tax` is given. */
export function atsVsAtb(payments: Row[], tax?: TaxContext) {
  const sums = { ats: { billed: 0, received: 0 }, atb: { billed: 0, received: 0 } }
  for (const payment of payments) {
    if (payment.archived === true) continue
    const side = paymentLedger(payment).track === 'atb' ? sums.atb : sums.ats
    const row = grossRow(payment, tax)
    side.billed += row.billed
    side.received += row.received
  }
  return sums
}

/** Refunds that still hold money back from the next quote (same list the server uses). */
const COUNTED_REFUNDS = ['requested', 'approved', 'paid']
export const OPEN_REFUNDS = ['requested', 'approved']

/** The refund quote for a booking, worked out the way the server does when it takes the request. */
export function quoteRefund(agreedValuePaise: number, receipts: Row[], refunds: Row[], finance: FinanceSettings, stageKey: string): { ok: true; quote: RefundQuote } | { ok: false; error: string } {
  const asReceipts = receipts.map(data => ({ amountPaise: num(data.amountPaise), isTds: !finance.refund.refundTds && data.mode === TDS_MODE, cancelled: data.status === 'cancelled' && !data.reversalOf, reversal: !!data.reversalOf }))
  try {
    const received = refundQuote({ receipts: asReceipts, refunds: [], policy: { kind: 'fixed', paise: 0 }, agreedValuePaise }).receivedPaise
    const quote = refundQuote({ receipts: asReceipts, agreedValuePaise, stageKey, policy: refundPolicyOf(finance.refund, received), refunds: refunds.filter(item => COUNTED_REFUNDS.includes(text(item.status))).map(item => ({ amountPaise: num(item.amountPaise) })) })
    return { ok: true, quote }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'No refund rule applies' }
  }
}

/** Paid refunds of one booking, in paise. */
export const refundedOf = (refunds: Row[], bookingId: string) => refunds.filter(item => item.bookingId === bookingId && item.status === 'paid').reduce((sum, item) => sum + num(item.amountPaise), 0)

const gstOf = (receipt: Row) => num(receipt.tax?.cgst) + num(receipt.tax?.sgst) + num(receipt.tax?.igst)
const rupeeText = (paise: number) => (paise / 100).toFixed(2)
export const receiptColumns = (): CsvColumn<Row>[] => [
  { header: 'Number', value: receipt => text(receipt.number) },
  { header: 'Series', value: receipt => (isOpening(receipt) ? 'Opening balance' : 'Receipt') },
  { header: 'Date', value: receipt => text(receipt.receivedOn) },
  { header: 'Booking', value: receipt => text(receipt.bookingId) },
  { header: 'Amount (INR)', value: receipt => (num(receipt.amountPaise) / 100).toFixed(2) },
  { header: 'Mode', value: receipt => text(receipt.mode) },
  { header: 'Reference', value: receipt => text(receipt.reference) },
  { header: 'Status', value: receipt => (isReversal(receipt) ? 'Reversal' : text(receipt.status)) },
]
export const receiptRegister = (receipt: Row) => ({ ats: num(receipt.trackSplit?.ats), atb: num(receipt.trackSplit?.atb), taxable: num(receipt.tax?.taxable), gst: gstOf(receipt) })
export const receiptsCsv = (receipts: Row[]) => toCsv(receiptColumns(), receipts)
/** The register export: the receipt columns plus the track, taxable and GST split of each receipt. */
export const receiptRegisterCsv = (receipts: Row[]) => toCsv([
  ...receiptColumns(),
  { header: 'ATS (INR)', value: receipt => rupeeText(num(receipt.trackSplit?.ats)) },
  { header: 'ATB (INR)', value: receipt => rupeeText(num(receipt.trackSplit?.atb)) },
  { header: 'Taxable (INR)', value: receipt => rupeeText(num(receipt.tax?.taxable)) },
  { header: 'GST (INR)', value: receipt => rupeeText(gstOf(receipt)) },
], receipts)

export function downloadCsv(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
