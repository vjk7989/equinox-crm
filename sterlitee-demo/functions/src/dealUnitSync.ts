import './options'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { sanitizeLists } from './crm/listsLib'

const SYSTEM_USER = 'system:deal-sync'
const RELEASED_STATUS = 'Available'
type Row = Record<string, unknown>
const isReleased = (deal?: Row) => !deal || ['lost', 'cancelled'].includes(String(deal.status ?? '').trim().toLowerCase())
const unitIdOf = (deal?: Row) => (typeof deal?.unitId === 'string' ? deal.unitId : '')

// A deal's stage sets its villa's status through the admin-editable mapping on the deal stages.
export const dealUnitStatus = onDocumentWritten('crm_deals/{dealId}', async event => {
  const before = event.data?.before.data()
  const after = event.data?.after.data()
  const dealId = event.params.dealId
  const db = getFirestore()
  const stamp = () => ({ updatedBy: SYSTEM_USER, updated: FieldValue.serverTimestamp() })
  let stages: Map<string, string> | undefined
  const mapped = async (stage: unknown) => {
    stages ??= new Map(sanitizeLists(((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { lists?: unknown } } | undefined)?.doc?.lists).dealStages.map(item => [item.id, item.unitStatus]))
    return stages.get(String(stage)) ?? ''
  }

  const free = () => ({ status: RELEASED_STATUS, dealId: FieldValue.delete(), ...stamp() })

  // Only a villa this deal holds is released. If another live deal is on it, the villa passes to that deal.
  const release = async (unitId: string) => {
    const unitRef = db.doc(`crm_units/${unitId}`)
    const unit = (await unitRef.get()).data()
    if (!unit || unit.dealId !== dealId) return
    const heir = (await db.collection('crm_deals').where('unitId', '==', unitId).get()).docs.find(doc => doc.id !== dealId && !isReleased(doc.data()))
    if (!heir) return unit.status === RELEASED_STATUS ? undefined : unitRef.update(free())
    const status = await mapped(heir.data().stage)
    await unitRef.update({ dealId: heir.id, ...(status && status !== unit.status ? { status } : {}), ...stamp() })
  }

  const apply = async (unitId: string, stage: unknown) => {
    const status = await mapped(stage)
    if (!status) return
    const unitRef = db.doc(`crm_units/${unitId}`)
    const unit = (await unitRef.get()).data()
    if (!unit || (typeof unit.dealId === 'string' && unit.dealId && unit.dealId !== dealId)) return
    if (status === RELEASED_STATUS) {
      if (unit.status !== RELEASED_STATUS || unit.dealId) await unitRef.update(free())
      return
    }
    if (unit.status === status && unit.dealId === dealId) return
    await unitRef.update({ status, dealId, ...stamp() })
  }

  const oldUnit = isReleased(before) ? '' : unitIdOf(before)
  const newUnit = isReleased(after) ? '' : unitIdOf(after)
  if (oldUnit && oldUnit !== newUnit) await release(oldUnit)
  if (!after || isReleased(after)) {
    // Created already lost has no earlier villa to release, but a stale hold is still cleared.
    if (!before && unitIdOf(after)) await release(unitIdOf(after))
    return
  }
  if (!newUnit) return
  if (before && !isReleased(before) && before.stage === after.stage && oldUnit === newUnit) return
  await apply(newUnit, after.stage)
})
