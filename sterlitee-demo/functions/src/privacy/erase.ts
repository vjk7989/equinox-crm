// Erase = replace personal fields, after an approval (R7.1). No record a lead, booking or ledger needs is deleted.
import '../options'
import { createHash } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { requireActor } from '../hr/auth'
import { registerApproval } from '../approvalRegistry'
import { ERASE_MARK } from '../crm/leadTriggersLib'
import { emailsWithRole } from '../crm/notifyLib'
import { goneEmails } from '../tasks/access'
import { submitServerApproval } from '../crmApprovals'
import { DROP, eraseApplicants, erasePatch, erasePhone, phoneKeyOf, valuesAt } from './privacyLib'
import { canSee, sanitizeLegalSettings, type Guarded } from '../legal/legalLib'
import { capped, clearErasedTasks, clearLeadTasks, clearWritten, madeBy, checkRunning, distinct, missingName, moreOf, stillRunning, type Confirmed, type More } from './kept'
import { bad, blockers, holds, LEGAL_HOLD, legalHits, said, dataOf, identityOf, idOf, masked, mayUse, planFor, privacyUser, staff, text, whoOf, type Entry, type Plan, type Seeds } from './store'

const anyStaff = async (request: CallableRequest<unknown>) => {
  const db = getFirestore()
  return staff(db, await requireActor(db, request))
}
const signedIn = async (request: CallableRequest<unknown>) => {
  const db = getFirestore()
  return privacyUser(db, await requireActor(db, request))
}

export const ERASE_APPROVAL = 'privacy-erase'
const MAX_ENTRIES = 3000
const CHUNK = 100

// Alerts, mail and sending counts are written by the machine at any hour: the run clears what it finds of them.
const machine = (path: string) => /^(notifications|mail_outbox|wa_outbox|wa_stats)\//.test(path)
// What was approved is what will be cleared or stopped. What is only listed is found again at the run.
const digest = (plan: Plan) => createHash('sha1').update(JSON.stringify([plan.entries.filter(entry => !machine(`${entry.c}/`)), plan.mergedBefore])).digest('hex')
const refuse = (reasons: string[]) => {
  if (reasons.length) throw new HttpsError('failed-precondition', `Cannot erase: ${said(reasons)}`)
}

// "3 crm_leads (name, phone)" for every collection the plan touches.
function summaryOf(entries: Entry[]): string {
  const by = new Map<string, { count: number; fields: Set<string> }>()
  for (const entry of entries) {
    const kind = entry.c.replace(/\/[^/]+\//, '/')
    const group = by.get(kind) ?? { count: 0, fields: new Set<string>() }
    group.count += 1
    entry.f.forEach(field => group.fields.add(field))
    by.set(kind, group)
  }
  return [...by].map(([name, group]) => `${name.replace(/^crm_/, '').replace(/_/g, ' ')}: ${group.count} (${[...group.fields].join(', ')})`).join('; ')
}

type Stored = {
  keptList?: Record<string, string[]>
  keptMore?: More[]; running?: Record<string, string>; confirmed?: Confirmed
  // stopped: a booking or block appeared during the run. incomplete: run, but some records could not be told apart.
  status: 'check' | 'pending' | 'approved' | 'running' | 'stopped' | 'incomplete' | 'done' | 'rejected' | 'stale' | 'closed'
  stoppedWhy?: string; unresolved?: Record<string, string>
  phone: string; email: string; looked: string; reason: string; requestedBy: string
  include: string[]; leftOut: string[]; seeds?: Seeds; plan?: Plan; digest: string
  // Legal records an admin has seen and let the erase go on past. They are kept.
  checked?: string[]
  requestedAt: string; decidedBy?: string; decidedAt?: string; doneBy?: string; doneAt?: string
}

// Everything that names the person leaves the request once it is settled; record ids can hold a phone number too.
const settled = () => ({ phone: '', email: '', include: [], leftOut: [], seeds: FieldValue.delete(), plan: FieldValue.delete(), digest: '' })
const again = async (db: Firestore, found: Stored, seeds = found.seeds) => {
  const { plan } = await planFor(db, { phone: found.phone, email: found.email, name: '' }, found.include, seeds)
  // A name, number or email already erased from the records may still be written in a legal paper.
  return { ...plan, names: [...new Set([...found.plan?.names ?? [], ...plan.names])], contacts: distinct([...found.plan?.contacts ?? [], ...plan.contacts]) }
}
// What the legal records are matched against: both what was there when it was asked and what is there now.
const bothTimes = (asked: Plan, now: Plan) => ({ ...now, customerIds: [...asked.customerIds, ...now.customerIds], dealIds: [...asked.dealIds, ...now.dealIds] })
const approvalFor = (db: Firestore, id: string, requestedBy: string, looked: string, { entries, mergedBefore }: Plan) =>
  submitServerApproval(db, { type: ERASE_APPROVAL, subjectId: id, amount: 0, requestedBy, summary: `Erase personal details (${looked}). Cannot be undone.${mergedBefore.length ? ` Also erases the history of ${mergedBefore.length} lead(s) merged in earlier.` : ''} ${summaryOf(entries)}` })

const sameNames = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

async function tellAdmins(db: Firestore, id: string) {
  const [access, gone] = await Promise.all([db.doc('shared_documents/access').get(), goneEmails(db)])
  const batch = db.batch()
  for (const toEmail of emailsWithRole(access.data(), 'admin').filter(email => !gone.has(email))) {
    batch.set(db.doc(`notifications/privacy-check-${id}-${toEmail}`), { toEmail, kind: 'privacy_check', leadId: '', requestId: id, title: 'An admin needs to check an erase request first', at: new Date().toISOString(), read: false })
  }
  await batch.commit()
}

// Request: { phone?, email?, reason, people? }. Records exactly what would change and asks for approval. Changes nothing.
// When several people share the number or email, people names the ones to include.
export const privacyEraseRequest = onCall({ memory: '1GiB', timeoutSeconds: 300 }, async request => {
  const { db, actor } = await signedIn(request)
  const data = dataOf(request)
  const who = whoOf(data)
  const reason = text(data.reason, 300)
  if (!who.phone && !who.email) throw bad('Give a phone number or email')
  if (!reason) throw bad('Give a reason')
  const chosen = Array.isArray(data.people) ? data.people.map(name => text(name)).filter(Boolean) : undefined
  const { plan, people, include } = await planFor(db, who, chosen)
  const has = (list: string[], name: string) => list.some(other => other.toLowerCase() === name.toLowerCase())
  if (chosen && (!chosen.length || chosen.some(name => !has(people, name)))) throw bad(`Choose from: ${people.join('; ')}`)
  if (!chosen && people.length > 1) {
    throw new HttpsError('failed-precondition', `Several people share this number or email. Choose who to include: ${people.join('; ')}`, { people })
  }
  if (!plan.entries.length) throw new HttpsError('not-found', 'No record with personal details to erase was found')
  if (plan.entries.length > MAX_ENTRIES) throw new HttpsError('failed-precondition', 'Too many records for one request')
  const reasons = await blockers(db, plan, who)
  if (reasons.some(why => why !== LEGAL_HOLD)) refuse(reasons)
  // A legal hold alone is not a dead end: the request is saved for an admin to check. Asking again reuses it.
  const held = reasons.length > 0
  const waiting = held ? (await db.collection('privacy_requests').where('status', '==', 'check').get()).docs.find(doc => doc.data().phone === who.phone && doc.data().email === who.email && sameNames(doc.data().include ?? [], include)) : undefined
  const ref = waiting ? db.doc(`privacy_requests/${waiting.id}`) : db.collection('privacy_requests').doc()
  const leftOut = people.filter(name => !has(include, name))
  // phone and email are needed to check the plan again at decision time; they go when it is settled.
  await ref.set({ status: held ? 'check' : 'pending', phone: who.phone, email: who.email, looked: masked(who), reason, include, leftOut, plan, digest: digest(plan), requestedBy: actor.email, requestedAt: new Date().toISOString() })
  if (held) {
    // Told once, when it starts waiting. No name, number or reason: an admin opens it to see.
    if (!waiting) await tellAdmins(db, ref.id)
    throw new HttpsError('failed-precondition', 'Cannot erase yet. An admin needs to check this request first.', { check: ref.id })
  }
  const approval = await approvalFor(db, ref.id, actor.email, masked(who), plan)
  return { id: ref.id, approvalId: approval.id, records: plan.entries.length }
})

type Approval = { approverEmails?: string[]; approverRoles?: string[] }
// Who may open a request: the privacy roles, and whoever is asked to approve it.
const approves = (actor: { email: string; role: string }, approvals: Approval[]) =>
  approvals.some(row => row.approverEmails?.includes(actor.email) || row.approverRoles?.includes(actor.role))

// Newest first, without the number, email or record list.
export const privacyRequestList = onCall(async request => {
  const { db, actor, settings } = await anyStaff(request)
  let requests = (await db.collection('privacy_requests').get()).docs.map(snap => ({ ...snap.data() as Stored, id: snap.id }))
  if (!mayUse(actor, settings)) {
    const asked = (await db.collection('approvals').where('type', '==', ERASE_APPROVAL).get()).docs.map(snap => snap.data() as Approval & { subjectId: string })
    requests = requests.filter(found => approves(actor, asked.filter(row => row.subjectId === found.id)))
    if (!requests.length) throw new HttpsError('permission-denied', 'Not permitted')
  }
  return {
    requests: requests.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)))
      .map(({ id, status, looked, reason, requestedBy, requestedAt, decidedBy, decidedAt, doneBy, doneAt }) => ({ id, status, looked, reason, requestedBy, requestedAt, decidedBy, decidedAt, doneBy, doneAt })),
  }
})

// The exact list, for whoever asks or decides: each record, the fields that change and its current name, and who is left out.
export const privacyRequestGet = onCall({ memory: '1GiB', timeoutSeconds: 300 }, async request => {
  const { db, actor, settings } = await anyStaff(request)
  const id = idOf(dataOf(request).id, 'Request')
  const found = (await db.doc(`privacy_requests/${id}`).get()).data() as Stored | undefined
  const approvals = (await db.collection('approvals').where('subjectId', '==', id).get()).docs.map(snap => snap.data() as Approval)
  if (!mayUse(actor, settings) && !approves(actor, approvals)) throw new HttpsError('permission-denied', 'Not permitted')
  if (!found) throw new HttpsError('not-found', 'Request not found')
  const records = await Promise.all((found.plan?.entries ?? []).map(async entry => {
    const row = (await db.doc(`${entry.c}/${entry.id}`).get()).data()
    const applicants = entry.c === 'crm_customers' && entry.who && valuesAt(row, 'applicants').filter(applicant => entry.who!.includes(identityOf(applicant)))
    const name = applicants ? applicants.map(applicant => valuesAt(applicant, 'name')[0]).join(', ')
      : ['name', 'customer', 'customerName', 'lead', 'applicants.name', 'respondent.name'].flatMap(path => valuesAt(row, path))[0]
    return { collection: entry.c, id: entry.id, fields: entry.f, name: String(name ?? ''), ...(entry.only ? { numberOnly: true } : {}) }
  }))
  // Which legal records hold it is told only to someone who may see them; anyone else learns that an admin must check.
  const legalSettings = sanitizeLegalSettings((await db.doc('legal_settings/main').get()).data())
  // While it waits, as the records are now, like the refusal; planning reads everything, so not for any other.
  const waiting = ['check', 'pending', 'approved', 'stopped'].includes(found.status)
  const hits = found.plan ? await legalHits(db, waiting ? bothTimes(found.plan, await again(db, found)) : found.plan, found) : []
  const checked = found.checked ?? []
  const listed = new Map(hits.map(hit => [hit.path, { row: hit.row, open: hit.open }]))
  for (const path of checked) if (!listed.has(path)) listed.set(path, { row: (await db.doc(path).get()).data() ?? {}, open: false })
  const legal = [...listed].filter(([, { row }]) => canSee(actor, legalSettings, row as unknown as Guarded))
    .map(([path, { row, open }]) => ({ path, title: String(row.title ?? ''), open, checked: !open && checked.includes(path) }))
  // A saved check waits for an admin even when nothing holds it any more.
  const needsAdmin = found.status === 'check' || (['pending', 'approved', 'stopped'].includes(found.status) && hits.some(hit => holds(hit, checked)))
  const mayGoOn = actor.isAdmin && needsAdmin && !hits.some(hit => hit.open)
  // The plan was saved earlier: a legal record in it is named only to someone who may see it as it is now.
  const why: Record<string, string> = found.plan?.why ?? { ...found.unresolved, ...Object.fromEntries(Object.entries(found.keptList ?? {}).flatMap(([reason, paths]) => paths.map(path => [path, reason]))) }
  // The words each still-open repeating task has now, for whoever confirms the name is out of them.
  const wording = found.status === 'incomplete' && found.running ? (await checkRunning(db, found.running, found.confirmed ?? {}, {}, '')).open : []
  const kept = (await Promise.all(Object.keys(why).map(async path => {
    if (!path.startsWith('legal_')) return path
    const row = (await db.doc(path).get()).data()
    return row && canSee(actor, legalSettings, row as Guarded) ? path : ''
  }))).filter(Boolean)
  return { legal, needsAdmin, mayGoOn, wording, id, status: found.status, looked: found.looked, reason: found.reason, requestedBy: found.requestedBy, records, leftOut: found.leftOut, kept, keptReasons: Object.fromEntries(kept.flatMap(path => (why[path] ? [[path, why[path]]] : []))), more: (found.plan?.more ?? found.keptMore ?? []).filter(group => actor.isAdmin || !group.collection.startsWith('legal_')), recheck: found.status === 'incomplete' && !!found.running, mergedBefore: found.plan?.mergedBefore ?? [], version: found.digest, stoppedWhy: found.stoppedWhy ?? '' }
})

registerApproval(ERASE_APPROVAL, [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }], {
  collection: 'privacy_requests',
  serverOnly: true,
  noReduce: true,
  // Every approval step, not only the last: the history of an earlier merge is accepted by whoever says yes.
  check: async (tx, db, approval, input) => {
    const found = (await tx.get(db.doc(`privacy_requests/${approval.subjectId}`))).data() as Stored | undefined
    if (found?.status === 'pending' && input.listSeen !== found.digest) throw new HttpsError('failed-precondition', 'Approve from the card, with the list to be erased on screen. If it is, press Refresh and read it again.')
    if (found?.plan?.mergedBefore.length && input.historyAccepted !== true) throw new HttpsError('failed-precondition', 'Leads were merged into this one earlier and their history will be erased too. Tick the box that accepts this, then approve.')
  },
  // Planning reads the whole database, far longer than a transaction may stay open.
  prepare: async (db, approval) => {
    const found = (await db.doc(`privacy_requests/${approval.subjectId}`).get()).data() as Stored | undefined
    if (found?.status !== 'pending') return undefined
    const plan = await again(db, found)
    return { seen: found.digest, digest: digest(plan), reasons: await blockers(db, plan, found, found.checked) }
  },
  approve: async (tx, db, approval, by, id, prepared) => {
    const ref = db.doc(`privacy_requests/${approval.subjectId}`)
    const found = (await tx.get(ref)).data() as Stored | undefined
    if (!found || found.status !== 'pending') throw new HttpsError('failed-precondition', 'This request has already been settled')
    const settings = (await tx.get(db.doc('privacy_settings/main'))).data()
    if (by === found.requestedBy && settings?.selfApprove !== true) throw new HttpsError('permission-denied', 'Someone else must approve an erase request')
    const planned = prepared as { seen: string; digest: string; reasons: string[] } | undefined
    if (planned?.seen !== found.digest) throw new HttpsError('failed-precondition', 'This request changed while it was being checked. Try again.')
    if (planned.digest !== found.digest) throw new HttpsError('failed-precondition', 'The records have changed since the request. Reject it and ask again.')
    refuse(planned.reasons)
    tx.update(ref, { status: 'approved', approvalId: id, decidedBy: by, decidedAt: new Date().toISOString() })
  },
  reject: async (tx, db, approval, by, id) => {
    tx.update(db.doc(`privacy_requests/${approval.subjectId}`), { status: 'rejected', approvalId: id, decidedBy: by, ...settled() })
  },
})

// Whether a booking for this person appeared since the plan was approved. Read inside the writing transaction, so none slips in between.
async function bookedSince(tx: Transaction, db: Firestore, plan: Plan): Promise<boolean> {
  const where = async (name: string, field: string, ids: string[]) => {
    const found = []
    for (let from = 0; from < ids.length; from += 30) found.push(...(await tx.get(db.collection(name).where(field, 'in', ids.slice(from, from + 30)))).docs)
    return found
  }
  const dealIds = [...new Set([...plan.dealIds, ...(await where('crm_deals', 'leadId', plan.leadIds)).map(deal => deal.id)])]
  const bookings = [...await where('crm_bookings', 'dealId', dealIds), ...await where('crm_bookings', 'customerId', plan.customerIds)]
  return bookings.some(booking => !plan.bookingIds.includes(booking.id) || (booking.data().status !== 'cancelled' && booking.data().archived !== true))
}

// Reads each record again, so running it twice, or after a failure halfway, changes only what is left. False: nothing was written.
async function eraseChunk(db: Firestore, entries: Entry[], phone: string, plan: Plan): Promise<boolean> {
  return db.runTransaction(async tx => {
    if (await bookedSince(tx, db, plan)) return false
    const snaps = await Promise.all(entries.map(entry => tx.get(db.doc(`${entry.c}/${entry.id}`))))
    entries.forEach((entry, index) => {
      const row = snaps[index].data()
      if (!row) return
      const ref = db.doc(`${entry.c}/${entry.id}`)
      if (entry.drop) { tx.delete(ref); return }
      // Only their lines; a co-applicant's stay.
      if (entry.c === 'crm_documents') {
        const lines = (row.kycMissing ?? []) as unknown[]
        const left = lines.filter(line => !entry.who!.includes(missingName(line)))
        if (left.length < lines.length) tx.update(ref, { kycMissing: left })
        return
      }
      // Applicants are found by who they are: the list may have been reordered since the approval.
      const patch = entry.who
        ? eraseApplicants(row, ((row.applicants ?? []) as unknown[]).flatMap((applicant, at) => (entry.who!.includes(identityOf(applicant)) ? [at] : [])))
        : entry.only ? erasePhone(row, entry.f, phone) : erasePatch(row, entry.f)
      if (entry.who && JSON.stringify(patch.applicants) === JSON.stringify(row.applicants)) return
      for (const key of Object.keys(patch)) if (patch[key] === DROP) patch[key] = FieldValue.delete()
      // It would make a new task with the name and number after "done".
      if (entry.c === 'task_recurrences' && !row.paused) patch.paused = true
      if (!Object.keys(patch).length) return
      // A queued message must not go out to an empty address.
      if (!entry.only && row.status === 'queued' && (entry.c === 'wa_outbox' || entry.c === 'mail_outbox')) patch.status = 'cancelled'
      // The lead triggers neither restore nor log what an erase takes out.
      if (entry.c === 'crm_leads') Object.assign(patch, { updatedBy: ERASE_MARK, eraseMark: new Date().toISOString(), ...(entry.only || entry.part ? {} : { erasedAt: new Date().toISOString() }) })
      // The task history trigger skips a write that carries the mark.
      if (entry.c === 'crm_tasks') Object.assign(patch, { updatedBy: ERASE_MARK, eraseMark: new Date().toISOString() })
      if (entry.c === 'privacy_consents' && !row.withdrawnAt) patch.withdrawnAt = new Date().toISOString()
      tx.update(ref, patch)
    })
    return true
  })
}

const covered = (entry: Entry, approved: Entry[]) => approved.some(other => other.c === entry.c && other.id === entry.id
  && entry.f.every(field => other.f.includes(field)) && (entry.who ?? []).every(who => other.who?.includes(who)))

const BOOKED = 'A booking was made while the erase was running'

// What is left needs its own approval: the request goes back to waiting.
async function askAgain(db: Firestore, id: string, found: Stored, left: Plan, seeds: Seeds) {
  await db.doc(`privacy_requests/${id}`).update({ status: 'pending', plan: left, seeds, digest: digest(left), stoppedWhy: FieldValue.delete() })
  const approval = await approvalFor(db, id, found.requestedBy, found.looked, left)
  return { id, status: 'pending', approvalId: approval.id, records: left.entries.length }
}

// Stops and keeps what was not reached. Running it again, once the reason is gone, asks for approval of what is left.
async function stop(db: Firestore, id: string, by: string, found: Stored, reason: string) {
  const { leadIds, customerIds, dealIds } = found.plan!
  await db.doc(`privacy_requests/${id}`).update({ status: 'stopped', stoppedWhy: reason, seeds: { leadIds, customerIds, dealIds } })
  await db.doc(`privacy_log/erase-${id}`).set({ action: 'erase-stopped', by, at: new Date().toISOString(), requestId: id, looked: found.looked, reason })
  return { id, status: 'stopped', reason }
}

// An erase left incomplete by repeating tasks is done once each is stopped, or its new words are confirmed.
async function checkAgain(db: Firestore, id: string, by: string, sent: Record<string, unknown>) {
  const ref = db.doc(`privacy_requests/${id}`)
  const seen = (await ref.get()).data() as Stored
  const checked = await checkRunning(db, seen.running ?? {}, seen.confirmed ?? {}, sent, by)
  const made = checked.open.length ? {} : await madeBy(db, checked.running, checked.confirmed)
  return db.runTransaction(async tx => {
    const found = (await tx.get(ref)).data() as Stored
    if (found.status !== 'incomplete' || !found.running) return { id, status: found.status }
    const confirmed = { ...found.confirmed, ...checked.confirmed }
    if (checked.open.length) {
      tx.update(ref, { confirmed, running: checked.running })
      return { id, status: found.status }
    }
    const unresolved = Object.fromEntries(Object.entries(found.unresolved ?? {}).filter(([path]) => !found.running?.[path]))
    const keptList = { ...found.keptList }
    const known = new Set(Object.values(keptList).flat())
    const added = capped(Object.fromEntries(Object.entries(made).filter(([path]) => !known.has(path))), [])
    for (const [path, reason] of Object.entries(added.why)) keptList[reason] = [...(keptList[reason] ?? []), path]
    const status = Object.keys(unresolved).length ? 'incomplete' : 'done'
    tx.update(ref, {
      status, confirmed, keptList, keptMore: [...(found.keptMore ?? []), ...added.more], running: FieldValue.delete(),
      ...(status === 'done' ? { unresolved: FieldValue.delete(), doneBy: by, doneAt: new Date().toISOString() } : { unresolved }),
    })
    if (status === 'done') tx.update(db.doc(`privacy_log/erase-${id}`), { action: 'erase' })
    return { id, status }
  })
}

// Request: { id }. Carries out an approved request.
export const privacyEraseRun = onCall({ memory: '1GiB', timeoutSeconds: 300 }, async request => {
  const { db, actor } = await signedIn(request)
  const id = idOf(dataOf(request).id, 'Request')
  const ref = db.doc(`privacy_requests/${id}`)
  const found = (await ref.get()).data() as Stored | undefined
  if (!found) throw new HttpsError('not-found', 'Request not found')
  if (found.status === 'incomplete' && found.running) return checkAgain(db, id, actor.email, (dataOf(request).confirmed ?? {}) as Record<string, unknown>)
  if (found.status === 'done' || found.status === 'incomplete') return { id, status: found.status }
  if ((found.status !== 'approved' && found.status !== 'running' && found.status !== 'stopped') || !found.plan) throw new HttpsError('failed-precondition', 'This request is not approved')
  // Only a run that has already written has anything half done; a refusal of a new one changes nothing.
  if (found.status !== 'approved') await clearErasedTasks(db, found.plan.entries)
  // The records as they are before the run: names still on them, so more can be recognised than afterwards.
  let before: Plan | undefined
  if (found.status === 'stopped') {
    const left = await again(db, found)
    refuse(await blockers(db, left, found, found.checked))
    if (left.entries.length) return askAgain(db, id, found, left, found.seeds!)
  } else {
    if (found.status === 'approved') before = await again(db, found)
    // Names and contacts as read now too: a request stored without them must not slip a legal paper through.
    const { names, contacts } = before ?? found.plan
    const reasons = await blockers(db, { ...found.plan, names, contacts }, found, found.checked)
    // Partly run already: it stops and says why.
    if (reasons.length && found.status === 'running') return stop(db, id, actor.email, found, `Cannot erase: ${said(reasons)}`)
    refuse(reasons)
    // Before the first write the records must still be what was approved; after it they no longer match by design.
    if (before && digest(before) !== found.digest) {
      await ref.update({ status: 'stale', ...settled() })
      throw new HttpsError('failed-precondition', 'The records have changed since the approval. Ask again.')
    }
    await ref.update({ status: 'running' })
  }
  const { plan } = found
  const { entries } = plan
  if (found.status !== 'stopped') {
    for (let from = 0; from < entries.length; from += CHUNK) {
      const chunk = entries.slice(from, from + CHUNK)
      if (!await eraseChunk(db, chunk, found.phone, plan)) return stop(db, id, actor.email, found, BOOKED)
      await clearWritten(db, chunk)
    }
    await clearLeadTasks(db, plan)
  }

  // Done only when nothing of the person's is left. What appeared since the approval needs its own approval.
  const seeds: Seeds = { leadIds: plan.leadIds, customerIds: plan.customerIds, dealIds: plan.dealIds }
  const left = await again(db, found, seeds)
  const late = left.entries.filter(entry => machine(`${entry.c}/`))
  for (let from = 0; from < late.length; from += CHUNK) if (!await eraseChunk(db, late.slice(from, from + CHUNK), found.phone, plan)) return stop(db, id, actor.email, found, BOOKED)
  const decided = left.entries.filter(entry => !machine(`${entry.c}/`))
  if (decided.some(entry => !covered(entry, entries))) return askAgain(db, id, found, left, seeds)
  if (decided.length) throw new HttpsError('aborted', 'Some records still hold details. Run it again.')
  // What could not be told apart at approval is still unsettled, whatever a fresh look can still recognise.
  const listed = capped({ ...plan.why, ...before?.why, ...left.why }, [...plan.unresolved, ...left.unresolved, ...Object.keys({ ...plan.running, ...before?.running, ...left.running })])
  const running = { ...plan.running, ...before?.running, ...left.running }
  const open = await stillRunning(db, running)
  const unresolved = Object.fromEntries([...new Set([...plan.unresolved, ...left.unresolved, ...open])].map(record => [record, listed.why[record] ?? '']))
  const status = Object.keys(unresolved).length ? 'incomplete' : 'done'
  const more: More[] = moreOf(listed.why, [listed, plan, before, left])
  // What a person still has to check by hand stays readable: paths and reasons, without the number or email.
  // Every number and email of theirs, not only those asked about; the longest first, so none is cut by a shorter one.
  const theirs = [found.phone, found.email, ...[...left.contacts, ...before?.contacts ?? []].flatMap(one => [one.phone, one.email])].filter(Boolean).sort((a, b) => b.length - a.length)
  const unnamed = (path: string) => theirs.reduce((out, value) => out.split(value).join('(removed)'), path)
  const keptList: Record<string, string[]> = {}
  for (const [path, reason] of Object.entries(listed.why)) (keptList[reason] ??= []).push(unnamed(path))
  const records = entries.length + late.length
  const closed = await db.runTransaction(async tx => {
    if (await bookedSince(tx, db, left)) return false
    tx.update(ref, { status, ...settled(), ...(status === 'done' ? {} : { unresolved, ...(open.length ? { running: Object.fromEntries(open.map(path => [path, running[path]])) } : {}) }), keptList, keptMore: more, stoppedWhy: FieldValue.delete(), summary: summaryOf(entries), doneBy: actor.email, doneAt: new Date().toISOString() })
    // One id per request: two runs at once are one erase. erasedIds: no alert names these again.
    tx.set(db.doc(`privacy_log/erase-${id}`), { action: status === 'done' ? 'erase' : 'erase-incomplete', by: actor.email, at: new Date().toISOString(), requestId: id, looked: found.looked, records, erasedIds: plan.erasedIds ?? [] })
    return true
  })
  if (!closed) return stop(db, id, actor.email, found, BOOKED)
  return { id, status, records, ...(status === 'done' ? {} : { unresolved: Object.keys(unresolved).length }) }
})

// Request: { id }. Gives up an approved request that cannot be run, and drops what it holds.
// Request: { id }. An admin who has looked at the legal records lets the erase go on; they stay as they are. An open case
// cannot be passed.
export const privacyLegalCheck = onCall({ memory: '1GiB', timeoutSeconds: 300 }, async request => {
  const { db, actor } = await signedIn(request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admins only')
  const id = idOf(dataOf(request).id, 'Request')
  const ref = db.doc(`privacy_requests/${id}`)
  const found = (await ref.get()).data() as Stored | undefined
  if (!found?.plan || !['check', 'pending', 'approved', 'stopped'].includes(found.status)) throw new HttpsError('failed-precondition', 'This request is not waiting for a check')
  // The records may have moved while it waited.
  const plan = await again(db, found)
  const hits = await legalHits(db, bothTimes(found.plan, plan), found)
  if (hits.some(hit => hit.open)) throw new HttpsError('failed-precondition', 'A case is still open. Close it first.')
  const checked = [...new Set([...found.checked ?? [], ...hits.map(hit => hit.path)])].sort()
  await db.doc(`privacy_log/legal-check-${id}`).set({ action: 'legal-check', by: actor.email, at: new Date().toISOString(), requestId: id, records: checked })
  if (found.status !== 'check') {
    await ref.update({ checked })
    return { id, status: found.status }
  }
  refuse(await blockers(db, plan, found, checked))
  // Two admins at once ask for one approval.
  const status = await db.runTransaction(async tx => {
    const now = (await tx.get(ref)).data() as Stored
    if (now.status === 'check') {
      tx.update(ref, { status: 'pending', checked, plan, digest: digest(plan) })
      return 'check'
    }
    return now.status
  })
  if (status !== 'check') return { id, status }
  const approval = await approvalFor(db, id, found.requestedBy, found.looked, plan)
  return { id, status: 'pending', approvalId: approval.id }
})

export const privacyEraseClose = onCall(async request => {
  const { db, actor } = await signedIn(request)
  const ref = db.doc(`privacy_requests/${idOf(dataOf(request).id, 'Request')}`)
  return db.runTransaction(async tx => {
    const found = (await tx.get(ref)).data()
    if (found?.status !== 'check' && found?.status !== 'approved' && found?.status !== 'stopped') throw new HttpsError('failed-precondition', 'Only a request waiting for an admin check, an approved request that has not run, or a stopped one, can be closed')
    tx.update(ref, { status: 'closed', closedBy: actor.email, ...settled() })
    return { ok: true }
  })
})
