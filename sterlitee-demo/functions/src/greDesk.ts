import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { isArchivedLead } from './archived'
import { GRE_CATEGORY_IDS, hostsFrom, resolveGreOptions, sanitizeGre, type GreCategoryId, type GreHost, type GrePermissionKey, type GreSettings } from './crm/greLib'
import { firstDoneStatus, lookupSummary, phoneKeyOf, type Row } from './crm/greCheckinLib'
import { sanitizeLists } from './crm/listsLib'
import { sanitizeVillaTypes } from './crm/villaTypesLib'
import { requireActor } from './hr/auth'
import { securitySettings, type SecuritySettings } from './security/securitySettingsLib'
import { sanitizeWebsite } from './websiteLib'

const SETTINGS_PATH = 'shared_documents/crm_settings'
const ACCESS_PATH = 'shared_documents/access'
const DAY = 86400000
const IST_OFFSET = 330 * 60000

type Lists = ReturnType<typeof sanitizeLists>
export type DeskContext = { gre: GreSettings; lists: Lists; villaTypes: unknown[]; hosts: GreHost[]; phoneLength: number; defaultProject: string; security: SecuritySettings }

const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

// The desk role only counts with a username/password session (requireActor checks the token provider); admin may test.
export async function requireDesk(db: Firestore, request: CallableRequest<unknown>) {
  const actor = await requireActor(db, request, { allowDesk: true })
  if (actor.role !== 'gre-desk' && !actor.isAdmin) throw new HttpsError('permission-denied', 'GRE desk only')
  return actor
}

export async function loadDeskContext(db: Firestore): Promise<DeskContext> {
  const [settings, access] = await Promise.all([db.doc(SETTINGS_PATH).get(), db.doc(ACCESS_PATH).get()])
  const doc = (settings.data() as { doc?: Row } | undefined)?.doc ?? {}
  const gre = sanitizeGre(doc.gre)
  const length = isRecord(doc.validation) ? Number(doc.validation.phoneLength) : 10
  return {
    gre,
    lists: sanitizeLists(doc.lists),
    villaTypes: sanitizeVillaTypes(doc.villaTypes),
    hosts: hostsFrom(access.data(), gre.hostRoles),
    phoneLength: Number.isInteger(length) && length >= 6 && length <= 15 ? length : 10,
    defaultProject: sanitizeWebsite(doc.website).defaultProject,
    security: securitySettings(doc.security),
  }
}

const need = (gre: GreSettings, key: GrePermissionKey) => {
  if (!gre.permissions[key]) throw new HttpsError('permission-denied', 'The admin has turned this off for the desk')
}

// IST calendar day of an instant, as YYYY-MM-DD.
const istDay = (ms: number) => new Date(ms + IST_OFFSET).toISOString().slice(0, 10)
const millis = (value: unknown): number => {
  if (typeof value === 'string') { const ms = Date.parse(value); return Number.isNaN(ms) ? 0 : ms }
  if (isRecord(value) && typeof value.toMillis === 'function') return (value.toMillis as () => number)()
  return 0
}

// Lead status labels from the Lead Statuses page (shared_documents/lead_settings); an unknown id shows as is.
function statusLabels(stored: unknown): Map<string, string> {
  const statuses = (stored as { doc?: { statuses?: unknown } } | undefined)?.doc?.statuses
  const map = new Map<string, string>()
  for (const item of Array.isArray(statuses) ? statuses : []) if (isRecord(item) && text(item.id) && text(item.label)) map.set(text(item.id), text(item.label))
  return map
}

export const greConfig = onCall(async request => {
  const db = getFirestore()
  const actor = await requireDesk(db, request)
  const ctx = await loadDeskContext(db)
  const { idleMinutes, maxHours, deskTimeout, maskedRoles } = ctx.security
  const categories: Partial<Record<GreCategoryId, GreSettings['categories'][GreCategoryId]>> = {}
  for (const id of GRE_CATEGORY_IDS) if (ctx.gre.categories[id].enabled) categories[id] = ctx.gre.categories[id]
  return {
    categories,
    fields: ctx.gre.fields,
    options: resolveGreOptions(ctx.gre, ctx.lists as never, ctx.villaTypes),
    hosts: ctx.hosts,
    permissions: ctx.gre.permissions,
    texts: ctx.gre.texts,
    waOptIn: ctx.gre.waOptIn,
    idleSeconds: ctx.gre.idleSeconds,
    phoneLength: ctx.phoneLength,
    // The desk cannot read the settings: it gets the session limits and its own masking answer, never the role lists.
    security: { idleMinutes, maxHours, deskTimeout },
    maskPhones: !actor.isAdmin && maskedRoles.includes(actor.role),
  }
})

export const greLookup = onCall(async request => {
  const db = getFirestore()
  await requireDesk(db, request)
  const data = isRecord(request.data) ? request.data : {}
  const category = text(data.category) as GreCategoryId
  if (!GRE_CATEGORY_IDS.includes(category)) throw new HttpsError('invalid-argument', 'Unknown category')
  const { gre, lists, phoneLength } = await loadDeskContext(db)
  const digits = text(data.mobile).replace(/\D/g, '')
  const key = phoneKeyOf(digits)
  if (digits.length !== phoneLength) throw new HttpsError('invalid-argument', 'Enter the full mobile number')
  const permissions = { returningSummary: gre.permissions.returningSummary, cpMatch: gre.permissions.cpMatch }
  if (!permissions.returningSummary && !permissions.cpMatch) return lookupSummary({ category }, permissions)

  const checkinSnap = await db.collection('gre_checkins').where('mobile', '==', digits).get()
  const leadSnap = await db.collection('crm_leads').where('phoneKey', '==', key).get()
  const lead = leadSnap.docs.map(item => ({ id: item.id, ...(item.data() as Row) })).find(item => !isArchivedLead(item)) ?? null
  const doneStatus = firstDoneStatus((lists as unknown as Row).visitStatuses)
  const visitSnap = lead ? await db.collection('crm_visits').where('leadId', '==', lead.id).get() : null
  const partnerSnap = category === 'cp' ? await db.doc(`crm_channel_partners/${key}`).get() : null
  return lookupSummary({
    category,
    checkins: checkinSnap.docs.map(item => item.data() as Row),
    lead,
    doneVisits: (visitSnap?.docs ?? []).map(item => item.data() as Row).filter(item => doneStatus !== null && item.status === doneStatus),
    partner: partnerSnap?.exists ? (partnerSnap.data() as Row) : null,
  }, permissions)
})

export const greToday = onCall(async request => {
  const db = getFirestore()
  const actor = await requireDesk(db, request)
  const { gre } = await loadDeskContext(db)
  const scope = isRecord(request.data) ? request.data.scope : ''
  if (scope !== 'today' && scope !== 'mine') throw new HttpsError('invalid-argument', 'scope must be today or mine')
  const now = Date.now()
  let query = db.collection('gre_checkins') as FirebaseFirestore.Query
  if (scope === 'today') {
    need(gre, 'todayList')
    query = query.where('date', '==', istDay(now))
  } else {
    need(gre, 'ownHistory')
    query = query.where('deskEmail', '==', actor.email).where('date', '>=', istDay(now - 30 * DAY))
  }
  const snap = await query.get()
  return snap.docs
    .map(item => item.data() as Row)
    .sort((a, b) => `${text(b.date)}${text(b.time)}`.localeCompare(`${text(a.date)}${text(a.time)}`))
    .map(row => ({
      entryId: text(row.entryId), slNo: typeof row.slNo === 'number' ? row.slNo : text(row.slNo), time: text(row.time), date: text(row.date),
      category: text(row.category), name: text(row.name), hostName: isRecord(row.host) ? text(row.host.name) : '',
    }))
})

export const greRecords = onCall(async request => {
  const db = getFirestore()
  await requireDesk(db, request)
  const { gre } = await loadDeskContext(db)
  const kind = isRecord(request.data) ? request.data.kind : ''
  if (kind === 'leads') {
    need(gre, 'readLeads')
    const labels = statusLabels((await db.doc('shared_documents/lead_settings').get()).data())
    const snap = await db.collection('crm_leads').orderBy('created', 'desc').limit(300).get()
    return snap.docs
      .map(item => item.data() as Row)
      .filter(row => !isArchivedLead(row))
      .slice(0, 200)
      .map(row => ({ name: text(row.name), phone: text(row.phone), status: labels.get(text(row.status)) ?? text(row.status), exec: text(row.exec), created: millis(row.created) ? new Date(millis(row.created)).toISOString() : '' }))
  }
  if (kind === 'visits') {
    need(gre, 'readVisits')
    const now = Date.now()
    const snap = await db.collection('crm_visits').where('when', '>=', new Date(now - 7 * DAY).toISOString()).where('when', '<=', new Date(now + 7 * DAY).toISOString()).get()
    return snap.docs
      .map(item => item.data() as Row)
      .sort((a, b) => text(a.when).localeCompare(text(b.when)))
      .map(row => ({ when: text(row.when), lead: text(row.lead), exec: text(row.exec), status: text(row.status) }))
  }
  throw new HttpsError('invalid-argument', 'kind must be leads or visits')
})
