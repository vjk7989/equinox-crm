import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { GraphError, graph, pages } from './graphClient'
import { evaluateAlerts, baselineFromStats, type MetaAlert, type TodayRow } from './metaAlertsLib'
import { applyMetaChange } from './metaChangeApply'
import { adAccountIdOf, istDay } from './metaAdsLib'
import { leadsOfActions } from './metaCampaignsLib'
import { loadMetaManage } from './metaManageSettings'
import { scrubToken } from './metaLib'

const META_PAGE_TOKEN = defineSecret('META_PAGE_TOKEN')
const SPEND_WATCH_USER = 'system:spend-watch'
type Row = Record<string, unknown>

async function adAccountId(db: Firestore): Promise<string> {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { meta?: { adAccountId?: unknown } } | undefined
  return adAccountIdOf(doc?.meta?.adAccountId) || adAccountIdOf(process.env.META_AD_ACCOUNT_ID)
}

async function recipients(db: Firestore, roles: string[], emails: string[]): Promise<string[]> {
  const found = new Set(emails.map(email => email.trim().toLowerCase()).filter(Boolean))
  const wanted = new Set(roles.map(role => role.trim().toLowerCase()))
  for (const row of (await db.collection('allowlist').get()).docs) {
    if (wanted.has(String(row.data().role ?? '').trim().toLowerCase())) found.add(row.id.toLowerCase())
  }
  return [...found]
}

const alreadyExists = (error: unknown) => (error as { code?: unknown })?.code === 6 || /already exists/i.test(String((error as Error)?.message))

export async function runSpendWatch(db: Firestore, token: string, now: Date, base?: string): Promise<void> {
  try {
    const settings = await loadMetaManage(db)
    const account = await adAccountId(db)
    if (!settings.alerts.enabled || !account) {
      console.info('metaSpendWatch: alerts are off or no ad account is set, nothing to do')
      return
    }
    const alerts = settings.alerts
    const day = istDay(now)

    const insights = await pages<Row>(`${account}/insights`, { token, base, query: { level: 'campaign', date_preset: 'today', fields: 'campaign_id,campaign_name,spend,actions', limit: 500 } }, 5)
    // Without statuses the spend-cap alert still works; nothing can be paused.
    const campaigns = await graph<{ data?: Row[] }>(`${account}/campaigns`, { token, base, query: { fields: 'id,status', limit: 500 } }).catch(error => {
      logFailure(error, token)
      return { data: [] as Row[] }
    })
    const byId = new Map<string, TodayRow>()
    for (const c of campaigns.data ?? []) byId.set(String(c.id), { campaignId: String(c.id), campaignName: '', spend: 0, leads: 0, status: String(c.status ?? '') })
    for (const r of insights) {
      const id = String(r.campaign_id ?? '')
      if (!id) continue
      const found = byId.get(id)
      byId.set(id, { campaignId: id, campaignName: String(r.campaign_name ?? ''), spend: r.spend, leads: leadsOfActions(r.actions), status: found?.status ?? '' })
    }

    const from = istDay(new Date(now.getTime() - Math.max(1, alerts.cplBaselineDays) * 86_400_000))
    const stats = await db.collection('meta_ad_stats').where('date', '>=', from).where('date', '<', day).get()
    const baseline = baselineFromStats(stats.docs.map(d => d.data()).filter(d => d.date !== day), new Map(), alerts.cplBaselineDays)
    const sent = new Set((await db.collection('meta_alerts').where('day', '==', day).get()).docs.map(d => d.id))

    const { alerts: raised, toPause } = evaluateAlerts({ today: [...byId.values()], baseline, settings: alerts, alreadySent: sent, istDay: day })
    const people = raised.length ? await recipients(db, alerts.notifyRoles, alerts.notifyEmails) : []
    const nameOf = (id?: string) => (id ? (byId.get(id)?.campaignName ?? '').trim().slice(0, 200) : '')
    // Only the run that created an alert may pause for it, so two runs never pause the same campaign twice.
    const targets = new Map<string, string[]>()
    for (const alert of raised) {
      if (!(await record(db, alert, nameOf(alert.campaignId), day, now, people, token))) continue
      const ids = alert.kind === 'spend-cap' ? (alerts.autoPauseOnCap ? [...byId.values()].filter(r => String(r.status).trim().toUpperCase() === 'ACTIVE').map(r => r.campaignId) : []) : alerts.autoPauseOnCplJump && alert.campaignId ? [alert.campaignId] : []
      targets.set(alert.id, ids.filter(id => toPause.includes(id)))
    }

    const applied = new Map<string, boolean>()
    for (const campaignId of new Set([...targets.values()].flat())) {
      try {
        const change = { kind: 'status' as const, level: 'campaign', objectId: campaignId, objectName: byId.get(campaignId)?.campaignName, field: 'status' as const, before: 'ACTIVE', after: 'PAUSED', requestedBy: SPEND_WATCH_USER, source: 'auto-pause' as const }
        const id = `autopause-${day}-${campaignId}`
        try {
          await db.doc(`meta_changes/${id}`).create({ ...stripUndefined(change), status: 'approved', created: now.toISOString() })
        } catch (error) {
          if (alreadyExists(error)) continue
          throw error
        }
        applied.set(campaignId, (await applyMetaChange(db, { ...change, id }, token, base)) === 'applied')
      } catch (error) {
        logFailure(error, token)
      }
    }
    for (const [alertId, ids] of targets) {
      if (!ids.length) continue
      try {
        await db.doc(`meta_alerts/${alertId}`).update({ autoPaused: ids.some(id => applied.get(id) === true) })
      } catch (error) {
        logFailure(error, token)
      }
    }
  } catch (error) {
    logFailure(error, token)
  }
}

function logFailure(error: unknown, token: string) {
  const message = error instanceof Error ? error.message : String(error)
  console.error('metaSpendWatch failed', error instanceof GraphError ? 'Meta:' : '', scrubToken(message, token))
}

const stripUndefined = <T extends Row>(value: T) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined))
// True only when this run created the alert doc; a lost race or a re-run returns false.
async function record(db: Firestore, alert: MetaAlert, campaignName: string, day: string, now: Date, people: string[], token: string): Promise<boolean> {
  try {
    await db.doc(`meta_alerts/${alert.id}`).create({ day, kind: alert.kind, campaignId: alert.campaignId ?? '', campaignName, value: alert.value, threshold: alert.threshold, text: alert.text, autoPaused: false, at: now.toISOString(), notified: people.length })
  } catch (error) {
    if (alreadyExists(error)) return false
    throw error
  }
  for (const toEmail of people) {
    try {
      // Fixed id: a retried run overwrites instead of notifying twice.
      await db.doc(`notifications/meta-alert-${alert.id}-${toEmail}`).set({ toEmail, kind: 'meta_spend_alert', leadId: '', title: alert.text, at: now.toISOString(), read: false })
    } catch (error) {
      logFailure(error, token)
    }
  }
  return true
}

export const metaSpendWatch = onSchedule({ schedule: 'every 60 minutes', timeZone: 'Asia/Kolkata', retryCount: 0, region: 'asia-south1', secrets: [META_PAGE_TOKEN] }, async () => {
  await runSpendWatch(getFirestore(), META_PAGE_TOKEN.value(), new Date())
})
