// Vendor KYC and its approval (R9.1), beside the existing crm_vendors record. Account numbers stay server-side and are
// only ever sent back masked.
import type { Firestore, Transaction } from 'firebase-admin/firestore'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { registerApproval } from '../approvalRegistry'
import { submitServerApproval } from '../crmApprovals'
import { loadFinanceRoles } from '../finance/financeAccess'
import { requireActor } from '../hr/auth'
import { isOwnerEmail } from '../lib'
import { KYC_APPROVAL, KYC_CHAIN, sanitizeProcSettings } from './procLib'
import { stamp } from './requisitions'
import { bad, caller, closeStale, dataOf, idOf, may, refused, settingsRef, text, type History, type Row, type Need } from './store'
import { ACCOUNT_PATTERN, IFSC_PATTERN, idProblem, kycSnapshot, kycStateOf, maskAccount, KYC_HOLD } from './vendorKycLib'

type Bank = { holder: string; bankName: string; account: string; ifsc: string }
type KycFile = { docType: string; name: string; path: string; addedBy: string; at: string }
type Kyc = { bank?: Bank; files: KycFile[]; status: 'draft' | 'pending-approval' | 'approved' | 'rejected'; approved?: string; submitted?: string; approvalId?: string; version: number; history: History[] }

const signedIn = async (request: CallableRequest<unknown>, need: Need) => {
  const db = getFirestore()
  return caller(await requireActor(db, request), need)
}

const MAX_FILES = 50
const kycRef = (db: Firestore, id: string) => db.doc(`vendor_kyc/${id}`)

async function load(tx: Transaction, db: Firestore, id: string, version: unknown) {
  const vendor = (await tx.get(db.doc(`crm_vendors/${id}`))).data()
  if (!vendor || vendor.archived === true) throw refused('Choose a vendor that is not archived')
  const kyc = (await tx.get(kycRef(db, id))).data() as Kyc | undefined
  if ((kyc?.version ?? 0) !== (version ?? 0)) throw new HttpsError('aborted', 'Someone else changed this record. Reload and try again.')
  if (kyc?.status === 'pending-approval') throw refused('This KYC is waiting for approval')
  return { vendor, kyc }
}

// Vendors with their KYC standing. Files are named only to those who buy. Bank details and PAN go only to buyers and to
// those who may read crm_vendors (finance roles and admins); for others the fields are absent.
export const procVendorList = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'view')
  const buys = may(actor, settings, 'buy')
  const seesPrivate = buys || actor.isAdmin || (await loadFinanceRoles(db)).includes(actor.role)
  const kycs = new Map((await db.collection('vendor_kyc').get()).docs.map(snap => [snap.id, snap.data() as Kyc]))
  const rows = (await db.collection('crm_vendors').get()).docs.map(snap => {
    const vendor = snap.data()
    const kyc = kycs.get(snap.id)
    return {
      id: snap.id, name: String(vendor.name ?? ''), state: String(vendor.state ?? ''), gstin: String(vendor.gstin ?? ''),
      archived: vendor.archived === true, kycState: kycStateOf(vendor, kyc), version: kyc?.version ?? 0,
      ...(seesPrivate ? { pan: String(vendor.pan ?? ''), bank: kyc?.bank ? { ...kyc.bank, account: maskAccount(kyc.bank.account) } : null } : {}),
      files: buys ? kyc?.files ?? [] : [],
    }
  }).sort((a, b) => a.name.localeCompare(b.name))
  return { rows, kycDocs: settings.kycDocs, required: settings.requireVendorKyc, canBuy: buys }
})

// Request: { vendorId, version?, bank: { holder, bankName, account?, ifsc } }. No account keeps the stored one.
export const procVendorKycSave = onCall(async request => {
  const { db, actor } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const id = idOf(data.vendorId, 'Vendor')
  const given = (data.bank ?? {}) as Row
  const holder = text(given.holder, 100)
  const bankName = text(given.bankName, 80)
  const ifsc = text(given.ifsc, 11).toUpperCase()
  const account = text(given.account, 30).replace(/\s/g, '')
  if (!holder || !bankName) throw bad('Give the account holder and the bank')
  if (!IFSC_PATTERN.test(ifsc)) throw bad('IFSC is not valid')
  if (account && !ACCOUNT_PATTERN.test(account)) throw bad('The account number is 6 to 20 digits')
  return db.runTransaction(async tx => {
    const { kyc } = await load(tx, db, id, data.version)
    const bank: Bank = { holder, bankName, ifsc, account: account || kyc?.bank?.account || '' }
    if (!bank.account) throw bad('Give the account number')
    const same = !!kyc?.bank && (['holder', 'bankName', 'account', 'ifsc'] as const).every(key => kyc.bank![key] === bank[key])
    const version = (kyc?.version ?? 0) + 1
    // A changed account needs approval again.
    tx.set(kycRef(db, id), {
      ...kyc, bank, files: kyc?.files ?? [], status: same ? kyc.status : 'draft', version,
      history: [...(kyc?.history ?? []), stamp(actor.email, 'bank', `account ${maskAccount(bank.account)}, ${ifsc}`)],
    })
    return { vendorId: id, version }
  })
})

// Request: { vendorId, version?, docType, name, path }. The file is already in vendors/{vendorId}/; entries are only added.
export const procVendorFileAdd = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const id = idOf(data.vendorId, 'Vendor')
  const docType = text(data.docType, 40)
  if (!settings.kycDocs.some(doc => doc.id === docType && doc.active)) throw bad('Unknown document type')
  const name = text(data.name, 120)
  if (!name) throw bad('Name is required')
  const path = text(data.path, 500)
  if (!path.startsWith(`vendors/${id}/`) || path.endsWith('/') || path.includes('..')) throw bad('The file must be in this vendor’s folder')
  return db.runTransaction(async tx => {
    const { kyc } = await load(tx, db, id, data.version)
    const files = kyc?.files ?? []
    if (files.length >= MAX_FILES) throw refused('This vendor has too many files')
    const version = (kyc?.version ?? 0) + 1
    tx.set(kycRef(db, id), {
      ...kyc, status: kyc?.status ?? 'draft', version, files: [...files, { docType, name, path, addedBy: actor.email, at: new Date().toISOString() }],
      history: [...(kyc?.history ?? []), stamp(actor.email, 'file', name)],
    })
    return { vendorId: id, version }
  })
})

// Request: { vendorId, version }.
export const procVendorKycSubmit = onCall(async request => {
  const { db, actor } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const id = idOf(data.vendorId, 'Vendor')
  const found = await db.runTransaction(async tx => {
    const { vendor, kyc } = await load(tx, db, id, data.version)
    if (!kyc?.bank) throw refused('Add the bank details first')
    if (kycStateOf(vendor, kyc) === 'approved') throw refused('This KYC is already approved')
    const problem = idProblem(vendor)
    if (problem) throw refused(problem)
    const close = await closeStale(tx, db, KYC_APPROVAL, id, actor.email)
    close()
    // The vendor as the approver will see it, with the bank it will carry once approved.
    const submitted = kycSnapshot({ ...vendor, bankName: kyc.bank.bankName, bankLast4: kyc.bank.account.slice(-4) })
    tx.update(kycRef(db, id), { status: 'pending-approval', submitted, version: kyc.version + 1, history: [...kyc.history, stamp(actor.email, 'submit')] })
    return { name: String(vendor.name ?? ''), status: kyc.status, version: kyc.version + 1 }
  })
  try {
    const approval = await submitServerApproval(db, { type: KYC_APPROVAL, subjectId: id, amount: 0, requestedBy: actor.email, summary: `KYC of ${found.name}: check the PAN and bank account on the vendor` })
    await kycRef(db, id).update({ approvalId: approval.id })
    return { vendorId: id, approvalId: approval.id, version: found.version }
  } catch (error) {
    await kycRef(db, id).update({ status: 'draft' })
    throw error
  }
})

registerApproval(KYC_APPROVAL, KYC_CHAIN, {
  collection: 'vendor_kyc',
  serverOnly: true,
  noReduce: true,
  approve: async (tx, db, approval, by) => {
    // Whoever approves must be able to see what is approved; their role is read at the time of deciding.
    const role = String((await tx.get(db.doc(`allowlist/${by}`))).data()?.role ?? '')
    const settings = sanitizeProcSettings((await tx.get(settingsRef(db))).data())
    const isAdmin = role === 'admin' || isOwnerEmail(by)
    if (!may({ email: by, role, isAdmin, isHr: false }, settings, 'buy')) throw refused('Only an admin or a buyer can approve this: they can see the bank details and papers.')
    const vendorRef = db.doc(`crm_vendors/${approval.subjectId}`)
    const vendor = (await tx.get(vendorRef)).data()
    const kyc = (await tx.get(kycRef(db, approval.subjectId))).data() as Kyc | undefined
    if (!kyc?.bank || kyc.status !== 'pending-approval' || !vendor || vendor.archived === true) throw refused('This KYC is no longer waiting for this approval')
    const bank = { bankName: kyc.bank.bankName, bankLast4: kyc.bank.account.slice(-4) }
    // PAN or GSTIN edited since the request: it has to be sent again.
    if (kycSnapshot({ ...vendor, ...bank }) !== kyc.submitted) throw refused('The vendor changed after this was sent; reject it and send it again')
    const held = (await tx.get(db.collection('crm_bills').where('vendorId', '==', approval.subjectId))).docs.filter(doc => doc.data().kycHold === true && doc.data().hold === true)
    // A bill held only for this is free again; one held for something else as well keeps that.
    for (const doc of held) {
      const holdReason = String(doc.data().holdReason ?? '').split('. ').filter(part => part !== KYC_HOLD).join('. ')
      tx.update(db.doc(`crm_bills/${doc.id}`), { hold: holdReason !== '', holdReason, kycHold: false })
    }
    tx.update(kycRef(db, approval.subjectId), { status: 'approved', approved: kyc.submitted, version: kyc.version + 1, history: [...kyc.history, stamp(by, 'approve')] })
    tx.update(vendorRef, bank)
  },
  reject: async (tx, db, approval, by) => {
    const kyc = (await tx.get(kycRef(db, approval.subjectId))).data() as Kyc | undefined
    if (kyc?.status === 'pending-approval') tx.update(kycRef(db, approval.subjectId), { status: 'rejected', version: kyc.version + 1, history: [...kyc.history, stamp(by, 'reject')] })
  },
})
