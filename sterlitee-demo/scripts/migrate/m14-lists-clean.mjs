// M14: cleans the City and CP company (partner) values on leads and adds the canonical items to the admin lists.
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs).
//  - input/city-map.csv and input/cp-map.csv (raw,canonical) are the approved maps. Without one, that map is not applied and a
//    suggestion file (city-map.suggested.csv / cp-map.suggested.csv) is written for the admin to review and rename.
//  - Mapped values are rewritten; values not in the map are left as they are (counted); blank stays blank.
//  - Canonical items are added to lists.cities / lists.channelPartners, case-insensitive, no duplicates.
// Reports hold counts only: partner values can be personal.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PROJECT_ID, createClient, runMigration, toFields } from './lib.mjs'
import { cityMapCsv, parseCityMap, suggestCities } from './m1-leads-clean.mjs'

export const ID = 'm14-lists-clean'
export const BY = 'system:m14'
const HERE = dirname(fileURLToPath(import.meta.url))
const INPUT = join(HERE, 'input')
export const FILES = {
  cityMap: join(INPUT, 'city-map.csv'), citySuggested: join(INPUT, 'city-map.suggested.csv'),
  cpMap: join(INPUT, 'cp-map.csv'), cpSuggested: join(INPUT, 'cp-map.suggested.csv'),
}
const text = value => (typeof value === 'string' ? value.trim() : '')
const clean = value => text(value).replace(/\s+/g, ' ')
const EMAIL = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/
const SUFFIX = new Set(['pvt', 'ltd', 'private', 'limited', 'realtors', 'realtor'])

const patch = (path, data) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) },
  updateMask: { fieldPaths: Object.keys(data) },
})
const itemId = (prefix, label) => `${prefix}-${createHash('sha1').update(label.toLowerCase()).digest('hex').slice(0, 8)}`

// An email-looking value stands for its domain's company name.
const PERSONAL_MAIL = new Set(['gmail', 'googlemail', 'yahoo', 'outlook', 'hotmail', 'rediffmail', 'icloud'])
const isPersonalMail = raw => { const match = EMAIL.exec(text(raw)); return Boolean(match) && PERSONAL_MAIL.has(match[1].toLowerCase().split('.')[0]) }
// A personal-mail address says nothing about a company, so it stands for itself.
const companyOf = raw => {
  const match = EMAIL.exec(text(raw))
  if (!match || isPersonalMail(raw)) return clean(raw)
  const labels = match[1].toLowerCase().split('.')
  return labels.length > 2 ? labels[labels.length - 3] : labels[0]
}
export const cpKey = raw => companyOf(raw).toLowerCase().split(/[^a-z0-9]+/).filter(word => word && !SUFFIX.has(word)).join('')

/** One row per distinct raw partner value: { raw, count, suggested }. Canonical = most common plain spelling of the key group. */
export function suggestPartners(values) {
  const counts = new Map()
  for (const value of values) { const raw = clean(value); if (raw) counts.set(raw, (counts.get(raw) ?? 0) + 1) }
  const groups = new Map()
  for (const [raw, count] of counts) {
    const key = cpKey(raw) || raw.toLowerCase()
    groups.set(key, [...(groups.get(key) ?? []), { raw, count, email: EMAIL.test(raw) && !isPersonalMail(raw) }])
  }
  const canonical = group => {
    const plain = group.filter(item => !item.email)
    const best = (plain.length ? plain : group).slice().sort((a, b) => b.count - a.count || a.raw.localeCompare(b.raw))[0]
    if (!best.email) return best.raw
    const company = companyOf(best.raw)
    return company.charAt(0).toUpperCase() + company.slice(1)
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([raw, count]) => ({ raw, count, suggested: canonical(groups.get(cpKey(raw) || raw.toLowerCase())) }))
}

function mapField(leads, field, map, report, resolve) {
  const set = []
  const distinct = new Set()
  report.leadsWithValue = 0
  for (const lead of leads) {
    const value = text(lead.data[field])
    if (!value) continue
    report.leadsWithValue += 1
    distinct.add(value)
    if (!map) continue
    const canonical = map[value] ?? map[clean(value)]
    if (!canonical) { report.unlistedLeads += 1; continue }
    const label = resolve(canonical)
    if (label !== lead.data[field]) set.push({ id: lead.id, to: label })
  }
  report.distinctValues = distinct.size
  return set
}

function addItems(current, labels, prefix) {
  const have = new Set(current.map(item => text(item.label).toLowerCase()))
  const added = []
  for (const label of labels) {
    if (!label || have.has(label.toLowerCase())) continue
    have.add(label.toLowerCase())
    added.push({ id: itemId(prefix, label), label, active: true })
  }
  return added
}

/** Pure. data = { leads, crmSettings, lists: { cities, channelPartners } }; maps are { raw: canonical } objects or null (not approved). */
export function buildPlan({ leads, crmSettings, lists }, { cityMap = null, cpMap = null } = {}, now = new Date()) {
  const writes = []
  const blank = () => ({ approved: false, leadsWithValue: 0, distinctValues: 0, changed: 0, unlistedLeads: 0, itemsAdded: 0 })
  const report = { city: blank(), partner: blank() }
  const suggestions = {
    cities: cityMap ? null : suggestCities(leads.map(lead => lead.data.city)),
    partners: cpMap ? null : suggestPartners(leads.map(lead => lead.data.partner)),
  }
  const plans = [['city', 'city', cityMap, 'cities', 'c'], ['partner', 'partner', cpMap, 'channelPartners', 'cp']]
  const nextLists = { ...(crmSettings?.doc?.lists ?? {}) }
  let listsChanged = false
  for (const [name, field, map, listName, prefix] of plans) {
    const section = report[name]
    section.approved = Boolean(map)
    // The label on the lead is the one the list holds: an existing item case-insensitively, else the first spelling seen.
    const labels = new Map((lists[listName] ?? []).map(item => [text(item.label).toLowerCase(), text(item.label)]))
    const existing = new Set(labels.keys())
    if (map) for (const value of Object.values(map)) if (clean(value) && !labels.has(clean(value).toLowerCase())) labels.set(clean(value).toLowerCase(), clean(value))
    const resolve = canonical => labels.get(clean(canonical).toLowerCase()) ?? clean(canonical)
    const changes = mapField(leads, field, map, section, resolve)
    if (!map) continue
    section.changed = changes.length
    for (const change of changes) writes.push(patch(`crm_leads/${change.id}`, { [field]: change.to, updatedBy: BY }))
    const added = addItems(lists[listName] ?? [], [...labels].filter(([key]) => !existing.has(key)).map(([, label]) => label), prefix)
    section.itemsAdded = added.length
    if (added.length) { nextLists[listName] = [...(lists[listName] ?? []), ...added]; listsChanged = true }
  }
  if (listsChanged) writes.push(patch('shared_documents/crm_settings', { doc: { ...(crmSettings?.doc ?? {}), lists: nextLists }, updatedAt: now.getTime(), updatedBy: BY }))
  return { report, writes, suggestions }
}

export const cpMapCsv = cityMapCsv

function listsOf(settings) {
  const require = createRequire(import.meta.url)
  const { sanitizeLists } = require(join(HERE, '..', '..', 'functions', 'lib', 'crm', 'listsLib.js'))
  return sanitizeLists(settings?.doc?.lists)
}

async function main(argv) {
  let written = []
  const result = await runMigration(ID, argv, async client => {
    const [leads, crmSettings] = await Promise.all([client.list('crm_leads', ['city', 'partner']), client.get('shared_documents/crm_settings')])
    const cityMap = existsSync(FILES.cityMap) ? parseCityMap(readFileSync(FILES.cityMap, 'utf8')) : null
    const cpMap = existsSync(FILES.cpMap) ? parseCityMap(readFileSync(FILES.cpMap, 'utf8')) : null
    const plan = buildPlan({ leads, crmSettings, lists: listsOf(crmSettings) }, { cityMap, cpMap })
    // Suggestions are regenerated on every dry run for each map that is not approved yet.
    if (!argv.includes('--apply')) {
      mkdirSync(INPUT, { recursive: true })
      if (plan.suggestions.cities) { writeFileSync(FILES.citySuggested, cityMapCsv(plan.suggestions.cities)); written.push('city-map.suggested.csv') }
      if (plan.suggestions.partners) { writeFileSync(FILES.cpSuggested, cpMapCsv(plan.suggestions.partners)); written.push('cp-map.suggested.csv') }
    }
    return { report: { ...plan.report, suggestionsWritten: written }, writes: plan.writes }
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`city: ${JSON.stringify(report.city)}`)
  console.log(`partner: ${JSON.stringify(report.partner)}`)
  if (written.length) console.log(`suggestions written: ${written.join(', ')} (review, rename to city-map.csv / cp-map.csv)`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
