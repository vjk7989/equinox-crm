import './options'
import { createHash } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { graph, GraphError, GRAPH_BASE, pages } from './graphClient'
import { requireActor, type Actor } from './hr/auth'
import { submitServerApproval } from './crmApprovals'
import { adAccountIdOf, mayRunAdSync } from './metaAdsLib'
import { applyMetaChange, type MetaChange } from './metaChangeApply'
import { auditEntry, dailyEquivalent, evaluate, moneyText, writeAudit as saveAudit, type AuditInput, type BudgetField } from './metaChangeLib'
import { loadMetaManage } from './metaManageSettings'
import { scrubToken } from './metaLib'
import {
  budgetRupees, buildTree, CAMPAIGN_FIELDS, healthOf, HEALTH_FIELDS, leadsOfActions, rangeOf, rupeeText, statsByAd, type AdStatLite, type Row, type TreeRange,
} from './metaCampaignsLib'
import { loadMetaSettings } from './metaProcess'
import { withPageToken } from './metaToken'

const META_PAGE_TOKEN = defineSecret('META_PAGE_TOKEN')
const MAX_PAGES = 10
const MAX_CAP_RUPEES = 100_000_000
const text = (value: unknown, max = 100) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

// Graph messages are already token-scrubbed by the client. #200 and #10 are permission errors.
const asHttps = (error: unknown): never => {
  if (error instanceof GraphError) {
    if (error.code === 200 || error.code === 10) throw new HttpsError('permission-denied', 'Meta did not allow this. Check the ad account is assigned to the CRM system user')
    throw new HttpsError('unavailable', `Meta: ${error.message}`)
  }
  throw error
}

async function accountOf(db: Firestore): Promise<{ account: string; pageId: string }> {
  const { meta } = await loadMetaSettings(db)
  const account = adAccountIdOf(meta.adAccountId)
  if (!account) throw new HttpsError('failed-precondition', 'Set the ad account in Settings first')
  const pageId = meta.pageId || text((await db.doc('integrations/meta').get()).data()?.pageId)
  return { account, pageId }
}

async function tosOf(token: string, pageId: string, base: string): Promise<boolean | null> {
  if (!/^\d{1,30}$/.test(pageId)) return null
  try {
    const page = await withPageToken(token, pageId, base, pageTok => graph<Row>(pageId, { token: pageTok, base, query: { fields: 'leadgen_tos_accepted' } }))
    return typeof page.leadgen_tos_accepted === 'boolean' ? page.leadgen_tos_accepted : null
  } catch {
    return null
  }
}

async function health(db: Firestore, token: string, base: string) {
  const { account, pageId } = await accountOf(db)
  const raw = await graph<Row>(account, { token, base, query: { fields: HEALTH_FIELDS } })
  return healthOf(raw, await tosOf(token, pageId, base))
}

async function tree(db: Firestore, token: string, base: string, range: TreeRange, now: Date) {
  const { account } = await accountOf(db)
  const campaigns = await pages<Row>(`${account}/campaigns`, { token, base, query: { fields: CAMPAIGN_FIELDS, limit: 100 } }, MAX_PAGES)
  const window = rangeOf(range, now)
  let rows: AdStatLite[]
  if (range === 'today') {
    // Today is not synced yet, so read it live; leads come from actions (max of the two lead types, no double count).
    const live = await pages<Row>(`${account}/insights`, { token, base, query: { level: 'ad', date_preset: 'today', fields: 'ad_id,spend,actions', limit: 500 } }, MAX_PAGES)
    rows = live.map(row => ({ adId: text(row.ad_id, 40), spend: Number(row.spend) || 0, leads: leadsOfActions(row.actions) }))
  } else {
    const snap = await db.collection('meta_ad_stats').where('date', '>=', window.from).where('date', '<=', window.to).get()
    rows = snap.docs.map(doc => {
      const data = doc.data() as Row
      return { adId: text(data.adId, 40), spend: Number(data.spend) || 0, leads: Number(data.metaLeads) || 0 }
    })
  }
  return { range, from: window.from, to: window.to, campaigns: buildTree(campaigns, statsByAd(rows.filter(row => row.adId))) }
}

type AuditFields = Omit<AuditInput, 'by' | 'role' | 'source'>
const writeAudit = (db: Firestore, actor: Actor, entry: AuditFields, extra: Row = {}) =>
  saveAudit(db, { ...auditEntry({ by: actor.email, role: actor.role, source: 'user', ...entry }), ...extra })

// Meta's docs disagree on spend_cap units for writes (whole units vs minor units), so every write is read back and checked.
// Reads come back in minor units: raw === amount*100 means the write was whole rupees; raw === amount means Meta took our
// number as minor units, so we write amount*100 once more. Anything else is reported, never guessed.
async function setSpendCap(db: Firestore, actor: Actor, data: Row, token: string, base: string) {
  if (actor.role.trim().toLowerCase() !== 'admin') throw new HttpsError('permission-denied', 'Only admin can set the account spending cap')
  const amount = typeof data.amount === 'number' ? data.amount : NaN
  if (!Number.isInteger(amount) || amount < 0 || amount > MAX_CAP_RUPEES) throw new HttpsError('invalid-argument', 'amount must be 0 or a whole rupee amount')
  const { account } = await accountOf(db)
  const current = healthOf(await graph<Row>(account, { token, base, query: { fields: HEALTH_FIELDS } }), null)
  const label = amount === 0 ? 'Remove the account spending cap (ads can spend without a limit)' : `Set the account spending cap to ${rupeeText(amount)}. Meta stops all ads once total spend reaches it`
  const money = `${label}. Currently ${current.spendCap === null ? 'no cap' : rupeeText(current.spendCap)}.`
  if (data.confirm !== true) return { needsConfirm: true, money }
  const audit = { action: 'setSpendCap', level: 'account', objectId: account, objectName: account, before: current.spendCap, after: amount === 0 ? null : amount, money: { dailyDelta: 0, currency: current.currency, text: money } }
  const write = async (sent: number) => {
    try {
      await graph(account, { method: 'POST', token, base, body: { spend_cap: sent } })
    } catch (error) {
      await writeAudit(db, actor, { ...audit, result: 'error', error: error instanceof GraphError ? error.message : 'failed' }, { sent })
      throw error
    }
  }
  const readRaw = async () => Number((await graph<Row>(account, { token, base, query: { fields: 'spend_cap' } })).spend_cap) || 0
  const classify = (raw: number): 'rupees' | 'minor' | 'mismatch' => (raw === amount * 100 ? 'rupees' : raw === amount ? 'minor' : 'mismatch')
  const mismatch = async (sent: number) => {
    await writeAudit(db, actor, { ...audit, result: 'error', error: 'Meta stored a different cap' }, { sent })
    throw new HttpsError('failed-precondition', 'Meta stored a different cap; check it in Ads Manager')
  }
  await write(amount)
  let verified = classify(await readRaw())
  if (verified === 'mismatch') return mismatch(amount)
  await writeAudit(db, actor, { ...audit, result: 'ok' }, { sent: amount, verified })
  if (verified === 'minor') {
    // One correction only: a second POST must not be retried again whatever it reads back.
    await write(amount * 100)
    if (classify(await readRaw()) !== 'rupees') return mismatch(amount * 100)
    await writeAudit(db, actor, { ...audit, result: 'ok' }, { sent: amount * 100, verified: 'minor' })
    verified = 'minor'
  }
  return { applied: true, spendCap: amount === 0 ? null : amount, verified }
}

const LEVELS = ['campaign', 'adset', 'ad']
const OBJECT_ID = /^\d{1,30}$/
const MAX_BUDGET_RUPEES = 10_000_000
const BUDGET_PARTS = 'daily_budget,lifetime_budget'
const LIVE_FIELDS: Record<string, string> = {
  campaign: `name,status,effective_status,${BUDGET_PARTS},stop_time`,
  adset: `name,status,effective_status,${BUDGET_PARTS},end_time,campaign{${BUDGET_PARTS},stop_time}`,
  ad: `name,status,effective_status,adset{${BUDGET_PARTS},end_time,campaign{${BUDGET_PARTS},stop_time}}`,
}
type Budget = { field: BudgetField; rupees: number; end: Date | null }

// The budget set on one object, if any, with the schedule end that lifetime budgets are spread over.
function budgetOf(raw: Row | undefined, endKey: string): Budget | null {
  if (!raw) return null
  for (const field of ['daily_budget', 'lifetime_budget'] as const) {
    const rupees = budgetRupees(raw[field])
    if (rupees !== null) return { field, rupees, end: raw[endKey] ? new Date(String(raw[endKey])) : null }
  }
  return null
}

const numeric = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return Number.isFinite(parsed) ? parsed : null
}

// A refusal is audited before it is thrown or returned, so no path leaves the log silent.
async function change(db: Firestore, actor: Actor, action: 'setStatus' | 'setBudget', data: Row, token: string, base: string, now: Date) {
  const level = text(data.level, 10)
  // Checked unsliced: a 41-digit id must not be cut down to some other object's id.
  const rawId = typeof data.id === 'string' ? data.id.trim() : ''
  const id = rawId.slice(0, 40)
  const auditBase = { action, level, objectId: id }
  const refuse = async (code: 'invalid-argument' | 'failed-precondition' | 'permission-denied', message: string, fields: Partial<AuditFields> = {}): Promise<never> => {
    await writeAudit(db, actor, { ...auditBase, ...fields, result: 'error', error: message })
    throw new HttpsError(code, message)
  }
  const isStatus = action === 'setStatus'
  const status = text(data.status, 10)
  const field = text(data.field, 20)
  const amount = data.amount
  if (!LEVELS.includes(level) || (!isStatus && level === 'ad')) return refuse('invalid-argument', 'level is not allowed for this action')
  if (!OBJECT_ID.test(rawId)) return refuse('invalid-argument', 'id must be a Meta object id')
  if (isStatus && status !== 'ACTIVE' && status !== 'PAUSED') return refuse('invalid-argument', 'status must be ACTIVE or PAUSED')
  if (!isStatus && field !== 'daily_budget' && field !== 'lifetime_budget') return refuse('invalid-argument', 'field must be daily_budget or lifetime_budget')
  if (!isStatus && (typeof amount !== 'number' || !Number.isFinite(amount) || Math.round(amount * 100) < 1 || amount > MAX_BUDGET_RUPEES)) return refuse('invalid-argument', 'amount must be at least 0.01 and at most 10,000,000 rupees')

  const live = await graph<Row>(id, { token, base, query: { fields: LIVE_FIELDS[level] } }).catch(async (error: unknown) => {
    await writeAudit(db, actor, { ...auditBase, result: 'error', error: error instanceof GraphError ? error.message : 'failed' })
    throw error
  })
  const name = text(live.name, 200)
  const liveStatus = text(live.status, 20).toUpperCase()
  // Own budget first, then the closest parent that has one.
  const adset = (level === 'ad' ? live.adset : level === 'adset' ? live : undefined) as Row | undefined
  const campaign = (level === 'campaign' ? live : adset?.campaign) as Row | undefined
  const own = level === 'ad' ? null : budgetOf(live, level === 'campaign' ? 'stop_time' : 'end_time')
  const campaignBudget = budgetOf(campaign, 'stop_time')
  const effective = own ?? (level === 'ad' ? budgetOf(adset, 'end_time') : null) ?? campaignBudget
  const detail = { objectName: name }
  const daily = (budget: Budget | null) => (budget ? dailyEquivalent(budget.rupees, budget.field, now, budget.end) : undefined)

  let after: number | string
  let before: number | string
  let beforeSide: { daily?: number; status?: string }
  let afterSide: { daily?: number; status?: string }
  let money: { dailyDelta: number; currency: string; text: string }
  let budgetField: BudgetField = 'daily_budget'
  if (isStatus) {
    before = liveStatus
    after = status
    if (data.expectedBefore !== undefined && text(data.expectedBefore, 20).toUpperCase() !== liveStatus) return stale(db, actor, auditBase, detail, before, after)
    if (liveStatus === status) return { result: 'unchanged' as const }
    const perDay = daily(effective)
    budgetField = effective?.field ?? 'daily_budget'
    beforeSide = { status: liveStatus, daily: perDay }
    afterSide = { status, daily: perDay }
    const [from, to] = status === 'ACTIVE' ? [0, perDay ?? NaN] : [perDay ?? NaN, 0]
    money = { dailyDelta: to - from, currency: 'INR', text: moneyText({ before: from, after: to, field: budgetField }) }
  } else {
    budgetField = field as BudgetField
    if (level === 'adset' && campaignBudget) return refuse('failed-precondition', 'This campaign controls its budget at campaign level.', { ...detail, before: liveStatus })
    const current = own && own.field === budgetField ? own : null
    if (!current) return refuse('failed-precondition', `This ${level} has no ${budgetField === 'daily_budget' ? 'daily' : 'lifetime'} budget to change.`, detail)
    before = current.rupees
    after = amount as number
    if (data.expectedBefore !== undefined && !(numeric(data.expectedBefore) !== null && Math.abs((numeric(data.expectedBefore) as number) - current.rupees) <= 0.005)) return stale(db, actor, auditBase, detail, before, after)
    if (current.rupees === after) return { result: 'unchanged' as const }
    const from = dailyEquivalent(current.rupees, budgetField, now, current.end)
    const to = dailyEquivalent(after, budgetField, now, current.end)
    beforeSide = { daily: from }
    afterSide = { daily: to }
    money = { dailyDelta: to - from, currency: 'INR', text: moneyText({ before: from, after: to, field: budgetField }) }
  }

  const guardrails = (await loadMetaManage(db)).guardrails
  const role = actor.role.trim().toLowerCase()
  const verdict = evaluate(guardrails, { kind: isStatus ? 'status' : 'budget', before: beforeSide, after: afterSide, actorRole: role })
  if (data.confirm !== true) return { needsConfirm: true, money, verdict }
  const changeField = isStatus ? 'status' : budgetField
  const full = { ...auditBase, ...detail, before, after, money }
  if (verdict === 'admin-only') return refuse('permission-denied', `Only an admin can set a daily budget above ${rupeeText(guardrails.hardMaxDailyBudget)}`, { ...detail, before, after, money })

  if (verdict === 'approval' && !Number.isFinite(money.dailyDelta)) return refuse('failed-precondition', "Spend can't be calculated for this item. Change it at ad set or campaign level.", { ...detail, before, after })

  // The id is a hash of who asked for what within the same IST minute, so a double-click lands on the same doc.
  const minute = new Date(now.getTime() + 19_800_000).toISOString().slice(0, 16)
  const key = createHash('sha1').update([actor.email, level, id, changeField, String(after), minute].join('|')).digest('hex')
  const ref = db.collection('meta_changes').doc(key)
  const doc = {
    kind: isStatus ? 'status' : 'budget', level, objectId: id, objectName: name, field: changeField, before, after, money, requestedBy: actor.email, source: 'user',
    currencyOffset: 100,
  }
  try {
    await ref.create({ ...doc, ...(verdict === 'ok' ? { status: 'approved', approvedBy: actor.email } : { status: 'pending' }), created: FieldValue.serverTimestamp() })
  } catch (error) {
    if (!isAlreadyExists(error)) throw error
    const existing = (await db.doc(`meta_changes/${key}`).get()).data() ?? {}
    const state = text(existing.status, 20)
    if (state === 'pending') return { result: 'pending-approval' as const, changeId: ref.id, ...(existing.approvalId ? { approvalId: text(existing.approvalId, 60) } : {}) }
    return { result: state === 'approved' || state === 'applying' ? ('applying' as const) : state, changeId: ref.id }
  }
  if (verdict === 'ok') {
    // The trigger only fires on an update into 'approved', and this is a create, so only this call applies it (applyMetaChange also claims the doc).
    const outcome = await applyMetaChange(db, { ...doc, approvedBy: actor.email, id: ref.id } as MetaChange, token, base)
    return { result: outcome, changeId: ref.id }
  }
  let approval: { id: string }
  try {
    approval = await submitServerApproval(db, { type: 'meta-budget', subjectId: ref.id, amount: Math.max(0, Math.round(money.dailyDelta)), requestedBy: actor.email, summary: `${isStatus ? `Set ${name || id} to ${status}` : `Set ${name || id} ${budgetField.replace('_', ' ')} to ${rupeeText(after as number)}`}. ${money.text}` })
  } catch (error) {
    await db.doc(`meta_changes/${ref.id}`).update({ status: 'failed', error: 'Could not create the approval request' })
    await writeAudit(db, actor, { ...full, result: 'error', error: 'Could not create the approval request', changeId: ref.id })
    throw error
  }
  await db.doc(`meta_changes/${ref.id}`).update({ approvalId: approval.id })
  await writeAudit(db, actor, { ...full, result: 'pending-approval', approvalId: approval.id, changeId: ref.id })
  return { result: 'pending-approval' as const, changeId: ref.id, approvalId: approval.id }
}

const isAlreadyExists = (error: unknown): boolean => {
  const found = error as { code?: unknown; message?: unknown } | null
  return found?.code === 6 || found?.code === 'already-exists' || /ALREADY_EXISTS/.test(String(found?.message ?? ''))
}

async function stale(db: Firestore, actor: Actor, auditBase: Row, detail: Row, before: number | string, after: number | string) {
  const message = 'Changed on Meta since you loaded it. Refresh and try again.'
  await writeAudit(db, actor, { ...auditBase, ...detail, before, after, result: 'stale', error: message } as AuditFields)
  return { result: 'aborted' as const, message }
}

const PREVIEW_FORMATS = ['MOBILE_FEED_STANDARD', 'DESKTOP_FEED_STANDARD', 'INSTAGRAM_STANDARD']

// Only the iframe address is returned, and only when it points at Facebook over https: the body HTML itself is never passed on.
export function previewSrc(html: unknown): string | null {
  const match = typeof html === 'string' ? /<iframe[^>]*\ssrc="([^"]+)"/i.exec(html) : null
  if (!match) return null
  try {
    const url = new URL(match[1].replace(/&(?:amp|#0*38|#x0*26);/gi, '&'))
    const host = url.hostname.toLowerCase()
    const ours = ['facebook.com', 'fb.com'].some(domain => host === domain || host.endsWith(`.${domain}`))
    if (url.protocol !== 'https:' || !ours) return null
    url.searchParams.delete('access_token')
    url.hash = ''
    return url.toString()
  } catch {
    return null
  }
}

async function preview(data: Row, token: string, base: string) {
  const adId = text(data.adId, 40)
  const format = text(data.format, 40)
  if (!OBJECT_ID.test(adId)) throw new HttpsError('invalid-argument', 'adId must be a Meta ad id')
  if (!PREVIEW_FORMATS.includes(format)) throw new HttpsError('invalid-argument', 'format is not allowed')
  const result = await graph<{ data?: Row[] }>(`${adId}/previews`, { token, base, query: { ad_format: format } })
  return { src: previewSrc(result.data?.[0]?.body) }
}

// An audit failure after Meta already did the work must not be reported as the work failing.
const quietAudit = (db: Firestore, actor: Actor, entry: AuditFields, token: string) =>
  writeAudit(db, actor, entry).catch(failure => console.error('metaCampaigns: audit write failed', scrubToken(failure instanceof Error ? failure.message : String(failure), token)))

async function duplicate(db: Firestore, actor: Actor, data: Row, token: string, base: string, now: Date) {
  const campaignId = text(data.campaignId, 40)
  if (!OBJECT_ID.test(campaignId)) throw new HttpsError('invalid-argument', 'campaignId must be a Meta campaign id')
  const money = 'Creates a paused copy. No spend until published.'
  if (data.confirm !== true) return { needsConfirm: true, money }
  const audit = { action: 'duplicate', level: 'campaign', objectId: campaignId }
  // One copy per person, campaign and IST minute: a double-click must not make two deep copies.
  const minute = new Date(now.getTime() + 19_800_000).toISOString().slice(0, 16)
  const lock = createHash('sha1').update([actor.email, campaignId, minute].join('|')).digest('hex')
  try {
    await db.doc(`meta_locks/dup-${lock}`).create({ by: actor.email, campaignId, created: FieldValue.serverTimestamp() })
  } catch (error) {
    if (isAlreadyExists(error)) throw new HttpsError('failed-precondition', 'A copy is already being made.')
    throw error
  }
  let id: string
  try {
    const result = await graph<Row>(`${campaignId}/copies`, { method: 'POST', token, base, body: { deep_copy: true, status_option: 'PAUSED' } })
    const copied = (Array.isArray(result.ad_object_ids) ? (result.ad_object_ids as Row[]) : []).find(item => item.ad_object_type === 'campaign')
    const pick = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '')
    id = pick(result.copied_campaign_id) || pick(copied?.copied_id)
    if (!OBJECT_ID.test(id)) throw new GraphError('Meta did not return the copy id', 0, 0, 0, '', false)
  } catch (error) {
    await quietAudit(db, actor, { ...audit, result: 'error', error: error instanceof GraphError ? error.message : 'failed' }, token)
    throw error
  }
  await quietAudit(db, actor, { ...audit, after: id, result: 'ok' }, token)
  // The copy is meant to be PAUSED; if Meta says otherwise, pause it and say so rather than leave spend running.
  const live = await graph<Row>(id, { token, base, query: { fields: 'effective_status,status' } }).catch(() => null)
  if (live && text(live.status, 20).toUpperCase() === 'PAUSED') return { campaignId: id }
  try {
    await graph(id, { method: 'POST', token, base, body: { status: 'PAUSED' } })
    await quietAudit(db, actor, { action: 'duplicate:pause', level: 'campaign', objectId: id, result: 'ok' }, token)
    return { campaignId: id, warning: 'The copy came back active and was paused.' }
  } catch (error) {
    await quietAudit(db, actor, { action: 'duplicate:pause', level: 'campaign', objectId: id, result: 'error', error: error instanceof GraphError ? error.message : 'failed' }, token)
    return { campaignId: id, warning: 'The copy may be active. Check Ads Manager.' }
  }
}

export async function runMetaCampaigns(db: Firestore, actor: Actor, data: Row, token: string, base = GRAPH_BASE, now = new Date()) {
  const action = text(data.action, 30)
  try {
    if (action === 'health') return await health(db, token, base)
    if (action === 'tree') {
      const range = typeof data.range === 'string' ? data.range.trim() : ''
      if (range !== 'today' && range !== '7d' && range !== '30d') throw new HttpsError('invalid-argument', 'range must be today, 7d or 30d')
      return await tree(db, token, base, range, now)
    }
    if (action === 'setSpendCap') return await setSpendCap(db, actor, data, token, base)
    if (action === 'preview') return await preview(data, token, base)
    if (action === 'duplicate') return await duplicate(db, actor, data, token, base, now)
    if (action === 'setStatus' || action === 'setBudget') return await change(db, actor, action, data, token, base, now)
  } catch (error) {
    return asHttps(error)
  }
  throw new HttpsError('invalid-argument', 'Unknown action')
}

// Admin or marketingRoles. Request: { action: 'health' | 'tree' | 'setSpendCap' | 'setStatus' | 'setBudget' | 'preview' | 'duplicate', range?, amount?, confirm?, level?, id?, status?, field?, expectedBefore? }.
export const metaCampaigns = onCall({ secrets: [META_PAGE_TOKEN], timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const permissions = ((await db.doc('shared_documents/crm_settings').get()).data()?.doc as { permissions?: unknown } | undefined)?.permissions
  if (!mayRunAdSync(actor.role, permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  return runMetaCampaigns(db, actor, (request.data ?? {}) as Row, META_PAGE_TOKEN.value())
})
