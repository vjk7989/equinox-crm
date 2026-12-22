import '../options'
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireActor } from '../hr/auth'
import { loadFinanceRoles } from '../finance/financeAccess'
import { sanitizeLists } from '../crm/listsLib'
import { isSpendingBill } from './mktLib'
import { assertMarketing, crmDoc, idOf, monthOf, paiseOf, text, versionCheck, type Row } from './store'

// A bill decides what counts as spend, so putting one on a row or taking it off (archiving included) needs a finance role.
const mayTouchBills = async (db: Firestore, role: string) => role === 'admin' || (await loadFinanceRoles(db)).includes(role)

// The slot lock makes concurrent saves to one month and channel collide. The budget is touched too, so a reallocation being decided sees the new spend.
async function lockSlots(tx: Transaction, db: Firestore, slots: string[]): Promise<() => void> {
  const locks = await Promise.all([...new Set(slots)].map(async slot => {
    const lock = db.doc(`mkt_spend_slots/${slot}`)
    const budget = db.doc(`mkt_budgets/${slot}`)
    const [held, found] = [await tx.get(lock), await tx.get(budget)]
    return { lock, budget, rev: Number(held.data()?.rev) || 0, spendRev: found.exists ? Number(found.data()?.spendRev) || 0 : null }
  }))
  return () => locks.forEach(({ lock, budget, rev, spendRev }) => {
    tx.set(lock, { rev: rev + 1 })
    if (spendRev !== null) tx.update(budget, { spendRev: spendRev + 1 })
  })
}

// Request: { id?, version?, month, channelId, paise, projectId?, agencyId?, campaignId?, billId?, note? }. An id replaces that row's fields.
// With billId the amount and project come from the finance bill.
export const mktSpendSave = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const doc = await crmDoc(db)
  const settings = assertMarketing(actor, doc)
  const data = (request.data ?? {}) as Row
  const id = data.id ? idOf(data.id, 'Spend') : ''
  const month = monthOf(data.month)
  const channelId = text(data.channelId, 40)
  const agencyId = data.agencyId ? idOf(data.agencyId, 'Agency') : ''
  const campaignId = data.campaignId ? idOf(data.campaignId, 'Campaign') : ''
  const billId = data.billId ? idOf(data.billId, 'Bill') : ''
  const finance = await mayTouchBills(db, actor.role)
  const ref = id ? db.doc(`mkt_spend/${id}`) : db.collection('mkt_spend').doc()
  await db.runTransaction(async tx => {
    const before = id ? (await tx.get(ref)).data() : undefined
    if (id) {
      if (!before) throw new HttpsError('not-found', 'Spend row not found')
      versionCheck(before, data.version)
      if (before.archived === true) throw new HttpsError('failed-precondition', 'This spend row is archived')
    }
    if (channelId !== before?.channelId && !settings.channels.some(item => item.id === channelId && item.active)) throw new HttpsError('invalid-argument', 'Choose an active channel')

    let projectId = text(data.projectId)
    let paise: number
    const oldBillId = String(before?.billId ?? '')
    if (billId !== oldBillId && !finance) throw new HttpsError('permission-denied', 'Only finance roles can link or unlink a bill')
    const linkRef = billId ? db.doc(`mkt_bill_links/${billId}`) : null
    if (linkRef) {
      const bill = (await tx.get(db.doc(`crm_bills/${billId}`))).data()
      if (!bill) throw new HttpsError('not-found', 'Bill not found')
      if (!isSpendingBill(bill.status)) throw new HttpsError('failed-precondition', 'This bill is cancelled')
      const holder = String((await tx.get(linkRef)).data()?.spendId ?? '')
      if (holder && holder !== ref.id) throw new HttpsError('already-exists', 'This bill is already counted on another spend row')
      paise = paiseOf(bill.taxablePaise)
      if (data.paise !== undefined && data.paise !== paise) throw new HttpsError('invalid-argument', 'The amount comes from the bill')
      if (projectId && projectId !== bill.projectId) throw new HttpsError('invalid-argument', 'The bill belongs to another project')
      projectId = String(bill.projectId ?? '')
    } else {
      paise = paiseOf(data.paise)
      if (projectId && projectId !== before?.projectId && !sanitizeLists(doc.lists).projects.some(item => item.id === projectId && item.active)) throw new HttpsError('invalid-argument', 'Choose an active project')
    }
    if (agencyId && agencyId !== before?.agencyId) {
      const agency = (await tx.get(db.doc(`crm_partners/${agencyId}`))).data()
      if (agency?.kind !== 'agency' || agency.archived === true) throw new HttpsError('invalid-argument', 'Choose an agency')
    }
    if (campaignId && campaignId !== before?.campaignId) {
      const campaign = (await tx.get(db.doc(`mkt_campaigns/${campaignId}`))).data()
      if (!campaign || campaign.archived === true || campaign.channelId !== channelId) throw new HttpsError('invalid-argument', 'Choose a campaign of this channel')
    }

    const slot = `${month}_${channelId}`
    const release = await lockSlots(tx, db, before ? [slot, `${before.month}_${before.channelId}`] : [slot])
    // The same money typed by hand and linked as a bill would count twice, so one month, channel, project and agency holds only one kind.
    const same = await tx.get(db.collection('mkt_spend').where('month', '==', month).where('channelId', '==', channelId))
    const others = same.docs.filter(row => row.id !== ref.id && row.data().archived !== true && row.data().projectId === projectId && row.data().agencyId === agencyId && !!row.data().billId !== !!billId)
    // A row whose bill has been cancelled counts nothing, so it blocks nothing.
    const counting = await Promise.all(others.map(async row => !row.data().billId || isSpendingBill((await tx.get(db.doc(`crm_bills/${row.data().billId}`))).data()?.status)))
    const clash = counting.includes(true)
    if (clash) throw new HttpsError('already-exists', billId ? 'Typed spend is already recorded here. Link the bill on that row instead.' : 'Billed spend is already recorded here. Typed spend would count it twice.')

    const fields = { month, channelId, projectId, agencyId, campaignId, billId, paise, note: text(data.note, 500) }
    release()
    if (oldBillId && oldBillId !== billId) tx.set(db.doc(`mkt_bill_links/${oldBillId}`), { spendId: '' })
    if (linkRef) tx.set(linkRef, { spendId: ref.id })
    if (before) tx.update(ref, { ...fields, version: Number(before.version) + 1, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
    else tx.set(ref, { ...fields, version: 1, archived: false, createdBy: actor.email, created: FieldValue.serverTimestamp() })
  })
  return { id: ref.id }
})

// Request: { id, version }. Spend is archived, never deleted; its bill becomes free to link again.
export const mktSpendArchive = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  assertMarketing(actor, await crmDoc(db))
  const finance = await mayTouchBills(db, actor.role)
  const data = (request.data ?? {}) as Row
  const ref = db.doc(`mkt_spend/${idOf(data.id, 'Spend')}`)
  await db.runTransaction(async tx => {
    const before = (await tx.get(ref)).data()
    if (!before) throw new HttpsError('not-found', 'Spend row not found')
    versionCheck(before, data.version)
    if (before.archived === true) return
    if (before.billId && !finance) throw new HttpsError('permission-denied', 'Only finance roles can archive a row with a bill')
    const release = await lockSlots(tx, db, [`${before.month}_${before.channelId}`])
    release()
    if (before.billId) tx.set(db.doc(`mkt_bill_links/${before.billId}`), { spendId: '' })
    tx.update(ref, { archived: true, version: Number(before.version) + 1, archivedBy: actor.email, archivedAt: FieldValue.serverTimestamp() })
  })
  return { id: ref.id }
})
