import '../options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireActor } from '../hr/auth'
import { registerApproval } from '../approvalRegistry'
import { submitServerApproval } from '../crmApprovals'
import { MKT_REALLOC_CHAIN, MKT_REALLOC_TYPE, sanitizeMarketing } from './mktLib'
import { assertMarketing, channelSpent, crmDoc, monthOf, paiseOf, text, txRead, plainRead, versionCheck, type Row } from './store'

const budgetRef = (db: Firestore, month: string, channelId: string) => db.doc(`mkt_budgets/${month}_${channelId}`)
const short = () => new HttpsError('failed-precondition', 'This would take the channel below what it has already spent')

// Request: { month, channelId, paise, version?, reason? }. Admin only: everyone else moves budget through a reallocation approval.
export const mktBudgetSet = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = assertMarketing(actor, await crmDoc(db))
  if (actor.role !== 'admin') throw new HttpsError('permission-denied', 'Admins only')
  const data = (request.data ?? {}) as Row
  const month = monthOf(data.month)
  const channelId = text(data.channelId, 40)
  const paise = paiseOf(data.paise)
  if (!settings.channels.some(item => item.id === channelId)) throw new HttpsError('invalid-argument', 'Unknown channel')
  const ref = budgetRef(db, month, channelId)
  const spent = await channelSpent(db, plainRead, settings, month, channelId)
  await db.runTransaction(async tx => {
    const before = (await tx.get(ref)).data()
    if (before) versionCheck(before, data.version)
    const revision = { at: new Date().toISOString(), by: actor.email, fromPaise: before ? Number(before.paise) : null, toPaise: paise, reason: text(data.reason, 300) }
    if (before) tx.update(ref, { paise, version: Number(before.version) + 1, revisions: [...(before.revisions as unknown[]), revision] })
    else tx.set(ref, { month, channelId, paise, version: 1, spendRev: 0, revisions: [revision] })
  })
  // Allowed, as the admin decides, but said.
  return { id: ref.id, ...(paise < spent ? { warning: 'This budget is below what the channel has already spent' } : {}) }
})

// Request: { month, fromChannelId, toChannelId, paise, reason }. Records the request and sends it for approval.
export const mktReallocationRequest = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = assertMarketing(actor, await crmDoc(db))
  const data = (request.data ?? {}) as Row
  const month = monthOf(data.month)
  const fromChannelId = text(data.fromChannelId, 40)
  const toChannelId = text(data.toChannelId, 40)
  const paise = paiseOf(data.paise)
  const reason = text(data.reason, 300)
  if (!paise) throw new HttpsError('invalid-argument', 'Give an amount to move')
  if (!reason) throw new HttpsError('invalid-argument', 'Give a reason')
  if (fromChannelId === toChannelId) throw new HttpsError('invalid-argument', 'Choose two different channels')
  if (!settings.channels.some(item => item.id === fromChannelId)) throw new HttpsError('invalid-argument', 'Unknown channel')
  if (!settings.channels.some(item => item.id === toChannelId && item.active)) throw new HttpsError('invalid-argument', 'Choose an active channel')
  const budget = Number((await budgetRef(db, month, fromChannelId).get()).data()?.paise) || 0
  if (budget - paise < (await channelSpent(db, plainRead, settings, month, fromChannelId))) throw short()
  const ref = db.collection('mkt_reallocations').doc()
  await ref.set({ month, fromChannelId, toChannelId, paise, reason, status: 'pending', requestedBy: actor.email, created: FieldValue.serverTimestamp() })
  const label = (id: string) => settings.channels.find(item => item.id === id)?.label ?? id
  const approval = await submitServerApproval(db, { type: MKT_REALLOC_TYPE, subjectId: ref.id, amount: paise, requestedBy: actor.email, summary: `Move marketing budget of ${month} from ${label(fromChannelId)} to ${label(toChannelId)}: ${reason}` })
  return { id: ref.id, approvalId: approval.id }
})

registerApproval(MKT_REALLOC_TYPE, MKT_REALLOC_CHAIN, {
  collection: 'mkt_reallocations',
  serverOnly: true,
  noReduce: true,
  // Spend and budget are read again inside the decide transaction: two approvals on one channel cannot both take the same money.
  approve: async (tx, db, approval, by, id) => {
    const ref = db.doc(`mkt_reallocations/${approval.subjectId}`)
    const move = (await tx.get(ref)).data()
    if (!move || move.status !== 'pending') throw new HttpsError('failed-precondition', 'This request has already been settled')
    const month = String(move.month)
    const paise = Number(move.paise)
    const fromRef = budgetRef(db, month, String(move.fromChannelId))
    const toRef = budgetRef(db, month, String(move.toChannelId))
    const [from, to] = [(await tx.get(fromRef)).data(), (await tx.get(toRef)).data()]
    const settings = sanitizeMarketing(((await tx.get(db.doc('shared_documents/crm_settings'))).data()?.doc as Row | undefined)?.marketing)
    const spent = await channelSpent(db, txRead(tx), settings, month, String(move.fromChannelId))
    if (!from || Number(from.paise) - paise < spent) throw short()
    const revision = (before: number | null, after: number) => ({ at: new Date().toISOString(), by, fromPaise: before, toPaise: after, reason: String(move.reason), reallocationId: ref.id })
    tx.update(fromRef, { paise: Number(from.paise) - paise, version: Number(from.version) + 1, revisions: [...(from.revisions as unknown[]), revision(Number(from.paise), Number(from.paise) - paise)] })
    if (to) tx.update(toRef, { paise: Number(to.paise) + paise, version: Number(to.version) + 1, revisions: [...(to.revisions as unknown[]), revision(Number(to.paise), Number(to.paise) + paise)] })
    else tx.set(toRef, { month, channelId: move.toChannelId, paise, version: 1, spendRev: 0, revisions: [revision(null, paise)] })
    tx.update(ref, { status: 'approved', approvalId: id, decidedBy: by })
  },
  reject: async (tx, db, approval, by, id) => {
    tx.update(db.doc(`mkt_reallocations/${approval.subjectId}`), { status: 'rejected', approvalId: id, decidedBy: by })
  },
})
