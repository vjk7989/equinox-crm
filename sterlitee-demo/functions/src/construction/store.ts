// Shared by the construction callables. The con_ collections and construction/ files are closed to clients.
import '../options'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { istDate } from '../crm/greCheckinLib'
import { sanitizeLists } from '../crm/listsLib'
import type { Actor } from '../hr/auth'
import { FILE_TYPES, MAX_FILE_BYTES } from '../legal/legalLib'
import { crmSettingsDoc, goneEmails } from '../tasks/access'
import { isDate, mayManageSite, mayView, sanitizeConSettings, type ConSettings, type Photo } from './constructionLib'

export type Row = Record<string, unknown>
export type Change = { at: string; by: string; field: string; from: unknown; to: unknown }
export type Site = { projectId: string; unitId: string }

export const bad = (message: string) => new HttpsError('invalid-argument', message)
export const refuse = (message: string) => new HttpsError('failed-precondition', message)
export const notFound = (what: string) => new HttpsError('not-found', `${what} not found`)
export const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
export const idOf = (value: unknown, label: string) => {
  const id = text(value)
  if (!id || id.includes('/')) throw bad(`${label} is not valid`)
  return id
}
export const dateOf = (value: unknown, label: string) => {
  const date = text(value, 10)
  if (!isDate(date)) throw bad(`${label} is not a date`)
  return date
}
export const dataOf = (request: CallableRequest<unknown>) => (request.data ?? {}) as Row
export const today = () => istDate(new Date())
export const settingsRef = (db: Firestore) => db.doc('con_settings/main')

export async function caller(actorOf: (db: Firestore) => Promise<Actor>, change = false): Promise<{ db: Firestore; actor: Actor; settings: ConSettings; version: number }> {
  const db = getFirestore()
  const actor = await actorOf(db)
  const stored = (await settingsRef(db).get()).data() ?? {}
  const settings = sanitizeConSettings(stored)
  // Its own words: the phone then removes what that person had not sent.
  if ((await goneEmails(db)).has(actor.email)) throw new HttpsError('permission-denied', 'Your account has been closed. You do not have access to construction.')
  if (!(change ? mayManageSite : mayView)(actor, settings)) {
    throw new HttpsError('permission-denied', change ? 'You may not change construction records' : 'You do not have access to construction')
  }
  return { db, actor, settings, version: Number(stored.version ?? 0) }
}

export const projectsOf = async (db: Firestore) => sanitizeLists((await crmSettingsDoc(db)).lists).projects

// A site is a project; a villa is an existing unit of it. No unit means the common works.
export async function siteOf(db: Firestore, data: Row): Promise<Site> {
  const projectId = idOf(data.projectId, 'Project')
  if (!(await projectsOf(db)).some(row => row.id === projectId)) throw bad('That project does not exist')
  if (!data.unitId) return { projectId, unitId: '' }
  const unitId = idOf(data.unitId, 'Villa')
  const unit = (await db.doc(`crm_units/${unitId}`).get()).data()
  if (!unit || unit.project !== projectId) throw bad('That villa is not in this project')
  return { projectId, unitId }
}

export async function contractorOf(db: Firestore, value: unknown): Promise<string> {
  if (!value) return ''
  const id = idOf(value, 'Contractor')
  if (!(await db.doc(`crm_vendors/${id}`).get()).exists) throw bad('That contractor is not a vendor')
  return id
}

export const changed = (rev: unknown, stored: number) => {
  if (rev !== stored) throw new HttpsError('aborted', 'Someone else changed this record. Reload and try again.')
}
const MAX_HISTORY = 500
const MAX_HISTORY_BYTES = 200_000
// The record keeps its latest changes, few and small enough never to block a save. Older ones move beside it, one
// document for the save that pushed them out, never away. The record is then marked, for good, so that a search knows
// to look there. Spread the answer into the record.
export function historyOf(tx: Transaction, db: Firestore, path: string, rev: number, all: Change[], marked?: boolean): { history: Change[]; olderHistory?: true } {
  let from = all.length
  for (let size = 0; from > 0 && all.length - from < MAX_HISTORY; from -= 1) {
    size += Buffer.byteLength(JSON.stringify(all[from - 1]))
    if (size > MAX_HISTORY_BYTES) break
  }
  if (from) tx.set(db.doc(`${path}/history/${rev}`), { changes: all.slice(0, from) })
  return { history: all.slice(from), ...(from || marked ? { olderHistory: true as const } : {}) }
}
export const changesIn = (old: object, next: object, fields: string[], by: string, at: string): Change[] => fields.flatMap(field => {
  const [from, to] = [(old as Row)[field], (next as Row)[field]]
  // Not by text: a stored map can come back with its keys in another order.
  return isDeepStrictEqual(from, to) ? [] : [{ at, by, field, from: from ?? null, to: to ?? null }]
})

export type Kind = 'photo' | 'drawing'
const typesFor = (kind: Kind) => (kind === 'photo' ? ['image/jpeg', 'image/png'] : ['application/pdf', 'image/jpeg', 'image/png'])
export const UPLOAD_MINUTES = 15

export async function uploadLink(kind: Kind, projectId: string, type: string, size: number) {
  if (!typesFor(kind).includes(type)) throw bad(kind === 'photo' ? 'Upload a JPG or PNG photo' : 'Upload a PDF, JPG or PNG')
  if (!Number.isInteger(size) || size <= 0 || size > MAX_FILE_BYTES) throw bad('File must be 25 MB or smaller')
  const path = `construction/${kind}/${projectId}/${randomUUID()}${FILE_TYPES[type].ext}`
  // if-generation-match 0: the link can create the object once and can never overwrite it.
  const headers = { 'x-goog-content-length-range': `0,${size}`, 'x-goog-if-generation-match': '0' }
  const [url] = await getStorage().bucket().file(path).getSignedUrl({ version: 'v4', action: 'write', expires: Date.now() + UPLOAD_MINUTES * 60_000, contentType: type, extensionHeaders: headers })
  return { url, path, contentType: type, headers }
}

// The stored object is checked before a record may point at it.
export async function checkFile(kind: Kind, projectId: string, value: unknown) {
  const path = text(value, 300)
  const prefix = `construction/${kind}/${projectId}/`
  if (!path.startsWith(prefix) || !/^[0-9a-f-]{36}\.[a-z]+$/.test(path.slice(prefix.length))) throw bad('File is not valid')
  const file = getStorage().bucket().file(path)
  if (!(await file.exists())[0]) throw refuse('The file has not been uploaded')
  const [meta] = await file.getMetadata()
  const type = String(meta.contentType)
  const size = Number(meta.size)
  const rule = typesFor(kind).includes(type) ? FILE_TYPES[type] : undefined
  if (!rule || !path.endsWith(rule.ext) || !(size > 0 && size <= MAX_FILE_BYTES)) throw bad('This file type or size is not allowed')
  const [head] = await file.download({ start: 0, end: rule.magic.length - 1 })
  if (!rule.magic.every((byte, index) => head[index] === byte)) throw bad('The file does not match its type')
  return { path, type, size }
}

// Date and place are kept only when the phone sent them, which it does only with the person's permission.
export async function photosOf(projectId: string, value: unknown, by: string, at: string): Promise<Photo[]> {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 10) throw bad('Add up to 10 photos at a time')
  const out: Photo[] = []
  for (const raw of value as Row[]) {
    if (out.some(photo => photo.path === raw?.path)) continue
    const { path } = await checkFile('photo', projectId, raw?.path)
    const takenAt = typeof raw.takenAt === 'string' && !Number.isNaN(Date.parse(raw.takenAt)) ? new Date(raw.takenAt).toISOString() : null
    const placed = typeof raw.lat === 'number' && typeof raw.lng === 'number' && Math.abs(raw.lat) <= 90 && Math.abs(raw.lng) <= 180
    out.push({ path, takenAt, lat: placed ? raw.lat as number : null, lng: placed ? raw.lng as number : null, by, at })
  }
  return out
}
export const MAX_PHOTOS = 40
export function joinPhotos(old: Photo[], added: Photo[]): Photo[] {
  const all = [...old, ...added.filter(photo => !old.some(row => row.path === photo.path))]
  if (all.length > MAX_PHOTOS) throw refuse(`A record holds up to ${MAX_PHOTOS} photos`)
  return all
}
