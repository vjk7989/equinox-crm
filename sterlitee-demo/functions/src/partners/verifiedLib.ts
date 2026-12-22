// The partner commission reads. A browser can write lead.partner, so the server keeps its own record beside the lead.
import type { ConfigItem } from '../crm/listsLib'
import { partnerSettings } from './partnerSettingsLib'

type Row = Record<string, unknown>

// No rule names this collection, so no browser can read or write it.
export const verifiedPath = (leadId: string) => `lead_partners/${leadId}`

export const writtenPartner = (lead: Row | undefined): string => (typeof lead?.partner === 'string' ? lead.partner.trim() : '')

// How partner text is compared everywhere: case and repeated spaces do not make a different partner.
export const nameKey = (value: unknown): string => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

// The list id for a lead's text, whether it holds the id or the name; text that is on no list stays as written.
export function partnerIdOf(value: string, list: ConfigItem[]): string {
  const wanted = nameKey(value)
  return list.find(item => item.id.toLowerCase() === wanted || nameKey(item.label) === wanted)?.id ?? value.trim()
}

// A list id and that entry's name are the same partner.
export const samePartner = (first: string, second: string, list: ConfigItem[]): boolean => nameKey(partnerIdOf(first, list)) === nameKey(partnerIdOf(second, list))

// Written by the m23 migration once every existing lead with a partner has a record.
export const RECORDS_BACKFILLED = 'migrations/m23-partner-records'

// From then on, while first partners need approval, a lead without a record is one not approved yet.
export async function unrecordedPending(db: { doc: (path: string) => { get: () => Promise<{ exists: boolean }> } }, doc: Row | undefined): Promise<boolean> {
  return partnerSettings(doc?.partners).firstPartnerApproval && (await db.doc(RECORDS_BACKFILLED).get()).exists
}

// Without a record the lead's own value stands, exactly as before records existed, unless it is pending as above.
export function verifiedPartner(lead: Row | undefined, record: Row | undefined, list: ConfigItem[], pendingIfNone = false): string {
  const written = writtenPartner(lead)
  if (!record) return pendingIfNone ? '' : written
  const recorded = String(record.partner ?? '').trim()
  return samePartner(written, recorded, list) ? written : recorded
}
