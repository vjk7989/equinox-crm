// M21: builds the partner registry (crm_partners) from the channel partner list and the commission partner data. Ids are kept,
// so commissions still match; every migrated partner is active. Partner names typed on leads that match nothing get a list
// entry and a record; lead text is never rewritten. Never overwrites a record. Prints counts, no personal data.
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs). --names also prints the new names, to the console only.
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { createClient, runMigration, setWrite } from './lib.mjs'

export const ID = 'm21-partners'
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/
const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
const clean = value => (typeof value === 'string' ? value.trim() : '')
const taxId = (value, pattern) => (pattern.test(clean(value).toUpperCase()) ? clean(value).toUpperCase() : '')
const LIST_LIMIT = 500
// Same rule as nameKey in functions/src/partners/verifiedLib.ts.
const nameKey = value => clean(value).replace(/\s+/g, ' ').toLowerCase()
const listId = key => `c-${BigInt(`0x${createHash('sha1').update(key).digest('hex').slice(0, 16)}`).toString(36)}`
const usable = id => id !== '' && id !== '.' && id !== '..' && !id.includes('/') && !/^__.*__$/.test(id)

// Lead partner text that matches no list entry, record, profile or commission: one new entry per name, under its commonest spelling.
function fromLeadNames(leads, known, report) {
  const found = new Map()
  const spellings = new Set()
  for (const { data } of leads) {
    const text = clean(data.partner)
    if (!text) continue
    report.leadsWithPartner += 1
    spellings.add(text)
    const key = nameKey(text)
    const seen = found.get(key) ?? { leads: 0, forms: new Map() }
    const form = text.replace(/\s+/g, ' ').slice(0, 60)
    seen.forms.set(form, (seen.forms.get(form) ?? 0) + 1)
    found.set(key, { ...seen, leads: seen.leads + 1 })
  }
  report.distinctLeadNames = found.size
  report.spellingVariants = spellings.size - found.size
  const added = []
  for (const [key, { leads: count, forms }] of found) {
    if (known.ids.has(key)) continue
    report.leadsWithTextNotId += count
    if (known.names.has(key)) { report.leadNamesAlreadyKnown += 1; continue }
    if (known.listSize + added.length >= LIST_LIMIT) { report.overListLimit += 1; continue }
    added.push({ id: listId(key), label: [...forms].sort((a, b) => b[1] - a[1])[0][0], leads: count })
  }
  report.newFromLeads = added.length
  return added
}

/** Pure. leads: crm_leads partner fields; list: crm_settings channelPartners items; profiles: crm_commission_partners; entries: crm_commissions; existing: crm_partners ids. */
export function buildPlan({ leads = [], list = [], profiles = [], entries = [], existing = [], now = new Date() }) {
  const items = new Map(list.filter(item => clean(item?.id)).map(item => [item.id, item]))
  const tax = new Map(profiles.map(row => [row.id, row.data]))
  const names = new Map()
  for (const { data } of entries) {
    const id = clean(data.partnerId)
    if (id && !names.get(id)) names.set(id, clean(data.partnerName))
  }
  const have = new Set(existing.map(row => row.id))
  const labels = new Set([...items.values()].map(item => clean(item.label).toLowerCase()))
  const report = { fromList: items.size, fromProfiles: tax.size, fromCommissions: names.size, created: 0, alreadyRegistered: 0, notOnList: 0, matchesListNameOnly: 0, withPan: 0, sharedPan: 0, unusableId: 0, leadsWithPartner: 0, distinctLeadNames: 0, spellingVariants: 0, leadNamesAlreadyKnown: 0, leadsWithTextNotId: 0, newFromLeads: 0, overListLimit: 0 }
  const pans = new Map()
  const writes = []
  const known = {
    ids: new Set([...items.keys(), ...have].map(nameKey)),
    names: new Set([...[...items.values()].map(item => item.label), ...existing.map(row => row.data?.name), ...tax.keys(), ...profiles.map(row => row.data.name), ...names.keys(), ...names.values()].map(nameKey)),
    listSize: list.length,
  }
  const added = fromLeadNames(leads, known, report)
  for (const entry of added) items.set(entry.id, { id: entry.id, label: entry.label, active: true })
  for (const id of new Set([...items.keys(), ...tax.keys(), ...names.keys()])) {
    if (!usable(id)) { report.unusableId += 1; continue }
    if (have.has(id)) { report.alreadyRegistered += 1; continue }
    const item = items.get(id)
    const profile = tax.get(id) ?? {}
    const pan = taxId(profile.pan, PAN)
    if (!item) {
      report.notOnList += 1
      if (labels.has(id.toLowerCase())) report.matchesListNameOnly += 1
    }
    if (pan) {
      report.withPan += 1
      if (pans.has(pan)) report.sharedPan += 1
      pans.set(pan, [...(pans.get(pan) ?? []), id])
    }
    report.created += 1
    writes.push({
      ...setWrite(`crm_partners/${id}`, {
        kind: 'cp', name: clean(item?.label) || clean(profile.name) || names.get(id) || id, status: 'active', archived: item?.active === false,
        pan, gstin: taxId(profile.gstin, GSTIN), state: clean(profile.state), reraNo: '', reraExpiry: '', vendorId: '',
        listItemId: item ? id : '', kyc: [], agreements: [], version: 1, createdBy: `migration:${ID}`, created: now,
      }),
      currentDocument: { exists: false },
    })
  }
  // Partners sharing a PAN cannot be saved until staff fix one. An id taken from a commission's partner text is a name, so only list ids are given.
  const sharedPanIds = [...pans.values()].filter(ids => ids.length > 1).flat().filter(id => items.has(id))
  if (added.length) {
    const channelPartners = [...list, ...added.map(({ id, label }) => ({ id, label, active: true }))]
    writes.push({
      ...setWrite('shared_documents/crm_settings', { doc: { lists: { channelPartners } }, updatedAt: now.getTime() }),
      updateMask: { fieldPaths: ['doc.lists.channelPartners', 'updatedAt'] },
    })
  }
  return { report, writes, sharedPanIds, newNames: added.map(({ label, leads: count }) => ({ label, leads: count })) }
}

async function main(all) {
  const showNames = all.includes('--names')
  const argv = all.filter(arg => arg !== '--names')
  let shared = []
  let newNames = []
  const result = await runMigration(ID, argv, async client => {
    const settings = await client.get('shared_documents/crm_settings')
    const plan = buildPlan({
      leads: await client.list('crm_leads', ['partner']),
      list: settings?.doc?.lists?.channelPartners ?? [],
      profiles: await client.list('crm_commission_partners', ['name', 'pan', 'gstin', 'state']),
      entries: await client.list('crm_commissions', ['partnerId', 'partnerName']),
      existing: await client.list('crm_partners', ['name']),
    })
    shared = plan.sharedPanIds
    newNames = plan.newNames
    return plan
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  const { mode, writeCount, id, ...counts } = report
  console.log(JSON.stringify(counts))
  // Printed only: the report file holds counts and no ids.
  if (shared.length) console.log(`partners sharing a PAN, fix before editing: ${shared.join(', ')}`)
  if (showNames) for (const item of newNames) console.log(`new partner from leads: ${item.label} (${item.leads} leads)`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
