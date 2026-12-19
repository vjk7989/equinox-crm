import './options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { graph, GraphError, GRAPH_BASE } from './graphClient'
import { requireActor, type Actor } from './hr/auth'
import { submitServerApproval } from './crmApprovals'
import { adAccountIdOf, mayRunAdSync } from './metaAdsLib'
import { auditEntry, dailyEquivalent, evaluate, moneyText, writeAudit as saveAudit, type AuditInput } from './metaChangeLib'
import { loadMetaSettings } from './metaProcess'
import { loadMetaManage } from './metaManageSettings'
import { adPayload, adsetPayload, applySpecialCategoryRules, campaignPayload, creativePayload, istIso, validateBuild, type BuildInput, type CampaignDefaults } from './metaCreateLib'
import { scrubToken } from './metaLib'

const META_PAGE_TOKEN = defineSecret('META_PAGE_TOKEN')
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
type Row = Record<string, unknown>
const text = (value: unknown, max = 100) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const rupeeText = (amount: number) => `₹${amount.toLocaleString('en-IN')}`

// Graph messages are already token-scrubbed by the client. #200 and #10 are permission errors.
function asHttps(error: unknown): never {
  if (error instanceof GraphError) {
    if (error.code === 200 || error.code === 10) throw new HttpsError('permission-denied', 'Meta did not allow this. Check the ad account is assigned to the CRM system user')
    throw new HttpsError('unavailable', `Meta: ${errorText(error)}`)
  }
  throw error
}
const errorText = (error: unknown): string => (error instanceof GraphError ? [error.message, error.userMsg].filter(Boolean).join(' - ') : error instanceof Error ? error.message : 'failed')

type Ctx = { db: Firestore; actor: Actor; token: string; base: string; account: string; pageId: string; defaults: CampaignDefaults; now: Date }

const writeAudit = (ctx: Ctx, entry: Omit<AuditInput, 'by' | 'role' | 'source'>) =>
  saveAudit(ctx.db, auditEntry({ by: ctx.actor.email, role: ctx.actor.role, source: 'user', ...entry }))

async function context(db: Firestore, actor: Actor, token: string, base: string): Promise<Ctx> {
  const { meta } = await loadMetaSettings(db)
  const account = adAccountIdOf(meta.adAccountId)
  if (!account) throw new HttpsError('failed-precondition', 'Set the ad account in Settings first')
  const pageId = meta.pageId || text((await db.doc('integrations/meta').get()).data()?.pageId)
  if (!/^\d{1,30}$/.test(pageId)) throw new HttpsError('failed-precondition', 'Meta page id is not set in integrations/meta')
  const campaign = (await loadMetaManage(db)).campaign
  const defaults: CampaignDefaults = { ...campaign, location: { lat: campaign.location.lat ?? 0, lng: campaign.location.lng ?? 0, label: campaign.location.label } }
  return { db, actor, token, base, account, pageId, defaults, now: new Date() }
}

// One write to Meta: never retried, always audited (ok or error).
async function post(ctx: Ctx, path: string, body: Row, action: string, name: string, needSuccess?: 'invalid-argument' | 'unavailable'): Promise<Row> {
  try {
    const result = await graph<Row>(path, { method: 'POST', token: ctx.token, base: ctx.base, body })
    if (needSuccess && result.success !== true) {
      const detail = (result.error ?? {}) as Row
      const why = scrubToken(text(detail.error_user_msg, 300) || text(detail.message, 300), ctx.token)
      throw new HttpsError(needSuccess, `Meta did not confirm this change${why ? `: ${why}` : '.'}`)
    }
    await writeAudit(ctx, { action, level: 'account', objectId: text(result.id, 40) || path, objectName: name, result: 'ok' })
    return result
  } catch (error) {
    await writeAudit(ctx, { action, level: 'account', objectId: path, objectName: name, result: 'error', error: errorText(error) })
    throw error
  }
}

function imageType(bytes: Buffer): boolean {
  const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  const png = bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  return jpeg || png
}

const cleanUrl = (value: unknown, token: string): string => {
  // Scrubbed before parsing: URL would re-encode an unencoded token into a form scrubToken no longer recognises.
  const raw = scrubToken(text(value, 2000), token)
  try {
    const url = new URL(raw)
    url.searchParams.delete('access_token')
    return url.toString()
  } catch {
    return raw.replace(/access_token=[^&\s"]+/g, '')
  }
}

async function uploadImage(ctx: Ctx, data: Row) {
  const raw = typeof data.base64 === 'string' ? data.base64.replace(/^data:[^,]*,/, '').trim() : ''
  // 4/3 of 5 MB plus padding: refuse before decoding something huge.
  if (!raw || raw.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8) throw new HttpsError('invalid-argument', 'Image must be at most 5 MB')
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw new HttpsError('invalid-argument', 'Image must be at most 5 MB')
  if (!imageType(bytes)) throw new HttpsError('invalid-argument', 'Image must be a JPEG or PNG')
  const name = text(data.name, 100).replace(/[^\w.-]/g, '_') || 'image'
  const result = await post(ctx, `${ctx.account}/adimages`, { bytes: bytes.toString('base64'), name }, 'uploadImage', name)
  const first = Object.values((result.images ?? {}) as Record<string, Row>)[0]
  const hash = text(first?.hash, 100)
  if (!hash) throw new HttpsError('unavailable', 'Meta did not return an image hash')
  return { hash, url: cleanUrl(first?.url, ctx.token) }
}

const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
// A finite number or a non-blank numeric string; null, '' and false count as missing (Number() would make them 0).
const strict = (value: unknown): number | undefined => (typeof value === 'string' && value.trim() !== '' ? num(Number(value)) : num(value))

function inputOf(data: Row, defaults: CampaignDefaults, ctx: Ctx): BuildInput {
  const campaignName = text(data.campaignName, 200)
  const dailyBudget = num(data.dailyBudget)
  const lifetimeBudget = num(data.lifetimeBudget)
  return {
    campaignName,
    adsetName: text(data.adsetName, 200) || (campaignName ? `${campaignName} ad set` : ''),
    adName: text(data.adName, 200) || (campaignName ? `${campaignName} ad` : ''),
    ...(dailyBudget !== undefined ? { dailyBudget } : {}),
    ...(lifetimeBudget !== undefined ? { lifetimeBudget } : {}),
    startTime: text(data.startTime, 40),
    ...(text(data.endTime, 40) ? { endTime: text(data.endTime, 40) } : {}),
    ...locationOf(data, ctx),
    radiusKm: num(data.radiusKm) ?? defaults.radiusKm,
    ageMin: num(data.ageMin) ?? 18,
    ageMax: num(data.ageMax) ?? 65,
    ...(Array.isArray(data.genders) ? { genders: data.genders.filter((g): g is number => typeof g === 'number') } : {}),
    ...(data.detailedTargeting !== undefined ? { detailedTargeting: data.detailedTargeting } : {}),
    ...(data.exclusions !== undefined ? { exclusions: data.exclusions } : {}),
    formId: typeof data.formId === 'string' ? data.formId.trim() : '',
    imageHash: text(data.imageHash, 100),
    primaryText: typeof data.primaryText === 'string' ? data.primaryText : '',
    headline: typeof data.headline === 'string' ? data.headline : '',
    cta: text(data.cta, 40) || defaults.defaultCta,
  }
}
// The settings location is only used when the request gives no coordinates at all; a half or garbled pair is refused.
function locationOf(data: Row, ctx: Ctx): { lat: number; lng: number } {
  const given = (value: unknown) => value !== undefined && value !== null
  if (!given(data.lat) && !given(data.lng)) return ctxLocation(ctx)
  const lat = num(data.lat)
  const lng = num(data.lng)
  if (lat === undefined || lng === undefined) throw new HttpsError('invalid-argument', 'Enter a valid latitude and longitude.')
  return { lat, lng }
}

// Missing coordinates stay NaN so validateBuild reports them.
const ctxLocation = (ctx: Ctx) => ({ lat: ctx.defaults.location.lat || NaN, lng: ctx.defaults.location.lng || NaN })

type Ids = { campaignId?: string; adsetId?: string; creativeId?: string; adId?: string }
const KEYS = ['campaignId', 'adsetId', 'creativeId', 'adId'] as const
const buildPath = (id: string) => `meta_builds/${id}`

// Creates whatever is still missing, in order; every object is PAUSED. Failure keeps what exists.
async function runSteps(ctx: Ctx, buildId: string, build: Row) {
  const input = build.input as BuildInput
  const ids: Ids = Object.fromEntries(KEYS.filter(key => text(build[key], 40)).map(key => [key, text(build[key], 40)]))
  const save = (patch: Row) => ctx.db.doc(buildPath(buildId)).update({ ...patch, updated: FieldValue.serverTimestamp() })
  const steps: Array<{ key: (typeof KEYS)[number]; step: string; run: () => Promise<string> }> = [
    { key: 'campaignId', step: 'campaign', run: async () => text((await post(ctx, `${ctx.account}/campaigns`, campaignPayload({ name: input.campaignName }, ctx.defaults), 'build:campaign', input.campaignName)).id, 40) },
    {
      key: 'adsetId', step: 'adset', run: async () => {
        const payload = adsetPayload({ ...input, campaignId: ids.campaignId as string }, ctx.defaults, ctx.pageId)
        await post(ctx, `${ctx.account}/adsets`, { ...payload, execution_options: ['validate_only'] }, 'build:adset-validate', input.adsetName, 'invalid-argument')
        return text((await post(ctx, `${ctx.account}/adsets`, payload, 'build:adset', input.adsetName)).id, 40)
      },
    },
    { key: 'creativeId', step: 'creative', run: async () => text((await post(ctx, `${ctx.account}/adcreatives`, creativePayload({ ...input, name: `${input.campaignName} creative` }, ctx.pageId, ctx.defaults), 'build:creative', input.campaignName)).id, 40) },
    { key: 'adId', step: 'ad', run: async () => text((await post(ctx, `${ctx.account}/ads`, adPayload({ name: input.adName, adsetId: ids.adsetId as string, creativeId: ids.creativeId as string }), 'build:ad', input.adName)).id, 40) },
  ]
  for (const { key, step, run } of steps) {
    if (ids[key]) continue
    let id = ''
    try {
      id = await run()
    } catch (error) {
      await save({ status: 'failed', failedStep: step, error: scrubToken(errorText(error), ctx.token).slice(0, 500), lockUntil: FieldValue.delete() })
      return asHttps(error)
    }
    if (!id) {
      await save({ status: 'failed', failedStep: step, error: 'Meta did not return an id', lockUntil: FieldValue.delete() })
      throw new HttpsError('unavailable', 'Meta did not return an id')
    }
    ids[key] = id
    await save({ [key]: id, step })
  }
  await save({ status: 'built', step: 'done', error: FieldValue.delete(), lockUntil: FieldValue.delete() })
  return { buildId, ...ids }
}

async function build(ctx: Ctx, data: Row) {
  const merged = inputOf(data, ctx.defaults, ctx)
  // Defaults only seed the wizard's fields; a build with no budget must never quietly get one.
  const budget = merged.dailyBudget ?? merged.lifetimeBudget
  if (typeof budget !== 'number' || !Number.isFinite(budget) || budget < 1) throw new HttpsError('invalid-argument', 'Enter a budget.')
  if (merged.formId.length > 40) throw new HttpsError('invalid-argument', 'Pick a lead form.')
  const { input, warnings } = applySpecialCategoryRules(merged, ctx.defaults)
  const check = validateBuild(input, ctx.defaults)
  if (!check.ok) throw new HttpsError('invalid-argument', check.problems.join(' '))
  if (Date.parse(istIso(input.startTime)) < ctx.now.getTime() - 5 * 60_000) throw new HttpsError('invalid-argument', 'Start time is in the past.')
  const ref = ctx.db.collection('meta_builds').doc()
  await ref.set({ by: ctx.actor.email, at: FieldValue.serverTimestamp(), step: 'start', status: 'building', formId: input.formId, input: JSON.parse(JSON.stringify(input)), warnings })
  const created = await runSteps(ctx, ref.id, { input })
  return { ...created, warnings }
}

async function ownBuild(ctx: Ctx, data: Row): Promise<{ id: string; build: Row }> {
  const id = text(data.buildId, 60)
  if (!/^[\w-]+$/.test(id)) throw new HttpsError('invalid-argument', 'buildId is required')
  const snap = await ctx.db.doc(buildPath(id)).get()
  if (!snap.exists) throw new HttpsError('not-found', 'Build not found')
  const found = snap.data() as Row
  if (found.by !== ctx.actor.email && ctx.actor.role.trim().toLowerCase() !== 'admin') throw new HttpsError('permission-denied', 'Only the person who started this build or an admin can do this')
  return { id, build: found }
}

const LOCK_MS = 5 * 60_000

// lockUntil may be a number, a Firestore Timestamp or an ISO string; anything else counts as no lock.
function lockMillis(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') return (value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : Date.parse(value)) || 0
  const stamp = value as { toMillis?: () => number } | null
  return typeof stamp?.toMillis === 'function' ? stamp.toMillis() : 0
}
const LOCKING = ['publishing', 'resuming', 'refreshing']
const liveLock = (ctx: Ctx, build: Row) => LOCKING.includes(String(build.status ?? '')) && lockMillis(build.lockUntil) > ctx.now.getTime()

// One caller wins the build before any Meta write; a lock past lockUntil is stale and can be taken over.
async function claim(ctx: Ctx, id: string, allowed: string[], to: 'publishing' | 'resuming' | 'refreshing', refusal: string, lockMs = LOCK_MS): Promise<Row> {
  const ref = ctx.db.doc(buildPath(id))
  return ctx.db.runTransaction(async tx => {
    const snap = await tx.get(ref)
    const current = (snap.data() ?? {}) as Row
    const status = String(current.status ?? '')
    if (liveLock(ctx, current)) throw new HttpsError('failed-precondition', 'This build is already being processed.')
    if (!allowed.includes(status)) throw new HttpsError('failed-precondition', refusal)
    tx.update(ref, { status: to, lockUntil: ctx.now.getTime() + lockMs, updated: FieldValue.serverTimestamp() })
    return current
  })
}

async function resume(ctx: Ctx, data: Row) {
  const { id } = await ownBuild(ctx, data)
  const found = await claim(ctx, id, ['failed', 'building', 'resuming'], 'resuming', 'Only an unfinished build can be resumed')
  const created = await runSteps(ctx, id, found).catch(async error => {
    // runSteps releases the lock itself on a Meta failure; anything else must not leave the build stuck.
    await ctx.db.doc(buildPath(id)).update({ status: 'failed', lockUntil: FieldValue.delete() }).catch(() => undefined)
    throw error
  })
  return { ...created, warnings: Array.isArray(found.warnings) ? found.warnings : [] }
}

async function discard(ctx: Ctx, data: Row) {
  const { id, build: found } = await ownBuild(ctx, data)
  if (found.status === 'published' || found.status === 'pending-approval') throw new HttpsError('failed-precondition', 'A published build cannot be discarded here')
  if (liveLock(ctx, found)) throw new HttpsError('failed-precondition', 'This build is already being processed.')
  const deleted: string[] = []
  for (const key of [...KEYS].reverse()) {
    const objectId = text(found[key], 40)
    if (!objectId) continue
    try {
      await graph(objectId, { method: 'DELETE', token: ctx.token, base: ctx.base })
      await writeAudit(ctx, { action: `discard:${key.replace('Id', '')}`, level: 'account', objectId, result: 'ok' })
    } catch (error) {
      await writeAudit(ctx, { action: `discard:${key.replace('Id', '')}`, level: 'account', objectId, result: 'error', error: errorText(error) })
      // A half-deleted build is not publishable: mark it failed and say what is already gone.
      await ctx.db.doc(buildPath(id)).update({ status: 'failed', error: scrubToken(`Discard stopped; already deleted: ${deleted.join(', ') || 'nothing'}. ${errorText(error)}`, ctx.token).slice(0, 500) }).catch(() => undefined)
      throw error
    }
    // Cleared as we go so a repeated discard does not DELETE the same object again.
    await ctx.db.doc(buildPath(id)).update({ [key]: null })
    deleted.push(objectId)
  }
  await ctx.db.doc(buildPath(id)).update({ status: 'discarded', updated: FieldValue.serverTimestamp() })
  return { discarded: true }
}

const setStatus = (ctx: Ctx, objectId: string, level: string, status: 'ACTIVE' | 'PAUSED', name: string) =>
  post(ctx, objectId, { status }, `publish:${level}:${status}`, name, 'unavailable')

// Publishing. Admin ('ok'): ad, ad set, then campaign are set ACTIVE; a failure pauses what was already activated.
// Approval: the ad and ad set are set ACTIVE now while the campaign stays PAUSED (a child inside a paused campaign does not
// spend), so when the approval flips the campaign (metaChangeApply only touches the campaign) the whole build goes live.
async function publish(ctx: Ctx, data: Row) {
  const { id, build: found } = await ownBuild(ctx, data)
  // 'publishing' passes here so the claim below can say whether that lock is live.
  if (found.status !== 'built' && found.status !== 'publishing') throw new HttpsError('failed-precondition', 'Only a finished build can be published')
  const input = found.input as BuildInput
  const campaignId = text(found.campaignId, 40)
  const adsetId = text(found.adsetId, 40)
  const adId = text(found.adId, 40)
  if (!campaignId || !adsetId || !text(found.creativeId, 40) || !adId) throw new HttpsError('failed-precondition', 'This build is incomplete. Resume or discard it first.')
  const budget = input.dailyBudget ?? input.lifetimeBudget ?? 0
  const field = input.dailyBudget !== undefined ? 'daily_budget' : 'lifetime_budget'
  const end = input.endTime ? new Date(input.endTime.includes('+') || input.endTime.endsWith('Z') ? input.endTime : `${input.endTime}+05:30`) : null
  const perDay = dailyEquivalent(budget, field, ctx.now, end)
  const money = { dailyDelta: perDay, currency: 'INR', text: moneyText({ before: 0, after: perDay, field }) }
  const guardrails = (await loadMetaManage(ctx.db)).guardrails
  const verdict = evaluate(guardrails, { kind: 'publish', before: { status: 'PAUSED' }, after: { status: 'ACTIVE', daily: perDay }, actorRole: ctx.actor.role.trim().toLowerCase() })
  if (data.confirm !== true) return { needsConfirm: true, money, verdict }
  const base = { action: 'publish', level: 'campaign', objectId: campaignId, objectName: input.campaignName, before: 'PAUSED', after: 'ACTIVE', money }
  if (verdict === 'admin-only') {
    const message = `Only an admin can publish a daily budget above ${rupeeText(guardrails.hardMaxDailyBudget)}`
    await writeAudit(ctx, { ...base, result: 'error', error: message })
    throw new HttpsError('permission-denied', message)
  }
  await claim(ctx, id, ['built', 'publishing'], 'publishing', 'Only a finished build can be published')
  let released = false
  const save = (patch: Row) => {
    if (patch.status) released = true
    return ctx.db.doc(buildPath(id)).update({ ...patch, lockUntil: FieldValue.delete(), updated: FieldValue.serverTimestamp() })
  }
  try {
    return await activate(ctx, id, input, { campaignId, adsetId, adId }, verdict, money, perDay, base, save)
  } catch (error) {
    if (!released) await save({ status: 'built' }).catch(() => undefined)
    throw error
  }
}

type AuditBase = Omit<AuditInput, 'by' | 'role' | 'source' | 'result'>
type Ids3 = { campaignId: string; adsetId: string; adId: string }

async function activate(
  ctx: Ctx, id: string, input: BuildInput, ids: Ids3, verdict: string, money: { dailyDelta: number; currency: string; text: string }, perDay: number,
  base: AuditBase, save: (patch: Row) => Promise<unknown>,
) {
  const { campaignId, adsetId, adId } = ids
  const targets: Array<[string, string, string]> = [[adId, 'ad', input.adName], [adsetId, 'adset', input.adsetName], [campaignId, 'campaign', input.campaignName]]
  const todo = verdict === 'ok' ? targets : targets.slice(0, 2)
  const done: Array<[string, string, string]> = []
  // Best effort, never retried: put back whatever was switched on, newest first, and say what could not be paused.
  const rollback = async () => {
    const stuck: string[] = []
    for (const target of [...done].reverse()) await setStatus(ctx, target[0], target[1], 'PAUSED', target[2]).catch(() => stuck.push(target[0]))
    return stuck
  }
  try {
    for (const target of todo) {
      await setStatus(ctx, target[0], target[1], 'ACTIVE', target[2])
      done.push(target)
    }
  } catch (error) {
    const stillActive = await rollback()
    await save({ status: 'failed', error: scrubToken(errorText(error), ctx.token).slice(0, 500), ...(stillActive.length ? { stillActive } : {}) })
    return asHttps(error)
  }
  if (verdict === 'ok') {
    await save({ status: 'published' })
    await writeAudit(ctx, { ...base, result: 'ok' })
    return { result: 'published' as const }
  }
  const change = ctx.db.collection('meta_changes').doc()
  let changeWritten = false
  try {
    await change.set({
      kind: 'publish', level: 'campaign', objectId: campaignId, objectName: input.campaignName, field: 'status', before: 'PAUSED', after: 'ACTIVE', money,
      requestedBy: ctx.actor.email, source: 'user', buildId: id, currencyOffset: 100, status: 'pending', created: FieldValue.serverTimestamp(),
    })
    changeWritten = true
    const approval = await submitServerApproval(ctx.db, { type: 'meta-budget', subjectId: change.id, amount: Math.max(0, Math.round(perDay)), requestedBy: ctx.actor.email, summary: `Publish campaign ${input.campaignName}. ${money.text}` })
    await ctx.db.doc(`meta_changes/${change.id}`).update({ approvalId: approval.id })
    await save({ status: 'pending-approval', changeId: change.id, approvalId: approval.id })
    await writeAudit(ctx, { ...base, result: 'pending-approval', approvalId: approval.id, changeId: change.id })
    return { result: 'pending-approval' as const, changeId: change.id, approvalId: approval.id }
  } catch (error) {
    // Anything failing after the children went ACTIVE puts them back, and says which could not be paused.
    const stillActive = await rollback()
    if (changeWritten) await ctx.db.doc(`meta_changes/${change.id}`).update({ status: 'failed', error: 'Could not create the approval request' }).catch(() => undefined)
    await save({ status: 'built', ...(stillActive.length ? { stillActive } : {}) }).catch(() => undefined)
    throw error
  }
}

// Same targeting builders and housing rules as a real build, so the estimate matches what would be created.
async function estimate(ctx: Ctx, data: Row) {
  const place = (data.location ?? {}) as Row
  const lat = num(place.lat) ?? ctxLocation(ctx).lat
  const lng = num(place.lng) ?? ctxLocation(ctx).lng
  const radiusKm = num(data.radiusKm) ?? ctx.defaults.radiusKm
  if (!(lat >= -90 && lat <= 90) || !(lng >= -180 && lng <= 180)) throw new HttpsError('invalid-argument', 'Pick a location on the map.')
  if (!(radiusKm >= 1 && radiusKm <= 80)) throw new HttpsError('invalid-argument', 'Radius must be between 1 and 80 km.')
  const draft = { ageMin: num(data.ageMin) ?? 18, ageMax: num(data.ageMax) ?? 65, radiusKm }
  const { input: ruled } = applySpecialCategoryRules(draft, ctx.defaults)
  const { targeting } = adsetPayload(
    { ...ruled, campaignId: '0', campaignName: '', adsetName: '', adName: '', startTime: ctx.now.toISOString(), lat, lng, formId: '', imageHash: '', primaryText: '', headline: '', cta: ctx.defaults.defaultCta },
    ctx.defaults, ctx.pageId,
  )
  const result = await graph<{ data?: Row[] }>(`${ctx.account}/delivery_estimate`, { token: ctx.token, base: ctx.base, query: { optimization_goal: 'LEAD_GENERATION', targeting_spec: JSON.stringify(targeting) } })
  const first = result.data?.[0]
  const curve = (Array.isArray(first?.daily_outcomes_curve) ? (first?.daily_outcomes_curve as Row[]) : []).map(point => strict(point.reach)).filter((reach): reach is number => reach !== undefined)
  return {
    dailyReachLow: curve.length ? Math.min(...curve) : null,
    dailyReachHigh: curve.length ? Math.max(...curve) : null,
    monthlyAudience: strict(first?.estimate_mau_upper_bound) ?? strict(first?.estimate_mau_lower_bound) ?? null,
  }
}

// A publish approval flips only the campaign, so the build record is brought up to date here.
async function refresh(ctx: Ctx, data: Row) {
  const { id, build: found } = await ownBuild(ctx, data)
  if (found.status !== 'pending-approval' && found.status !== 'refreshing') return { status: String(found.status ?? '') }
  // Short lock so only one pause sequence runs at a time.
  await claim(ctx, id, ['pending-approval', 'refreshing'], 'refreshing', 'Nothing to refresh', 60_000)
  let released = false
  const save = (patch: Row) => {
    released = true
    return ctx.db.doc(buildPath(id)).update({ ...patch, lockUntil: FieldValue.delete(), updated: FieldValue.serverTimestamp() })
  }
  try {
    return await settle(ctx, found, save)
  } catch (error) {
    if (!released) await save({ status: 'pending-approval' }).catch(() => undefined)
    throw error
  }
}

async function settle(ctx: Ctx, found: Row, save: (patch: Row) => Promise<unknown>) {
  const changeId = text(found.changeId, 60)
  const change = changeId ? await ctx.db.doc(`meta_changes/${changeId}`).get() : null
  // A change doc that is gone is treated like a rejected one: the campaign cannot be waiting on it.
  const changeStatus = change?.exists ? text(change.data()?.status, 20) : 'missing'
  const input = found.input as BuildInput
  const base = { action: 'publish:refresh', level: 'campaign', objectId: text(found.campaignId, 40), objectName: input.campaignName, changeId, approvalId: text(found.approvalId, 60) || undefined }
  if (changeStatus === 'applied') {
    await save({ status: 'published', stillActive: FieldValue.delete() })
    await writeAudit(ctx, { ...base, before: 'pending-approval', after: 'published', result: 'ok' })
    return { status: 'published' }
  }
  if (!['rejected', 'failed', 'stale', 'missing'].includes(changeStatus)) {
    await save({ status: 'pending-approval' })
    return { status: 'pending-approval' }
  }
  const targets: Array<[string, string, string]> = [[text(found.campaignId, 40), 'campaign', input.campaignName], [text(found.adsetId, 40), 'adset', input.adsetName], [text(found.adId, 40), 'ad', input.adName]]
  if (targets.some(target => !target[0])) {
    await save({ status: 'pending-approval' })
    throw new HttpsError('failed-precondition', 'This build is missing an object id. Discard it.')
  }
  // The campaign may be live (a stale or failed change can mean it flipped), so it is paused first, then its children.
  const stuck: string[] = []
  let firstError: unknown
  for (const target of targets) {
    await setStatus(ctx, target[0], target[1], 'PAUSED', target[2]).catch(error => { stuck.push(target[0]); firstError ??= error })
  }
  if (stuck.length) {
    await save({ status: 'pending-approval', stillActive: stuck })
    await writeAudit(ctx, { ...base, before: 'pending-approval', after: 'pending-approval', result: 'error', error: `Could not pause: ${stuck.join(', ')}` })
    return asHttps(firstError)
  }
  await save({ status: 'built', stillActive: FieldValue.delete() })
  await writeAudit(ctx, { ...base, before: 'pending-approval', after: 'built', result: 'ok', error: `Approval ${changeStatus}` })
  return { status: 'built' }
}

export async function runMetaCreate(db: Firestore, actor: Actor, data: Row, token: string, base = GRAPH_BASE, now = new Date()) {
  const action = text(data.action, 30)
  if (!['uploadImage', 'build', 'resume', 'discard', 'publish', 'estimate', 'refresh'].includes(action)) throw new HttpsError('invalid-argument', 'Unknown action')
  try {
    const ctx = { ...(await context(db, actor, token, base)), now }
    if (action === 'uploadImage') return await uploadImage(ctx, data)
    if (action === 'build') return await build(ctx, data)
    if (action === 'resume') return await resume(ctx, data)
    if (action === 'discard') return await discard(ctx, data)
    if (action === 'estimate') return await estimate(ctx, data)
    if (action === 'refresh') return await refresh(ctx, data)
    return await publish(ctx, data)
  } catch (error) {
    return asHttps(error)
  }
}

// Admin or marketingRoles. Request: { action: 'uploadImage' | 'build' | 'resume' | 'discard' | 'publish' | 'estimate' | 'refresh', ... }.
export const metaCreate = onCall({ secrets: [META_PAGE_TOKEN], timeoutSeconds: 300 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const permissions = ((await db.doc('shared_documents/crm_settings').get()).data()?.doc as { permissions?: unknown } | undefined)?.permissions
  if (!mayRunAdSync(actor.role, permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  return runMetaCreate(db, actor, (request.data ?? {}) as Row, META_PAGE_TOKEN.value())
})
