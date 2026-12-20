import { useEffect, useState } from 'react'
import { collection, onSnapshot, query, where } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../../firebase'
import type { Role } from '../../auth/roles'
import type { CrmSettings } from '../crmSettings'
import type { RoleKey } from '../../../functions/src/crm/bookingSettingsLib'
import type { ConfigItem } from '../../../functions/src/crm/listsLib'

export type Row = Record<string, any>
export type PanelProps = { booking: Row; customer: Row | null; settings: CrmSettings; role: Role }

const text = (value: unknown) => (typeof value === 'string' ? value : '')

// Same rule as the server's mayDo: admin, or a role the admin listed for this action. The server checks again.
export const can = (role: Role, settings: CrmSettings, key: RoleKey) => role.id === 'admin' || settings.bookings.roles[key].includes(role.id)

// Firestore timestamps, epoch numbers and ISO strings all come out as an ISO string.
export function isoOf(value: unknown): string {
  const at = value as { toMillis?: () => number; seconds?: number } | null
  if (typeof value === 'number') return Number.isFinite(value) ? new Date(value).toISOString() : ''
  if (at && typeof at.toMillis === 'function') return new Date(at.toMillis()).toISOString()
  if (at && typeof at.seconds === 'number') return new Date(at.seconds * 1000).toISOString()
  return text(value)
}

export type CallResult<TData> = { ok: true; data: TData } | { ok: false; error: string }

export async function callFn<TData = Row>(name: string, data: Record<string, unknown>): Promise<CallResult<TData>> {
  try {
    const response = await httpsCallable(functions, name)(data)
    return { ok: true, data: (response.data ?? {}) as TData }
  } catch (caught) {
    const { code, message } = (caught && typeof caught === 'object' ? caught : {}) as { code?: unknown; message?: unknown }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    // The server words its own refusals; the SDK's bare code names are not shown.
    const own = typeof code === 'string' && ['functions/failed-precondition', 'functions/invalid-argument', 'functions/not-found'].includes(code) && typeof message === 'string' && message.trim()
    return { ok: false, error: own ? (message as string) : 'Request failed. Try again.' }
  }
}

// Live rows of one collection for a booking.
export function useBookingRows<TRow>(collectionName: string, bookingId: string, parse: (id: string, data: Row) => TRow): { rows: TRow[]; loading: boolean; failed: boolean } {
  const [state, setState] = useState<{ key: string; rows: TRow[]; failed: boolean }>({ key: '', rows: [], failed: false })
  const key = `${collectionName}|${bookingId}`
  useEffect(() => {
    if (!bookingId) return undefined
    return onSnapshot(query(collection(db, collectionName), where('bookingId', '==', bookingId)),
      snapshot => setState({ key, rows: snapshot.docs.map(row => parse(row.id, row.data())), failed: false }),
      () => setState({ key, rows: [], failed: true }))
    // parse is a module-level function at every call site
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectionName, bookingId, key])
  return { rows: state.key === key ? state.rows : [], loading: !!bookingId && state.key !== key, failed: state.key === key && state.failed }
}

// ---- Documents -------------------------------------------------------------------------------------------------

export type DocRow = { id: string; kind: string; templateId: string; number: string; version: number; pdfPath: string; pdfToken: string; issuedAt: string; issuedBy: string; portalVisible: boolean; archived: boolean; kycWarning: boolean; kycMissing: string[] }

export function parseDocument(id: string, data: Row): DocRow {
  return {
    id, kind: text(data.kind), templateId: text(data.templateId), number: text(data.number), version: Number.isFinite(data.version) ? data.version : 1, pdfPath: text(data.pdfPath), pdfToken: text(data.pdfToken),
    issuedAt: isoOf(data.issuedAt), issuedBy: text(data.issuedBy), portalVisible: data.portalVisible === true, archived: data.archived === true, kycWarning: data.kycWarning === true,
    kycMissing: Array.isArray(data.kycMissing) ? data.kycMissing.filter((item): item is string => typeof item === 'string') : [],
  }
}

// The row holds the download token, so the link needs no storage call.
export const pdfUrl = (row: Pick<DocRow, 'pdfPath' | 'pdfToken'>, bucket = 'regal-park-crm.firebasestorage.app') =>
  row.pdfPath && row.pdfToken ? `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(row.pdfPath)}?alt=media&token=${encodeURIComponent(row.pdfToken)}` : ''

export type DocGroup = { number: string; current: DocRow; older: DocRow[] }

// One group per document number: the newest unarchived version is current, the rest are history.
export function groupDocuments(rows: DocRow[]): DocGroup[] {
  const byNumber = new Map<string, DocRow[]>()
  for (const row of rows) byNumber.set(row.number || row.id, [...(byNumber.get(row.number || row.id) ?? []), row])
  return [...byNumber.entries()].map(([number, versions]) => {
    const sorted = [...versions].sort((a, b) => b.version - a.version)
    const current = sorted.find(row => !row.archived) ?? sorted[0] // all archived: the panel shows it as Archived
    return { number, current, older: sorted.filter(row => row !== current) }
  }).sort((a, b) => b.current.issuedAt.localeCompare(a.current.issuedAt))
}

export const issueDocument = (bookingId: string, templateId: string) => callFn<{ number: string; version: number; kycWarning: boolean; url: string }>('issueCrmDocument', { bookingId, templateId })

// ---- Agreements ------------------------------------------------------------------------------------------------

export type AgreementTrack = 'ats' | 'atb'
export type AgreementView = { current: string; version: number; next: ConfigItem | null; canReissue: boolean }

// The server only accepts the next active step, or the same one again as a re-issue.
export function agreementView(statuses: ConfigItem[], stored: Row | undefined): AgreementView {
  const current = text(stored?.status)
  const from = statuses.findIndex(item => item.id === current)
  return { current, version: Number.isFinite(stored?.version) ? stored?.version : 0, next: statuses.find((item, position) => position > from && item.active) ?? null, canReissue: from >= 0 && statuses[from].active }
}

export const agreementStep = (bookingId: string, track: AgreementTrack, status: string) => callFn('bookingAgreementStep', { bookingId, track, status })

// ---- Loan and registration -------------------------------------------------------------------------------------

export type StepTrack = 'loan' | 'registration'
export type StepView = { id: string; label: string; done: boolean; by: string; at: string }

// Ticks live on the booking keyed by step id; admin list items that are switched off are not shown.
export function stepViews(items: ConfigItem[], stored: Row | undefined): StepView[] {
  const ticks = (stored?.items ?? {}) as Record<string, Row>
  return items.filter(item => item.active).map(item => ({ id: item.id, label: item.label, done: ticks[item.id]?.done === true, by: text(ticks[item.id]?.by), at: isoOf(ticks[item.id]?.at) }))
}

export const progressOf = (rows: { done: boolean }[]) => ({ done: rows.filter(row => row.done).length, total: rows.length })

export const setChecklistStep = (bookingId: string, track: StepTrack, stepId: string, done: boolean) => callFn('bookingChecklistStep', { bookingId, track, stepId, done })

// ---- Handover --------------------------------------------------------------------------------------------------

export const handoverSetItem = (bookingId: string, itemId: string, done: boolean) => callFn<{ progress: { done: number; total: number } }>('handoverSetItem', { bookingId, itemId, done })
export const handoverPossess = (bookingId: string, possessionOn: string) => callFn<{ possessionOn: string; dlpEndsOn: string; url: string; kycWarning: boolean }>('handoverPossess', { bookingId, possessionOn })

// Under DLP from possession until dlpEndsOn (inclusive).
export const underDlp = (dlpEndsOn: string, today: string) => !!dlpEndsOn && today <= dlpEndsOn

// One call at a time; a refusal comes back as a message for a Banner.
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async <TData,>(action: () => Promise<CallResult<TData>>): Promise<TData | null> => {
    if (busy) return null
    setBusy(true)
    setError('')
    const result = await action()
    setBusy(false)
    if (!result.ok) { setError(result.error); return null }
    return result.data
  }
  return { busy, error, run, clear: () => setError('') }
}
