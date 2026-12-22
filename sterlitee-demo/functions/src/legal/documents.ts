// The legal register (R8.1, R8.2). Its collections and files are closed to clients: everything goes through these callables.
// A document the caller may not see answers exactly like one that does not exist.
import '../options'
import { randomUUID } from 'node:crypto'
import { getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { activeListItems, validateValues, visibleDefs } from '../crm/customFieldsLib'
import { sanitizeEntities } from '../crm/entityLib'
import { sanitizeLists } from '../crm/listsLib'
import { requireActor, type Actor } from '../hr/auth'
import { isOwnerEmail, normaliseEmail } from '../lib'
import { publishPageRoles } from '../pageRoles'
import { crmSettingsDoc, goneEmails } from '../tasks/access'
import { followUps, type Item as Reminded, type Target } from './followUps'
import {
  canSee, FILE_TYPES, keepItems, MAX_STEPS, MAX_FILE_BYTES, MAX_LINKS, MAX_VERSIONS, mayManage, sanitizeLegalSettings,
  SUBJECT_KINDS, type Guarded, type Item, type LegalSettings, type SubjectKind,
} from './legalLib'

type Row = Record<string, unknown>
type Link = { kind: SubjectKind; id: string }
type Version = { n: number; path: string; name: string; type: string; size: number; note: string; by: string; at: string }
type LegalDoc = Guarded & {
  title: string; typeId: string; statusId: string; links: Link[]; custom: Row; restricted: boolean; allowed: string[]
  archived: boolean; rev: number; versions: Version[]; history?: unknown[]; createdBy: string; createdAt: string; updatedBy: string; updatedAt: string
}

const MAX_LISTED = 500
const MAX_LOG = 200
const URL_MINUTES = 5
const UPLOAD_MINUTES = 15
const SUBJECT_COLLECTION: Partial<Record<SubjectKind, string>> = { customer: 'crm_customers', deal: 'crm_deals', unit: 'crm_units', partner: 'crm_partners' }

export const bad = (message: string) => new HttpsError('invalid-argument', message)
export const missing = () => new HttpsError('not-found', 'Document not found')
export const denied = () => new HttpsError('permission-denied', 'You do not have access to the legal register')
// Cut on whole characters: half of an emoji cannot be put in a download link.
const wellFormed = (value: string) => value.replace(/\p{Surrogate}/gu, '')
export const text = (value: unknown, max = 200) => (typeof value === 'string' ? [...wellFormed(value.trim())].slice(0, max).join('') : '')
export const idOf = (value: unknown, label: string) => {
  const id = text(value)
  if (!id || id.includes('/')) throw bad(`${label} is not valid`)
  return id
}
export const dataOf = (request: CallableRequest<unknown>) => (request.data ?? {}) as Row
const settingsRef = (db: Firestore) => db.doc('legal_settings/main')
const docRef = (db: Firestore, id: string) => db.doc(`legal_docs/${id}`)
export const logRef = (db: Firestore) => db.collection('legal_access_log').doc()

// Staff who have not left. A person who left keeps nothing, whatever their grants say.
export async function caller(actor: Actor) {
  const db = getFirestore()
  if ((await goneEmails(db)).has(actor.email)) throw denied()
  const stored = (await settingsRef(db).get()).data() ?? {}
  return { db, actor, settings: sanitizeLegalSettings(stored), version: Number(stored.version ?? 0) }
}

const signedIn = async (request: CallableRequest<unknown>) => {
  const db = getFirestore()
  return caller(await requireActor(db, request))
}

// Documents, cases and obligations share one access rule; a hidden one answers like a missing one.
export async function loadItem<T extends Guarded>(tx: Transaction | null, db: Firestore, collection: string, id: string, actor: Actor, settings: LegalSettings): Promise<T> {
  const ref = db.doc(`${collection}/${id}`)
  const item = (tx ? await tx.get(ref) : await ref.get()).data() as T | undefined
  if (!item || !canSee(actor, settings, item)) throw missing()
  return item
}
const load = (tx: Transaction | null, db: Firestore, id: string, actor: Actor, settings: LegalSettings) =>
  loadItem<LegalDoc>(tx, db, 'legal_docs', id, actor, settings)

async function loadForChange(tx: Transaction | null, db: Firestore, id: string, actor: Actor, settings: LegalSettings): Promise<LegalDoc> {
  const doc = await load(tx, db, id, actor, settings)
  if (!mayManage(actor, settings)) throw denied()
  return doc
}

export const MAX_HISTORY = 500
// The record keeps its latest changes; older ones move beside it, never away.
export function historyOf<T>(tx: Transaction, db: Firestore, path: string, rev: number, all: T[]): T[] {
  if (all.length > MAX_HISTORY) tx.set(db.doc(`${path}/history/${rev}`), { changes: all.slice(0, -MAX_HISTORY) })
  return all.slice(-MAX_HISTORY)
}

export const unchanged = (doc: { rev: number }, rev: unknown) => {
  if (doc.rev !== rev) throw new HttpsError('aborted', 'Someone else changed this document. Reload and try again.')
}

export const legalSettingsSave = onCall(async request => {
  const { db, actor } = await signedIn(request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admins only')
  const data = dataOf(request)
  for (const list of [data.reminderDays, data.hearingDays]) {
    // Only usable days count; anything else is dropped by the sanitiser.
    if (Array.isArray(list) && new Set(list.filter(day => Number.isInteger(day) && day >= 0 && day <= 365)).size > MAX_STEPS) throw bad(`Give at most ${MAX_STEPS} reminder steps`)
  }
  return db.runTransaction(async tx => {
    const stored = (await tx.get(settingsRef(db))).data() ?? {}
    const version = Number(stored.version ?? 0)
    if (data.version !== version) throw new HttpsError('aborted', 'Someone else changed these settings. Reload and try again.')
    const previous = sanitizeLegalSettings(stored)
    const next = sanitizeLegalSettings({ ...previous, ...data })
    const settings = { ...next, types: keepItems(next.types, previous.types), statuses: keepItems(next.statuses, previous.statuses), caseStatuses: keepItems(next.caseStatuses, previous.caseStatuses) }
    tx.set(settingsRef(db), { ...JSON.parse(JSON.stringify(settings)), version: version + 1, updatedBy: actor.email, updatedAt: new Date().toISOString() })
    // Admin has the page anyway.
    publishPageRoles(tx, db, 'legalRoles', [...new Set([...settings.viewRoles, ...settings.manageRoles])].filter(role => role !== 'admin'))
    return { version: version + 1 }
  })
})

// Request: { kind?, subjectId?, typeId?, statusId?, archived? }. File paths are never returned.
export const legalList = onCall(async request => {
  const { db, actor, settings, version } = await signedIn(request)
  const data = dataOf(request)
  const all = (await db.collection('legal_docs').get()).docs.map(snap => ({ id: snap.id, ...(snap.data() as LegalDoc) }))
  const mine = all.filter(doc => canSee(actor, settings, doc))
  if (!mine.length && !mayManage(actor, settings) && !settings.viewRoles.includes(actor.role)) throw denied()
  const fields = visibleDefs(settings.fields, 'legal', actor.role)
  const found = mine
    .filter(doc => doc.archived === (data.archived === true))
    .filter(doc => !data.typeId || doc.typeId === data.typeId)
    .filter(doc => !data.statusId || doc.statusId === data.statusId)
    .filter(doc => !data.kind || doc.links.some(link => link.kind === data.kind && (!data.subjectId || link.id === data.subjectId)))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return {
    docs: found.slice(0, MAX_LISTED).map(({ versions, custom, allowed, ...doc }) => ({
      ...doc,
      custom: Object.fromEntries(fields.filter(field => field.id in custom).map(field => [field.id, custom[field.id]])),
      versions: versions.map(({ path: _path, ...rest }) => rest),
      ...(actor.isAdmin ? { allowed } : {}),
    })),
    more: found.length > MAX_LISTED,
    types: settings.types, statuses: settings.statuses, fields, canManage: mayManage(actor, settings),
    ...(actor.isAdmin ? { viewRoles: settings.viewRoles, manageRoles: settings.manageRoles, version } : {}),
  }
})

export async function linksOf(db: Firestore, raw: unknown): Promise<Link[]> {
  if (!Array.isArray(raw) || raw.length > MAX_LINKS) throw bad(`Give up to ${MAX_LINKS} links`)
  const crm = await crmSettingsDoc(db)
  const projects = sanitizeLists(crm.lists).projects
  const companies = sanitizeEntities(crm.entities)
  const links: Link[] = []
  for (const value of raw as Row[]) {
    const kind = SUBJECT_KINDS.find(name => name === value?.kind)
    if (!kind) throw bad('Link type is not valid')
    const id = idOf(value.id, 'Link')
    const collection = SUBJECT_COLLECTION[kind]
    const exists = collection ? (await db.doc(`${collection}/${id}`).get()).exists : (kind === 'project' ? projects : companies).some(row => row.id === id)
    if (!exists) throw bad(`That ${kind} does not exist`)
    if (!links.some(link => link.kind === kind && link.id === id)) links.push({ kind, id })
  }
  return links
}

// A switched-off item may stay on a document that already has it, never be newly picked.
const pick = (list: Item[], value: unknown, current: string | undefined, label: string): string => {
  const found = list.find(row => row.id === value && (row.active || row.id === current))
  if (!found) throw bad(`${label} is not valid`)
  return found.id
}

// Request: { docId?, rev?, title, typeId, statusId, links, custom?, restricted? }. restricted is read only when creating.
export const legalSave = onCall(async request => {
  const { db, actor, settings } = await signedIn(request)
  const data = dataOf(request)
  const id = data.docId ? idOf(data.docId, 'Document') : db.collection('legal_docs').doc().id
  // Access first, so a hidden document answers "not found" whatever else the request holds.
  if (data.docId) await loadForChange(null, db, id, actor, settings)
  else if (!mayManage(actor, settings)) throw denied()
  const title = text(data.title)
  if (!title) throw bad('Title is required')
  // Left out, the stored links stay: they hold back a privacy erase.
  const given = data.links === undefined ? undefined : await linksOf(db, data.links)
  const crm = await crmSettingsDoc(db)
  const lists = activeListItems(sanitizeLists(crm.lists))
  return db.runTransaction(async tx => {
    const old = data.docId ? await loadForChange(tx, db, id, actor, settings) : undefined
    if (old) {
      unchanged(old, data.rev)
      if (old.archived) throw new HttpsError('failed-precondition', 'The document is archived')
    }
    const checked = validateValues(settings.fields, data.custom, actor.role, { lists, partial: !!old })
    if (!checked.ok) throw bad(Object.values(checked.errors)[0])
    const now = new Date().toISOString()
    const links = given ?? old?.links ?? []
    const restricted = old ? old.restricted : data.restricted === true
    // Whoever creates a restricted document would otherwise lose it at once.
    const allowed = old ? old.allowed : restricted && !actor.isAdmin ? [actor.email] : []
    const doc: LegalDoc = {
      title, links, restricted, allowed,
      typeId: pick(settings.types, data.typeId, old?.typeId, 'Document type'),
      statusId: pick(settings.statuses, data.statusId, old?.statusId, 'Status'),
      custom: { ...old?.custom, ...checked.values },
      archived: false, versions: old?.versions ?? [], rev: (old?.rev ?? 0) + 1,
      ...(old && JSON.stringify(old.links) !== JSON.stringify(links) ? { history: historyOf(tx, db, `legal_docs/${id}`, old.rev + 1, [...(old.history ?? []), { at: now, by: actor.email, field: 'links', from: old.links, to: links }]) } : old?.history ? { history: old.history } : {}),
      createdBy: old?.createdBy ?? actor.email, createdAt: old?.createdAt ?? now, updatedBy: actor.email, updatedAt: now,
    }
    tx.set(docRef(db, id), doc)
    if (!old && restricted) tx.set(logRef(db), { docId: id, action: 'restrict', email: '', by: actor.email, at: now })
    if (!old) for (const email of allowed) tx.set(logRef(db), { docId: id, action: 'grant', email, by: actor.email, at: now })
    return { id, rev: doc.rev }
  })
})

export const legalArchive = onCall(async request => {
  const { db, actor, settings } = await signedIn(request)
  const data = dataOf(request)
  const id = idOf(data.docId, 'Document')
  return db.runTransaction(async tx => {
    const doc = await loadForChange(tx, db, id, actor, settings)
    unchanged(doc, data.rev)
    tx.update(docRef(db, id), { archived: data.archived !== false, rev: doc.rev + 1, updatedBy: actor.email, updatedAt: new Date().toISOString() })
    return { id, rev: doc.rev + 1 }
  })
})

const GUARDED = { document: 'legal_docs', case: 'legal_cases', obligation: 'legal_obligations' } as const

// Admin only. Request: { docId, kind?, rev?, restricted, allowed: email[] }. A rev that is sent must still be current. kind is document (default), case or obligation.
// Every change of access is logged with who and when.
export const legalAccessSet = onCall(async request => {
  const { db, actor, settings } = await signedIn(request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admins only')
  const data = dataOf(request)
  const id = idOf(data.docId, 'Document')
  if (typeof data.restricted !== 'boolean' || !Array.isArray(data.allowed) || data.allowed.length > 100) throw bad('Give restricted and up to 100 people')
  const restricted = data.restricted
  const collection = Object.prototype.hasOwnProperty.call(GUARDED, String(data.kind ?? 'document')) ? GUARDED[(data.kind ?? 'document') as keyof typeof GUARDED] : null
  if (!collection) throw bad('Kind is not valid')
  const allowed = [...new Set(data.allowed.map(normaliseEmail).filter(Boolean))]
  const gone = await goneEmails(db)
  return db.runTransaction(async tx => {
    const doc = await loadItem<Guarded & { allowed: string[]; rev: number }>(tx, db, collection, id, actor, settings)
    if (data.rev !== undefined) unchanged(doc, data.rev)
    const added = allowed.filter(email => !doc.allowed.includes(email))
    for (const email of added) {
      const person = gone.has(email) || email.includes('/') ? undefined : await tx.get(db.doc(`allowlist/${email}`))
      if (!person?.exists) throw bad(`${email} is not an active staff member`)
      const role = isOwnerEmail(email) ? 'admin' : String(person.data()?.role)
      // Whether their role has the Legal page at all.
      if (!canSee({ email, role, isAdmin: role === 'admin' }, settings, {})) throw bad(`${email}'s role does not have the Legal page`)
    }
    const after = collection === 'legal_docs' ? undefined
      : await followUps(tx, db, collection as Target['collection'], id, { ...doc, restricted, allowed } as unknown as Reminded, settings)
    const now = new Date().toISOString()
    const changes = [
      ...(restricted !== doc.restricted ? [{ action: restricted ? 'restrict' : 'unrestrict', email: '' }] : []),
      ...added.map(email => ({ action: 'grant', email })),
      ...doc.allowed.filter(email => !allowed.includes(email)).map(email => ({ action: 'remove', email })),
    ]
    for (const change of changes) tx.set(logRef(db), { docId: id, ...change, by: actor.email, at: now })
    after?.()
    tx.update(db.doc(`${collection}/${id}`), { restricted, allowed, rev: doc.rev + 1, updatedBy: actor.email, updatedAt: now })
    return { id, rev: doc.rev + 1 }
  })
})

// Request: { docId, name, type, size }. The client PUTs the file to url with these headers, then calls legalVersionAdd.
export const legalUploadUrl = onCall(async request => {
  const { db, actor, settings } = await signedIn(request)
  const data = dataOf(request)
  const id = idOf(data.docId, 'Document')
  const doc = await loadForChange(null, db, id, actor, settings)
  if (doc.archived) throw new HttpsError('failed-precondition', 'The document is archived')
  const type = text(data.type, 100)
  const size = Number(data.size)
  if (!Object.prototype.hasOwnProperty.call(FILE_TYPES, type)) throw bad('Upload a PDF, DOCX, JPG or PNG')
  if (!Number.isInteger(size) || size <= 0 || size > MAX_FILE_BYTES) throw bad('File must be 25 MB or smaller')
  const path = `legal/${id}/${randomUUID()}${FILE_TYPES[type].ext}`
  // if-generation-match 0: the link can create the object once and can never overwrite it.
  const headers = { 'x-goog-content-length-range': `0,${size}`, 'x-goog-if-generation-match': '0' }
  const [url] = await getStorage().bucket().file(path).getSignedUrl({ version: 'v4', action: 'write', expires: Date.now() + UPLOAD_MINUTES * 60_000, contentType: type, extensionHeaders: headers })
  return { url, path, contentType: type, headers }
})

// Request: { docId, path, name, note? }. The stored file is checked, then numbered inside a transaction.
export const legalVersionAdd = onCall(async request => {
  const { db, actor, settings } = await signedIn(request)
  const data = dataOf(request)
  const id = idOf(data.docId, 'Document')
  await loadForChange(null, db, id, actor, settings)
  const path = text(data.path, 300)
  if (!path.startsWith(`legal/${id}/`) || !/^[0-9a-f-]{36}\.[a-z]+$/.test(path.slice(`legal/${id}/`.length))) throw bad('File is not valid')
  const name = text(data.name, 200)
  if (!name) throw bad('File name is required')
  const file = getStorage().bucket().file(path)
  if (!(await file.exists())[0]) throw new HttpsError('failed-precondition', 'The file has not been uploaded')
  const [meta] = await file.getMetadata()
  const type = String(meta.contentType)
  const size = Number(meta.size)
  const rule = Object.prototype.hasOwnProperty.call(FILE_TYPES, type) ? FILE_TYPES[type] : undefined
  if (!rule || !path.endsWith(rule.ext) || !(size > 0 && size <= MAX_FILE_BYTES)) throw bad('This file type or size is not allowed')
  const [head] = await file.download({ start: 0, end: rule.magic.length - 1 })
  if (!rule.magic.every((byte, index) => head[index] === byte)) throw bad('The file does not match its type')
  return db.runTransaction(async tx => {
    const doc = await loadForChange(tx, db, id, actor, settings)
    if (doc.archived) throw new HttpsError('failed-precondition', 'The document is archived')
    const saved = doc.versions.find(version => version.path === path)
    if (saved) return { id, version: saved.n }
    if (doc.versions.length >= MAX_VERSIONS) throw new HttpsError('failed-precondition', 'This document has too many versions')
    const now = new Date().toISOString()
    const version: Version = { n: doc.versions.length + 1, path, name, type, size, note: text(data.note, 500), by: actor.email, at: now }
    tx.update(docRef(db, id), { versions: [...doc.versions, version], updatedBy: actor.email, updatedAt: now })
    return { id, version: version.n }
  })
})

// Admin only. Request: { docId?, limit? }. Newest first.
export const legalAccessLog = onCall(async request => {
  const { db, actor } = await signedIn(request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admins only')
  const data = dataOf(request)
  const limit = Math.min(Math.max(Math.trunc(Number(data.limit)) || MAX_LOG, 1), MAX_LOG)
  const log = db.collection('legal_access_log')
  // One document's log is sorted here, so no composite index is needed.
  // One past the page, so `more` is only said when there is more.
  const found = data.docId ? await log.where('docId', '==', idOf(data.docId, 'Document')).get() : await log.orderBy('at', 'desc').limit(limit + 1).get()
  const entries = found.docs.map(snap => snap.data() as { at: string }).sort((a, b) => b.at.localeCompare(a.at))
  return { entries: entries.slice(0, limit), more: entries.length > limit }
})

// Request: { docId, version? } (default the latest). The open is logged before the link is handed out.
export const legalFileUrl = onCall(async request => {
  const { db, actor, settings } = await signedIn(request)
  const data = dataOf(request)
  const id = idOf(data.docId, 'Document')
  const doc = await load(null, db, id, actor, settings)
  const version = data.version === undefined ? doc.versions[doc.versions.length - 1] : doc.versions.find(row => row.n === data.version)
  if (!version) throw new HttpsError('not-found', 'Version not found')
  const [url] = await getStorage().bucket().file(version.path).getSignedUrl({
    version: 'v4', action: 'read', expires: Date.now() + URL_MINUTES * 60_000,
    responseDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(wellFormed(version.name))}`,
  })
  await logRef(db).set({ docId: id, action: 'open', version: version.n, by: actor.email, at: new Date().toISOString() })
  return { url, name: version.name, minutes: URL_MINUTES }
})
