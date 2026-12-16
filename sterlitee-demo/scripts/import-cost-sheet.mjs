// Loads villas and rates from the cost-sheet workbook into the inventory and rates documents.
// Dry run only reads Firestore (when credentials exist); a real run writes both documents in one transaction.
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRates, buildVillas, readCostSheet, reconcile } from './cost-sheet-parse.mjs'

const PROJECT_ID = 'regal-park-crm'
const MAX_DOC_BYTES = 900 * 1024
const READ_TIMEOUT_MS = 10000

const USAGE = `Usage: node scripts/import-cost-sheet.mjs <workbook.xlsx> [--dry-run] [--out <file>] [--force-rates] [--accept-conflicts] [--help]
  --dry-run           reconcile only; print stats and conflicts, write a preview JSON (default: <tmpdir>/cost-sheet-preview.json)
  --out               preview path for --dry-run
  --force-rates       replace the rates document even if one exists (default: write rates only when absent)
  --accept-conflicts  write even when the reconcile report has conflicts
Real runs write to project ${PROJECT_ID} using Application Default Credentials.`

function parseArgs(argv) {
  const args = { file: '', dryRun: false, forceRates: false, acceptConflicts: false, out: '', help: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--dry-run') args.dryRun = true
    else if (arg === '--force-rates') args.forceRates = true
    else if (arg === '--accept-conflicts') args.acceptConflicts = true
    else if (arg === '--help' || arg === '-h') args.help = true
    else if (arg === '--out') args.out = argv[++index] ?? ''
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`)
    else args.file = arg
  }
  return args
}

const EMPTY_INVENTORY = { added: [], updated: {}, removed: [] }
const asInventory = doc => ({ ...EMPTY_INVENTORY, ...(doc && typeof doc === 'object' ? doc : {}) })
const bytesOf = value => Buffer.byteLength(JSON.stringify(value), 'utf8')
const hasConflicts = conflicts => Object.values(conflicts).some(list => list.length > 0)

async function openFirestore() {
  const { initializeApp, applicationDefault } = await import('firebase-admin/app')
  const { getFirestore } = await import('firebase-admin/firestore')
  initializeApp({ credential: applicationDefault(), projectId: PROJECT_ID })
  return getFirestore()
}

// Offline (no credentials or network) falls back to an empty inventory so the dry run still reports.
async function readCurrentInventory() {
  try {
    const db = await openFirestore()
    const snapshot = await Promise.race([db.doc('shared_documents/inventory').get(), new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), READ_TIMEOUT_MS))])
    return { doc: asInventory(snapshot.exists ? snapshot.data()?.doc : null), live: true }
  } catch (error) {
    console.warn(`Warning: could not read the live inventory (${error instanceof Error ? error.message : error}); assuming it is empty.`)
    return { doc: EMPTY_INVENTORY, live: false }
  }
}

function buildInventoryDoc(villas, current, now) {
  const result = reconcile(villas, current)
  const doc = { ...result.doc, version: 1, updatedAt: now }
  if (bytesOf(doc) > MAX_DOC_BYTES) throw new Error('Refusing: inventory document exceeds 900 KiB')
  return { ...result, doc }
}

async function writeAll({ villas, rates, forceRates, acceptConflicts }) {
  const db = await openFirestore()
  const inventoryRef = db.doc('shared_documents/inventory')
  const ratesRef = db.doc('shared_documents/rates')
  return db.runTransaction(async transaction => {
    const [inventorySnapshot, ratesSnapshot] = await Promise.all([transaction.get(inventoryRef), transaction.get(ratesRef)])
    const now = Date.now()
    const built = buildInventoryDoc(villas, asInventory(inventorySnapshot.exists ? inventorySnapshot.data()?.doc : null), now)
    if (hasConflicts(built.conflicts) && !acceptConflicts) throw new Error('Refusing: reconcile found conflicts. Review the dry run, then re-run with --accept-conflicts.')
    const updatedAt = new Date(now).toISOString()
    transaction.set(inventoryRef, { doc: built.doc, updatedAt })
    const writeRates = forceRates || !ratesSnapshot.exists
    if (writeRates) transaction.set(ratesRef, { doc: { version: 1, updatedAt: now, rates }, updatedAt })
    return { ...built, wroteRates: writeRates }
  })
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || !args.file) {
    console.log(USAGE)
    return
  }
  const sheets = await readCostSheet(args.file)
  if (!sheets.Rates || !sheets.Inventory) throw new Error('Workbook must have "Inventory" and "Rates" sheets')
  const rates = buildRates(sheets.Rates)
  const villas = buildVillas(sheets.Inventory)

  if (args.dryRun) {
    const { doc: current, live } = await readCurrentInventory()
    const built = buildInventoryDoc(villas, current, Date.now())
    console.log(JSON.stringify({ liveInventory: live, rates: Object.keys(rates).length, ...built.stats, units: built.doc.added.length, conflicts: built.conflicts }, null, 2))
    const out = args.out || join(tmpdir(), 'cost-sheet-preview.json')
    writeFileSync(out, JSON.stringify({ rates, inventory: built.doc, conflicts: built.conflicts }, null, 2))
    console.log(`Dry run: preview written to ${out}`)
    return
  }
  const result = await writeAll({ villas, rates, forceRates: args.forceRates, acceptConflicts: args.acceptConflicts })
  console.log(`Wrote inventory (${result.doc.added.length} units; ${JSON.stringify(result.stats)})${result.wroteRates ? ' and rates' : '; rates left as they were'}`)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
