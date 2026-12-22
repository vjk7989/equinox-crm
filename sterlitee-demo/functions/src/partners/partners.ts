import '../options'
import { isDeepStrictEqual } from 'node:util'
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { MAX_LABEL, maxItemsOf, newCustomId, type ConfigItem } from '../crm/listsLib'
import { submitServerApproval } from '../crmApprovals'
import { requireFinance } from '../finance/financeAccess'
import './partnerApproval'
import { PARTNER_APPROVAL } from './partnerSettingsLib'
import { dateOf, idOf, parsePartner, text, type PartnerFile, type PartnerStatus } from './partnersLib'
import { readContext, revokeLogins, writeList } from './partnerStore'
import { nameKey } from './verifiedLib'

type Row = Record<string, unknown>
const MAX_FILES = 200
const partnerRef = (db: Firestore, id: string) => db.doc(`crm_partners/${id}`)

// Partner records are part of the commission desk, so the same admin-set permission guards them.
const requirePartnerDesk = async (db: Firestore, request: Parameters<typeof requireFinance>[1]) => (await requireFinance(db, request, 'commission')).actor

const versionOf = (partner: Row, version: unknown) => {
  if (partner.version !== version) throw new HttpsError('aborted', 'Someone else changed this partner. Reload and try again.')
}

async function load(tx: Transaction, db: Firestore, id: string): Promise<Row> {
  const partner = (await tx.get(partnerRef(db, id))).data()
  if (!partner) throw new HttpsError('not-found', 'Partner not found')
  return partner
}

// PAN, GSTIN and (within a kind) a new name are unique among partners that are not archived. The lock documents make two concurrent saves collide.
async function claimKeys(tx: Transaction, db: Firestore, selfId: string, partner: Row, checkName: boolean): Promise<() => void> {
  const locks: ReturnType<Firestore['doc']>[] = []
  if (checkName) {
    const name = nameKey(String(partner.name))
    const lock = db.doc(`partner_keys/name-${String(partner.kind)}-${encodeURIComponent(name)}`)
    await tx.get(lock)
    const found = await tx.get(db.collection('crm_partners').where('kind', '==', partner.kind))
    if (found.docs.some(doc => doc.id !== selfId && doc.data().archived !== true && nameKey(String(doc.data().name)) === name)) throw new HttpsError('already-exists', 'A partner with this name already exists')
    locks.push(lock)
  }
  for (const [field, label] of [['pan', 'PAN'], ['gstin', 'GSTIN']] as const) {
    const value = partner[field]
    if (!value) continue
    const lock = db.doc(`partner_keys/${field}-${String(value)}`)
    await tx.get(lock)
    const found = await tx.get(db.collection('crm_partners').where(field, '==', value))
    if (found.docs.some(doc => doc.id !== selfId && doc.data().archived !== true)) throw new HttpsError('already-exists', `A partner with this ${label} already exists`)
    locks.push(lock)
  }
  return () => locks.forEach(lock => tx.set(lock, { partnerId: selfId }))
}

export const partnerSave = onCall(async request => {
  const db = getFirestore()
  const actor = await requirePartnerDesk(db, request)
  const data = (request.data ?? {}) as Row
  const input = parsePartner(data)
  const givenId = data.id ? idOf(data.id, 'Partner') : ''
  const wantedItem = data.listItemId ? idOf(data.listItemId, 'List entry') : ''

  const saved = await db.runTransaction(async tx => {
    const { settings, list } = await readContext(tx, db)
    const label = input.name.slice(0, MAX_LABEL)
    let existing: Row | undefined
    let id: string
    // A name already on the channel partner list: that entry is in use today, and this is its registry record.
    let listed: ConfigItem | undefined
    if (givenId) {
      id = givenId
      existing = await load(tx, db, id)
      versionOf(existing, data.version)
      if (existing.archived === true) throw new HttpsError('failed-precondition', 'The partner is archived')
      if (existing.kind !== input.kind) throw new HttpsError('invalid-argument', 'The kind cannot be changed')
    } else if (input.kind === 'cp') {
      listed = list.find(item => (wantedItem ? item.id === wantedItem : nameKey(item.label) === nameKey(label)))
      if (wantedItem && !listed) throw new HttpsError('not-found', 'That channel partner is not on the list')
      id = listed?.id ?? newCustomId(list.map(item => item.id))
      if ((await tx.get(partnerRef(db, id))).exists) throw new HttpsError('already-exists', 'This partner is already registered')
    } else {
      id = db.collection('crm_partners').doc().id
    }

    const listItemId = existing ? String(existing.listItemId ?? '') : input.kind === 'cp' ? id : ''
    const item = list.find(entry => entry.id === listItemId)
    // Approval is for newcomers: whoever already works with us stays active.
    const inUse = existing?.status === 'active' || !!listed?.active
    const status: PartnerStatus = inUse || !settings.approvalRequired ? 'active' : 'pending'

    if (listItemId && (!item || item.label !== label) && list.some(other => other.id !== listItemId && nameKey(other.label) === nameKey(label))) {
      throw new HttpsError('already-exists', 'Another channel partner has this name')
    }
    if (input.vendorId && input.vendorId !== existing?.vendorId) {
      const vendor = (await tx.get(db.doc(`crm_vendors/${input.vendorId}`))).data()
      if (!vendor || vendor.archived === true) throw new HttpsError('failed-precondition', 'That vendor is not available')
    }
    // The list is cut at its limit when read back, so an entry past it would be lost.
    if (listItemId && !item && list.length >= maxItemsOf('channelPartners')) throw new HttpsError('failed-precondition', `The channel partner list is full (${maxItemsOf('channelPartners')})`)
    const claim = await claimKeys(tx, db, id, input, !existing || nameKey(String(existing.name ?? '')) !== nameKey(input.name))

    // With approval switched off meanwhile, the open request has nothing left to decide, so it is closed as approved.
    const stale = existing?.status === 'pending' && status === 'active'
      ? (await tx.get(db.collection('approvals').where('subjectId', '==', id))).docs.filter(doc => doc.data().type === PARTNER_APPROVAL && doc.data().status === 'pending') : []

    claim()
    for (const doc of stale) {
      const log = [...((doc.data().log ?? []) as Row[]), { at: Date.now(), by: actor.email, action: 'auto-approve', note: 'Partner approval was turned off; the partner is active' }]
      tx.update(doc.ref, { status: 'approved', approverEmails: [], approverRoles: [], log })
    }
    if (listItemId) {
      // An entry the admin hid stays hidden; a newcomer is offered on leads only once active.
      const active = inUse ? item?.active ?? true : status === 'active'
      const next = { ...item, id: listItemId, label, active }
      if (!isDeepStrictEqual(item, next)) writeList(tx, db, item ? list.map(entry => (entry.id === listItemId ? next : entry)) : [...list, next])
    }
    const version = existing ? Number(existing.version) + 1 : 1
    // Changing the tax ids of an active partner needs no new approval, so the change is kept on the record.
    const taxChanges = existing?.status !== 'active' ? [] : (['pan', 'gstin'] as const).filter(field => String(existing[field] ?? '') !== input[field])
      .map(field => ({ field, old: String(existing[field] ?? ''), new: input[field], by: actor.email, at: new Date().toISOString() }))
    const base = existing ?? { kyc: [], agreements: [], archived: false, createdBy: actor.email, created: FieldValue.serverTimestamp() }
    const history = taxChanges.length ? { taxHistory: [...((existing?.taxHistory ?? []) as Row[]), ...taxChanges] } : {}
    tx.set(partnerRef(db, id), { ...base, ...history, ...input, listItemId, status, version, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
    return { id, status, version }
  })

  // Saving a pending or rejected partner asks for approval; an open request is returned, not doubled.
  if (saved.status === 'pending') await submitServerApproval(db, { type: PARTNER_APPROVAL, subjectId: saved.id, amount: 0, requestedBy: actor.email, summary: `New ${input.kind === 'cp' ? 'channel partner' : 'agency'}: ${input.name}` })
  return saved
})

// The commission desk keeps its own PAN and GSTIN for payouts and the registry never changes them; this shows both so a mismatch can be seen.
export const partnerTaxCheck = onCall(async request => {
  const db = getFirestore()
  await requirePartnerDesk(db, request)
  const id = idOf(((request.data ?? {}) as Row).id, 'Partner')
  const partner = (await partnerRef(db, id).get()).data()
  if (!partner) throw new HttpsError('not-found', 'Partner not found')
  const profile = (await db.doc(`crm_commission_partners/${String(partner.listItemId || id)}`).get()).data()
  const taxIds = (row: Row) => ({ pan: String(row.pan ?? ''), gstin: String(row.gstin ?? '') })
  const registry = taxIds(partner)
  const commission = profile ? taxIds(profile) : null
  return { registry, commission, mismatch: commission ? (['pan', 'gstin'] as const).filter(field => registry[field] !== commission[field]) : [] }
})

// Partners are never deleted. Archiving takes a channel partner off the lead form; past leads and commissions keep it.
export const partnerArchive = onCall(async request => {
  const db = getFirestore()
  const actor = await requirePartnerDesk(db, request)
  const data = (request.data ?? {}) as Row
  const id = idOf(data.id, 'Partner')
  const archived = data.archived !== false
  const result = await db.runTransaction(async tx => {
    const { list } = await readContext(tx, db)
    const partner = await load(tx, db, id)
    versionOf(partner, data.version)
    // Restoring must pass the same duplicate check as a new partner.
    const claim = archived ? undefined : await claimKeys(tx, db, id, partner, true)
    claim?.()
    if (partner.listItemId) writeList(tx, db, list.map(item => (item.id === partner.listItemId ? { ...item, active: !archived && partner.status === 'active' } : item)))
    const version = Number(partner.version) + 1
    tx.update(partnerRef(db, id), archived
      ? { archived: true, archivedAt: FieldValue.serverTimestamp(), archivedBy: actor.email, version }
      : { archived: false, archivedAt: FieldValue.delete(), archivedBy: FieldValue.delete(), version })
    return { id, archived, version }
  })
  // Restoring does not reopen logins; staff switch them on again.
  if (archived) await revokeLogins(db, id, actor.email)
  return result
})

// Records an uploaded KYC file or agreement. Entries are only ever added, so older versions stay.
export const partnerFileAdd = onCall(async request => {
  const db = getFirestore()
  const actor = await requirePartnerDesk(db, request)
  const data = (request.data ?? {}) as Row
  const id = idOf(data.id, 'Partner')
  const kind = data.kind === 'kyc' || data.kind === 'agreement' ? data.kind : null
  if (!kind) throw new HttpsError('invalid-argument', 'Kind must be kyc or agreement')
  const name = text(data.name, 'Name', 120)
  if (!name) throw new HttpsError('invalid-argument', 'Name is required')
  const path = text(data.path, 'File', 500)
  if (!path.startsWith(`partners/${id}/`) || path.endsWith('/') || path.includes('..')) throw new HttpsError('invalid-argument', 'The file must be in this partner’s folder')
  const expiresOn = dateOf(data.expiresOn, 'Expiry date')
  const docType = kind === 'kyc' ? text(data.docType, 'Document type', 40) : ''

  return db.runTransaction(async tx => {
    const { settings } = await readContext(tx, db)
    if (kind === 'kyc' && !settings.kycDocs.some(doc => doc.id === docType)) throw new HttpsError('invalid-argument', 'Unknown document type')
    const partner = await load(tx, db, id)
    if (partner.archived === true) throw new HttpsError('failed-precondition', 'The partner is archived')
    const field = kind === 'kyc' ? 'kyc' : 'agreements'
    const files = (partner[field] ?? []) as PartnerFile[]
    if (files.length >= MAX_FILES) throw new HttpsError('failed-precondition', 'This partner has too many files')
    const file: PartnerFile = { docType, name, path, expiresOn, addedBy: actor.email, at: new Date().toISOString() }
    const version = Number(partner.version) + 1
    tx.update(partnerRef(db, id), { [field]: [...files, file], version, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
    return { id, version }
  })
})
