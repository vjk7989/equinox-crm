// Find a person, record consent, list what retention rules say is due (R7.1). Nothing here erases anything.
import '../options'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { requireActor } from '../hr/auth'
import { emailOf, ERASABLE, FIND_ONLY, matches, phoneKeyOf, sanitizePrivacy, valuesAt, type Rule } from './privacyLib'
import { bad, dataOf, idOf, masked, privacyUser, scan, settingsRef, text, whoOf, withMerged, type Row } from './store'

const MAX_FOUND = 200

const signedIn = async (request: CallableRequest<unknown>) => {
  const db = getFirestore()
  return privacyUser(db, await requireActor(db, request))
}

export const privacySettingsGet = onCall(async request => {
  const { settings, version } = await signedIn(request)
  return { settings, version }
})

export const privacySettingsSave = onCall(async request => {
  const { db, actor } = await signedIn(request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admins only')
  const data = dataOf(request)
  return db.runTransaction(async tx => {
    const stored = (await tx.get(settingsRef(db))).data() ?? {}
    const version = Number(stored.version ?? 0)
    if (data.version !== version) throw new HttpsError('aborted', 'Someone else changed these settings. Reload and try again.')
    const next = sanitizePrivacy({ ...sanitizePrivacy(stored), ...data })
    tx.set(settingsRef(db), { ...next, version: version + 1, updatedBy: actor.email, updatedAt: new Date().toISOString() })
    // Browsers cannot read the privacy settings, so the menu learns who gets the page from the CRM settings.
    tx.set(db.doc('shared_documents/crm_settings'), { doc: { permissions: { privacyRoles: next.roles } }, updatedAt: new Date().toISOString() }, { merge: true })
    return { version: version + 1 }
  })
})

// Request: { phone?, email?, name? }. Every search is logged, never with the full value.
export const privacyFind = onCall(async request => {
  const { db, actor } = await signedIn(request)
  const data = dataOf(request)
  const who = { ...whoOf(data), name: text(data.name, 120).toLowerCase().replace(/\s+/g, ' ') }
  if (who.name && who.name.length < 3) throw bad('Give at least 3 letters of the name')
  if (!who.phone && !who.email && !who.name) throw bad('Give a phone number, email or name')
  const found: { collection: string; id: string; name: string }[] = []
  const leadIds = new Set<string>()
  // A service request holds no name or number of its own: it is the person's by their customer record or booking.
  const theirs = new Set<string>()
  for (const [collection, spec] of Object.entries({ ...ERASABLE, ...FIND_ONLY })) {
    if (!spec.phones && !spec.emails && !spec.names) continue
    const rows = await scan(db, collection)
    if (collection === 'crm_service_requests') for (const booking of await scan(db, 'crm_bookings')) if (theirs.has(String(booking.row.customerId))) theirs.add(booking.id)
    // crm_leads comes first, so every later collection sees the whole set.
    if (collection === 'crm_leads') withMerged(rows, new Set(rows.filter(({ row }) => matches(spec, row, who, true)).map(lead => lead.id))).forEach(id => leadIds.add(id))
    for (const { id, row } of rows) {
      const lead = collection === 'crm_leads' ? id : String((spec.link && row[spec.link]) ?? '')
      const booked = collection === 'crm_service_requests' && (theirs.has(String(row.customerId)) || theirs.has(String(row.bookingId)))
      if (!matches(spec, row, who, true) && !leadIds.has(lead) && !booked) continue
      if (collection === 'crm_customers') theirs.add(id)
      found.push({ collection, id, name: String((spec.names ?? []).flatMap(path => valuesAt(row, path))[0] ?? '') })
    }
  }
  await db.collection('privacy_log').doc().set({ action: 'search', by: actor.email, at: new Date().toISOString(), looked: masked(who), found: found.length })
  return { records: found.slice(0, MAX_FOUND), more: found.length > MAX_FOUND }
})

// Request: { phone?, email?, purpose, channel, source, proof, givenAt? }. Each consent is its own record; none is rewritten.
export const privacyConsentAdd = onCall(async request => {
  const { db, actor, settings } = await signedIn(request)
  const data = dataOf(request)
  const who = whoOf(data)
  const purpose = text(data.purpose)
  const channel = text(data.channel)
  const source = text(data.source)
  const proof = text(data.proof, 2000)
  if (!who.phone && !who.email) throw bad('Give a phone number or email')
  if (!settings.purposes.includes(purpose) || !settings.channels.includes(channel)) throw bad('Choose the purpose and channel from the lists')
  if (!source || !proof) throw bad('Give the source and the proof text')
  const now = new Date().toISOString()
  const givenAt = data.givenAt === undefined ? now : text(data.givenAt, 40)
  if (!(Date.parse(givenAt) <= Date.now())) throw bad('The consent time is not valid')
  const ref = db.collection('privacy_consents').doc()
  await ref.set({ phoneKey: who.phone, email: who.email, purpose, channel, source, proof, givenAt, withdrawnAt: null, recordedBy: actor.email, recordedAt: now })
  return { id: ref.id }
})

export const privacyConsentWithdraw = onCall(async request => {
  const { db, actor } = await signedIn(request)
  const ref = db.doc(`privacy_consents/${idOf(dataOf(request).id, 'Consent')}`)
  return db.runTransaction(async tx => {
    const before = (await tx.get(ref)).data()
    if (!before) throw new HttpsError('not-found', 'Consent not found')
    if (!before.withdrawnAt) tx.update(ref, { withdrawnAt: new Date().toISOString(), withdrawnBy: actor.email })
    return { ok: true }
  })
})

export const privacyConsentList = onCall(async request => {
  const { db, settings } = await signedIn(request)
  const data = dataOf(request)
  const who = whoOf(data)
  if (!who.phone && !who.email) throw bad('Give a phone number or email')
  const all = await scan(db, 'privacy_consents')
  const consents = all.filter(({ row }) => (who.phone && phoneKeyOf(row.phoneKey) === who.phone) || (who.email && emailOf(row.email) === who.email))
    .map(({ id, row }) => ({ id, ...row } as Row))
    .sort((a, b) => String(b.givenAt).localeCompare(String(a.givenAt)))
  return { consents, purposes: settings.purposes, channels: settings.channels }
})

const millis = (value: unknown): number => {
  const date = (value as { toDate?: () => Date } | undefined)?.toDate?.()
  return date ? date.getTime() : Date.parse(String(value ?? ''))
}

// Calendar months back on India's calendar; a day the shorter month does not have becomes its last day.
const IST_OFFSET_MS = 330 * 60_000
const monthsAgo = (months: number): number => {
  const date = new Date(Date.now() + IST_OFFSET_MS)
  const day = date.getUTCDate()
  date.setUTCMonth(date.getUTCMonth() - months + 1, 0)
  date.setUTCDate(Math.min(day, date.getUTCDate()))
  return date.getTime() - IST_OFFSET_MS
}

// Report only: what each switched-on rule finds. There is no schedule and nothing is changed.
export const privacyRetentionDue = onCall(async request => {
  const { db, settings } = await signedIn(request)
  const on: Rule[] = settings.retention.filter(rule => rule.enabled)
  if (!on.length) return { rules: [] }
  const booked = new Set((await scan(db, 'crm_bookings')).map(({ row }) => String(row.dealId)))
  const buyers = new Set((await scan(db, 'crm_deals')).filter(({ id }) => booked.has(id)).map(({ row }) => String(row.leadId)))
  const leads = (await scan(db, 'crm_leads')).filter(({ id, row }) => !row.erasedAt && !buyers.has(id))
  return {
    rules: on.map(rule => {
      const cutoff = monthsAgo(rule.months)
      const due = leads.filter(({ row }) => (!rule.statuses.length || rule.statuses.includes(String(row.status))) && millis(row.lastContactAt || row.created) < cutoff)
      return { id: rule.id, label: rule.label, count: due.length, leads: due.slice(0, MAX_FOUND).map(({ id, row }) => ({ id, name: String(row.name ?? '') })) }
    }),
  }
})
