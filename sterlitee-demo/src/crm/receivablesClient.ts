import { useCallback, useEffect, useState } from 'react'
import { collection, doc, onSnapshot, query, where, type QueryConstraint } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { sanitizeBookings, type BookingSettings, type RoleKey } from '../../functions/src/crm/bookingSettingsLib'
import { sanitizeLists, type Lists } from '../../functions/src/crm/listsLib'
import { ageing, allocate, type Allocation, type LedgerRow } from '../../functions/src/crm/receiptLib'
import { ledgerRowOf } from '../../functions/src/crm/approvalsLib'
import type { ForecastRow } from '../../functions/src/crm/collectionForecastLib'
import { requestKycUpload } from './booking/bookingClient'
import { toCsv, type CsvColumn } from './csvExport'

export type Row = Record<string, any> & { id: string }
/** What the booking panels and the Receivables page need from CRM settings. */
export type PanelSettings = { lists: Lists; bookings: BookingSettings }
export const TDS_MODE = 'TDS (26QB)'

export const mayDo = (role: string, key: RoleKey, bookings: BookingSettings) => role === 'admin' || (bookings.roles[key] ?? []).includes(role)
const text = (value: unknown) => (typeof value === 'string' ? value : '')
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

export const settingsOf = (doc: Record<string, any> | undefined): PanelSettings => ({ lists: sanitizeLists(doc?.lists), bookings: sanitizeBookings(doc?.bookings) })

// ---- callables ----
export type CallResult<T = Record<string, any>> = { ok: true; data: T } | { ok: false; error: string }

export async function callFn<T = Record<string, any>>(name: string, data: Record<string, unknown>): Promise<CallResult<T>> {
  try {
    const response = await httpsCallable(functions, name)(data)
    return { ok: true, data: (response.data ?? {}) as T }
  } catch (caught) {
    const { code, message } = (caught && typeof caught === 'object' ? caught : {}) as { code?: unknown; message?: unknown }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    const own = typeof code === 'string' && ['functions/failed-precondition', 'functions/invalid-argument', 'functions/not-found'].includes(code) && typeof message === 'string' && message.trim()
    return { ok: false, error: own ? (message as string) : 'Request failed. Try again.' }
  }
}

export type ReceiptForm = { bookingId: string; amount: string; mode: string; reference: string; receivedOn: string; opening: boolean }
export const recordReceipt = (form: ReceiptForm) => callFn<{ id: string; number: string; allocations: Allocation[]; advancePaise: number }>('recordReceipt', form)
export const cancelReceipt = (receiptId: string, reason: string) => callFn('cancelReceipt', { receiptId, reason })
export const certifyMilestone = (projectId: string, rowKey: string, note = '') => callFn('certifyMilestone', { projectId, rowKey, note })
export const MAX_KYC_BYTES = 10 * 1024 * 1024
const KYC_TYPES = ['application/pdf', 'image/jpeg', 'image/png']

/** Checks the file, asks for a signed link, then sends the file to it. */
export async function uploadKyc(bookingId: string, applicant: number, docId: string, file: File): Promise<CallResult<unknown>> {
  if (!KYC_TYPES.includes(file.type)) return { ok: false, error: 'Upload a PDF, JPG or PNG' }
  if (file.size <= 0 || file.size > MAX_KYC_BYTES) return { ok: false, error: 'File must be 10 MB or smaller' }
  const signed = await requestKycUpload(bookingId, applicant, docId, { name: file.name, type: file.type, size: file.size })
  if (!signed.ok) return signed
  const failed: CallResult<unknown> = { ok: false, error: 'The upload failed. Try again.' }
  if (!signed.data.url) return failed
  try {
    const sent = await fetch(signed.data.url, { method: 'PUT', headers: { 'Content-Type': file.type, 'x-goog-content-length-range': `0,${file.size}` }, body: file })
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
  useEffect(() => onSnapshot(doc(db, 'shared_documents', 'crm_settings'), snapshot => setSettings(settingsOf(snapshot.data()?.doc)), () => setSettings(settingsOf(undefined))), [])
  return settings
}

/** Executives only see their own bookings, so every list they open is filtered by owner. */
export const ownerFilter = (role: string, email: string): QueryConstraint[] => (role === 'executive' ? [where('execEmail', '==', email.trim().toLowerCase())] : [])

// ---- pure helpers ----
export const paymentLedger = (payment: Row): LedgerRow => ledgerRowOf(payment.id, payment)
export const balanceOf = (payment: Row) => { const row = paymentLedger(payment); return Math.max(0, row.amountPaise - (row.paidPaise ?? 0)) }
export const isOpening = (receipt: Row) => receipt.opening === true
export const receiptLabel = (receipt: Row) => (isOpening(receipt) ? `${text(receipt.number)} (Opening balance)` : text(receipt.number))
export const isReversal = (receipt: Row) => !!receipt.reversalOf

/** What a receipt of this amount would settle, in the order the admin chose. */
export function previewAllocation(amountPaise: number, payments: Row[], bookings: BookingSettings) {
  const open = payments.filter(payment => payment.archived !== true)
  const result = allocate(Math.max(0, Math.round(amountPaise)), open.map(paymentLedger), bookings.allocationOrder)
  return { ...result, lines: result.allocations.map(item => ({ ...item, label: text(open.find(payment => payment.id === item.rowId)?.milestone) || item.rowId })) }
}

export function forecastRows(payments: Row[], certs: Row[]): ForecastRow[] {
  const certified = new Set(certs.map(cert => `${cert.projectId}_${cert.rowKey}`))
  return payments.filter(payment => payment.archived !== true).map(payment => ({
    id: payment.id, dueOn: text(payment.due).slice(0, 10), balancePaise: balanceOf(payment), needsCertification: payment.needsCertification === true,
    certified: certified.has(`${payment.projectId}_${payment.rowKey}`), ownerEmail: text(payment.execEmail),
  }))
}

export const ageingOf = (payments: Row[], bookings: BookingSettings, today: string) =>
  ageing(payments.filter(payment => payment.archived !== true && payment.due).map(payment => ({ ...paymentLedger(payment), dueOn: text(payment.due).slice(0, 10) })), today, bookings.ageingBuckets)

/** Billed (ATS and ATB) against received, in paise. */
export function atsVsAtb(payments: Row[]) {
  const sums = { ats: { billed: 0, received: 0 }, atb: { billed: 0, received: 0 } }
  for (const payment of payments) {
    if (payment.archived === true) continue
    const row = paymentLedger(payment)
    const side = row.track === 'atb' ? sums.atb : sums.ats
    side.billed += row.amountPaise
    side.received += row.paidPaise ?? 0
  }
  return sums
}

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
export const receiptsCsv = (receipts: Row[]) => toCsv(receiptColumns(), receipts)

export function downloadCsv(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
