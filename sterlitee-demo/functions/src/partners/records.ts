// What the staff screen shows about one partner from collections the browser cannot read.
import '../options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireFinance } from '../finance/financeAccess'
import { idOf } from './partnersLib'

type Row = Record<string, unknown>
const LOG_SHOWN = 200

const of = async (db: Firestore, name: string, partnerId: string): Promise<(Row & { id: string })[]> =>
  (await db.collection(name).where('partnerId', '==', partnerId).get()).docs.map(doc => ({ ...(doc.data() as Row), id: doc.id }))

// Only the named fields leave the server, so nothing else stored on a record can.
const pick = (row: Row, fields: string[]): Row => Object.fromEntries(fields.map(field => [field, row[field] ?? '']))

export const partnerRecords = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const partnerId = idOf((request.data as Row | null)?.partnerId, 'Partner')
  if (!(await db.doc(`crm_partners/${partnerId}`).get()).exists) throw new HttpsError('not-found', 'Partner not found')
  const [logins, contracts, targets, claims] = await Promise.all(['partner_logins', 'agency_contracts', 'agency_targets', 'agency_claims'].map(name => of(db, name, partnerId)))
  const billStatus = async (billId: unknown): Promise<string> => (billId ? String((await db.doc(`crm_bills/${String(billId)}`).get()).data()?.status ?? '') : '')
  return {
    logins: logins.map(row => ({ uid: row.id, ...pick(row, ['username', 'name']), active: row.active === true })),
    contracts: contracts.map(row => pick(row, ['id', 'title', 'from', 'to', 'amountPaise', 'terms', 'status'])),
    targets: targets.map(row => pick(row, ['month', 'leads', 'visits', 'bookings'])),
    claims: await Promise.all(claims.map(async row => ({ ...pick(row, ['id', 'kind', 'invoiceNo', 'invoiceDate', 'amountPaise', 'description', 'status', 'reason', 'staffNote']), billStatus: await billStatus(row.billId) }))),
    ...(actor.isAdmin ? {
      accessLog: (await of(db, 'partner_access_log', partnerId)).map(row => pick(row, ['at', 'username', 'action']))
        .sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, LOG_SHOWN),
    } : {}),
  }
})
