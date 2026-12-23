// Records a lead's partner the first time there is one, and tells the admins when the lead later says something else.
// It also keeps the lookup keys that registration searches by.
import '../options'
import { createHash } from 'node:crypto'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { sanitizeLists } from '../crm/listsLib'
import { phoneKey } from '../leadIntake'
import { partnerSettings } from './partnerSettingsLib'
import { adminEmails } from './partnerStore'
import { nameKey, RECORDS_BACKFILLED, samePartner, verifiedPath, writtenPartner } from './verifiedLib'

type Row = Record<string, unknown>

export async function recordLeadPartner(db: Firestore, leadId: string, before: Row | undefined, after: Row | undefined, now = new Date()): Promise<void> {
  if (!after) return
  const written = writtenPartner(after)
  const previous = writtenPartner(before)
  if (before && written === previous) return
  const at = now.toISOString()
  const by = String(after.updatedBy ?? '')
  const flag = await db.runTransaction(async tx => {
    const doc = (await tx.get(db.doc('shared_documents/crm_settings'))).data()?.doc
    const list = sanitizeLists(doc?.lists).channelPartners
    const ref = db.doc(verifiedPath(leadId))
    const record = (await tx.get(ref)).data()
    const approval = partnerSettings(doc?.partners).firstPartnerApproval
    const backfilled = approval && !record && (await tx.get(db.doc(RECORDS_BACKFILLED))).exists
    // A partner set on a lead that had none, after it was created.
    const firstSet = !!before && !previous && !!written
    const pend = () => {
      tx.set(ref, { partner: '', how: 'first-set-pending', by, at, flagged: written, flaggedBy: by, flaggedAt: at })
      return written ? 'partner_pending' : null
    }
    // Returning a flag again is safe: the notice has one id per lead and value, so a retry only fills in a lost one.
    if (record) {
      if (record.how === 'first-set-pending') {
        if (!written) return null
        return nameKey(written) === nameKey(record.flagged) ? 'partner_pending' : pend()
      }
      if (samePartner(written, String(record.partner ?? ''), list)) {
        if (!firstSet) return null
        // "existing" was guessed from a later change that arrived first; this one shows the partner was set after creation.
        if (approval && record.how === 'existing') return pend()
        return record.how === 'first-set' ? 'partner_added' : null
      }
      tx.set(ref, { ...record, flagged: written, flaggedBy: by, flaggedAt: at })
      return 'partner_mismatch'
    }
    // A lead from before records existed: what it said until now is kept, not what was just written.
    if (previous) {
      if (backfilled) return pend()
      const changed = !samePartner(written, previous, list)
      tx.set(ref, { partner: previous, how: 'existing', by: '', at, ...(changed ? { flagged: written, flaggedBy: by, flaggedAt: at } : {}) })
      return changed ? 'partner_mismatch' : null
    }
    if (!written) return null
    // A partner chosen when the lead is created is accepted; one added later may need approval first.
    if (before && approval) return pend()
    tx.set(ref, { partner: written, how: before ? 'first-set' : 'created', by, at })
    return before ? 'partner_added' : null
  })
  if (!flag) return
  // The event carries the name as it was; after an erase the alert goes without it.
  const erasedSince = (await db.doc(`crm_leads/${leadId}`).get()).data()?.eraseMark !== after.eraseMark
  const name = String((erasedSince ? '' : after.name) || leadId)
  const title = flag === 'partner_added' ? `Channel partner added to ${name}` : flag === 'partner_pending' ? `Channel partner on ${name} is waiting for an attribution request` : `Channel partner changed without approval on ${name}`
  await tellAdmins(db, flag, leadId, written, title, at)
}

async function tellAdmins(db: Firestore, kind: string, leadId: string, value: string, title: string, at: string): Promise<void> {
  const key = createHash('sha1').update(`${kind}|${leadId}|${value}`).digest('hex')
  for (const toEmail of await adminEmails(db)) {
    try {
      await db.doc(`notifications/partner-flag-${key}-${toEmail}`).create({ toEmail, kind, leadId, title, at, read: false })
    } catch (error) {
      if ((error as { code?: unknown }).code !== 6) throw error
    }
  }
}

// A merge never moves a partner to the kept lead, so a different one is pointed out for staff to raise a request.
async function reportMergedPartner(db: Firestore, before: Row | undefined, after: Row, now = new Date()): Promise<void> {
  const keptId = String(after.mergedInto ?? '')
  const theirs = writtenPartner(after)
  if (!before || !keptId || before.mergedInto === keptId || !theirs) return
  const kept = (await db.doc(`crm_leads/${keptId}`).get()).data()
  const list = sanitizeLists((await db.doc('shared_documents/crm_settings').get()).data()?.doc?.lists).channelPartners
  if (!kept || samePartner(theirs, writtenPartner(kept), list)) return
  await tellAdmins(db, 'partner_merge', keptId, theirs, `A lead merged into ${String(kept.name ?? keptId)} had the channel partner ${theirs}`, now.toISOString())
}

// Staff-typed leads and alternate numbers need stored keys to be found by an indexed query.
async function stampPhoneKeys(db: Firestore, leadId: string, after: Row): Promise<void> {
  const keys = { phoneKey: phoneKey(String(after.phone ?? '')), altPhoneKey: phoneKey(String(after.altPhone ?? '')) }
  const changed = Object.fromEntries(Object.entries(keys).filter(([field, key]) => String(after[field] ?? '') !== key))
  if (!Object.keys(changed).length) return
  try {
    await db.doc(`crm_leads/${leadId}`).update(changed)
  } catch (error) {
    // Deleted meanwhile.
    if ((error as { code?: unknown }).code !== 5) throw error
  }
}

export async function onLeadWritten(db: Firestore, leadId: string, before: Row | undefined, after: Row | undefined): Promise<void> {
  if (!after) return
  await stampPhoneKeys(db, leadId, after)
  await recordLeadPartner(db, leadId, before, after)
  await reportMergedPartner(db, before, after)
}

export const leadPartnerRecord = onDocumentWritten({ document: 'crm_leads/{leadId}', retry: true }, async event => {
  await onLeadWritten(getFirestore(), event.params.leadId, event.data?.before.data(), event.data?.after.data())
})
