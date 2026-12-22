// Partner input checks and expiry alerts. Pure; dates are IST YYYY-MM-DD.
import { HttpsError } from 'firebase-functions/v2/https'
import { GSTIN_PATTERN, PAN_PATTERN } from '../crm/vendorLib'
import type { PartnerKind } from './partnerSettingsLib'

type Row = Record<string, unknown>

export type PartnerStatus = 'pending' | 'active' | 'rejected'
export type PartnerFile = { docType: string; name: string; path: string; expiresOn: string; addedBy: string; at: string }
export type PartnerInput = { kind: PartnerKind; name: string; pan: string; gstin: string; state: string; reraNo: string; reraExpiry: string; vendorId: string }

const fail = (message: string): never => { throw new HttpsError('invalid-argument', message) }
export const text = (value: unknown, label: string, max: number): string => {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.trim().length > max) return fail(`${label} must be text up to ${max} characters`)
  return value.trim()
}
export const idOf = (value: unknown, label: string): string => {
  const id = text(value, label, 120)
  if (!id || id.includes('/') || id === '.' || id === '..' || /^__.*__$/.test(id)) fail(`${label} is required`)
  return id
}
export const dateOf = (value: unknown, label: string): string => {
  const date = text(value, label, 10)
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) fail(`${label} must be a date`)
  return date
}

// Only the name and kind are required; everything else can be filled in later.
export function parsePartner(raw: unknown): PartnerInput {
  const data = (raw ?? {}) as Row
  const kind: PartnerKind = data.kind === 'cp' || data.kind === 'agency' ? data.kind : fail('Kind must be cp or agency')
  const name = text(data.name, 'Name', 120) || fail('Name is required')
  const pan = text(data.pan, 'PAN', 10).toUpperCase()
  const gstin = text(data.gstin, 'GSTIN', 15).toUpperCase()
  if (pan && !PAN_PATTERN.test(pan)) fail('PAN is not valid')
  if (gstin && !GSTIN_PATTERN.test(gstin)) fail('GSTIN is not valid')
  if (pan && gstin && gstin.slice(2, 12) !== pan) fail('GSTIN does not match the PAN')
  return { kind, name, pan, gstin, state: text(data.state, 'State', 60), reraNo: text(data.reraNo, 'RERA number', 60), reraExpiry: dateOf(data.reraExpiry, 'RERA expiry'), vendorId: text(data.vendorId, 'Vendor', 120) }
}

export type ExpiryAlert = { id: string; title: string }

// The current RERA date, the latest upload of each KYC document and the latest agreement; older versions are history.
export function expiryAlerts(partnerId: string, partner: Row, alertDays: number[], today: string): ExpiryAlert[] {
  const latest = new Map<string, { label: string; expiresOn: string }>([['rera', { label: 'RERA registration', expiresOn: String(partner.reraExpiry ?? '') }]])
  for (const file of (partner.kyc ?? []) as PartnerFile[]) latest.set(`kyc-${file.docType}`, { label: file.name, expiresOn: file.expiresOn })
  const agreement = ((partner.agreements ?? []) as PartnerFile[]).at(-1)
  if (agreement) latest.set('agreement', { label: 'Agreement', expiresOn: agreement.expiresOn })
  const alerts: ExpiryAlert[] = []
  for (const [item, { label, expiresOn }] of latest) {
    const days = (Date.parse(expiresOn) - Date.parse(today)) / 86_400_000
    if (Number.isNaN(days)) continue
    // The tightest threshold reached, so a missed run still alerts and each threshold alerts once.
    const threshold = days < 0 ? 'expired' : [...alertDays].sort((a, b) => a - b).find(limit => days <= limit)
    if (threshold === undefined) continue
    alerts.push({ id: `partner-expiry-${partnerId}-${item}-${expiresOn}-${threshold}`, title: `${String(partner.name)}: ${label} ${days < 0 ? 'expired' : 'expires'} on ${expiresOn}` })
  }
  return alerts
}
