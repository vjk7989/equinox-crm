import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { isArchivedLead } from './archived'
import { istDate } from './googleAdsLib'
import { requireActor } from './hr/auth'
import { mayRunAdSync } from './metaAdsLib'
import { sanitizeWhatsApp } from './waSettings'
import { loadConfig } from './waTriggers'
import { buildOutbox, categoryOf, leadContext, outboxId, templateById, type Row } from './waTriggerLib'

const SCAN_CAP = 5000
const BATCH_SIZE = 400
const DATE = /^\d{4}-\d{2}-\d{2}$/

type Filter = { statuses: string[]; sources: string[]; projects: string[]; tags: string[]; createdFrom: string; createdTo: string }
type Counts = { matched: number; eligible: number; optedOut: number; noConsent: number; noPhone: number }

const record = (value: unknown): Row => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {})
const MAX_LIST = 500

function list(value: unknown): string[] {
  if (value == null) return []
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item !== '')) throw new HttpsError('invalid-argument', 'Filters must be lists of values')
  return value.slice(0, MAX_LIST)
}

// Tags are read from lead data, which may hold anything; bad items just never match.
const looseList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item !== '') : [])

const isRealDate = (value: string) => {
  if (!DATE.test(value)) return false
  const at = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value
}

function parseFilter(raw: unknown): Filter {
  if (raw != null && (typeof raw !== 'object' || Array.isArray(raw))) throw new HttpsError('invalid-argument', 'Filter must be an object')
  const f = record(raw)
  const date = (value: unknown) => {
    if (value == null || value === '') return ''
    if (typeof value !== 'string' || !isRealDate(value)) throw new HttpsError('invalid-argument', 'Dates must be YYYY-MM-DD')
    return value
  }
  const filter = { statuses: list(f.statuses), sources: list(f.sources), projects: list(f.projects), tags: list(f.tags), createdFrom: date(f.createdFrom), createdTo: date(f.createdTo) }
  if (filter.createdFrom && filter.createdTo && filter.createdFrom > filter.createdTo) throw new HttpsError('invalid-argument', 'The start date is after the end date')
  return filter
}

// India calendar day of a lead's created value (ISO / date string or Firestore timestamp).
function createdDay(value: unknown): string {
  if (typeof value === 'string') {
    if (value.length <= 10) return value
    const at = new Date(value)
    return Number.isNaN(at.getTime()) ? value.slice(0, 10) : istDate(at)
  }
  const date = value && typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function' ? (value.toDate() as Date) : null
  return date ? istDate(date) : ''
}

function matches(lead: Row, f: Filter): boolean {
  if (f.statuses.length && !f.statuses.includes(String(lead.status ?? ''))) return false
  if (f.sources.length && !f.sources.includes(String(lead.source ?? ''))) return false
  if (f.projects.length && !f.projects.includes(String(lead.project ?? ''))) return false
  if (f.tags.length) {
    const have = looseList(record(lead.custom).tags)
    if (!f.tags.some(tag => have.includes(tag))) return false
  }
  if (f.createdFrom || f.createdTo) {
    const day = createdDay(lead.created)
    if (!day || (f.createdFrom && day < f.createdFrom) || (f.createdTo && day > f.createdTo)) return false
  }
  return true
}

// The national number must be exactly 10 digits once a 91 country code is removed.
const hasPhone = (lead: Row) => {
  const digits = String(lead.phone ?? '').replace(/\D/g, '')
  return (digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits).length === 10
}

export async function runBulk(db: Firestore, request: CallableRequest<unknown>, now = Date.now()): Promise<Record<string, unknown>> {
  const actor = await requireActor(db, request)
  const settingsDoc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { permissions?: unknown; whatsapp?: unknown } | undefined
  if (!mayRunAdSync(actor.role, settingsDoc?.permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  const data = record(request.data)
  const action = data.action
  if (action !== 'preview' && action !== 'send') throw new HttpsError('invalid-argument', 'Unknown action')
  const filter = parseFilter(data.filter)

  const config = await loadConfig(db)
  if (!config) throw new HttpsError('failed-precondition', 'WhatsApp is switched off in Settings')
  const templateId = typeof data.templateId === 'string' ? data.templateId : ''
  const template = templateById(config.templates, templateId)
  if (!template) throw new HttpsError('invalid-argument', 'Pick an approved WhatsApp template')
  // With no explicit category a bulk template is treated as marketing (the stricter rule).
  const marketing = categoryOf(template, 'new_lead') === 'marketing'

  const scan = await db.collection('crm_leads').limit(SCAN_CAP).get()
  const counts: Counts = { matched: 0, eligible: 0, optedOut: 0, noConsent: 0, noPhone: 0 }
  const eligible: { id: string; lead: Row }[] = []
  const names: string[] = []
  for (const doc of scan.docs) {
    const lead = (doc.data() ?? {}) as Row
    if (isArchivedLead(lead) || !matches(lead, filter)) continue
    counts.matched += 1
    if (names.length < 5) names.push(String(lead.name ?? ''))
    if (!hasPhone(lead)) counts.noPhone += 1
    else if (lead.waOptOut === true || lead.waOptOut === 'true') counts.optedOut += 1
    else if (marketing && lead.waOptIn !== true) counts.noConsent += 1
    else {
      counts.eligible += 1
      eligible.push({ id: doc.id, lead })
    }
  }

  const cap = sanitizeWhatsApp(settingsDoc?.whatsapp).limits.dailyRecipientCap
  const stats = (await db.doc(`wa_stats/${istDate(new Date(now))}`).get()).data()
  const capRemaining = Math.max(0, cap - Object.keys(record(stats?.recipients)).length)
  if (action === 'preview') return { ...counts, capRemaining, sample: names, ...(scan.docs.length >= SCAN_CAP ? { truncated: true } : {}) }

  const chosen = eligible.slice(0, capRemaining)
  const jobRef = db.collection('wa_bulk_jobs').doc()
  await jobRef.set({ by: actor.email, templateId, filter, counts, createdAt: now, status: 'queued' })
  for (let start = 0; start < chosen.length; start += BATCH_SIZE) {
    const batch = db.batch()
    for (const { id, lead } of chosen.slice(start, start + BATCH_SIZE)) {
      const dedupeKey = `bulk:${jobRef.id}:${id}`
      const built = buildOutbox({ dedupeKey, template, event: 'new_lead', leadId: id, context: leadContext(lead) }, now)
      batch.set(db.doc(`wa_outbox/${outboxId(dedupeKey)}`), { ...built.data, jobId: jobRef.id })
    }
    await batch.commit()
  }
  return { jobId: jobRef.id, enqueued: chosen.length, skipped: counts.matched - chosen.length }
}

// Request: { action: 'preview' | 'send', filter, templateId }. Admin or marketingRoles only.
export const waBulk = onCall(async request => runBulk(getFirestore(), request))
