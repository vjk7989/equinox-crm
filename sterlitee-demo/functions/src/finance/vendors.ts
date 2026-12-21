import '../options'
import { getFirestore, FieldValue, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { tdsTable } from '../crm/payablesLib'
import { GSTIN_PATTERN, PAN_PATTERN, vendorProblems } from '../crm/vendorLib'
import type { FinanceSettings } from '../crm/financeSettingsLib'
import { loadFinanceContext, requireFinance } from './financeAccess'

type Row = Record<string, unknown>
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export { PAN_PATTERN, GSTIN_PATTERN }

export type VendorInput = {
  name: string; kindId: string; pan: string; gstin: string; state: string; tdsSection: string; termsDays: number; payeeKind: 'individual' | 'company'
  contact: { name: string; phone: string; email: string }; bankName: string; bankLast4: string
}

// Throws invalid-argument on the first problem. Only the bank name and last 4 digits are ever stored.
export function parseVendorInput(raw: unknown, ctx: { finance: FinanceSettings; kindIds: string[] }): VendorInput {
  const data = (raw ?? {}) as Row
  const fail = (message: string): never => { throw new HttpsError('invalid-argument', message) }
  const name = text(data.name, 120), kindId = text(data.kindId, 80), pan = text(data.pan, 100).toUpperCase(), gstin = text(data.gstin, 100).toUpperCase()
  const tdsSection = text(data.tdsSection, 40), bankLast4 = text(data.bankLast4, 20)
  const problem = vendorProblems({ name, kindId, pan, gstin, tdsSection, termsDays: data.termsDays, bankLast4 }, { kindIds: ctx.kindIds, tdsIds: Object.keys(tdsTable(ctx.finance)) })[0]
  if (problem) fail(problem.message)
  const termsDays = data.termsDays === undefined || data.termsDays === '' ? 30 : Number(data.termsDays)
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
