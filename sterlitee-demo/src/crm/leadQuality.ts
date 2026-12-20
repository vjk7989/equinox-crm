// Data-quality rules for leads; a TypeScript port of scripts/report/lead-quality.mjs (keep the two in step).
type Row = Record<string, any>

export type QualityRule = 'same_phone' | 'same_email' | 'same_name_no_phone' | 'no_phone' | 'typo_email' | 'junk_name'
export const QUALITY_RULE_LABELS: Record<QualityRule, string> = {
  same_phone: 'Same phone', same_email: 'Same email', same_name_no_phone: 'Same name, no phone', no_phone: 'No phone', typo_email: 'Typo in email', junk_name: 'Junk name',
}

const TYPO_DOMAINS = /^(gamil|gmial|gmai|gnail|gmil|gmaill|yaho[a-z]*|yahooo|hotmal|hotmial|outlok|outloook)\.(com|co|in)$/
const REAL_DOMAINS = new Set(['yahoo.com', 'yahoo.in', 'yahoo.co.in'])

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
export const phoneKeyOf = (lead: Row) => text(lead.phoneKey) || text(lead.phone).replace(/\D/g, '').slice(-10)
const nameKeyOf = (lead: Row) => text(lead.name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function isTypoEmail(email: unknown): boolean {
  const [, domain = ''] = text(email).toLowerCase().split('@')
  if (!domain || REAL_DOMAINS.has(domain)) return false
  return TYPO_DOMAINS.test(domain) || domain === 'gmail.co' || domain === 'gmail.con' || domain === 'gmail.cm'
}

export function isJunkName(name: unknown): boolean {
  const value = text(name)
  return value !== '' && (/\p{Extended_Pictographic}/u.test(value) || !/\p{L}[\p{L}\p{M}]/u.test(value) || /^[\d\s\-+().]+$/.test(value))
}

const groups = (leads: Row[], keyOf: (lead: Row) => string): Row[][] => {
  const map = new Map<string, Row[]>()
  for (const lead of leads) {
    const key = keyOf(lead)
    if (key) map.set(key, [...(map.get(key) ?? []), lead])
  }
  return [...map.values()].filter(group => group.length > 1)
}

// Rows of { rule, id }; a lead can appear under several rules. Archived leads are ignored.
export function leadQuality(leads: Row[]): { rule: QualityRule; id: string }[] {
  const live = leads.filter(lead => lead.archived !== true && lead.archived !== 1)
  const out: { rule: QualityRule; id: string }[] = []
  const add = (rule: QualityRule, items: Row[]) => items.forEach(lead => out.push({ rule, id: String(lead.id) }))
  groups(live, phoneKeyOf).forEach(group => add('same_phone', group))
  groups(live, lead => text(lead.email).toLowerCase()).forEach(group => add('same_email', group))
  groups(live, nameKeyOf).filter(group => group.some(lead => !phoneKeyOf(lead))).forEach(group => add('same_name_no_phone', group))
  add('no_phone', live.filter(lead => !phoneKeyOf(lead)))
  add('typo_email', live.filter(lead => isTypoEmail(lead.email)))
  add('junk_name', live.filter(lead => isJunkName(lead.name)))
  return out
}

export const dataIssueLeadIds = (leads: Row[]): Set<string> => new Set(leadQuality(leads).map(row => row.id))

// Rules per lead id, for showing why a lead is on the Data issues view.
export function issuesByLead(leads: Row[]): Map<string, QualityRule[]> {
  const map = new Map<string, QualityRule[]>()
  for (const { rule, id } of leadQuality(leads)) map.set(id, [...(map.get(id) ?? []), rule])
  return map
}
