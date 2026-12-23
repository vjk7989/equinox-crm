// Client side of the partner registry (functions/src/partners). Records are server-written; files live in Storage under partners/{id}/.
import { useCallback, useEffect, useState } from 'react'
import { doc, onSnapshot, where } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage'
import { partnerSettings, type PartnerKind, type PartnerSettings } from '../../functions/src/partners/partnerSettingsLib'
import { useCollection, type CallResult, type Row } from '../crm/receivablesClient'
import { db, functions, storage } from '../firebase'
import { compressImage } from '../imageCompress'

export type { PartnerKind, PartnerSettings }
// Mirrors of the server shapes (partnersLib.ts, attribution.ts): importing those files would type-check server code in the app build.
export type PartnerStatus = 'pending' | 'active' | 'rejected'
export type PartnerFile = { docType: string; name: string; path: string; expiresOn: string; addedBy: string; at: string }
export type AttributionEntry = { at: string; day: string; partnerId: string; partnerName: string; source: string }
export type Partner = {
  id: string; kind: PartnerKind; name: string; pan: string; gstin: string; state: string; reraNo: string; reraExpiry: string; vendorId: string
  listItemId: string; status: PartnerStatus; version: number; archived: boolean; kyc: PartnerFile[]; agreements: PartnerFile[]; staff?: StaffPerson[]
  createdBy?: string; approvedBy?: string; updatedBy?: string; archivedBy?: string; taxHistory?: { field: string; old: string; new: string; by: string; at: string }[]
}
export const KIND_LABEL: Record<PartnerKind, string> = { cp: 'Channel partner', agency: 'Agency' }
export const STATUS_BADGE: Record<PartnerStatus, { tone: 'good' | 'warn' | 'bad'; label: string }> = {
  active: { tone: 'good', label: 'Active' }, pending: { tone: 'warn', label: 'Waiting for approval' }, rejected: { tone: 'bad', label: 'Rejected' },
}

// ---- expiry (same days the server alerts on) ----
export const todayIst = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
export type Expiry = { tone: 'good' | 'warn' | 'bad'; label: string }
export function expiryState(date: string, alertDays: number[], today = todayIst()): Expiry | null {
  const days = (Date.parse(date) - Date.parse(today)) / 86_400_000
  if (Number.isNaN(days)) return null
  if (days < 0) return { tone: 'bad', label: `Expired ${date}` }
  return { tone: days <= Math.max(0, ...alertDays) ? 'warn' : 'good', label: `Valid till ${date}` }
}

// Uploads of one kind, newest first. Entries are only ever added on the server, so the order is the version order.
export const versionsOf = (files: PartnerFile[] | undefined, docType?: string) => (files ?? []).filter(file => docType === undefined || file.docType === docType).slice().reverse()

// The worst of the current RERA date, the latest upload of each document and the latest agreement.
export function worstExpiry(partner: Partner, alertDays: number[], today = todayIst()): Expiry | null {
  const latest = [...new Set((partner.kyc ?? []).map(file => file.docType))].map(docType => versionsOf(partner.kyc, docType)[0].expiresOn)
  const states = [partner.reraExpiry, ...latest, versionsOf(partner.agreements)[0]?.expiresOn ?? ''].flatMap(date => expiryState(date, alertDays, today) ?? [])
  const rank = { bad: 0, warn: 1, good: 2 }
  return states.sort((a, b) => rank[a.tone] - rank[b.tone] || a.label.slice(-10).localeCompare(b.label.slice(-10)))[0] ?? null
}

// ---- reads ----
export const usePartners = (enabled: boolean) => useCollection('crm_partners', 'partners', () => [], enabled)
export const useAttributions = (partnerId: string) => useCollection('attribution_log', `attribution-${partnerId}`, () => [where('partnerId', '==', partnerId)])
export const useCommissionRows = (listItemId: string) => useCollection('crm_commissions', `commissions-${listItemId}`, () => [where('partnerId', '==', listItemId)], Boolean(listItemId))

// The `partners` settings. null while loading.
export function usePartnerSettings(): { settings: PartnerSettings | null; failed: boolean; retry: () => void } {
  const [state, setState] = useState<{ settings: PartnerSettings | null; failed: boolean }>({ settings: null, failed: false })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => onSnapshot(doc(db, 'shared_documents', 'crm_settings'),
    snapshot => setState({ settings: partnerSettings(snapshot.data()?.doc?.partners), failed: false }),
    () => setState({ settings: null, failed: true })), [attempt])
  const retry = useCallback(() => setAttempt(count => count + 1), [])
  return { ...state, retry }
}

// ---- callables ----
// These codes carry a message written for the person using the screen.
const SHOWN = ['functions/already-exists', 'functions/aborted', 'functions/failed-precondition', 'functions/invalid-argument', 'functions/not-found']
async function call<T = Row>(name: string, data: Record<string, unknown>): Promise<CallResult<T>> {
  try {
    return { ok: true, data: (await httpsCallable(functions, name)(data)).data as T }
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    // An undeployed function answers not-found with no message of its own.
    return { ok: false, error: code && message && message !== 'not-found' && SHOWN.includes(code) ? message : "Couldn't reach the server. Try again." }
  }
}

export type PartnerForm = { id?: string; version?: number; listItemId?: string; kind: PartnerKind; name: string; pan: string; gstin: string; state: string; reraNo: string; reraExpiry: string; vendorId: string }
export const savePartner = (form: PartnerForm) => call<{ id: string; status: PartnerStatus }>('partnerSave', form)
export const archivePartner = (id: string, version: number, archived: boolean) => call('partnerArchive', { id, version, archived })
export type TaxCheck = { registry: { pan: string; gstin: string }; commission: { pan: string; gstin: string } | null; mismatch: ('pan' | 'gstin')[] }
export const checkTax = (id: string) => call<TaxCheck>('partnerTaxCheck', { id })
export type AttributionCheck = { current: string; entries: AttributionEntry[]; suggested: AttributionEntry; commission: 'none' | 'accrued' | 'paid'; note: string }
export const checkAttribution = (leadId: string) => call<AttributionCheck>('attributionCheck', { leadId })
// partnerId '' gives the customer back to the company.
export const requestAttribution = (form: { leadId: string; partnerId: string; reason: string }) => call<{ id: string; note: string }>('attributionRequest', form)
export const disputeCommission = (bookingId: string, disputed: boolean, reason: string) => call('commissionDispute', { bookingId, disputed, reason })

// ---- files ----
export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png']
export type FileMeta = { kind: 'kyc' | 'agreement'; docType: string; name: string; expiresOn: string }

// A new path for every upload, so an earlier version is never overwritten. Photos are compressed; PDFs go as they are.
export async function uploadPartnerFile(id: string, meta: FileMeta, file: File): Promise<CallResult<unknown>> {
  if (!FILE_TYPES.includes(file.type)) return { ok: false, error: 'Upload a PDF, JPG or PNG' }
  const sent = file.type === 'application/pdf' ? file : await compressImage(file)
  if (sent.size <= 0 || sent.size > MAX_FILE_BYTES) return { ok: false, error: 'File must be 10 MB or smaller' }
  const path = `partners/${id}/${meta.kind}-${Date.now()}-${sent.name.replace(/[^\w.-]/g, '_')}`
  try {
    await uploadBytes(ref(storage, path), sent, { contentType: sent.type })
  } catch {
    return { ok: false, error: 'The upload failed. Try again.' }
  }
  return call('partnerFileAdd', { id, ...meta, path })
}

export const fileUrl = (path: string) => getDownloadURL(ref(storage, path))

// ---- logins and agency records ----
export type StaffPerson = { name: string; role: string; phone: string; email: string }
export type PartnerLogin = { uid: string; username: string; name: string; active: boolean }
export type Contract = { id: string; title: string; from: string; to: string; amountPaise: number; terms: string; status: string }
export type Target = { month: string; leads: number; visits: number; bookings: number }
export type Claim = { id: string; kind: string; invoiceNo: string; invoiceDate: string; amountPaise: number; description: string; status: string; reason?: string; staffNote?: string; billStatus?: string }
export type AccessEntry = { at: string; username: string; action: string }
// accessLog is sent to admins only.
export type PartnerRecordsData = { logins: PartnerLogin[]; contracts: Contract[]; targets: Target[]; claims: Claim[]; accessLog?: AccessEntry[] }
// These collections are closed to clients, so they are read through this callable.
export const partnerRecords = (partnerId: string) => call<PartnerRecordsData>('partnerRecords', { partnerId })
export const createLogin = (data: { partnerId: string; username: string; name: string; tempPassword: string }) => call('partnerLoginCreate', data)
export const resetLogin = (uid: string, tempPassword: string) => call('partnerLoginReset', { uid, tempPassword })
export const setLoginActive = (uid: string, active: boolean) => call('partnerLoginSetActive', { uid, active })
export const saveContract = (data: Omit<Contract, 'id'> & { partnerId: string; id?: string }) => call('agencyContractSave', data)
export const saveTarget = (data: Target & { partnerId: string }) => call('agencyTargetSave', data)
export const saveStaff = (partnerId: string, staff: StaffPerson[]) => call('agencyStaffSave', { partnerId, staff })
export const rejectClaim = (id: string, reason: string) => call('agencyClaimReject', { id, reason })
export type ClaimBill = { id: string; projectId: string; departmentId: string; headId: string; gstRateBp: number; tdsSection?: string }
export const billClaim = (data: ClaimBill) => call<{ number: string; billStatus: string; holdReason?: string; warning?: string }>('agencyClaimBill', data)
export const terminateAgency = (id: string, reason: string) => call('agencyTerminate', { id, reason })

// ---- ranking ----
export type Figures = { leads: number; visits: number; bookings: number; commissionPaise: number }
export type Ranking = { totals: Figures; months: (Figures & { month: string })[]; partners: (Figures & { partnerId: string; name: string })[] }
export const partnerRanking = (data: { from: string; to: string; projectId: string }) => call<Ranking>('partnerRanking', data)
