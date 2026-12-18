import './options'
import { getFirestore } from 'firebase-admin/firestore'
import { onDocumentCreated } from 'firebase-functions/v2/firestore'
import { planLastContact, type Row } from './crm/leadTriggersLib'

// A call, note or meeting on a lead's timeline moves its lastContactAt forward (never back).
export const leadContactTrigger = onDocumentCreated('lead_activities/{activityId}', async event => {
  const activity = event.data?.data() as Row | undefined
  const leadId = typeof activity?.lead_id === 'string' ? activity.lead_id : ''
  if (!activity || !leadId) return
  const leadRef = getFirestore().doc(`crm_leads/${leadId}`)
  await getFirestore().runTransaction(async tx => {
    const lead = await tx.get(leadRef)
    const next = lead.exists ? planLastContact(activity, lead.data()?.lastContactAt) : null
    if (next) tx.update(leadRef, { lastContactAt: next })
  })
})
