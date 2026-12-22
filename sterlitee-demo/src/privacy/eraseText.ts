export type EraseRecord = { collection: string; id: string; fields: string[]; name: string; numberOnly?: boolean }

// Heading, one, many.
const KINDS: Record<string, [string, string, string]> = {
  crm_leads: ['Leads', 'lead', 'leads'], crm_customers: ['Customers', 'customer', 'customers'], crm_deals: ['Deals', 'deal', 'deals'], crm_bookings: ['Bookings', 'booking', 'bookings'],
  crm_receipts: ['Receipts', 'receipt', 'receipts'], crm_demands: ['Payment demands', 'payment demand', 'payment demands'], crm_channel_partners: ['Channel partners', 'channel partner', 'channel partners'], crm_partners: ['Partners', 'partner', 'partners'],
  crm_commission_partners: ['Commission partners', 'commission partner', 'commission partners'], crm_service_requests: ['Service requests', 'service request', 'service requests'], crm_vendors: ['Vendors', 'vendor', 'vendors'], crm_visits: ['Site visits', 'site visit', 'site visits'], crm_tasks: ['Tasks', 'task', 'tasks'],
  lead_activities: ['Lead history', 'history entry', 'history entries'], notifications: ['Notifications', 'notification', 'notifications'], crm_calls: ['Calls', 'call', 'calls'],
  wa_messages: ['WhatsApp messages', 'WhatsApp message', 'WhatsApp messages'], wa_outbox: ['Queued WhatsApp', 'queued WhatsApp', 'queued WhatsApps'], mail_outbox: ['Queued email', 'queued email', 'queued emails'],
  gre_checkins: ['Front desk visits', 'front desk visit', 'front desk visits'], partner_registrations: ['Partner registrations', 'partner registration', 'partner registrations'],
  partner_keys: ['Partner claims', 'partner claim', 'partner claims'], meta_leads: ['Meta ad leads', 'Meta ad lead', 'Meta ad leads'], questionnaire_responses: ['Questionnaires', 'questionnaire', 'questionnaires'],
  task_recurrences: ['Repeating tasks, stopped', 'repeating task', 'repeating tasks'],
  'crm_deals/negotiations': ['Negotiation notes', 'negotiation note', 'negotiation notes'],
  legal_docs: ['Legal documents', 'legal document', 'legal documents'], legal_cases: ['Court cases', 'court case', 'court cases'], legal_obligations: ['Legal obligations', 'legal obligation', 'legal obligations'],
  wa_bot_sessions: ['WhatsApp bot chats', 'WhatsApp bot chat', 'WhatsApp bot chats'], privacy_consents: ['Consent history', 'consent record', 'consent records'],
}
// A kind with no entry is still said in words.
const kind = (path: string): [string, string, string] => {
  // A record under another is "parent/id/child"; its kind is the two names.
  const collection = path.replace(/\/[^/]+\//, '/')
  if (KINDS[collection]) return KINDS[collection]
  const words = collection.replace(/^crm_/, '').replace(/_/g, ' ')
  return [words.charAt(0).toUpperCase() + words.slice(1), `${words} record`, `${words} records`]
}
export const kindOf = (collection: string) => kind(collection)[0]

const listed = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts.join(''))

// The list as the server gave it. version is what an approval has to carry back.
export type EraseList = { records: EraseRecord[]; looked: string; kept: string[]; mergedBefore?: { id: string; name: string; on: string }[]; version?: string }

// What a confirm box says: who, how much, and that it is final.
export function confirmSentence({ records, looked, kept, mergedBefore }: EraseList, shown: (name: string) => string): string {
  // Only a record whose name is being erased says whose it is; a survivor of a merge keeps another person's.
  const named = records.filter(record => record.name && record.name !== 'Erased' && record.fields.includes('name'))
  const names = [...new Map(named.map(record => [record.name.trim().toLowerCase(), shown(record.name)])).values()]
  const counts = new Map<string, number>()
  for (const record of records) counts.set(record.collection, (counts.get(record.collection) ?? 0) + 1)
  const what = listed([...counts].map(([collection, count]) => `${count} ${kind(collection)[count === 1 ? 1 : 2]}`))
  const earlier = mergedBefore?.length ?? 0
  const merged = earlier ? ` So will the history of ${earlier} ${earlier === 1 ? 'lead' : 'leads'} merged in earlier.` : ''
  const stays = kept.length ? ` ${kept.length} ${kept.length === 1 ? 'record is' : 'records are'} kept.` : ''
  return `${[listed(names), looked].filter(Boolean).join(', ')}: ${what} will be erased.${merged}${stays} This cannot be undone.`
}

// Merges made before the CRM noted what they brought: their history cannot be told apart from the lead's own.
export function mergedSentence(merged: { name: string; on: string }[]): string {
  const day = (on: string) => (on ? new Date(on).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }) : 'date not known')
  const count = merged.length === 1 ? '1 lead was' : `${merged.length} leads were`
  return `${count} merged into this person's lead before merges noted what they brought: ${merged.map(lead => `${lead.name || 'name not known'} (${day(lead.on)})`).join(', ')}. Their history will be erased too, and this cannot be undone.`
}

// These ids hold the phone number itself, so they are counted but never shown.
const NUMBERED = new Set(['partner_keys', 'wa_bot_sessions', 'wa_optouts'])

const FIELDS: Record<string, string> = {
  phoneKey: 'phone', altPhone: 'alternate phone', altPhoneKey: 'alternate phone', emailKey: 'email', custom: 'extra fields', lossReason: 'reason lost',
  pan: 'PAN', lead: 'name', body: 'message text', meta: 'details', context: 'details', customerNumber: 'customer number', recordingUrl: 'call recording link',
  to: 'sent to', from: 'sent from', interactive: 'message buttons', template: 'template values', altMobile: 'alternate mobile', photoPath: 'photo',
  customerName: 'customer name', respondent: 'respondent details', applicants: 'applicant details',
}
// Stored field codes in words, each said once.
export const fieldWords = (fields: string[]) => [...new Set(fields.map(field => FIELDS[field] ?? field.replace(/([A-Z])/g, ' $1').toLowerCase()))].join(', ')

// The server lists what stays as "collection/id", with a plain reason for each. Grouped by kind and reason.
export function keptGroups(kept: string[], reasons: Record<string, string> = {}, more: { collection: string; why: string; count: number }[] = []) {
  const found = new Map<string, { collection: string; why: string; ids: string[] }>()
  for (const path of kept) {
    const [collection, id] = path.split('/')
    const why = reasons[path] ?? ''
    const group = found.get(`${collection} ${why}`) ?? { collection, why, ids: [] }
    group.ids.push(id)
    found.set(`${collection} ${why}`, group)
  }
  // Past a few hundred records the server counts instead of naming.
  const rest = new Map(more.map(group => [`${group.collection} ${group.why}`, group]))
  for (const [key, { collection, why }] of rest) if (!found.has(key)) found.set(key, { collection, why, ids: [] })
  return [...found].map(([key, { collection, why, ids }]) => ({ label: kindOf(collection), why, count: ids.length + (rest.get(key)?.count ?? 0), ids: NUMBERED.has(collection) ? [] : ids, ...(rest.has(key) ? { rest: rest.get(key)!.count } : {}) }))
}

export function recordGroups(records: EraseRecord[]) {
  const found = new Map<string, EraseRecord[]>()
  for (const record of records) found.set(record.collection, [...(found.get(record.collection) ?? []), record])
  return [...found].map(([collection, rows]) => ({ collection, label: kindOf(collection), rows: rows.map(row => (NUMBERED.has(collection) ? { ...row, id: '' } : row)) }))
}
