// Who may use the privacy screens, and finding every record that holds one person's details.
import { createHash } from 'node:crypto'
import { FieldPath, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { maskPhone } from '../command/searchLib'
import type { Actor } from '../hr/auth'
import { EARLIER_UNKNOWN } from '../crm/mergeLib'
import { MERGE_CHILDREN } from '../mergeLeads'
import { goneEmails } from '../tasks/access'
import { capped, distinct, keptElsewhere, mentions, missingName, type More, type Reached, LEGAL, LEGAL_KEPT, wholeNames } from './kept'
import { identityOn, leadShare, millis, recordShare, survivorsOf, UNSURE } from './merged'
import { FIND_ONLY, emailOf, ERASABLE, fieldsHolding, matches, personalFields, personOn, phoneKeyOf, sanitizePrivacy, tellApart, valuesAt, type PrivacySettings, type Sighting, type Told, type Who } from './privacyLib'

export type Row = Record<string, unknown>
export type Found = { id: string; row: Row }
// One record and the fields erasing will change. who: the applicants of a customer, by identity. only: just the number goes.
// drop: the whole record is transient.
// part: a lead that keeps someone else's details beside what is erased.
export type Entry = { c: string; id: string; f: string[]; who?: string[]; only?: true; drop?: true; part?: true }
export type Subjects = { customerIds: string[]; dealIds: string[]; bookingIds: string[]; names: string[]; contacts: Reached[] }
// why: the plain reason for each kept record, by the same name as in kept.
export type Plan = Subjects & { entries: Entry[]; kept: string[]; why: Record<string, string>; leadIds: string[]; unresolved: string[]; erasedIds: string[]; more: More[]; running: Record<string, string>; mergedBefore: MergedBefore[] }
// A lead merged in without a note of what it brought. name and on are '' when not known.
export type MergedBefore = { id: string; name: string; on: string }
// Records already taken into an approved plan stay the person's after their number has gone.
export type Seeds = { leadIds: string[]; customerIds: string[]; dealIds: string[] }
export type Planned = { plan: Plan; people: string[]; include: string[] }

const MERGED_IN = 'Merged into this person\'s lead, but its name, email and booking do not show it is theirs. Check it by hand.'
const UNKNOWN_OWNER = 'It does not say whose it is, and someone else on this number or email is being left as they are.'

export const bad = (message: string) => new HttpsError('invalid-argument', message)
export const settingsRef = (db: Firestore) => db.doc('privacy_settings/main')
export const dataOf = (request: CallableRequest<unknown>) => (request.data ?? {}) as Row
export const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
export const idOf = (value: unknown, label: string) => {
  const id = text(value)
  if (!id || id.includes('/')) throw bad(`${label} is not valid`)
  return id
}

export const mayUse = (actor: Actor, settings: PrivacySettings) => actor.isAdmin || settings.roles.includes(actor.role)

// The caller comes from requireActor, called where each callable is.
export async function staff(db: Firestore, actor: Actor) {
  if ((await goneEmails(db)).has(actor.email)) throw new HttpsError('permission-denied', 'Not permitted')
  const stored = (await settingsRef(db).get()).data() ?? {}
  return { db, actor, settings: sanitizePrivacy(stored), version: Number(stored.version ?? 0) }
}

export async function privacyUser(db: Firestore, actor: Actor) {
  const found = await staff(db, actor)
  if (!mayUse(found.actor, found.settings)) throw new HttpsError('permission-denied', 'Not permitted')
  return found
}

export function whoOf(data: Row): Who {
  const phone = phoneKeyOf(data.phone)
  const email = emailOf(data.email)
  if (data.phone && phone.length !== 10) throw bad('Give the full phone number')
  if (email && !email.includes('@')) throw bad('Give the full email address')
  return { phone, email, name: '' }
}

export const masked = ({ phone, email, name }: Who) =>
  [phone && maskPhone(phone), email && `${email.indexOf('@') > 3 ? email.slice(0, 2) : ''}***@${email.split('@')[1]}`, name && `${name.slice(0, 2)}***`].filter(Boolean).join(', ')

// ponytail: whole-collection reads, because stored phones are not all in one format. Fine for a rare admin task; add lookup keys if it gets slow.
export const scan = async (db: Firestore, name: string): Promise<Found[]> =>
  (await db.collection(name).get()).docs.map(snap => ({ id: snap.id, row: snap.data() as Row }))

async function linked(db: Firestore, name: string, field: string, ids: string[]): Promise<Found[]> {
  const out: Found[] = []
  for (let from = 0; from < ids.length; from += 30) {
    const snaps = await db.collection(name).where(field, 'in', ids.slice(from, from + 30)).get()
    out.push(...snaps.docs.map(snap => ({ id: snap.id, row: snap.data() as Row })))
  }
  return out
}

// Leads merged into one of these are the same person's, whatever number they carry.
export function withMerged(leads: Found[], ids: Set<string>): Set<string> {
  for (let before = -1; before !== ids.size;) {
    before = ids.size
    for (const lead of leads) if (ids.has(String(lead.row.mergedInto ?? ''))) ids.add(lead.id)
  }
  return ids
}

export const identityOf = (applicant: unknown): string => {
  const row = (applicant ?? {}) as Row
  return createHash('sha1').update(JSON.stringify([String(row.name ?? '').trim().toLowerCase(), phoneKeyOf(row.phone), emailOf(row.email), String(row.pan ?? '').trim().toUpperCase()])).digest('hex')
}

const APPLICANT = { phones: ['phone'], emails: ['email'], names: ['name'], personal: [] }
const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ')

// chosen: who to include (a name, or a name with what tells two of that name apart) when several people share the number or email. Without it, include is everyone only if there is just one.
export async function planFor(db: Firestore, who: Who, chosen?: string[], seeds?: Seeds): Promise<Planned> {
  const rows = new Map<string, Found[]>()
  const searched = Object.entries(ERASABLE).filter(([, spec]) => !spec.link || spec.phones || spec.emails).map(([c]) => c)
  const scanned = await Promise.all(searched.map(c => scan(db, c)))
  searched.forEach((c, at) => rows.set(c, scanned[at]))
  const leads = rows.get('crm_leads')!
  const customers = rows.get('crm_customers')!
  const leadIdOf = (c: string, row: Row) => String((ERASABLE[c].link && row[ERASABLE[c].link!]) ?? '')
  // A lead's own number or email; the alternate number alone does not make the lead this person's.
  const primary = leads.filter(({ row }) => matches({ phones: ['phone'], emails: ['email'], personal: [] }, row, who))
  const alternate = leads.filter(lead => !primary.includes(lead) && matches(ERASABLE.crm_leads, lead.row, who))

  const allDeals = rows.get('crm_deals')!
  const booked = await scan(db, 'crm_bookings')
  const bookingsOf = (field: string, ids: string[]) => booked.filter(({ row }) => ids.includes(String(row[field] ?? ''))).map(({ id }) => id)
  const sightings = new Map<string, Sighting[]>()
  // The number and email asked about are on every match, so they never tell people apart.
  const sight = (ref: string, name: string, details: { emails?: unknown[]; phones?: unknown[]; booking?: string[]; links?: string[] }) => {
    if (!name) return
    const others = (values: unknown[] | undefined, read: (value: unknown) => string, asked: string) => [...new Set((values ?? []).map(read).filter(value => value && value !== asked))]
    sightings.set(key(name), [...sightings.get(key(name)) ?? [], { ref, name, email: others(details.emails, emailOf, who.email), phone: others(details.phones, phoneKeyOf, who.phone), booking: details.booking ?? [], links: details.links ?? [] }])
  }
  const sightLead = ({ id, row }: Found) => {
    const own = allDeals.filter(deal => deal.row.leadId === id).map(deal => deal.id)
    sight(`crm_leads/${id}`, personOn(ERASABLE.crm_leads, row), {
      emails: [row.email], phones: [row.phone, row.altPhone], booking: bookingsOf('dealId', own),
      links: [`lead:${id}`, ...(row.mergedInto ? [`lead:${row.mergedInto}`] : []), ...own.map(deal => `deal:${deal}`)],
    })
  }
  primary.forEach(sightLead)
  for (const { id, row } of customers) for (const applicant of (row.applicants ?? []) as Row[]) if (matches(APPLICANT, applicant, who)) {
    sight(`crm_customers/${id}#${identityOf(applicant)}`, personOn(APPLICANT, applicant), {
      emails: [applicant.email], phones: [applicant.phone], booking: bookingsOf('customerId', [id]),
      links: [...(row.leadId ? [`lead:${row.leadId}`] : []), ...((row.dealIds ?? []) as string[]).map(deal => `deal:${deal}`)],
    })
  }
  for (const [c, found] of rows) {
    if (c === 'crm_leads' || c === 'crm_customers') continue
    const spec = ERASABLE[c]
    for (const { id, row } of found) if (!leadIdOf(c, row) && matches(spec, row, who)) {
      sight(`${c}/${id}`, personOn(spec, row), {
        emails: (spec.emails ?? []).flatMap(path => valuesAt(row, path)), phones: (spec.phones ?? []).flatMap(path => valuesAt(row, path)),
        booking: c === 'crm_deals' ? bookingsOf('dealId', [id]) : [], links: c === 'crm_deals' ? [`deal:${id}`] : [],
      })
    }
  }
  // An alternate number does not put a name on the list, but that lead still says which of the listed people it is.
  alternate.forEach(lead => { if (sightings.has(key(personOn(ERASABLE.crm_leads, lead.row)))) sightLead(lead) })

  const told = new Map<string, Told>()
  const options = new Map<string, string[]>()
  for (const [name, seen] of sightings) {
    const found = tellApart(seen[0].name, seen, maskPhone)
    found.forEach((value, ref) => told.set(ref, value))
    const labels = [...new Set([...found.values()].map(value => value.label).filter(Boolean))]
    options.set(name, [...found.values()][0].split ? labels : [seen[0].name])
  }
  const people = [...options.values()].flat().sort()
  const include = chosen ?? (people.length > 1 ? [] : people)
  const wanted = new Set(include.map(key))
  const someoneLeftOut = people.some(label => !wanted.has(key(label)))
  const why: Record<string, string> = {}
  const keep = (record: string, reason: string) => { why[record] = reason }
  // A record with another person's name on it is theirs. One that could belong to either of two people stays, and is listed.
  const theirs = (ref: string, name: string) => {
    if (!name || !wanted.size) return false
    const label = told.get(ref)?.label
    const all = options.get(key(name)) ?? []
    if (all.length > 1) {
      if (label) return !wanted.has(key(label))
      if (all.every(other => wanted.has(key(other)))) return false
    } else if (wanted.has(key(name)) || (!!label && wanted.has(key(label)))) return false
    // It stays. It is listed when some person of this name was ticked, so the requester sees why.
    if (all.length > 1 || [...wanted].some(other => other.startsWith(`${key(name)} (`))) keep(ref.split('#')[0], UNKNOWN_OWNER)
    return true
  }

  const base = new Set([
    ...(seeds?.leadIds ?? []), ...primary.filter(({ id, row }) => !theirs(`crm_leads/${id}`, personOn(ERASABLE.crm_leads, row))).map(lead => lead.id),
    ...alternate.filter(({ id, row }) => { const name = personOn(ERASABLE.crm_leads, row); return !!name && wanted.size > 0 && !theirs(`crm_leads/${id}`, name) }).map(lead => lead.id),
  ])
  // A lead merged into one of theirs is theirs only when its name, email or booking says so.
  const baseLeads = leads.filter(lead => base.has(lead.id))
  // What a merge copied into a lead says nothing about who that lead is.
  const copied = new Set(leads.flatMap(({ row }) => (row.mergedInto ? ((row.filledInto ?? []) as string[]).map(field => `${row.mergedInto}.${field}`) : [])))
  const own = ({ id, row }: Found, field: string) => (copied.has(`${id}.${field}`) ? '' : row[field])
  const nameOf = (lead: Found) => (copied.has(`${lead.id}.name`) ? '' : key(personOn(ERASABLE.crm_leads, lead.row)))
  const names = new Set([...wanted, ...baseLeads.map(nameOf)].filter(Boolean))
  const emails = new Set([who.email, ...baseLeads.map(lead => emailOf(own(lead, 'email')))].filter(Boolean))
  const applied = customers.filter(({ id, row }) => ((row.applicants ?? []) as Row[]).some(applicant => matches(APPLICANT, applicant, who) && !theirs(`crm_customers/${id}#${identityOf(applicant)}`, personOn(APPLICANT, applicant)))).map(({ id }) => id)
  const bookedDealIds = booked.filter(({ row }) => applied.includes(String(row.customerId ?? ''))).map(({ row }) => String(row.dealId ?? ''))
  const same = (lead: Found) => {
    const { id, row } = lead
    const name = nameOf(lead)
    return (names.has(name) && (options.get(name)?.length ?? 0) <= 1) || emails.has(emailOf(own(lead, 'email')))
      || bookedDealIds.some(deal => allDeals.some(own => own.id === deal && own.row.leadId === id) || ((row.movedRecords ?? []) as string[]).includes(`crm_deals/${deal}`))
  }
  const leadIds = new Set(base)
  const strangers: Found[] = []
  const mergedIn = withMerged(leads, new Set(base))
  for (const lead of leads.filter(lead => mergedIn.has(lead.id) && !base.has(lead.id))) {
    // One already left out as another person on this number stays left out.
    if (!primary.includes(lead) && same(lead)) leadIds.add(lead.id)
    else if (personalFields(ERASABLE.crm_leads, lead.row).length) strangers.push(lead)
  }
  const leftLeads = new Set(primary.filter(lead => !leadIds.has(lead.id)).map(lead => lead.id))
  const numberOnlyLeads = new Set(alternate.filter(lead => !leadIds.has(lead.id)).map(lead => lead.id))

  const entries: Entry[] = []
  const add = (c: string, { id, row }: Found) => {
    const f = personalFields(ERASABLE[c], row)
    if (f.length && (c === 'crm_leads' || !merged.unsure.has(`${c}/${id}`))) entries.push({ c, id, f })
  }
  const numberOnly = (c: string, { id, row }: Found, fields: string[]) => {
    const f = fieldsHolding(row, fields, who.phone)
    if (f.length) entries.push({ c, id, f, only: true })
  }

  // Applicants of each customer that are this person.
  const mine = new Map<string, Row[]>()
  for (const { id, row } of customers) {
    const applicants = (row.applicants ?? []) as Row[]
    const found = applicants.filter(applicant => matches(APPLICANT, applicant, who) && !theirs(`crm_customers/${id}#${identityOf(applicant)}`, personOn(APPLICANT, applicant)))
    // A number kept only in the lookup list still counts, so a booked customer is recognised.
    const listedOnly = !!who.phone && fieldsHolding(row, ['phones'], who.phone).length > 0 && !applicants.some(applicant => phoneKeyOf(applicant.phone) === who.phone)
    if (found.length || listedOnly || leadIds.has(String(row.leadId ?? '')) || seeds?.customerIds.includes(id)) mine.set(id, found)
  }
  const customerIds = [...mine.keys()].sort()

  // Where this person's leads were merged into another: their values and history there go, the rest stays.
  const merged = { mine: new Set<string>(), unsure: new Set<string>(), records: new Map<string, Found[]>(), leads: [] as { id: string; f: string[] }[] }
  for (const survivor of survivorsOf(leads, leadIds)) {
    const { id } = survivor.lead
    const identity = identityOn(survivor, who)
    const share = leadShare(survivor, identity)
    if (share.fields.length) merged.leads.push({ id, f: share.fields })
    if (share.unsure) merged.unsure.add(`crm_leads/${id}`)
    for (const [c, field] of MERGE_CHILDREN) {
      for (const record of await linked(db, c, field, [id])) {
        if (!personalFields(ERASABLE[c], record.row).length) continue
        const whose = recordShare(c, record, survivor, identity)
        if (whose === 'unsure') merged.unsure.add(`${c}/${record.id}`)
        if (whose !== 'mine') continue
        merged.mine.add(`${c}/${record.id}`)
        merged.records.set(c, [...merged.records.get(c) ?? [], record])
      }
    }
  }
  // What such a lead brought with it in the merge is not this person's to erase either.
  for (const { id, row } of strangers) [`crm_leads/${id}`, ...((row.movedRecords ?? []) as string[]).filter(record => record.includes('/'))].forEach(record => merged.unsure.add(record))
  const viaCustomer = new Set(customers.filter(({ id }) => mine.has(id)).flatMap(({ row }) => (row.dealIds ?? []) as string[]))
  const directly = (c: string, record: Found): boolean => {
    const leadId = leadIdOf(c, record.row)
    if (merged.unsure.has(`${c}/${record.id}`)) return false
    if (leadIds.has(leadId) || merged.mine.has(`${c}/${record.id}`)) return true
    if (c === 'crm_deals' && (seeds?.dealIds.includes(record.id) || viaCustomer.has(record.id))) return !theirs(`${c}/${record.id}`, personOn(ERASABLE[c], record.row))
    if (!matches(ERASABLE[c], record.row, who) || leftLeads.has(leadId)) return false
    if (numberOnlyLeads.has(leadId)) { numberOnly(c, record, ERASABLE[c].personal); return false }
    const name = personOn(ERASABLE[c], record.row)
    if (name && wanted.size) return !theirs(`${c}/${record.id}`, name)
    // Nothing says whose it is: it stays when someone on this number is being left alone.
    if (someoneLeftOut) { keep(`${c}/${record.id}`, UNKNOWN_OWNER); return false }
    return true
  }

  const deals = rows.get('crm_deals')!.filter(deal => directly('crm_deals', deal))
  const dealIds = [...new Set([...deals.map(deal => deal.id), ...viaCustomer])].sort()
  const bookings = [...await linked(db, 'crm_bookings', 'dealId', dealIds), ...await linked(db, 'crm_bookings', 'customerId', customerIds)]
  const bookingIds = [...new Set(bookings.map(booking => booking.id))].sort()
  // A booking, cancelled or not, is a finance record: its customer and deal stay as they are.
  const bookedCustomers = new Set(bookings.map(booking => String(booking.row.customerId ?? '')))
  const bookedDeals = new Set(bookings.map(booking => String(booking.row.dealId ?? '')))
  bookingIds.forEach(id => keep(`crm_bookings/${id}`, 'A booking is a finance record, even when cancelled.'))

  for (const [c, spec] of Object.entries(ERASABLE)) {
    if (c === 'crm_leads') {
      for (const lead of leads) {
        if (leadIds.has(lead.id)) add(c, lead)
        else if (numberOnlyLeads.has(lead.id)) numberOnly(c, lead, ['altPhone', 'altPhoneKey'])
      }
    } else if (c === 'crm_customers') {
      for (const customer of customers) {
        if (bookedCustomers.has(customer.id)) { keep(`${c}/${customer.id}`, 'This customer has a booking, so the record is kept for finance.'); continue }
        const found = mine.get(customer.id) ?? []
        const identities = found.filter(applicant => applicant.name !== 'Erased').map(identityOf)
        if (identities.length) entries.push({ c, id: customer.id, f: ['applicants'], who: identities })
        // A number kept only in the lookup list.
        else if (!((customer.row.applicants ?? []) as Row[]).some(applicant => phoneKeyOf(applicant.phone) === who.phone)) numberOnly(c, customer, ['phones'])
      }
    } else if (c === 'crm_deals') {
      for (const deal of deals) if (bookedDeals.has(deal.id)) keep(`${c}/${deal.id}`, 'This deal has a booking, so it is kept for finance.'); else add(c, deal)
    } else {
      const found = rows.has(c) ? rows.get(c)!.filter(record => directly(c, record)) : [...await linked(db, c, spec.link!, [...leadIds]), ...merged.records.get(c) ?? []]
      // A partner's claim on a buyer who booked backs a commission.
      if (c === 'partner_registrations' && bookingIds.length) found.forEach(row => keep(`${c}/${row.id}`, "A partner's claim on a buyer who booked supports a commission."))
      else found.forEach(record => add(c, record))
    }
  }
  for (const { id, f } of merged.leads) {
    const at = entries.findIndex(entry => entry.c === 'crm_leads' && entry.id === id)
    const entry: Entry = { c: 'crm_leads', id, f: [...new Set([...entries[at]?.f ?? [], ...f])], part: true }
    if (at < 0) entries.push(entry)
    else entries[at] = entry
  }
  merged.unsure.forEach(record => keep(record, UNSURE))
  strangers.forEach(({ id }) => keep(`crm_leads/${id}`, MERGED_IN))
  const ofCustomer = new Set(customerIds)
  const ofDeal = new Set(dealIds)
  // A site note may give another of their numbers or emails than the one asked about.
  const reached = distinct([
    who,
    ...leads.filter(lead => leadIds.has(lead.id)).flatMap(lead => [{ email: emailOf(own(lead, 'email')), phone: phoneKeyOf(own(lead, 'phone')) }, { email: '', phone: phoneKeyOf(own(lead, 'altPhone')) }]),
    ...[...mine.values()].flat().map(applicant => ({ email: emailOf(applicant.email), phone: phoneKeyOf(applicant.phone) })),
  ])
  const written = mentions(reached)
  for (const collection of LEGAL) {
    for (const { id, row } of await scan(db, collection)) if (row.restricted !== true && (linkedTo(row, ofCustomer, ofDeal) || written(row))) keep(`${collection}/${id}`, LEGAL_KEPT)
  }
  // A full name counts too, except in a record tied to a lead, customer, booking or deal that is not theirs.
  const fullNames = [...leads.filter(lead => leadIds.has(lead.id)).map(lead => own(lead, 'name')), ...[...mine.values()].flat().map(applicant => applicant.name), ...deals.map(deal => personOn(ERASABLE.crm_deals, deal.row))].map(name => String(name ?? '')).filter(Boolean)
  const byName = wholeNames(fullNames)
  const theirIds = new Set([...leadIds, ...customerIds, ...dealIds, ...bookingIds])
  const namesThem = (row: Row) => {
    const tied = [row.leadId, row.customerId, row.bookingId, row.dealId].filter(Boolean)
    return written(row) || ((!tied.length || tied.some(id => theirIds.has(String(id)))) && byName(row))
  }
  for (const path of await siteMentions(db, namesThem)) keep(path, SITE_KEPT)
  // A vendor, or a vendor's contact person, found by the number or email.
  for (const { id, row } of await scan(db, 'crm_vendors')) {
    if (!matches(FIND_ONLY.crm_vendors, row, { phone: who.phone, email: who.email, name: '' })) continue
    keep(`crm_vendors/${id}`, VENDOR_KEPT)
    if ((await db.doc(`vendor_kyc/${id}`).get()).exists) keep(`vendor_kyc/${id}`, VENDOR_KEPT)
  }
  if (who.phone) {
    // Protects the partner's commission claim, so it stays; the number is in its id.
    if ((await db.doc(`partner_keys/phone-${who.phone}`).get()).exists) keep(`partner_keys/phone-${who.phone}`, "Protects a partner's commission claim. The number is part of its ID.")
    if ((await db.doc(`wa_bot_sessions/${who.phone}`).get()).exists) {
      if (someoneLeftOut) keep(`wa_bot_sessions/${who.phone}`, UNKNOWN_OWNER)
      else entries.push({ c: 'wa_bot_sessions', id: who.phone, f: ['all'], drop: true })
    }
  }
  // Consent history stays as evidence, without the contact details and proof text.
  for (const [field, value] of [['phoneKey', who.phone], ['email', who.email]]) {
    if (!value) continue
    for (const snap of (await db.collection('privacy_consents').where(field, '==', value).get()).docs) {
      if (someoneLeftOut) keep(`privacy_consents/${snap.id}`, UNKNOWN_OWNER)
      else if (!entries.some(entry => entry.c === 'privacy_consents' && entry.id === snap.id)) entries.push({ c: 'privacy_consents', id: snap.id, f: ['phoneKey', 'email', 'proof'] })
    }
  }
  // A customer is theirs when it came from their lead or they are its first applicant.
  const ownCustomers = customers.filter(({ id, row }) => leadIds.has(String(row.leadId ?? '')) || !!mine.get(id)?.includes(((row.applicants ?? []) as Row[])[0])).map(({ id }) => id)
  const ownDeals = deals.map(deal => deal.id)
  const missing = new Map([...mine].filter(([, found]) => found.length).map(([id, found]) => {
    const others = ((customers.find(customer => customer.id === id)!.row.applicants ?? []) as Row[]).filter(applicant => !found.includes(applicant)).map(applicant => missingName(applicant.name))
    return [id, found.map(applicant => missingName(applicant.name)).filter(name => name && name !== 'erased' && !others.includes(name))]
  }))
  const elsewhere = await keptElsewhere(db, { missing, who, names: fullNames, leads: leads.filter(lead => leadIds.has(lead.id)), applicants: [...mine.values()].flat(), bookings, leadIds, customerIds, dealIds, ownCustomers, ownDeals, erasing: entries, why })
  for (const [record, reason] of elsewhere.kept) keep(record, reason)
  entries.push(...elsewhere.cleared)
  // Nothing says which history such a merge brought, so it goes with the lead it is on now. A person has to accept that.
  const byId = new Map(leads.map(lead => [lead.id, lead]))
  const endOf = (lead: Found) => {
    const seen = new Set<string>()
    let at = lead
    while (!seen.has(at.id)) {
      seen.add(at.id)
      const next = byId.get(String(at.row.mergedInto ?? ''))
      if (!next) break
      at = next
    }
    return at.id
  }
  const mergedBefore = leads.filter(({ row }) => row.mergedInto && (!Array.isArray(row.movedRecords) || row.movedRecords.includes(EARLIER_UNKNOWN)))
    .filter(lead => endOf(lead) !== lead.id && leadIds.has(endOf(lead)))
    .map(({ id, row }) => {
      const name = personOn(ERASABLE.crm_leads, row)
      const at = millis(row.mergedAt)
      return { id, name: name === 'Erased' ? '' : name, on: Number.isNaN(at) ? '' : new Date(at).toISOString() }
    }).sort((a, b) => a.id.localeCompare(b.id))
  entries.sort((a, b) => `${a.c}/${a.id}`.localeCompare(`${b.c}/${b.id}`))
  const listed = capped(why, [...merged.unsure, ...Object.keys(elsewhere.running)])
  const running = Object.fromEntries(Object.entries(elsewhere.running).filter(([path]) => listed.why[path]))
  return { plan: { names: [...new Set(fullNames)], contacts: reached, entries, kept: Object.keys(listed.why).sort(), why: listed.why, more: listed.more, running, unresolved: [...merged.unsure].sort(), erasedIds: [...ownCustomers, ...ownDeals].sort(), leadIds: [...leadIds].sort(), customerIds, dealIds, bookingIds, mergedBefore }, people, include }
}

// Legal registers are evidence: an erase never changes them.
const VENDOR_KEPT = 'A tax and purchase record.'
const linkedTo = (row: Row, customers: Set<string>, deals: Set<string>) => valuesAt(row, 'links').some(value => {
  const link = (value ?? {}) as { kind?: string; id?: string }
  return (link.kind === 'customer' && customers.has(String(link.id))) || (link.kind === 'deal' && deals.has(String(link.id)))
})

// What site staff typed freely: listed and kept, never changed. One collection after another, a page at a time, keeping
// only the paths that match: thousands of records with their history do not fit in the function's memory.
const SITE = ['con_schedules', 'con_old_plans', 'con_snags', 'con_reports', 'con_drawings', 'con_inspections']
const SITE_KEPT = 'A site record is kept, with what was written in it. Check it by hand.'
const PAGE = 300
async function eachRecord(db: Firestore, name: string, visit: (id: string, row: Row) => void): Promise<void> {
  for (let after = ''; ;) {
    const ordered = db.collection(name).orderBy(FieldPath.documentId()).limit(PAGE)
    const page = (await (after ? ordered.startAfter(after) : ordered).get()).docs
    for (const snap of page) visit(snap.id, snap.data() as Row)
    if (page.length < PAGE) return
    after = page[page.length - 1].id
  }
}
async function siteMentions(db: Firestore, named: (row: Row) => boolean): Promise<string[]> {
  const found: string[] = []
  // Only a record the server moved history out of has any beside it (construction/store.ts marks it).
  const older: string[] = []
  for (const name of SITE) {
    await eachRecord(db, name, (id, row) => {
      if (named(row)) found.push(`${name}/${id}`)
      else if (row.olderHistory === true) older.push(`${name}/${id}`)
    })
  }
  for (let at = 0; at < older.length; at += 10) {
    await Promise.all(older.slice(at, at + 10).map(async path => {
      let hit = false
      await eachRecord(db, `${path}/history`, (_, row) => { hit ||= named(row) })
      if (hit) found.push(path)
    }))
  }
  return found
}

// Every legal hold reads the same, so a restricted record is never given away. said() is what a person is shown.
export const LEGAL_HOLD = 'a legal record blocks it'
export const said = (reasons: string[]) => reasons.map(why => (why === LEGAL_HOLD ? 'an admin needs to check this request first' : why)).join('; ')
export type LegalHit = { path: string; row: Row; open: boolean }

// Legal records that hold an erase: an open case linked to them, and whatever is restricted that is linked to them or names
// any of their numbers or emails, or their full name (it cannot be listed as kept without saying it exists).
export async function legalHits(db: Firestore, subjects: Subjects, who: Reached): Promise<LegalHit[]> {
  const customers = new Set(subjects.customerIds)
  const deals = new Set(subjects.dealIds)
  // A request stored before these were kept has neither.
  const written = mentions([who, ...subjects.contacts ?? []])
  const byName = wholeNames(subjects.names ?? [])
  const found = await Promise.all(LEGAL.map(async name => (await scan(db, name)).map(({ id, row }) => ({ path: `${name}/${id}`, row, open: name === 'legal_cases' && row.status !== 'closed' }))))
  return found.flat().flatMap(hit => {
    const { row, open } = hit
    if (((open || row.restricted === true) && linkedTo(row, customers, deals)) || (row.restricted === true && written(row))) return [hit]
    // A name alone may be a namesake's, so an admin's check is enough, open case or not.
    return row.restricted === true && byName(row) ? [{ ...hit, open: false }] : []
  })
}

// An open case holds until it is closed; anything else holds until an admin has checked it.
export const holds = (hit: LegalHit, checked: string[] = []) => hit.open || !checked.includes(hit.path)

// Why this person cannot be erased now. Read again at request, at approval and before writing.
export async function blockers(db: Firestore, subjects: Subjects, who: Reached, checked?: string[]): Promise<string[]> {
  const customers = new Set(subjects.customerIds)
  const deals = new Set(subjects.dealIds)
  const bookingIds = new Set(subjects.bookingIds)
  const reasons: string[] = []
  const bookings = [...await linked(db, 'crm_bookings', 'dealId', subjects.dealIds), ...await linked(db, 'crm_bookings', 'customerId', subjects.customerIds)]
  if (bookings.some(({ row }) => row.status !== 'cancelled' && row.archived !== true)) reasons.push('there is an open booking')
  bookings.forEach(booking => bookingIds.add(booking.id))
  const open = (await db.collection('crm_demands').where('status', '==', 'open').get()).docs.map(snap => snap.data() as Row)
  if (open.some(row => customers.has(String(row.customerId)) || bookingIds.has(String(row.bookingId)))) reasons.push('there is an unpaid demand')
  if ((await legalHits(db, subjects, who)).some(hit => holds(hit, checked))) reasons.push(LEGAL_HOLD)
  return reasons
}
