// What a person's merged-away leads left on the leads they were merged into, which may be someone else's. Pure.
import { EARLIER_UNKNOWN } from '../crm/mergeLib'
import { emailOf, ERASABLE, personalFields, personOn, phoneKeyOf } from './privacyLib'
import type { Found, Row } from './store'

export const UNSURE = 'This lead was merged with another person\'s or a second number, and this cannot be told apart. Check it by hand, or make a request for that lead\'s number too.'

const list = (value: unknown) => (Array.isArray(value) ? value as string[] : undefined)
const key = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ')
export const millis = (value: unknown): number => (value as { toDate?: () => Date } | undefined)?.toDate?.().getTime() ?? Date.parse(String(value ?? ''))
// filled: fields this person's lead put on the survivor. moved: records it brought. Both undefined for merges made before they were noted.
type Origin = { row: Row; filled?: string[]; moved?: string[]; since: number }
export type Survivor = { lead: Found; origins: Origin[] }

// Follows mergedInto from each of the person's leads to the end. A missing lead or a loop ends the walk.
export function survivorsOf(leads: Found[], mine: Set<string>): Survivor[] {
  const byId = new Map(leads.map(lead => [lead.id, lead]))
  const found = new Map<string, Survivor>()
  for (const start of leads.filter(lead => mine.has(lead.id))) {
    const seen = new Set([start.id])
    let filled = list(start.row.filledInto)
    for (let at = start; ;) {
      const next = byId.get(String(at.row.mergedInto ?? ''))
      if (!next || seen.has(next.id)) break
      seen.add(next.id)
      if (!mine.has(next.id)) {
        const survivor = found.get(next.id) ?? { lead: next, origins: [] }
        survivor.origins.push({ row: start.row, filled, moved: list(start.row.movedRecords), since: millis(start.row.mergedAt) })
        found.set(next.id, survivor)
      }
      // A value goes further only where the next merge filled it too.
      const further = next.row.mergedInto ? list(next.row.filledInto) : undefined
      if (further) filled = filled?.filter(field => further.includes(field))
      at = next
    }
  }
  return [...found.values()]
}

export type Identity = { names: string[]; emails: string[]; phones: string[]; same: boolean }
export function identityOn({ lead, origins }: Survivor, asked: { phone: string; email: string }): Identity {
  const unique = (values: string[]) => [...new Set(values.filter(Boolean))]
  const names = unique(origins.map(origin => key(personOn(ERASABLE.crm_leads, origin.row))))
  const own = key(personOn(ERASABLE.crm_leads, lead.row))
  return {
    names,
    emails: unique([asked.email, ...origins.map(origin => emailOf(origin.row.email))]),
    phones: unique([asked.phone, ...origins.flatMap(origin => [phoneKeyOf(origin.row.phone), phoneKeyOf(origin.row.altPhone)])]),
    // The same name, or none: it may well be this person, and nothing here says so.
    same: !own || names.includes(own),
  }
}

const KEYS: Record<string, string> = { phone: 'phoneKey', altPhone: 'altPhoneKey', email: 'emailKey' }
// The survivor's own fields: which are certainly this person's, and whether any could be either's.
export function leadShare(survivor: Survivor, who: Identity): { fields: string[]; unsure: boolean } {
  const { row } = survivor.lead
  const held = personalFields(ERASABLE.crm_leads, row).filter(field => !Object.values(KEYS).includes(field))
  const equal = (origin: Origin, field: string) => JSON.stringify(origin.row[field]) === JSON.stringify(row[field])
  const fields = held.filter(field => ((field === 'phone' || field === 'altPhone') && who.phones.includes(phoneKeyOf(row[field])))
    || (field === 'email' && who.emails.includes(emailOf(row[field])))
    || survivor.origins.some(origin => !!origin.filled?.includes(field) && equal(origin, field)))
  const unsure = held.some(field => !fields.includes(field) && (who.same || survivor.origins.some(origin => !origin.filled && equal(origin, field))))
  return { fields: [...fields, ...fields.map(field => KEYS[field]).filter(field => field && row[field])], unsure }
}

// A visit, task, deal or activity now on the survivor: whose it is.
export function recordShare(c: string, record: Found, survivor: Survivor, who: Identity): 'mine' | 'theirs' | 'unsure' {
  if (survivor.origins.some(origin => origin.moved?.includes(`${c}/${record.id}`))) return 'mine'
  const words = personalFields(ERASABLE[c], record.row).map(field => JSON.stringify(record.row[field])).join(' ').toLowerCase()
  const digits = words.replace(/(?<=\d)[\s\-().]+(?=\d)/g, '')
  const other = key(personOn(ERASABLE.crm_leads, survivor.lead.row))
  if (who.phones.some(phone => digits.includes(phone)) || who.emails.some(email => words.includes(email)) || (!who.same && who.names.some(name => name.length >= 5 && words.includes(name)))) {
    return !who.same && words.includes(other) ? 'unsure' : 'mine'
  }
  if (who.same) return 'unsure'
  // Merges noted what they moved, so the rest is the survivor's. Before that, only what was made after the merge surely is.
  const made = millis(record.row.at ?? record.row.created)
  return survivor.origins.every(origin => (origin.moved && !origin.moved.includes(EARLIER_UNKNOWN)) || made > origin.since) ? 'theirs' : 'unsure'
}
