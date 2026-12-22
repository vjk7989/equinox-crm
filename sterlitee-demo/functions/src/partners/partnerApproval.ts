// A new partner becomes active only when its approval is granted.
import { FieldValue } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { registerApproval } from '../approvalRegistry'
import { PARTNER_APPROVAL, PARTNER_APPROVAL_CHAIN } from './partnerSettingsLib'
import { readContext, writeList } from './partnerStore'

registerApproval(PARTNER_APPROVAL, PARTNER_APPROVAL_CHAIN, {
  collection: 'crm_partners',
  serverOnly: true,
  noReduce: true,
  approve: async (tx, db, approval, by, id) => {
    const ref = db.doc(`crm_partners/${approval.subjectId}`)
    const partner = (await tx.get(ref)).data()
    if (!partner) throw new HttpsError('not-found', 'Partner not found')
    if (partner.status !== 'pending' || partner.archived === true) throw new HttpsError('failed-precondition', 'This request has already been settled')
    const { list } = await readContext(tx, db)
    tx.update(ref, { status: 'active', approvedBy: by, approvedAt: FieldValue.serverTimestamp(), approvalId: id, version: Number(partner.version) + 1 })
    if (partner.listItemId) writeList(tx, db, list.map(item => (item.id === partner.listItemId ? { ...item, active: true } : item)))
  },
  reject: async (tx, db, approval, _by, id) => {
    const ref = db.doc(`crm_partners/${approval.subjectId}`)
    const partner = (await tx.get(ref)).data()
    if (partner?.status === 'pending') tx.update(ref, { status: 'rejected', approvalId: id, version: Number(partner.version) + 1 })
  },
})
