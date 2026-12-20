// Read-only lead quality report: finds duplicates, missing phones, typo email domains and junk names.
// Writes ids + rule to scripts/migrate/reports/ as CSV; stdout shows counts only (no names, phones or emails). Never writes to Firestore.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TYPO_DOMAINS = /^(gamil|gmial|gmai|gnail|gmil|gmaill|yaho[a-z]*|yahooo|hotmal|hotmial|outlok|outloook)\.(com|co|in)$/
const REAL_DOMAINS = new Set(['yahoo.com', 'yahoo.in', 'yahoo.co.in'])

const text = value => (typeof value === 'string' ? value.trim() : '')
const phoneKeyOf = lead => text(lead.phoneKey) || text(lead.phone).replace(/\D/g, '').slice(-10)
const nameKeyOf = lead => text(lead.name).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export const isTypoEmail = email => {
  const [, domain = ''] = text(email).toLowerCase().split('@')
  if (!domain || REAL_DOMAINS.has(domain)) return false
  return TYPO_DOMAINS.test(domain) || domain === 'gmail.co' || domain === 'gmail.con' || domain === 'gmail.cm'
}

export const isJunkName = name => {
  const value = text(name)
  return value !== '' && (/\p{Extended_Pictographic}/u.test(value) || !/\p{L}[\p{L}\p{M}]/u.test(value) || /^[\d\s\-+().]+$/.test(value))
}

const groups = (leads, keyOf) => {
  const map = new Map()
  for (const lead of leads) {
    const key = keyOf(lead)
    if (key) map.set(key, [...(map.get(key) ?? []), lead])
  }
  return [...map.values()].filter(group => group.length > 1)
}

// Rows of { rule, id }; a lead can appear under several rules.
export function leadQuality(leads) {
  const live = leads.filter(lead => lead.archived !== true && lead.archived !== 1)
  const out = []
  const add = (rule, items) => items.forEach(lead => out.push({ rule, id: lead.id }))
  groups(live, phoneKeyOf).forEach(group => add('same_phone', group))
  groups(live, lead => text(lead.email).toLowerCase()).forEach(group => add('same_email', group))
  groups(live, nameKeyOf).filter(group => group.some(lead => !phoneKeyOf(lead))).forEach(group => add('same_name_no_phone', group))
  add('no_phone', live.filter(lead => !phoneKeyOf(lead)))
  add('typo_email', live.filter(lead => isTypoEmail(lead.email)))
  add('junk_name', live.filter(lead => isJunkName(lead.name)))
  return out
}

export const toCsv = rows => ['rule,id', ...rows.map(row => `${row.rule},${row.id}`)].join('\n') + '\n'
export const counts = rows => rows.reduce((sum, row) => ({ ...sum, [row.rule]: (sum[row.rule] ?? 0) + 1 }), {})

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { createClient } = await import('../migrate/lib.mjs')
  const leads = (await createClient().list('crm_leads', ['name', 'phone', 'phoneKey', 'email', 'archived'])).map(item => ({ ...item.data, id: item.id }))
  const rows = leadQuality(leads)
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrate', 'reports')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `lead-quality-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`)
  writeFileSync(file, toCsv(rows))
  console.log(JSON.stringify({ leads: leads.length, ...counts(rows), file }))
}
