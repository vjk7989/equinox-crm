// An agency's invoice or claim, entered by staff or through the portal. It becomes a bill only through billCreate.
import { FieldValue, type Firestore } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { istToday } from '../crm/receiptLib'
import { dateOf, idOf, text } from './partnersLib'

type Row = Record<string, unknown>

export const claimKeyPath = (partnerId: string, invoiceNo: string) => `partner_keys/claim-${partnerId}-${encodeURIComponent(invoiceNo.toLowerCase())}`

export async function createClaim(db: Firestore, partnerId: string, raw: Row, by: string): Promise<{ id: string }> {
  const kind = raw.kind === 'claim' ? 'claim' : 'invoice'
  const invoiceNo = text(raw.invoiceNo, 'Invoice number', 40)
  const invoiceDate = dateOf(raw.invoiceDate, 'Invoice date')
  const amountPaise = raw.amountPaise
  if (!invoiceNo || !invoiceDate) throw new HttpsError('invalid-argument', 'Invoice number and date are required')
  if (!Number.isSafeInteger(amountPaise) || (amountPaise as number) <= 0) throw new HttpsError('invalid-argument', 'Amount must be whole paise above zero')
  const contractId = raw.contractId ? idOf(raw.contractId, 'Contract') : ''
  const description = text(raw.description, 'Description', 500)

  return db.runTransaction(async tx => {
    const partner = (await tx.get(db.doc(`crm_partners/${partnerId}`))).data()
    if (partner?.kind !== 'agency' || partner.status !== 'active' || partner.archived === true) throw new HttpsError('failed-precondition', 'Only an active agency can raise claims')
    const contract = contractId ? (await tx.get(db.doc(`agency_contracts/${contractId}`))).data() : undefined
    if (contractId && contract?.partnerId !== partnerId) throw new HttpsError('not-found', 'Contract not found')
    const end = String(contract?.to ?? '')
    // Accepted all the same; staff are told so they can decide.
    const note = contract && (contract.status !== 'active' || (end && end < istToday())) ? `contract ended${end ? ` on ${end}` : ''}` : ''
    const lockRef = db.doc(claimKeyPath(partnerId, invoiceNo))
    if ((await tx.get(lockRef)).data()?.claimId) throw new HttpsError('already-exists', 'This invoice number is already recorded')
    const ref = db.collection('agency_claims').doc()
    tx.set(lockRef, { claimId: ref.id })
    tx.set(ref, { partnerId, kind, invoiceNo, invoiceDate, amountPaise, contractId, description, status: 'submitted', billId: '', ...(note ? { staffNote: note } : {}), by, created: FieldValue.serverTimestamp() })
    return { id: ref.id }
  })
}
