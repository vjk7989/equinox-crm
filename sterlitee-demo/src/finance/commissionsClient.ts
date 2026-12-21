import { useEffect, useState } from 'react'
import { doc, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import { netPayout, sanitizeCommission, type CommissionSettings, type StatementRow } from '../../functions/src/crm/commissionLib'
import { callFn, downloadCsv, type Row } from '../crm/receivablesClient'
import { toCsv, type CsvColumn } from '../crm/csvExport'

export { callFn, downloadCsv, useCollection, type Row } from '../crm/receivablesClient'

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

export type EntryStatus = 'accrued' | 'payable' | 'in-payout' | 'paid' | 'clawback' | 'reversed'
export const STATUS_LABEL: Record<EntryStatus, string> = { accrued: 'Accrued', payable: 'Payable', 'in-payout': 'In payout', paid: 'Paid', clawback: 'Clawback', reversed: 'Reversed' }
export const STATUS_TONE: Record<EntryStatus, 'good' | 'warn' | 'bad' | 'info' | 'mute'> = { accrued: 'mute', payable: 'info', 'in-payout': 'warn', paid: 'good', clawback: 'bad', reversed: 'mute' }

/** Money a clawback row takes back, in paise (0 for a normal accrual). */
export const clawbackOf = (entry: Row) => (entry.kind === 'clawback' ? num(entry.accruedPaise) : num(entry.accruedPaise) < 0 ? -num(entry.accruedPaise) : 0)
export const isClawback = (entry: Row) => clawbackOf(entry) > 0 || entry.kind === 'clawback'

/** Server status 'eligible' is shown as Payable. */
export function statusOf(entry: Row): EntryStatus {
  if (entry.status === 'reversed') return 'reversed'
  if (isClawback(entry)) return 'clawback'
  if (entry.status === 'paid') return 'paid'
  if (entry.status === 'in-payout') return 'in-payout'
  if (entry.status === 'eligible') return 'payable'
  return 'accrued'
}

/** Name for a partner: one stored on the entry, else the CRM channel-partner list (matched by id or label), else the id. */
export function partnerNameOf(partnerId: string, entries: Row[], partners: { id: string; label: string }[]): string {
  const stored = entries.find(entry => entry.partnerId === partnerId && typeof entry.partnerName === 'string' && entry.partnerName.trim())
  if (stored) return String(stored.partnerName).trim()
  const wanted = partnerId.trim().toLowerCase()
  const match = partners.find(item => item.id.trim().toLowerCase() === wanted || item.label.trim().toLowerCase() === wanted)
  return match?.label || partnerId
}

/** A cancel reason must have text once trimmed. */
export const cleanReason = (reason: string): string | null => (reason.trim() ? reason.trim() : null)

const live = (entry: Row) => entry.archived !== true && entry.status !== 'reversed'
/** Open clawback left to deduct. A partly applied clawback carries the rest forward. */
export const openClawbackOf = (entry: Row) => (live(entry) && entry.status === 'eligible' && !entry.payoutId ? Math.max(0, clawbackOf(entry) - num(entry.appliedPaise)) : 0)
export const isPayable = (entry: Row) => live(entry) && !isClawback(entry) && entry.status === 'eligible' && !entry.payoutId

export type PartnerGroup = { partnerId: string; entries: Row[]; accruedPaise: number; payablePaise: number; inPayoutPaise: number; paidPaise: number; openClawbackPaise: number }

export function groupByPartner(entries: Row[]): PartnerGroup[] {
  const groups = new Map<string, PartnerGroup>()
  for (const entry of entries) {
    if (entry.archived === true) continue
    const partnerId = String(entry.partnerId ?? '')
    const group = groups.get(partnerId) ?? { partnerId, entries: [], accruedPaise: 0, payablePaise: 0, inPayoutPaise: 0, paidPaise: 0, openClawbackPaise: 0 }
    groups.set(partnerId, group)
    group.entries.push(entry)
    if (!live(entry)) continue
    const amount = num(entry.accruedPaise)
    if (!isClawback(entry)) {
      group.accruedPaise += amount
      if (isPayable(entry)) group.payablePaise += amount
      else if (entry.status === 'in-payout') group.inPayoutPaise += amount
      else if (entry.status === 'paid') group.paidPaise += amount
    }
    group.openClawbackPaise += openClawbackOf(entry)
  }
  return [...groups.values()].sort((a, b) => a.partnerId.localeCompare(b.partnerId))
}

/** Before TDS and GST: selected payable entries less the open clawbacks. The server works out tax and has the last word. */
export function previewPayout(entries: Row[], selectedIds: string[]) {
  const chosen = new Set(selectedIds)
  const payable = entries.filter(entry => isPayable(entry) && chosen.has(entry.id)).reduce((sum, entry) => sum + num(entry.accruedPaise), 0)
  const clawback = entries.reduce((sum, entry) => sum + openClawbackOf(entry), 0)
  return netPayout(Math.max(0, payable), clawback)
}

// ---- rules ----
/** Commission rules from CRM settings. null while loading; rules is [] until admin sets one. */
export function useCommissionSettings(): CommissionSettings | null {
  const [settings, setSettings] = useState<CommissionSettings | null>(null)
  useEffect(() => onSnapshot(doc(db, 'shared_documents', 'crm_settings'), snapshot => setSettings(safeCommission(snapshot.data()?.doc?.commission)), () => setSettings(safeCommission(undefined))), [])
  return settings
}
export function safeCommission(raw: unknown): CommissionSettings {
  try { return sanitizeCommission(raw) } catch { return sanitizeCommission(undefined) }
}

// ---- callables ----
export const requestPayout = (partnerId: string, entryIds: string[]) =>
  callFn<{ id: string; approvalId: string; grossPaise: number; clawbackAppliedPaise: number; tdsPaise: number; gstPaise: number; netPaise: number }>('commissionPayoutRequest', { partnerId, entryIds })
export const recordPayout = (form: { payoutId: string; paidOn: string; mode: string; reference: string }) => callFn<{ number?: string }>('commissionPayoutRecord', form)
export const cancelPayout = (payoutId: string, reason: string) => callFn('commissionPayoutCancel', { payoutId, reason })
export const fetchStatement = (partnerId: string, pdf = false) => callFn<{ rows: StatementRow[]; closingPaise: number; pdfBase64?: string }>('commissionStatement', { partnerId, pdf })

// ---- statement ----
const KIND_LABEL: Record<string, string> = { accrual: 'Accrual', payout: 'Payout', clawback: 'Clawback', reversal: 'Reversal' }
const rupeesText = (paise: number) => (paise / 100).toFixed(2)
const STATEMENT_COLUMNS: CsvColumn<StatementRow>[] = [
  { header: 'Date', value: row => row.date },
  { header: 'Type', value: row => KIND_LABEL[row.kind] ?? row.kind },
  { header: 'Reference', value: row => row.ref ?? '' },
  { header: 'Debit (INR)', value: row => rupeesText(row.debitPaise) },
  { header: 'Credit (INR)', value: row => rupeesText(row.creditPaise) },
  { header: 'Balance (INR)', value: row => rupeesText(row.balancePaise) },
]
/** toCsv puts a leading ' on text cells that start with = + - @ tab or CR; plain numbers are left alone. */
export const statementCsv = (rows: StatementRow[]) => toCsv(STATEMENT_COLUMNS, rows)
export const statementFilename = (partnerId: string, date = new Date()) => `commission-statement-${partnerId.replace(/[^\w-]/g, '_')}-${date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}`

export function downloadPdf(base64: string, filename: string) {
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
