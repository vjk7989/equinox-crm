// M1: cleans crm_leads. Dry-run by default.
//  - config 'undefined' / 'null' (text) -> ''
//  - budget 0 / '0' -> field removed; a non-zero budget fills an empty budgetRange with the matching bucket
//  - city -> canonical spelling from input/city-map.csv (raw,canonical). Without that file the dry-run lists every raw value with a
//    suggestion and writes input/city-map.suggested.csv for approval (copy to city-map.csv after editing).
//  - created in the future or before 2024-01-01 -> earliest lead_activities time for the lead, else reported only
//  - bad phones are reported only; --clear-bad-phones blanks them (never invents a number) and leaves a timeline note
//  - --use-suggested applies city-map.suggested.csv when there is no city-map.csv, and adds each canonical city to crm_settings lists.cities
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PROJECT_ID, createClient, runMigration, setWrite, toFields } from './lib.mjs'
import { parseCsv } from './m3-units-deals.mjs'

export const ID = 'm1-leads-clean'
const HERE = dirname(fileURLToPath(import.meta.url))
const INPUT = join(HERE, 'input')
export const CITY_MAP = join(INPUT, 'city-map.csv')
export const CITY_SUGGESTED = join(INPUT, 'city-map.suggested.csv')
const MIN_CREATED = new Date('2024-01-01T00:00:00Z')
const text = value => (typeof value === 'string' ? value.trim() : '')

// Fields to set plus fields to delete: REST needs both in the update mask, with deleted ones absent from the body.
const patchWrite = (path, set, remove = []) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(set) },
  updateMask: { fieldPaths: [...Object.keys(set), ...remove] },
})

// Upper bounds in rupees for the default budget buckets, in list order. Custom lists are not guessed at.
const DEFAULT_BUDGET_IDS = ['Under ₹50L', '₹50L–1Cr', '₹1–1.5Cr', '₹1.5–2Cr', '₹2Cr+']
const BOUNDS = [5_000_000, 10_000_000, 15_000_000, 20_000_000, Infinity]
export function budgetBucket(amount, budgetRangeIds) {
  if (!(amount > 0) || budgetRangeIds.length !== DEFAULT_BUDGET_IDS.length || DEFAULT_BUDGET_IDS.some((id, index) => budgetRangeIds[index] !== id)) return ''
  return DEFAULT_BUDGET_IDS[BOUNDS.findIndex(bound => amount < bound)]
}

const cityKey = raw => raw.toLowerCase().replace(/[^a-z0-9]/g, '')
const ELECTRONIC_CITY = /^(e|electronics?)(city|cityphase.*|cty)?$/
export function suggestCity(raw, group) {
  const key = cityKey(raw)
  if (ELECTRONIC_CITY.test(key) && key !== 'e' && key !== 'electronic' && key !== 'electronics') return 'Electronic City'
  // Case and spacing variants collapse to the most common spelling among them.
  return group.slice().sort((a, b) => b.count - a.count || a.raw.localeCompare(b.raw))[0].raw.replace(/\s+/g, ' ')
}

export function suggestCities(values) {
  const counts = new Map()
  for (const value of values) { const raw = text(value); if (raw) counts.set(raw, (counts.get(raw) ?? 0) + 1) }
  const groups = new Map()
  for (const [raw, count] of counts) groups.set(cityKey(raw), [...(groups.get(cityKey(raw)) ?? []), { raw, count }])
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([raw, count]) => ({ raw, count, suggested: suggestCity(raw, groups.get(cityKey(raw))) }))
}

// A cell that starts with = + - @ (or tab / CR) would run as a spreadsheet formula, so it is written with a leading apostrophe and read back without it.
const FORMULA_START = /^[=+\-@\t\r]/
const safeCell = value => (FORMULA_START.test(value) ? `'${value}` : value)
const unsafeCell = value => (/^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value)
export const parseCityMap = content => Object.fromEntries(parseCsv(content).filter(row => row.raw && row.canonical).map(row => [unsafeCell(row.raw), unsafeCell(row.canonical)]))
export const cityMapCsv = suggestions => ['raw,canonical', ...suggestions.map(item => `"${safeCell(item.raw).replace(/"/g, '""')}","${safeCell(item.suggested).replace(/"/g, '""')}"`)].join('\n') + '\n'

const validDate = value => { const time = typeof value === 'string' ? Date.parse(value) : NaN; return Number.isNaN(time) ? null : new Date(time) }

// Deterministic custom list id (matches the app's c-xxxx format), so a rerun does not add the city twice.
const cityId = label => 'c-' + createHash('sha1').update(label.toLowerCase()).digest('hex').slice(0, 8)

/**
 * Pure planner. data = { leads, activities } as {id, data}; options = { budgetRangeIds, cityMap (object|null), now,
 * useSuggested, clearBadPhones, citySettings: { doc, cities } | null } where doc is the stored crm_settings {doc} and cities the current list items.
 */
export function buildPlan(data, { budgetRangeIds, cityMap = null, now = new Date(), useSuggested = false, clearBadPhones = false, citySettings = null }) {
  const report = { configFixed: [], budgetRemoved: [], budgetBucketed: [], citiesChanged: [], citySuggestions: [], createdFixed: [], createdUnfixable: [], badPhones: [] }
  const writes = []
  const earliest = new Map()
  for (const activity of data.activities) {
    const at = validDate(activity.data.at)
    if (!at || at < MIN_CREATED || at > now) continue
    const known = earliest.get(activity.data.lead_id)
    if (!known || at < known) earliest.set(activity.data.lead_id, at)
  }
  if (!cityMap) report.citySuggestions = suggestCities(data.leads.map(lead => lead.data.city))
  if (!cityMap && useSuggested) cityMap = Object.fromEntries(report.citySuggestions.filter(item => item.raw !== item.suggested).map(item => [item.raw, item.suggested]))
  report.citiesAddedToList = []

  for (const lead of data.leads) {
    const set = {}
    const remove = []
    const config = text(lead.data.config)
    if (['undefined', 'null'].includes(config.toLowerCase())) { set.config = ''; report.configFixed.push(lead.id) }

    const budget = lead.data.budget
    if (budget !== undefined && budget !== null && budget !== '') {
      const amount = Number(budget)
      if (amount === 0) { remove.push('budget'); report.budgetRemoved.push(lead.id) }
      else if (amount > 0 && !text(lead.data.budgetRange)) {
        const bucket = budgetBucket(amount, budgetRangeIds)
        if (bucket) { set.budgetRange = bucket; report.budgetBucketed.push({ id: lead.id, budget: amount, budgetRange: bucket }) }
      }
    }

    const city = text(lead.data.city)
    const canonical = cityMap?.[city]
    if (canonical && canonical !== lead.data.city) { set.city = canonical; report.citiesChanged.push({ id: lead.id, from: lead.data.city, to: canonical }) }

    const created = validDate(lead.data.created)
    if (created && (created > now || created < MIN_CREATED)) {
      const fix = earliest.get(lead.id)
      if (fix) { set.created = fix; report.createdFixed.push({ id: lead.id, from: lead.data.created, to: fix.toISOString() }) }
      else report.createdUnfixable.push({ id: lead.id, created: lead.data.created })
    }

    const phone = text(lead.data.phone)
    if (phone && !/^\d{10}$/.test(phone)) {
      report.badPhones.push({ id: lead.id, name: text(lead.data.name), phone })
      if (clearBadPhones) {
        set.phone = ''
        set.phoneKey = ''
        writes.push(setWrite(`lead_activities/m1-phone-${lead.id}`, { lead_id: lead.id, at: now.toISOString(), kind: 'system', author_email: 'migration@sterlitee.com', author_name: 'Migration', body: `Phone needs correction (was ${phone})`, meta: { migration: ID }, edited_at: null }))
      }
    }

    if (Object.keys(set).length || remove.length) writes.push(patchWrite(`crm_leads/${lead.id}`, set, remove))
  }

  if (citySettings && cityMap) {
    const have = new Set(citySettings.cities.map(item => text(item.label).toLowerCase()))
    const wanted = [...new Set([...report.citiesChanged.map(item => item.to), ...Object.values(cityMap)])].filter(label => label && !have.has(label.toLowerCase()))
    if (wanted.length) {
      const added = wanted.map(label => ({ id: cityId(label), label, active: true }))
      const stored = citySettings.doc?.doc ?? {}
      writes.push(patchWrite('shared_documents/crm_settings', { doc: { ...stored, lists: { ...(stored.lists ?? {}), cities: [...citySettings.cities, ...added] } } }))
      report.citiesAddedToList = wanted
    }
  }
  return { report, writes }
}

function listsOf(settings) {
  const require = createRequire(import.meta.url)
  const { sanitizeLists } = require(join(HERE, '..', '..', 'functions', 'lib', 'crm', 'listsLib.js'))
  return sanitizeLists(settings?.doc?.lists)
}

async function main(args) {
  const own = new Set(['--use-suggested', '--clear-bad-phones'])
  const argv = args.filter(arg => !own.has(arg))
  let suggestionsFile = ''
  const result = await runMigration(ID, argv, async client => {
    const [leads, activities, settings] = await Promise.all([client.list('crm_leads'), client.list('lead_activities', ['lead_id', 'at']), client.get('shared_documents/crm_settings')])
    const cityMap = existsSync(CITY_MAP) ? parseCityMap(readFileSync(CITY_MAP, 'utf8')) : null
    const lists = listsOf(settings)
    const plan = buildPlan({ leads, activities }, { budgetRangeIds: lists.budgetRanges.map(item => item.id), cityMap, useSuggested: args.includes('--use-suggested'), clearBadPhones: args.includes('--clear-bad-phones'), citySettings: settings ? { doc: settings, cities: lists.cities } : null })
    if (!cityMap) {
      mkdirSync(INPUT, { recursive: true })
      writeFileSync(CITY_SUGGESTED, cityMapCsv(plan.report.citySuggestions))
      suggestionsFile = CITY_SUGGESTED
    }
    return plan
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`config fixed: ${report.configFixed.length}, budget removed: ${report.budgetRemoved.length}, bucketed: ${report.budgetBucketed.length}, cities changed: ${report.citiesChanged.length}, created fixed: ${report.createdFixed.length}, created unfixable: ${report.createdUnfixable.length}, bad phones: ${report.badPhones.length}`)
  if (suggestionsFile) console.log(`no city-map.csv: ${report.citySuggestions.length} distinct cities, suggestions written to ${suggestionsFile} (review, then save as city-map.csv)`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
