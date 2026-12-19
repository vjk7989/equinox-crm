import { createHash } from 'node:crypto'
import { FieldValue, type Firestore } from 'firebase-admin/firestore'
import { chooseAssignee } from './assignStore'
import { istDate, sanitizeGoogleAds } from './googleAdsLib'
import { awayNames, execEmailFor, phoneKey } from './leadIntake'
import { GRAPH_BASE } from './graphClient'
import { withPageToken } from './metaToken'
import { GRAPH_VERSION, DEFAULT_META, hasOwn, scrubToken, mapFieldData, sanitizeMeta, type Leadgen, type MetaLead, type MetaSettings } from './metaLib'

const AUTHOR = 'meta@sterlitee.com'
const FIELDS = 'created_time,field_data,custom_disclaimer_responses,form_id,ad_id,ad_name,campaign_id,campaign_name,adset_id,adset_name,platform'
const DONE = ['created', 'duplicate']
const TIMEOUT_MS = 10_000

export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>
export type Outcome = 'created' | 'duplicate' | 'skipped' | 'paused' | 'fetch_failed'

export async function loadMetaSettings(db: Firestore): Promise<{ meta: MetaSettings; googleAdsAssignees?: string[] }> {
  try {
    const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { meta?: unknown; googleAds?: unknown } | undefined
    return { meta: sanitizeMeta(doc?.meta), googleAdsAssignees: sanitizeGoogleAds(doc?.googleAds).assignees }
  } catch (error) {
    console.warn('metaLead: could not read CRM settings, using defaults', error)
    return { meta: DEFAULT_META }
  }
}

// The Graph error text can echo request details, so the token is scrubbed before anything is stored or logged.
export async function fetchMetaLead(leadgenId: string, token: string, fetchImpl: FetchLike = (url, init) => fetch(url, init)): Promise<MetaLead> {
  const scrub = (message: string) => scrubToken(message, token)
  try {
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(leadgenId)}?fields=${FIELDS}&access_token=${encodeURIComponent(token)}`
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    const body = (await response.json().catch(() => ({}))) as { error?: { message?: unknown }; id?: unknown }
    if (!response.ok) throw new Error(`Graph API ${response.status}: ${typeof body.error?.message === 'string' ? body.error.message : 'no detail'}`)
    return { ...(body as MetaLead), id: leadgenId }
  } catch (error) {
    throw new Error(scrub(error instanceof Error ? error.message : String(error)))
  }
}

const metaDoc = (db: Firestore, leadgenId: string) => db.doc(`meta_leads/${leadgenId}`)

async function record(db: Firestore, leadgenId: string, data: Record<string, unknown>): Promise<void> {
  await db.runTransaction(async tx => {
    const existing = await tx.get(metaDoc(db, leadgenId))
    if (existing.exists && DONE.includes(String(existing.data()?.status))) return
    tx.set(metaDoc(db, leadgenId), { ...data, at: new Date().toISOString() })
  })
}

// Creates the lead (or notes a repeat enquiry) for one fetched Meta lead. The dedupe doc is written in the same transaction, so re-runs are safe.
export async function ingestMetaLead(db: Firestore, settings: { meta: MetaSettings; googleAdsAssignees?: string[] }, lead: MetaLead, change: Partial<Leadgen> = {}): Promise<Outcome> {
  const { meta } = settings
  const formId = lead.form_id || change.formId || ''
  const mapped = mapFieldData(lead.field_data, meta.fieldMap, undefined, lead.custom_disclaimer_responses)
  const id = 'L-MT-' + createHash('sha1').update(lead.id).digest('hex').slice(0, 10)
  const source = String(lead.platform).trim().toLowerCase() === 'ig' ? meta.instagramSourceLabel : meta.sourceLabel
  const project = hasOwn(meta.formProjects, formId) ? meta.formProjects[formId] : meta.defaultProject
  const tracking = { leadgenId: lead.id, formId, adId: lead.ad_id || change.adId || '', adName: lead.ad_name ?? '', campaignName: lead.campaign_name ?? '', platform: lead.platform ?? '' }
  const attribution = Object.fromEntries(Object.entries({
    channel: 'meta', campaignId: lead.campaign_id, campaignName: lead.campaign_name, adsetId: lead.adset_id, adsetName: lead.adset_name,
    adId: tracking.adId, adName: lead.ad_name, formId, platform: lead.platform,
  }).flatMap(([key, value]) => (typeof value === 'string' && value.trim() !== '' ? [[key, value.trim()]] : [])))
  const header = `${source} (form ${formId || 'unknown'}${tracking.campaignName ? `, campaign ${tracking.campaignName}` : ''}${tracking.adName ? `, ad ${tracking.adName}` : ''})`
  const now = new Date().toISOString()
  const leadsCol = db.collection('crm_leads')
  const integRef = db.doc('integrations/meta')
  const activity = (leadId: string, body: string) => ({ lead_id: leadId, at: now, kind: 'note', author_email: AUTHOR, author_name: 'Meta', body, meta: { meta: true, ...tracking }, edited_at: null })
  const answers = [...mapped.flags, ...mapped.notes.map(note => `${note.q}: ${note.a}`)]
  const away = meta.skipAway ? await awayNames(db, istDate(new Date()), 'metaLead') : new Set<string>()

  return db.runTransaction(async tx => {
    const validPhone = mapped.phone !== ''
    const [seen, existing, integSnap, adsSnap, accessSnap, dupSnap] = await Promise.all([
      tx.get(metaDoc(db, lead.id)), tx.get(leadsCol.doc(id)), tx.get(integRef), tx.get(db.doc('integrations/googleAds')), tx.get(db.doc('shared_documents/access')),
      validPhone ? tx.get(leadsCol.where('phoneKey', '==', phoneKey(mapped.phone))) : null,
    ])
    if ((seen.exists && DONE.includes(String(seen.data()?.status))) || existing.exists) return 'skipped'
    const dup = dupSnap?.docs[0]
    if (dup) {
      if (mapped.waOptIn && dup.data().waOptIn !== true) tx.update(leadsCol.doc(dup.id), { waOptIn: true, waOptInAt: now, waOptInSource: 'meta_form' })
      tx.create(db.collection('lead_activities').doc(), activity(dup.id, [`${source} enquiry again (form ${formId || 'unknown'}${tracking.campaignName ? `, campaign ${tracking.campaignName}` : ''})`, ...answers].join('\n')))
      tx.set(metaDoc(db, lead.id), { status: 'duplicate', leadId: dup.id, ...tracking, at: now })
      return 'duplicate'
    }
    const nextIndex = Number(integSnap.data()?.nextIndex) || 0
    const pick = meta.enabled ? await chooseAssignee(db, meta.assignees ?? settings.googleAdsAssignees ?? adsSnap.data()?.assignees, nextIndex, away, accessSnap.data()) : { exec: '', nextIndex }
    tx.create(leadsCol.doc(id), {
      id, name: mapped.name, phone: mapped.phone, phoneKey: phoneKey(mapped.phone), email: mapped.email, source, budget: 0, project, status: meta.defaultStatus,
      exec: pick.exec, execEmail: execEmailFor(accessSnap.data(), pick.exec, true), attribution, ...(mapped.city ? { city: mapped.city } : {}), ...(mapped.waOptIn ? { waOptIn: true, waOptInAt: now, waOptInSource: 'meta_form' } : {}), created: FieldValue.serverTimestamp(),
    })
    tx.set(integRef, { nextIndex: pick.nextIndex }, { merge: true })
    tx.create(db.collection('lead_activities').doc(), activity(id, ['New ' + header, ...answers].join('\n')))
    tx.set(metaDoc(db, lead.id), { status: 'created', leadId: id, ...tracking, at: now })
    return 'created'
  })
}

// One webhook change: dedupe, fetch from Graph, then ingest. A failed fetch is stored so a retry or backfill can pick it up.
export async function processLeadgen(db: Firestore, settings: { meta: MetaSettings; googleAdsAssignees?: string[] }, change: Leadgen, token: string, fetchImpl?: FetchLike): Promise<Outcome> {
  const prior = await metaDoc(db, change.leadgenId).get()
  if (prior.exists && DONE.includes(String(prior.data()?.status))) return 'skipped'
  const base = { leadgenId: change.leadgenId, formId: change.formId, pageId: change.pageId, adId: change.adId }
  if (!settings.meta.enabled && settings.meta.pausedBehaviour === 'refuse') {
    await record(db, change.leadgenId, { status: 'paused', ...base })
    return 'paused'
  }
  let lead: MetaLead
  try {
    lead = await withPageToken(token, change.pageId, GRAPH_BASE, leadToken => fetchMetaLead(change.leadgenId, leadToken, fetchImpl))
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    console.error('metaLead fetch failed', change.leadgenId, scrubToken(message, token))
    await record(db, change.leadgenId, { status: 'fetch_failed', error: message.slice(0, 500), ...base })
    return 'fetch_failed'
  }
  return ingestMetaLead(db, settings, lead, change)
}
