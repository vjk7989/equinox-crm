// The records outside the lead's own that an erase has to answer for. What is tied to the person by an id is cleared;
// what is only found by text may be someone else's, so it is listed for a person to check.
import { createHash } from 'node:crypto'
import { FieldPath, FieldValue, type Firestore, type Query } from 'firebase-admin/firestore'
import { emailOf, personalFields, phoneKeyOf, valuesAt } from './privacyLib'
import type { Entry, Found, Plan, Row } from './store'

const PAGE = 1000

async function eachDoc(query: Query, visit: (id: string, row: Row, path: string) => void): Promise<void> {
  const ordered = query.orderBy(FieldPath.documentId()).limit(PAGE)
  for (let after: unknown; ;) {
    const page = (await (after ? ordered.startAfter(after) : ordered).get()).docs
    for (const snap of page) visit(snap.id, snap.data() as Row, snap.ref.path)
    if (page.length < PAGE) return
    after = page[page.length - 1]
  }
}

// Whether their number or email is written anywhere in the record.
export type Reached = { phone: string; email: string }
// Only a full number or a plausible address: '0' or 'na' would be found in other people's records.
export const distinct = (reached: Reached[]) => [...new Map(reached
  .map(({ phone, email }) => ({ phone: phone.length === 10 ? phone : '', email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '' }))
  .filter(one => one.phone || one.email).map(one => [`${one.phone}|${one.email}`, one])).values()]
// What may stand between the digits of one number.
const GAP = '[\\s()\\[\\]{}.\\p{Pd}\\u2212]*'
// Each key and value by itself, so two fields never join into one number.
const texts = (value: unknown): string[] => (value && typeof value === 'object' ? Object.entries(value).flatMap(([key, inner]) => [key, ...texts(inner)]) : [String(value)])
// Built once from all the contacts, then asked of each record.
export const mentions = (contacts: Reached[]) => {
  const reached = distinct(contacts)
  const forms = [
    // A whole number, with up to 5 digits of country or trunk code in front; the key may begin inside a long code.
    ...[...new Set(reached.map(one => one.phone).filter(Boolean))].map(phone => new RegExp(`(?<!\\d)(?:\\d${GAP}){0,5}${[...phone].join(GAP)}(?!\\d)`, 'u')),
    // A whole address: maya@y.com is not a@y.com.
    ...[...new Set(reached.map(one => one.email).filter(Boolean))].map(email => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_%+-]\\.?)${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{M}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'u')),
  ]
  return (row: unknown) => forms.length > 0 && texts(JSON.parse(JSON.stringify(row) ?? 'null')).some(text => forms.some(form => form.test(text.toLowerCase())))
}

// A full name as whole words: "Asha Rao" is not in "Natasha Raoji". One word alone is too common to go by.
// Accents and the two ways of writing one are set aside; Indian-script vowel signs stay.
const plain = (text: string) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
export const wholeNames = (names: unknown[]) => {
  const all = names.map(name => JSON.stringify(plain(String(name ?? '')).trim().replace(/\s+/g, ' ')).slice(1, -1)).filter(name => name.includes(' '))
  const found = all.length ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(${[...new Set(all)].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'u') : null
  return (row: unknown) => !!found && found.test(plain(JSON.stringify(row) ?? '').replace(/\\[ntr]/g, ' ').replace(/\s+/g, ' '))
}

const byHand = (what: string) => `${what} is kept, with what was written in it. Check it by hand.`
const byLaw = (what: string) => `${what} is kept by law.`
// Tied to the person by booking, customer or deal, or naming them.
export const LEGAL = ['legal_docs', 'legal_cases', 'legal_obligations']
export const LEGAL_KEPT = 'A legal record is kept as evidence, with what was written in it. Check it by hand.'

const LINKED: [string, string][] = [
  ['crm_design_changes', byHand('A change request')], ['crm_service_requests', byHand('A service request')],
  ['crm_payments', byLaw('A payment record')], ['crm_receipts', byLaw('A receipt')], ['crm_demands', byLaw('A payment demand')],
  ['crm_refunds', byLaw('A refund record')], ['crm_documents', byLaw('A document issued to them')], ['crm_commissions', byLaw('A commission record')],
]
const MENTIONED: [string, string][] = [
  ['workflow_runs', byHand('A workflow')], ['work_reports', byHand('A work report')], ['shared_documents', byHand('An older shared copy')],
  ['crm_units', byHand('A villa record')],
  // Purchase papers: a number or email in them is found, and so is a name typed into one.
  ...['requisitions', 'rfqs', 'quotes', 'purchase_orders', 'grns', 'stock_moves', 'stock_keys', 'crm_vendors', 'vendor_kyc'].map((name): [string, string] => [name, byHand('A purchase record')]),
  ['wa_stats', 'The day\'s sending count is kept for the sending limit. It holds the number only.'],
  ['wa_optouts', 'Kept so that no message is ever sent to this number again.'],
]

export type Theirs = {
  who: Reached; names: string[]; leads: Found[]; applicants: Row[]; bookings: Found[]
  leadIds: Set<string>; customerIds: string[]; dealIds: string[]
  // Customers and deals that are this person's own, not just ones they appear on.
  ownCustomers: string[]; ownDeals: string[]
  // Per customer, their names as they head a missing-papers line; a name another applicant shares is left out.
  missing: Map<string, string[]>
  // What the plan already erases, and what it already keeps with a reason of its own.
  erasing: Entry[]; why: Record<string, string>
}

export type More = { collection: string; why: string; count: number }
// The request is one document, 1 MiB at most: so many records are named, the rest are counted by group. What the run
// has to leave alone or watch comes first and is never counted away.
const MAX_LISTED = 500
export function capped(why: Record<string, string>, first: string[]): { why: Record<string, string>; more: More[] } {
  const urgent = new Set(first)
  const paths = Object.keys(why).sort((a, b) => Number(urgent.has(b)) - Number(urgent.has(a)) || a.localeCompare(b))
  const limit = Math.max(MAX_LISTED, urgent.size)
  const counts = new Map<string, More>()
  for (const path of paths.slice(limit)) {
    const collection = path.split('/')[0]
    const group = counts.get(`${collection} ${why[path]}`) ?? { collection, why: why[path], count: 0 }
    counts.set(`${collection} ${why[path]}`, { ...group, count: group.count + 1 })
  }
  return { why: Object.fromEntries(paths.slice(0, limit).map(path => [path, why[path]])), more: [...counts.values()] }
}

// The counted-not-named part of a kept list. Each look counted what it could see, and a record that appeared after an
// earlier one is only in the later count, so each group takes the largest.
export function moreOf(named: Record<string, string>, looks: ({ why: Record<string, string>; more: More[] } | undefined)[]): More[] {
  const most = new Map<string, More>()
  const shown = new Map<string, number>()
  const keyOf = (path: string, why: string) => `${path.split('/')[0]} ${why}`
  for (const [path, why] of Object.entries(named)) shown.set(keyOf(path, why), (shown.get(keyOf(path, why)) ?? 0) + 1)
  for (const look of looks) {
    if (!look) continue
    const total = new Map<string, More>()
    const add = (collection: string, why: string, count: number) => total.set(`${collection} ${why}`, { collection, why, count: (total.get(`${collection} ${why}`)?.count ?? 0) + count })
    for (const [path, why] of Object.entries(look.why)) add(path.split('/')[0], why, 1)
    for (const group of look.more) add(group.collection, group.why, group.count)
    for (const [key, group] of total) if (group.count > (most.get(key)?.count ?? 0)) most.set(key, group)
  }
  return [...most].map(([key, group]) => ({ ...group, count: group.count - (shown.get(key) ?? 0) })).filter(group => group.count > 0)
}

const taskWords = (row: Row) => createHash('sha1').update(JSON.stringify([row.title, row.notes])).digest('hex')
const runsOn = (row: Row) => !row.paused && !(row.endDate && String(row.endDate) < new Date().toISOString().slice(0, 10))

// Of the repeating tasks found naming the person (path -> hash of its words then), those that still do: running, and
// its words not changed since.
export async function stillRunning(db: Firestore, running: Record<string, string>): Promise<string[]> {
  const rows = await Promise.all(Object.keys(running).map(async path => [path, (await db.doc(path).get()).data()] as const))
  return rows.filter(([path, row]) => !!row && runsOn(row as Row) && taskWords(row as Row) === running[path]).map(([path]) => path)
}

export type Confirmed = Record<string, { by: string; at: string }>

// "Check again": the name is gone by now, so only a person can tell whether new words still have it. A repeating task is
// settled when it has stopped, or when someone confirmed the words it has now. running then holds the confirmed words.
export async function checkRunning(db: Firestore, running: Record<string, string>, confirmed: Confirmed, sent: Row, by: string) {
  const rows = await Promise.all(Object.keys(running).map(async path => [path, (await db.doc(path).get()).data() as Row | undefined] as const))
  const words = { ...running }
  const said = { ...confirmed }
  const open: { path: string; title: string; notes: string; version: string; changed: boolean }[] = []
  for (const [path, row] of rows) {
    if (!row || !runsOn(row)) continue
    const version = taskWords(row)
    const changed = !!said[path] || version !== words[path]
    if (changed && sent[path] === version) {
      said[path] = { by, at: new Date().toISOString() }
      words[path] = version
    }
    if (!(said[path] && words[path] === version)) open.push({ path, title: String(row.title ?? ''), notes: String(row.notes ?? ''), version, changed })
  }
  return { open, running: words, confirmed: said }
}

const MADE = 'A repeating task made this with the name. Check it by hand.'

// What those repeating tasks made meanwhile. One with words someone confirmed free of the name needs no look.
export async function madeBy(db: Firestore, running: Record<string, string>, confirmed: Confirmed): Promise<Record<string, string>> {
  const paths = Object.keys(running)
  const ids = paths.map(path => path.split('/')[1])
  const why: Record<string, string> = {}
  for (let from = 0; from < ids.length; from += 30) {
    for (const task of (await db.collection('crm_tasks').where('recurrenceId', 'in', ids.slice(from, from + 30)).get()).docs) {
      const row = task.data() as Row
      const source = `task_recurrences/${row.recurrenceId}`
      if (!row.eraseMark && !(confirmed[source] && taskWords(row) === running[source])) why[`crm_tasks/${task.id}`] = MADE
    }
  }
  return why
}

const STILL_MAKES = ' It goes on making tasks with this name until someone changes it.'

// running: what is listed and will go on writing the person down, so the erase cannot be called complete.
export async function keptElsewhere(db: Firestore, theirs: Theirs): Promise<{ kept: [string, string][]; cleared: Entry[]; running: Record<string, string> }> {
  const { leadIds, why } = theirs
  const reached = distinct([
    theirs.who,
    ...theirs.leads.flatMap(({ row }) => [{ email: emailOf(row.email), phone: phoneKeyOf(row.phone) }, { email: '', phone: phoneKeyOf(row.altPhone) }]),
    ...theirs.applicants.map(applicant => ({ email: emailOf(applicant.email), phone: phoneKeyOf(applicant.phone) })),
  ])
  const written = mentions(reached)
  const byName = wholeNames(theirs.names)
  const customers = new Set(theirs.customerIds)
  const deals = new Set(theirs.dealIds)
  const bookings = new Set(theirs.bookings.map(booking => booking.id))
  const units = new Set(theirs.bookings.map(booking => String(booking.row.unitId ?? '')).filter(Boolean))
  const linked = (row: Row) => bookings.has(String(row.bookingId)) || customers.has(String(row.customerId)) || deals.has(String(row.dealId))
  const ownCustomers = new Set(theirs.ownCustomers)
  const ownDeals = new Set(theirs.ownDeals)
  const ownBookings = new Set(theirs.bookings.filter(({ row }) => ownCustomers.has(String(row.customerId)) || ownDeals.has(String(row.dealId))).map(booking => booking.id))
  const own = (row: Row) => ownBookings.has(String(row.bookingId)) || ownCustomers.has(String(row.customerId))
  // Their number or email counts anywhere. A name alone does not in a record tied to someone else's lead, customer,
  // booking or deal.
  const mine = new Set([...leadIds, ...customers, ...deals, ...bookings])
  const another = (row: Row) => {
    const ids = [row.leadId, row.lead_id, row.customerId, row.bookingId, row.dealId, row.subjectId].filter(Boolean)
    return ids.length ? !ids.some(id => mine.has(String(id))) : !!row.match
  }
  const named = (row: Row, theirsElsewhere = another(row)) => written(row) || (!theirsElsewhere && byName(row))
  const erasing = new Set(theirs.erasing.map(entry => `${entry.c}/${entry.id}`))
  const kept = new Map<string, string>()
  const list = (path: string, reason: string) => { if (!erasing.has(path) && !why[path]) kept.set(path, reason) }
  const cleared: Entry[] = []
  // Payments, refunds and the like on their own booking or customer.
  const ownRecords = new Set<string>()

  const pass = async (name: string, reason: string, tied: (row: Row) => boolean) =>
    eachDoc(db.collection(name), (id, row) => { if (tied(row) || named(row)) list(`${name}/${id}`, reason) })
  // A legal record linked to nobody, naming them. A restricted one would be given away by being listed.
  for (const name of LEGAL) await eachDoc(db.collection(name), (id, row) => {
    if (row.restricted !== true && !(row.links as unknown[] | undefined)?.length && byName(row)) list(`${name}/${id}`, LEGAL_KEPT)
  })
  for (const [name, reason] of LINKED) {
    await eachDoc(db.collection(name), (id, row) => {
      if (own(row)) ownRecords.add(id)
      // A missing-papers line starts with the applicant's name: only theirs goes, whoever else shares the document.
      const names = name === 'crm_documents' ? theirs.missing.get(String(row.customerId ?? theirs.bookings.find(booking => booking.id === row.bookingId)?.row.customerId)) : undefined
      if (names && Array.isArray(row.kycMissing) && row.kycMissing.some(line => names.includes(missingName(line)))) cleared.push({ c: name, id, f: ['kycMissing'], who: names })
      if (linked(row) || named(row)) list(`${name}/${id}`, reason)
    })
  }
  await Promise.all([
    ...MENTIONED.map(([name, reason]) => pass(name, reason, () => false)),
    pass('unit_events', byHand('A villa history entry'), row => units.has(String(row.unitId))),
    pass('attribution_log', byHand('A partner change'), row => leadIds.has(String(row.leadId))),
    eachDoc(db.collection('user_views'), (id, row) => { if (named(row)) list(`user_views/${id}`, byHand('A saved search')) }),
  ])
  // An older version of an order keeps the words the newest one dropped.
  await eachDoc(db.collectionGroup('versions'), (_, row, path) => {
    const [collection, id] = path.split('/')
    if (collection === 'purchase_orders' && named(row)) list(`${collection}/${id}`, byHand('A purchase record'))
  })
  await eachDoc(db.collection('crm_bank_lines'), (id, row) => {
    if (kept.has(String(row.match)) || named(row)) list(`crm_bank_lines/${id}`, byLaw('A bank statement line'))
  })

  // Tasks of their leads are erased, with the history and comments under them. Any other task is only listed.
  const theirTasks = new Set(theirs.erasing.filter(entry => entry.c === 'crm_tasks').map(entry => entry.id))
  const otherTasks = new Set<string>()
  await eachDoc(db.collection('crm_tasks').select('leadId', 'lead', 'title', 'notes'), (id, row) => {
    if (leadIds.has(String(row.leadId ?? ''))) { theirTasks.add(id); return }
    if (another(row)) otherTasks.add(id)
    if (named(row)) list(`crm_tasks/${id}`, byHand('A task'))
  })
  const under = (name: string, field: string) => eachDoc(db.collectionGroup(name).select(field), (_, row, path) => {
    const [collection, taskId] = path.split('/')
    if (collection === 'crm_tasks' && !theirTasks.has(taskId) && named(row, otherTasks.has(taskId))) list(`crm_tasks/${taskId}`, byHand('A task'))
  })
  await Promise.all([under('history', 'changes'), under('comments', 'text')])

  // The notes under a deal of theirs go with it.
  for (const dealId of theirs.ownDeals.filter(id => !why[`crm_deals/${id}`])) {
    await eachDoc(db.collection(`crm_deals/${dealId}/negotiations`), (id, row) => { if (row.note) cleared.push({ c: `crm_deals/${dealId}/negotiations`, id, f: ['note'] }) })
  }

  const running: Record<string, string> = {}
  await eachDoc(db.collection('task_recurrences'), (id, row) => {
    const path = `task_recurrences/${id}`
    const f = personalFields({ personal: ['title', 'notes'] }, row)
    if (leadIds.has(String(row.leadId)) || ownCustomers.has(String(row.customerId))) {
      if (f.length || !row.paused) cleared.push({ c: 'task_recurrences', id, f })
    } else if (named(row)) {
      list(path, byHand('A repeating task') + (runsOn(row) ? STILL_MAKES : ''))
      if (runsOn(row) && kept.has(path)) running[path] = taskWords(row)
    }
  })

  // An approval about any of their records, or naming them. Only one about a record tied by id ties an alert to them.
  const tiedIds = new Set([...[...erasing].map(path => path.split('/')[1]), ...leadIds, ...ownCustomers, ...ownDeals, ...ownBookings, ...ownRecords])
  const subjects = new Set([...[...kept.keys()].map(path => path.split('/')[1]), ...tiedIds, ...customers, ...deals, ...bookings, ...units])
  const ownApprovals = new Set<string>()
  await eachDoc(db.collection('approvals'), (id, row) => {
    if (tiedIds.has(String(row.subjectId))) ownApprovals.add(id)
    if (subjects.has(String(row.subjectId)) || named(row)) list(`approvals/${id}`, byHand('An approval'))
  })

  // Staff alerts with no lead. One tied to them loses its words; one that only names them is listed.
  const emails = new Set(reached.map(one => one.email).filter(Boolean))
  const answered = theirs.erasing.filter(entry => entry.c === 'questionnaire_responses').map(entry => `notifications/q-${entry.id}-`)
  await Promise.all(['notifications', 'mail_outbox'].map(c => eachDoc(db.collection(c), (id, row, path) => {
    if (erasing.has(path)) return
    const tied = !row.leadId && (own(row) || ownRecords.has(String(row.paymentId)) || ownApprovals.has(String(row.approvalId)) || answered.some(start => path.startsWith(start)))
    // Mail to someone else on the same customer record is not theirs to clear.
    const theirMail = c === 'notifications' || row.staff === true || valuesAt(row, 'to').some(to => emails.has(emailOf(to)))
    const fields = c === 'notifications' ? ['title', 'body'] : ['subject', 'body', 'context', 'attachment', ...(row.staff === true ? [] : ['to'])]
    const f = personalFields({ personal: fields }, row)
    if (tied && theirMail) { if (f.length) cleared.push({ c, id, f }) } else if (named(row)) list(path, byHand('A staff alert'))
  })))
  return { kept: [...kept], cleared, running }
}

export const missingName = (line: unknown) => String(line).split(':')[0].trim().toLowerCase()

// Takes their words out of the history and comments under a task. Safe to run again.
async function clearTask(db: Firestore, taskId: string): Promise<void> {
  const writes: { path: string; patch: Row }[] = []
  await eachDoc(db.collection(`crm_tasks/${taskId}/history`), (_, row, path) => {
    const held = ['lead', 'title', 'notes'].filter(field => (row.changes as Row | undefined)?.[field])
    if (held.length) writes.push({ path, patch: Object.fromEntries(held.map(field => [`changes.${field}`, FieldValue.delete()])) })
  })
  await eachDoc(db.collection(`crm_tasks/${taskId}/comments`), (_, row, path) => {
    if (row.text && row.text !== 'Erased') writes.push({ path, patch: { text: 'Erased' } })
  })
  for (let from = 0; from < writes.length; from += PAGE) await Promise.all(writes.slice(from, from + PAGE).map(({ path, patch }) => db.doc(path).update(patch)))
}

export async function clearTasks(db: Firestore, taskIds: string[]): Promise<void> {
  for (let from = 0; from < taskIds.length; from += 10) await Promise.all(taskIds.slice(from, from + 10).map(taskId => clearTask(db, taskId)))
}

const taskIdsOf = (entries: Entry[]) => entries.filter(entry => entry.c === 'crm_tasks').map(entry => entry.id)

// Before anything else: a run that stopped halfway may have erased a task and not yet what is under it.
export async function clearErasedTasks(db: Firestore, entries: Entry[]): Promise<void> {
  const ids = taskIdsOf(entries)
  const erased = await Promise.all(ids.map(async id => ((await db.doc(`crm_tasks/${id}`).get()).data()?.eraseMark ? id : '')))
  await clearTasks(db, erased.filter(Boolean))
}

export const clearWritten = (db: Firestore, entries: Entry[]) => clearTasks(db, taskIdsOf(entries))

// Every task of their leads, whether or not its own fields still held anything.
export async function clearLeadTasks(db: Firestore, plan: Plan): Promise<void> {
  const ids: string[] = []
  for (let from = 0; from < plan.leadIds.length; from += 30) {
    for (const task of (await db.collection('crm_tasks').where('leadId', 'in', plan.leadIds.slice(from, from + 30)).get()).docs) {
      if (!plan.why[`crm_tasks/${task.id}`]) ids.push(task.id)
    }
  }
  await clearTasks(db, ids)
}
