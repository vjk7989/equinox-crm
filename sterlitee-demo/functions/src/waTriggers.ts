import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentCreated, onDocumentUpdated, onDocumentWritten } from 'firebase-functions/v2/firestore'
import { sanitizeMail } from './mailSettings'
import { sanitizeWhatsApp } from './waSettings'
import {
  CP_SOURCE, buildMailOutbox, buildOutbox, categoryOf, dealContext, dedupeKeyOf, formatVisit, leadContext, matchTemplates, templateById,
  type Brand, type Candidate, type Channel, type Context, type Row, type TemplateLite, type TriggerEvent,
} from './waTriggerLib'

const ALREADY_EXISTS = 6
const CHANNELS: Channel[] = ['whatsapp', 'email']

type Config = { templates: TemplateLite[]; statuses: Row[]; stageRules: Row }

const record = (value: unknown): Row => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {})

// Null when both channels are off, so nothing is enqueued. A channel that is off drops its templates, so the other still runs.
export async function loadConfig(db: Firestore): Promise<Config | null> {
  const [settings, templates, leadSettings] = await Promise.all(['crm_settings', 'templates', 'lead_settings'].map(id => db.doc(`shared_documents/${id}`).get()))
  const crm = record(settings.data()?.doc)
  const on: Record<Channel, boolean> = { whatsapp: sanitizeWhatsApp(crm.whatsapp).enabled, email: sanitizeMail(crm.mail).enabled }
  if (!on.whatsapp && !on.email) return null
  const lead = record(leadSettings.data()?.doc)
  const list = record(templates.data()?.doc).templates
  const objects = (value: unknown) => (Array.isArray(value) ? value.filter(item => typeof item === 'object' && item !== null && !Array.isArray(item)) : [])
  return { templates: (objects(list) as TemplateLite[]).filter(template => (template.channel === 'email' ? on.email : on.whatsapp)), statuses: objects(lead.statuses) as Row[], stageRules: record(lead.dealStageRules) }
}

const nonEmpty = (value: unknown) => (typeof value === 'string' ? value.trim() !== '' : typeof value === 'object' && value !== null && Object.keys(value).length > 0)

// A channel-partner lead: the CP source, or the GRE-recorded partner details (same fields the check-in desk reads).
export const isCpLead = (lead: Row | undefined): boolean => !!lead && (lead.source === CP_SOURCE || nonEmpty(lead.cp) || nonEmpty(lead.cpName) || nonEmpty(lead.cpCompany) || nonEmpty(lead.cpMobile) || nonEmpty(lead.partner))

// The outbox id is sha1(dedupeKey), so a repeated trigger or a re-run creates nothing new.
// The CP rule is applied here for both channels; cp_registration is always exempt. `known` saves a read for leads the caller already holds.
export async function enqueue(db: Firestore, candidates: Candidate[], now = Date.now(), known: Record<string, Row> = {}): Promise<number> {
  if (!candidates.length) return 0
  const crm = record((await db.doc('shared_documents/crm_settings').get()).data()?.doc)
  const cpRule = sanitizeWhatsApp(crm.whatsapp).cpRule
  const brand = record(record(crm.waBot).brand) as Brand
  const leads = new Map<string, Row | undefined>(Object.entries(known))
  let created = 0
  for (const candidate of candidates) {
    if (cpRule !== 'allow' && candidate.event !== 'cp_registration') {
      if (!leads.has(candidate.leadId)) leads.set(candidate.leadId, (await db.doc(`crm_leads/${candidate.leadId}`).get()).data())
      if (isCpLead(leads.get(candidate.leadId)) && (cpRule === 'block' || categoryOf(candidate.template, candidate.event) === 'marketing')) continue
    }
    const email = candidate.template.channel === 'email'
    const item = email ? buildMailOutbox(candidate, now) : buildOutbox(candidate, now, brand)
    try {
      await db.doc(`${email ? 'mail_outbox' : 'wa_outbox'}/${item.id}`).create(item.data)
      created += 1
    } catch (error) {
      const code = (error as { code?: unknown }).code
      if (code !== ALREADY_EXISTS && !/ALREADY_EXISTS/.test(String((error as Error).message))) throw error
    }
  }
  return created
}

const candidate = (event: TriggerEvent, recordId: string, template: TemplateLite, qualifier: string, leadId: string, context: Context): Candidate =>
  ({ dedupeKey: dedupeKeyOf(event, recordId, template.id, qualifier), template, event, leadId, context })

export async function onLeadCreated(db: Firestore, leadId: string, lead: Row, now = Date.now()): Promise<number> {
  const config = await loadConfig(db)
  if (!config) return 0
  const context = leadContext(lead)
  const source = String(lead.source ?? '')
  const items = CHANNELS.flatMap(channel => [
    ...matchTemplates(config.templates, 'new_lead', source, channel).map(template => candidate('new_lead', leadId, template, 'created', leadId, context)),
    ...(source === CP_SOURCE ? matchTemplates(config.templates, 'cp_registration', '', channel).map(template => candidate('cp_registration', leadId, template, 'created', leadId, context)) : []),
  ])
  return enqueue(db, items, now, { [leadId]: lead })
}

export async function onLeadStatusChanged(db: Firestore, leadId: string, before: Row, after: Row, now = Date.now()): Promise<number> {
  if (before.status === after.status || typeof after.status !== 'string') return 0
  const config = await loadConfig(db)
  if (!config) return 0
  const rule = config.statuses.find(status => status.id === after.status)
  const templates = [templateById(config.templates, rule?.autoTemplateId), templateById(config.templates, rule?.autoEmailTemplateId, 'email')].filter((template): template is TemplateLite => !!template)
  return enqueue(db, templates.map(template => candidate('lead_status', leadId, template, after.status as string, leadId, leadContext(after))), now, { [leadId]: after })
}

export async function resolveDealLead(db: Firestore, deal: Row): Promise<string> {
  if (typeof deal.leadId === 'string' && deal.leadId) return deal.leadId
  const name = String(deal.customer ?? '').trim()
  if (!name) return ''
  // Firestore cannot match case-insensitively, so query the usual spellings and compare in memory.
  const titled = name.toLowerCase().replace(/(^|\s)\S/g, letter => letter.toUpperCase())
  const spellings = [...new Set([name, name.toLowerCase(), name.toUpperCase(), titled])]
  const snaps = await Promise.all(spellings.map(spelling => db.collection('crm_leads').where('name', '==', spelling).limit(3).get()))
  const wanted = name.toLowerCase()
  const matches = new Map<string, string>()
  for (const snap of snaps) for (const doc of snap.docs) if (String(doc.data()?.name ?? '').trim().toLowerCase() === wanted) matches.set(doc.id, doc.id)
  if (matches.size > 1) {
    console.warn('ambiguous_customer', { matches: matches.size })
    return ''
  }
  return [...matches.keys()][0] ?? ''
}

export async function onDealStageChanged(db: Firestore, dealId: string, before: Row, after: Row, now = Date.now()): Promise<number> {
  if (before.stage === after.stage || typeof after.stage !== 'string') return 0
  const config = await loadConfig(db)
  if (!config) return 0
  const rule = record(config.stageRules[after.stage])
  const templates = [templateById(config.templates, rule.autoTemplateId), templateById(config.templates, rule.autoEmailTemplateId, 'email')].filter((template): template is TemplateLite => !!template)
  if (!templates.length) return 0
  const leadId = await resolveDealLead(db, after)
  return leadId ? enqueue(db, templates.map(template => candidate('deal_stage', dealId, template, after.stage as string, leadId, dealContext(after))), now) : 0
}

export async function onVisitCreated(db: Firestore, visitId: string, visit: Row, now = Date.now()): Promise<number> {
  if (visit.status !== 'Scheduled' || typeof visit.leadId !== 'string' || !visit.leadId) return 0
  const config = await loadConfig(db)
  if (!config) return 0
  const templates = CHANNELS.flatMap(channel => matchTemplates(config.templates, 'site_visit_scheduled', '', channel))
  if (!templates.length) return 0
  const lead = (await db.doc(`crm_leads/${visit.leadId}`).get()).data()
  if (!lead) return 0
  const context = { ...leadContext(lead, formatVisit(visit.when)), project: String(visit.project ?? lead.project ?? '') }
  return enqueue(db, templates.map(template => candidate('site_visit_scheduled', visitId, template, String(visit.when ?? ''), visit.leadId as string, context)), now)
}

// An inbound call that ends unanswered. The call doc is written several times (ringing, hang-up, merges), so only the move into 'missed' counts.
export async function onCallMissed(db: Firestore, callId: string, before: Row | undefined, after: Row | undefined, now = Date.now()): Promise<number> {
  if (!after || after.status !== 'missed' || before?.status === 'missed' || after.direction !== 'inbound' || typeof after.leadId !== 'string' || !after.leadId) return 0
  const config = await loadConfig(db)
  if (!config) return 0
  const lead = (await db.doc(`crm_leads/${after.leadId}`).get()).data()
  if (!lead) return 0
  const templates = CHANNELS.flatMap(channel => matchTemplates(config.templates, 'missed_call', '', channel))
  return enqueue(db, templates.map(template => candidate('missed_call', callId, template, 'missed', after.leadId as string, leadContext(lead))), now, { [after.leadId]: lead })
}

export const waTriggerLeadCreated = onDocumentCreated('crm_leads/{leadId}', async event => {
  await onLeadCreated(getFirestore(), event.params.leadId, event.data?.data() ?? {})
})

export const waTriggerLeadStatus = onDocumentUpdated('crm_leads/{leadId}', async event => {
  if (!event.data) return
  await onLeadStatusChanged(getFirestore(), event.params.leadId, event.data.before.data(), event.data.after.data())
})

export const waTriggerDealStage = onDocumentUpdated('crm_deals/{dealId}', async event => {
  if (!event.data) return
  await onDealStageChanged(getFirestore(), event.params.dealId, event.data.before.data(), event.data.after.data())
})

export const waTriggerVisitScheduled = onDocumentCreated('crm_visits/{visitId}', async event => {
  await onVisitCreated(getFirestore(), event.params.visitId, event.data?.data() ?? {})
})

export const waTriggerMissedCall = onDocumentWritten('crm_calls/{callId}', async event => {
  await onCallMissed(getFirestore(), event.params.callId, event.data?.before.data(), event.data?.after.data())
})
