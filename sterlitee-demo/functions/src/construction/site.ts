// R10.1 schedules, the settings, the one read the pages use, file links and site tasks.
import '../options'
import { requireActor } from '../hr/auth'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { createTask } from '../tasks/create'
import { publishPageRoles } from '../pageRoles'
import { goneEmails } from '../tasks/access'
import { normaliseEmail, isOwnerEmail } from '../lib'
import { hasCycle, keepSettings, mayManageSite, MAX_ACTIVITIES, sanitizeConSettings, summarise, type Activity } from './constructionLib'
import {
  bad, caller, changed, changesIn, contractorOf, dataOf, dateOf, historyOf, idOf, notFound, projectsOf, refuse, settingsRef, siteOf, text, today,
  uploadLink, type Change, type Row, type Site,
} from './store'

const signedIn = (request: CallableRequest<unknown>, change = false) => caller(db => requireActor(db, request), change)

export type Schedule = Site & { activities: Activity[]; rev: number; history: Change[]; olderHistory?: true; updatedBy: string; updatedAt: string }
export const scheduleId = (site: Site) => (site.unitId ? `u-${site.unitId}` : `p-${site.projectId}`)

export const conSettingsSave = onCall(async request => {
  const { db, actor } = await signedIn(request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admins only')
  const data = dataOf(request)
  // A number that cannot be used is refused, not swapped for another.
  for (const [key, label, least] of [['correctDays', 'Correction days', 0], ['alertDays', 'Alert days', 0], ['draftDays', 'Days an unsent entry is kept', 1]] as const) {
    const value = data[key]
    if (value !== undefined && !(Number.isInteger(value) && (value as number) >= least && (value as number) <= 365)) throw bad(`${label}: give a whole number from ${least} to 365`)
  }
  return db.runTransaction(async tx => {
    const stored = (await tx.get(settingsRef(db))).data() ?? {}
    const version = Number(stored.version ?? 0)
    if (data.version !== version) throw new HttpsError('aborted', 'Someone else changed these settings. Reload and try again.')
    const previous = sanitizeConSettings(stored)
    const settings = keepSettings(sanitizeConSettings({ ...previous, ...data }), previous)
    // The menu shows the Construction page to every role named here. Admin has it anyway.
    publishPageRoles(tx, db, 'constructionRoles', [...new Set([...settings.viewRoles, ...settings.manageRoles])].filter(role => role !== 'admin'))
    tx.set(settingsRef(db), { ...settings, version: version + 1, updatedBy: actor.email, updatedAt: new Date().toISOString() })
    return { version: version + 1 }
  })
})

// Request: { projectId? }. Everything the construction pages show for one site; without a project, only the choices.
export const conSiteGet = onCall(async request => {
  const { db, actor, settings, version } = await signedIn(request)
  const data = dataOf(request)
  const day = today()
  const vendors = (await db.collection('crm_vendors').get()).docs
    // Archived ones are marked, not dropped: old records still show their names.
    .map(snap => ({ id: snap.id, name: String(snap.data().name ?? ''), archived: snap.data().archived === true })).sort((a, b) => a.name.localeCompare(b.name))
  const base = { today: day, settings, version, canManage: mayManageSite(actor, settings), projects: await projectsOf(db), vendors }
  if (!data.projectId) return base
  const { projectId } = await siteOf(db, { projectId: data.projectId })
  const of = async (collection: string) => (await db.collection(collection).where('projectId', '==', projectId).get()).docs.map(snap => ({ ...snap.data(), id: snap.id } as Row & { id: string }))
  const [schedules, reports, drawings, inspections, snags, tasks, units] = await Promise.all([
    db.collection('con_schedules').get(), of('con_reports'), of('con_drawings'), of('con_inspections'), of('con_snags'), of('crm_tasks'),
    db.collection('crm_units').where('project', '==', projectId).get(),
  ])
  // A villa moved here from another project brings its earlier plan along, to read only.
  const unitIds = new Set(units.docs.map(snap => snap.id))
  const plans = schedules.docs.map(snap => ({ ...snap.data(), id: snap.id } as Row & { id: string }))
  const past = (await db.collection('con_old_plans').get()).docs.map(snap => ({ ...snap.data(), id: snap.id } as Row & { id: string }))
  const oldPlans = [...plans, ...past].filter(row => row.projectId !== projectId && unitIds.has(String(row.unitId)))
  const newest = (rows: (Row & { id: string })[], field: string, count: number) => rows.sort((a, b) => String(b[field]).localeCompare(String(a[field]))).slice(0, count)
  return {
    ...base,
    units: units.docs.filter(snap => !snap.data().placeholder && !snap.data().archived).map(snap => ({ id: snap.id, label: String(snap.data().unitNo ?? snap.id) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true })),
    schedules: plans.filter(row => row.projectId === projectId).map(row => ({ ...row, summary: summarise((row as unknown as Schedule).activities ?? [], day) })),
    oldPlans,
    reports: newest(reports, 'date', 60),
    // A day older than that list is asked for by date; null says nothing was reported.
    ...(data.date ? { dayReport: reports.find(row => row.date === data.date) ?? null } : {}),
    // File paths stay on the server for drawings; photo paths are needed to ask for a link.
    drawings: newest(drawings, 'updatedAt', 300).map(row => ({ ...row, revisions: ((row.revisions ?? []) as Row[]).map(({ path: _path, ...rest }) => rest) })),
    inspections: newest(inspections, 'at', 200),
    snags: [...newest(snags.filter(row => row.status !== 'closed'), 'createdAt', 500), ...newest(snags.filter(row => row.status === 'closed'), 'updatedAt', 100)],
    tasks: tasks.filter(row => row.construction === true && row.archived !== true)
      .map(row => ({ id: row.id, unitId: row.unitId ?? '', title: row.title, status: row.status, exec: row.exec, start: row.start })),
  }
})

// Request: { projectId, unitId?, rev (0 when new), activities }. An activity is cancelled, never removed.
export const conScheduleSave = onCall(async request => {
  const { db, actor } = await signedIn(request, true)
  const data = dataOf(request)
  const site = await siteOf(db, data)
  if (!Array.isArray(data.activities) || data.activities.length > MAX_ACTIVITIES) throw bad(`Give up to ${MAX_ACTIVITIES} activities`)
  const activities: Activity[] = []
  for (const raw of data.activities as Row[]) {
    const id = idOf(raw?.id, 'Activity')
    const name = text(raw.name, 100)
    if (!name) throw bad('Every activity needs a name')
    const plannedStart = dateOf(raw.plannedStart, `${name}: planned start`)
    const plannedEnd = dateOf(raw.plannedEnd, `${name}: planned finish`)
    const actualStart = raw.actualStart ? dateOf(raw.actualStart, `${name}: actual start`) : ''
    const actualEnd = raw.actualEnd ? dateOf(raw.actualEnd, `${name}: actual finish`) : ''
    if (plannedEnd < plannedStart) throw bad(`${name}: planned finish is before the start`)
    if (actualEnd && (!actualStart || actualEnd < actualStart)) throw bad(`${name}: an actual finish needs an earlier actual start`)
    if ((actualStart > today()) || (actualEnd > today())) throw bad(`${name}: actual dates cannot be in the future`)
    const progress = actualEnd ? 100 : Number(raw.progress ?? 0)
    if (!Number.isInteger(progress) || progress < 0 || progress > 100) throw bad(`${name}: progress must be 0 to 100`)
    if (progress > 0 && !actualStart) throw bad(`${name}: give the date work started`)
    if (progress === 100 && !actualEnd) throw bad(`${name}: give the date work finished`)
    const dependsOn = Array.isArray(raw.dependsOn) ? [...new Set(raw.dependsOn.map(value => text(value)).filter(Boolean))] : []
    activities.push({ id, name, plannedStart, plannedEnd, actualStart, actualEnd, progress, dependsOn, contractorId: await contractorOf(db, raw.contractorId), cancelled: raw.cancelled === true })
  }
  const ids = new Set(activities.map(row => row.id))
  if (ids.size !== activities.length) throw bad('Two activities share one id')
  if (activities.some(row => row.dependsOn.some(id => id === row.id || !ids.has(id)))) throw bad('An activity depends on one that is not in this schedule')
  if (hasCycle(activities)) throw bad('Activities depend on each other in a circle')
  const id = scheduleId(site)
  const ref = db.doc(`con_schedules/${id}`)
  return db.runTransaction(async tx => {
    const stored = (await tx.get(ref)).data() as Schedule | undefined
    // The villa was moved since this plan was made: the plan is set aside and a new one starts here.
    const moved = stored && stored.projectId !== site.projectId ? stored : undefined
    const old = moved ? undefined : stored
    if (moved && data.rev !== 0) throw refuse('This villa was moved to another project. Reload to plan it here.')
    changed(data.rev, old?.rev ?? 0)
    if (old?.activities.some(row => !ids.has(row.id))) throw refuse('An activity cannot be removed. Cancel it instead.')
    const now = new Date().toISOString()
    // Carries on across a move, so the new plan's history never lands on the old one's.
    const rev = (stored?.rev ?? 0) + 1
    const changes = !old ? [] : activities.flatMap(row => {
      const before = old.activities.find(other => other.id === row.id)
      return changesIn({ [row.id]: before }, { [row.id]: row }, [row.id], actor.email, now)
    })
    if (moved) tx.set(db.doc(`con_old_plans/${id}-${moved.rev}`), moved)
    tx.set(ref, { ...site, activities, rev, ...historyOf(tx, db, `con_schedules/${id}`, rev, [...(old?.history ?? []), ...changes], stored?.olderHistory), updatedBy: actor.email, updatedAt: now })
    return { id, rev }
  })
})

// Request: { kind: 'photo' | 'drawing', projectId, type, size }.
export const conUploadUrl = onCall(async request => {
  const { db } = await signedIn(request, true)
  const data = dataOf(request)
  if (data.kind !== 'photo' && data.kind !== 'drawing') throw bad('Kind is not valid')
  const { projectId } = await siteOf(db, { projectId: data.projectId })
  return uploadLink(data.kind, projectId, text(data.type, 100), Number(data.size))
})

// Request: { kind: 'drawing', id, n } or { kind: 'report' | 'snag', id, path }. Only files a record points at.
export const conFileUrl = onCall(async request => {
  const { db } = await signedIn(request)
  const data = dataOf(request)
  const collection = { drawing: 'con_drawings', report: 'con_reports', snag: 'con_snags' }[text(data.kind, 10) as 'drawing']
  if (!collection) throw bad('Kind is not valid')
  const found = (await db.doc(`${collection}/${idOf(data.id, 'Record')}`).get()).data()
  const file = data.kind === 'drawing'
    ? (found?.revisions as { n: number; path: string }[] | undefined)?.find(row => row.n === data.n)
    : (found?.photos as { path: string }[] | undefined)?.find(row => row.path === data.path)
  if (!file) throw notFound('File')
  const [url] = await getStorage().bucket().file(file.path).getSignedUrl({ version: 'v4', action: 'read', expires: Date.now() + 5 * 60_000 })
  return { url }
})

// Request: { requestId, projectId, unitId?, title, dueDate, assignee }. An ordinary R5 task tied to the site.
export const conTaskCreate = onCall(async request => {
  const { db, actor } = await signedIn(request, true)
  const data = dataOf(request)
  const site = await siteOf(db, data)
  const title = text(data.title)
  if (!title) throw bad('Title is required')
  const due = new Date(`${dateOf(data.dueDate, 'Due date')}T10:00:00+05:30`)
  const email = normaliseEmail(data.assignee)
  const access = (await db.doc('shared_documents/access').get()).data() as { doc?: { users?: Row[] } } | undefined
  const listed = isOwnerEmail(email) || (email && !email.includes('/') && (await db.doc(`allowlist/${email}`).get()).exists)
  if (!listed || (await goneEmails(db)).has(email)) throw bad('Choose someone from the team')
  const name = String(access?.doc?.users?.find(user => normaliseEmail(user.email) === email)?.name || email)
  const id = `con-${idOf(data.requestId, 'Request')}`
  return db.runTransaction(async tx => {
    // A retry after a lost connection finds its own task.
    const saved = (await tx.get(db.doc(`crm_tasks/${id}`))).data()
    if (saved) return { id, changed: saved.title !== title || saved.execEmail !== email }
    {
      const task = { title, due, people: [email], name, projectId: site.projectId, unitId: site.unitId, construction: true, notes: `Raised from the site by ${actor.email}` }
      createTask(tx, db, id, task)
    }
    return { id }
  })
})
