import '../options'
import { getFirestore, FieldValue, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { tdsTable } from '../crm/payablesLib'
import type { FinanceSettings } from '../crm/financeSettingsLib'
import { loadFinanceContext, requireFinance } from './financeAccess'

type Row = Record<string, unknown>
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/

export type VendorInput = {
  name: string; kindId: string; pan: string; gstin: string; state: string; tdsSection: string; termsDays: number; payeeKind: 'individual' | 'company'
  contact: { name: string; phone: string; email: string }; bankName: string; bankLast4: string
}

// Throws invalid-argument on the first problem. Only the bank name and last 4 digits are ever stored.
export function parseVendorInput(raw: unknown, ctx: { finance: FinanceSettings; kindIds: string[] }): VendorInput {
  const data = (raw ?? {}) as Row
  const fail = (message: string): never => { throw new HttpsError('invalid-argument', message) }
  const name = text(data.name, 120) || fail('Name is required')
  const kindId = text(data.kindId, 80)
  if (!ctx.kindIds.includes(kindId)) fail('Choose a vendor kind from the list')
  const pan = text(data.pan, 100).toUpperCase()
  if (pan && !PAN_PATTERN.test(pan)) fail('PAN is not valid')
  const gstin = text(data.gstin, 100).toUpperCase()
  if (gstin && !GSTIN_PATTERN.test(gstin)) fail('GSTIN is not valid')
  if (pan && gstin && gstin.slice(2, 12) !== pan) fail('GSTIN does not match the PAN')
  const tdsSection = text(data.tdsSection, 40)
  if (tdsSection && !Object.prototype.hasOwnProperty.call(tdsTable(ctx.finance), tdsSection)) fail('TDS section is not active')
  const termsDays = data.termsDays === undefined || data.termsDays === '' ? 30 : Number(data.termsDays)
  if (!Number.isInteger(termsDays) || termsDays < 0 || termsDays > 3650) fail('Payment terms must be 0 to 3650 days')
  const bankLast4 = text(data.bankLast4, 20)
  if (bankLast4 && !/^\d{4}$/.test(bankLast4)) fail('Give only the last 4 digits of the account')
  const contact = (data.contact ?? {}) as Row
  return {
    name, kindId, pan, gstin, state: text(data.state, 60), tdsSection, termsDays, payeeKind: data.payeeKind === 'individual' ? 'individual' : 'company',
    contact: { name: text(contact.name, 100), phone: text(contact.phone, 30), email: text(contact.email, 100) }, bankName: text(data.bankName, 80), bankLast4,
  }
}

async function findDuplicate(db: Firestore, field: 'pan' | 'gstin', value: string, selfId: string): Promise<boolean> {
  if (!value) return false
  const found = await db.collection('crm_vendors').where(field, '==', value).get()
  return found.docs.some(doc => doc.id !== selfId && doc.data().archived !== true)
}

export const vendorSave = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'recordBill')
  const ctx = await loadFinanceContext(db)
  const data = (request.data ?? {}) as Row
  const id = text(data.id, 200)
  const input = parseVendorInput(data, { finance: ctx.finance, kindIds: ctx.lists.vendorKinds.filter(kind => kind.active).map(kind => kind.id) })
  if (await findDuplicate(db, 'pan', input.pan, id)) throw new HttpsError('already-exists', 'A vendor with this PAN already exists')
  if (await findDuplicate(db, 'gstin', input.gstin, id)) throw new HttpsError('already-exists', 'A vendor with this GSTIN already exists')
  if (!id) {
    const ref = db.collection('crm_vendors').doc()
    await ref.set({ ...input, archived: false, createdBy: actor.email, created: FieldValue.serverTimestamp() })
    return { id: ref.id }
  }
  const ref = db.doc(`crm_vendors/${id}`)
  const existing = await ref.get()
  if (!existing.exists) throw new HttpsError('not-found', 'Vendor not found')
  if (existing.data()?.archived === true) throw new HttpsError('failed-precondition', 'The vendor is archived')
  await ref.update({ ...input, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
  return { id }
})

// Vendors are never deleted; archiving stops new bills, old ones stay.
export const vendorArchive = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'recordBill')
  const data = (request.data ?? {}) as Row
  const id = text(data.id, 200)
  const ref = db.doc(`crm_vendors/${id}`)
  if (!id || !(await ref.get()).exists) throw new HttpsError('not-found', 'Vendor not found')
  const archived = data.archived !== false
  if (!archived) {
    // Restoring must pass the same live-duplicate check as a new vendor.
    const vendor = (await ref.get()).data() as Row
    if (await findDuplicate(db, 'pan', text(vendor.pan, 20), id)) throw new HttpsError('already-exists', 'A vendor with this PAN already exists')
    if (await findDuplicate(db, 'gstin', text(vendor.gstin, 20), id)) throw new HttpsError('already-exists', 'A vendor with this GSTIN already exists')
  }
  await ref.update(archived ? { archived: true, archivedAt: FieldValue.serverTimestamp(), archivedBy: actor.email } : { archived: false, archivedAt: FieldValue.delete(), archivedBy: FieldValue.delete() })
  return { id, archived }
})
