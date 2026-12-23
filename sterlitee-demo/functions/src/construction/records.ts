// R10.2 daily reports with R10.5 labour, R10.4 drawings, R10.6 inspections and snags.
// A form keeps one request id until its entry is known to be saved. The same id from the same person is therefore the
// same entry sent again after a lost reply: it is brought up to date, never made twice.
import '../options'
import { requireActor } from '../hr/auth'
import { isDeepStrictEqual } from 'node:util'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { reportOpen, type Labour, type Photo } from './constructionLib'
import {
  bad, caller, changed, changesIn, checkFile, contractorOf, dataOf, historyOf, idOf, joinPhotos, notFound, photosOf, refuse, siteOf, text, today,
  dateOf, type Change, type Row, type Site,
} from './store'

const signedIn = (request: CallableRequest<unknown>, change = false) => caller(db => requireActor(db, request), change)

export type Report = { projectId: string; date: string; weatherId: string; work: string; issues: string; labour: Labour[]; photos: Photo[]; rev: number; history: Change[]; olderHistory?: true; requestId: string; createdBy: string; createdAt: string; updatedBy: string; updatedAt: string }
export type Revision = { n: number; path: string; label: string; note: string; type: string; size: number; by: string; at: string; superseded: boolean; requestId?: string }
export type Drawing = Site & { number: string; title: string; revisions: Revision[]; archived: boolean; rev: number; history: Change[]; olderHistory?: true; updatedBy: string; updatedAt: string }
export type Result = { pointId: string; label: string; result: 'pass' | 'fail' | 'na'; note: string }
export type Inspection = Site & { checklistId: string; checklist: string; date: string; results: Result[]; passed: boolean; snagId: string; note: string; by: string; at: string }
export type Snag = Site & {
  typeId: string; title: string; description: string; contractorId: string; inspectionId: string; status: 'open' | 'fixed' | 'closed'
  photos: Photo[]; rev: number; history: Change[]; olderHistory?: true; requestId: string; createdBy: string; createdAt: string; updatedBy: string; updatedAt: string
}

const same = (old: object, next: object) => Object.entries(next).every(([key, value]) => isDeepStrictEqual((old as Row)[key], value))
const resent = (old: { requestId?: string; updatedBy: string } | undefined, requestId: string, by: string) => old?.requestId === requestId && old.updatedBy === by

// Request: { projectId, date, rev (0 when new), requestId, weatherId?, work, issues?, labour, addPhotos? }.
export const conReportSave = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, true)
  const data = dataOf(request)
  const { projectId } = await siteOf(db, { projectId: data.projectId })
  const date = dateOf(data.date, 'Date')
  if (!reportOpen(date, today(), settings.correctDays, actor.isAdmin)) throw refuse(date > today() ? 'A report cannot be for a later day' : `Reports can be changed for ${settings.correctDays} days only. Ask an admin.`)
  const requestId = idOf(data.requestId, 'Request')
  const weatherId = text(data.weatherId, 40)
  if (weatherId && !settings.weather.some(row => row.id === weatherId)) throw bad('Weather is not valid')
  const work = text(data.work, 4000)
  if (!work) throw bad('Write what was done')
  if (!Array.isArray(data.labour) || data.labour.length > 60) throw bad('Give up to 60 labour rows')
  const labour: Labour[] = []
  for (const raw of data.labour as Row[]) {
    const tradeId = text(raw?.tradeId, 40)
    const count = Number(raw?.count)
    if (!settings.trades.some(row => row.id === tradeId)) throw bad('Trade is not valid')
    if (!Number.isInteger(count) || count < 0 || count > 2000) throw bad('Labour count must be 0 to 2000')
    labour.push({ contractorId: await contractorOf(db, raw.contractorId), tradeId, count })
  }
  const id = `${projectId}-${date}`
  const ref = db.doc(`con_reports/${id}`)
  const now = new Date().toISOString()
  const added = await photosOf(projectId, data.addPhotos, actor.email, now)
  return db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() as Report | undefined
    const retry = resent(old, requestId, actor.email)
    if (!retry) changed(data.rev, old?.rev ?? 0)
    // A photo already on the record keeps the time it was first saved.
    const next = { projectId, date, weatherId, work, issues: text(data.issues, 4000), labour, photos: joinPhotos(old?.photos ?? [], added) }
    if (retry && same(old!, next)) return { id, rev: old!.rev }
    const rev = (old?.rev ?? 0) + 1
    tx.set(ref, {
      ...next, rev, requestId, ...historyOf(tx, db, `con_reports/${id}`, rev, old ? [...old.history, ...changesIn(old, next, ['weatherId', 'work', 'issues', 'labour', 'photos'], actor.email, now)] : [], old?.olderHistory),
      createdBy: old?.createdBy ?? actor.email, createdAt: old?.createdAt ?? now, updatedBy: actor.email, updatedAt: now,
    })
    return { id, rev }
  })
})

// Request: { id?, rev?, requestId, projectId, unitId?, number?, title, archived? }.
export const conDrawingSave = onCall(async request => {
  const { db, actor } = await signedIn(request, true)
  const data = dataOf(request)
  const site = await siteOf(db, data)
  const title = text(data.title)
  if (!title) throw bad('Title is required')
  const requestId = data.requestId ? idOf(data.requestId, 'Request') : ''
  const id = data.id ? idOf(data.id, 'Drawing') : requestId || db.collection('con_drawings').doc().id
  const ref = db.doc(`con_drawings/${id}`)
  return db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() as (Drawing & { requestId?: string }) | undefined
    if (data.id && (!old || old.projectId !== site.projectId)) throw notFound('Drawing')
    const retry = Boolean(requestId) && resent(old, requestId, actor.email)
    if (old && !retry) changed(data.rev, old.rev)
    const now = new Date().toISOString()
    const rev = (old?.rev ?? 0) + 1
    const next = { ...site, number: text(data.number, 60), title, archived: data.archived === true, revisions: old?.revisions ?? [] }
    if (retry && same(old!, next)) return { id, rev: old!.rev }
    tx.set(ref, { ...next, requestId, rev, ...historyOf(tx, db, `con_drawings/${id}`, rev, old ? [...old.history, ...changesIn(old, next, ['unitId', 'number', 'title', 'archived'], actor.email, now)] : [], old?.olderHistory), updatedBy: actor.email, updatedAt: now })
    return { id, rev }
  })
})

// Request: { id, path, label, note?, requestId? }. One revision per request id. The new revision supersedes all earlier ones; none is deleted.
export const conDrawingRevisionAdd = onCall(async request => {
  const { db, actor } = await signedIn(request, true)
  const data = dataOf(request)
  const id = idOf(data.id, 'Drawing')
  const ref = db.doc(`con_drawings/${id}`)
  const found = (await ref.get()).data() as Drawing | undefined
  if (!found) throw notFound('Drawing')
  const requestId = data.requestId ? idOf(data.requestId, 'Request') : ''
  const file = await checkFile('drawing', found.projectId, data.path)
  return db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() as Drawing
    const saved = old.revisions.find(row => row.path === file.path || (requestId && row.requestId === requestId))
    if (saved) return { id, n: saved.n }
    if (old.archived) throw refuse('The drawing is archived')
    if (old.revisions.length >= 100) throw refuse('This drawing has too many revisions')
    const n = old.revisions.length + 1
    const now = new Date().toISOString()
    const revision: Revision = { ...file, n, label: text(data.label, 40) || String(n), note: text(data.note, 500), by: actor.email, at: now, superseded: false, ...(requestId ? { requestId } : {}) }
    tx.update(ref, { revisions: [...old.revisions.map(row => ({ ...row, superseded: true })), revision], rev: old.rev + 1, updatedBy: actor.email, updatedAt: now })
    return { id, n }
  })
})

const newSnag = (site: Site, fields: Partial<Snag>, by: string, at: string): Snag => ({
  ...site, typeId: '', title: '', description: '', contractorId: '', inspectionId: '', status: 'open', photos: [], rev: 1, history: [], requestId: '',
  createdBy: by, createdAt: at, updatedBy: by, updatedAt: at, ...fields,
})

// Request: { requestId, projectId, unitId?, checklistId, results: [{ pointId, result, note? }], contractorId?, note? }.
// A recorded inspection is never changed. Each failed point opens a snag.
export const conInspectionSave = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, true)
  const data = dataOf(request)
  const site = await siteOf(db, data)
  const checklist = settings.checklists.find(row => row.id === data.checklistId && row.active)
  if (!checklist) throw bad('Checklist is not valid')
  const points = checklist.points.filter(row => row.active)
  const given = Array.isArray(data.results) ? data.results as Row[] : []
  const results: Result[] = points.map(point => {
    const found = given.find(row => row?.pointId === point.id)
    const result = found?.result
    if (result !== 'pass' && result !== 'fail' && result !== 'na') throw bad(`Answer every point: ${point.label}`)
    return { pointId: point.id, label: point.label, result, note: text(found!.note, 500) }
  })
  if (!results.length) throw bad('This checklist has no points')
  const contractorId = await contractorOf(db, data.contractorId)
  const id = idOf(data.requestId, 'Request')
  const ref = db.doc(`con_inspections/${id}`)
  const now = new Date().toISOString()
  return db.runTransaction(async tx => {
    const failed = results.filter(row => row.result === 'fail')
    const saved = (await tx.get(ref)).data() as Inspection | undefined
    // A recorded inspection stays as it was; the caller is told when the copy sent again differs.
    if (saved) return { id, snags: saved.results.filter(row => row.result === 'fail').length, changed: !isDeepStrictEqual(saved.results, results) }
    tx.set(ref, { ...site, checklistId: checklist.id, checklist: checklist.label, date: today(), results, passed: !failed.length, snagId: '', note: text(data.note, 1000), by: actor.email, at: now })
    for (const row of failed) tx.set(db.doc(`con_snags/${id}-${row.pointId}`), newSnag(site, { title: row.label, description: row.note, contractorId, inspectionId: id }, actor.email, now))
    return { id, snags: failed.length }
  })
})

// Request: { id?, rev?, requestId, projectId, unitId?, typeId?, title, description?, contractorId?, fixed?, addPhotos? }.
// "fixed" asks for re-inspection. Only a passed re-inspection closes a snag.
export const conSnagSave = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, true)
  const data = dataOf(request)
  const requestId = idOf(data.requestId, 'Request')
  const id = data.id ? idOf(data.id, 'Snag') : requestId
  // A snag stays workable after its villa is removed or moved.
  const kept = data.id ? (await db.doc(`con_snags/${id}`).get()).data() as Snag | undefined : undefined
  const site = kept && kept.projectId === data.projectId && kept.unitId === (data.unitId ?? '') ? { projectId: kept.projectId, unitId: kept.unitId } : await siteOf(db, data)
  const title = text(data.title)
  if (!title) throw bad('Title is required')
  const typeId = text(data.typeId, 40)
  if (typeId && !settings.snagTypes.some(row => row.id === typeId)) throw bad('Snag type is not valid')
  const contractorId = await contractorOf(db, data.contractorId)
  const now = new Date().toISOString()
  const added = await photosOf(site.projectId, data.addPhotos, actor.email, now)
  const ref = db.doc(`con_snags/${id}`)
  return db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() as Snag | undefined
    if (data.id && (!old || old.projectId !== site.projectId)) throw notFound('Snag')
    const retry = resent(old, requestId, actor.email)
    if (old && !retry) changed(data.rev, old.rev)
    const next = {
      ...site, typeId, title, description: text(data.description, 2000), contractorId, status: (data.fixed === true ? 'fixed' : data.fixed === false ? 'open' : old?.status ?? 'open') as Snag['status'],
      photos: joinPhotos(old?.photos ?? [], added),
    }
    if (retry && same(old!, next)) return { id, rev: old!.rev }
    if (old?.status === 'closed') throw refuse('This snag is closed')
    const rev = (old?.rev ?? 0) + 1
    tx.set(ref, old
      ? { ...old, ...next, rev, requestId, ...historyOf(tx, db, `con_snags/${id}`, rev, [...old.history, ...changesIn(old, next, ['unitId', 'typeId', 'title', 'description', 'contractorId', 'status', 'photos'], actor.email, now)], old.olderHistory), updatedBy: actor.email, updatedAt: now }
      : newSnag(site, { ...next, requestId }, actor.email, now))
    return { id, rev }
  })
})

// Request: { id, rev, requestId, passed, note?, addPhotos? }. Passed closes the snag; failed opens it again.
export const conSnagReinspect = onCall(async request => {
  const { db, actor } = await signedIn(request, true)
  const data = dataOf(request)
  const id = idOf(data.id, 'Snag')
  const requestId = idOf(data.requestId, 'Request')
  if (typeof data.passed !== 'boolean') throw bad('Say whether it passed')
  const passed = data.passed
  const ref = db.doc(`con_snags/${id}`)
  const found = (await ref.get()).data() as Snag | undefined
  if (!found) throw notFound('Snag')
  const now = new Date().toISOString()
  const added = await photosOf(found.projectId, data.addPhotos, actor.email, now)
  return db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() as Snag
    if (old.requestId === requestId) return { id, rev: old.rev, status: old.status }
    changed(data.rev, old.rev)
    if (old.status !== 'fixed') throw refuse('Mark the snag fixed before re-inspecting it')
    const next = { status: (passed ? 'closed' : 'open') as Snag['status'], photos: joinPhotos(old.photos, added) }
    const rev = old.rev + 1
    // Its own id per snag version: a recorded inspection is never written over.
    tx.set(db.doc(`con_inspections/${id}-r${old.rev}`), {
      projectId: old.projectId, unitId: old.unitId, checklistId: '', checklist: `Re-inspection: ${old.title}`, date: today(), results: [], passed, snagId: id, note: text(data.note, 1000), by: actor.email, at: now,
    })
    tx.update(ref, { ...next, rev, requestId, ...historyOf(tx, db, `con_snags/${id}`, rev, [...old.history, ...changesIn(old, next, ['status', 'photos'], actor.email, now)], old.olderHistory), updatedBy: actor.email, updatedAt: now })
    return { id, rev, status: next.status }
  })
})
