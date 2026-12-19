import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { pages, GraphError } from './graphClient'
import { requireActor } from './hr/auth'
import { adAccountIdOf, lastSevenDays, mayRunAdSync, parseInsightRow, type AdStat } from './metaAdsLib'

const META_PAGE_TOKEN = defineSecret('META_PAGE_TOKEN')
const FIELDS = 'campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,actions'
const BATCH = 400

export type SyncResult = { skipped?: 'no-ad-account'; fetched: number; written: number }

// Ad account: crm_settings meta.adAccountId, else the META_AD_ACCOUNT_ID env var, else the sync is a logged no-op.
async function readSettings(db: Firestore): Promise<{ adAccountId: string; permissions: unknown }> {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { meta?: { adAccountId?: unknown }; permissions?: unknown } | undefined
  return { adAccountId: adAccountIdOf(doc?.meta?.adAccountId) || adAccountIdOf(process.env.META_AD_ACCOUNT_ID), permissions: doc?.permissions }
}

// Pulls the last 7 days of ad-level insights and upserts meta_ad_stats/{date}_{adId}. Spend is read as INR (the account currency).
export async function syncAdStats(db: Firestore, token: string, adAccountId: string, now = new Date(), base?: string): Promise<SyncResult> {
  if (!adAccountId) {
    console.warn('metaAds: no adAccountId in the Meta settings, skipping the ad stats sync')
    return { skipped: 'no-ad-account', fetched: 0, written: 0 }
  }
  const range = lastSevenDays(now)
  const rows = await pages(`${adAccountId}/insights`, {
    token, base, query: { level: 'ad', fields: FIELDS, time_increment: 1, time_range: JSON.stringify({ since: range.from, until: range.to }), limit: 500 },
  })
  const stats = rows.map(parseInsightRow).filter((stat): stat is AdStat => stat !== null)
  for (let start = 0; start < stats.length; start += BATCH) {
    const batch = db.batch()
    for (const stat of stats.slice(start, start + BATCH)) batch.set(db.doc(`meta_ad_stats/${stat.date}_${stat.adId}`), { ...stat, adAccountId, synced: now.toISOString() }, { merge: true })
    await batch.commit()
  }
  return { fetched: rows.length, written: stats.length }
}

// Graph messages are already token-scrubbed by graphClient.
const failure = (error: unknown): never => {
  if (error instanceof GraphError) throw new HttpsError('unavailable', `Meta: ${error.message}`)
  throw error
}

export const metaAdsDaily = onSchedule({ schedule: '30 6 * * *', timeZone: 'Asia/Kolkata', retryCount: 0, secrets: [META_PAGE_TOKEN] }, async () => {
  const db = getFirestore()
  try {
    await syncAdStats(db, META_PAGE_TOKEN.value(), (await readSettings(db)).adAccountId)
  } catch (error) {
    console.error('metaAds: daily sync failed', error instanceof GraphError ? error.message : error)
  }
})

// Admin or marketingRoles. Returns { skipped?, fetched, written }.
export const metaAdsSyncNow = onCall({ secrets: [META_PAGE_TOKEN], timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await readSettings(db)
  if (!mayRunAdSync(actor.role, settings.permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  return syncAdStats(db, META_PAGE_TOKEN.value(), settings.adAccountId).catch(failure)
})
