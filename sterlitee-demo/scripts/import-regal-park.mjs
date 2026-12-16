// Imports the Regal Park workbook into Firestore. Dry run is the default safety net: it never touches the network.
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { buildDocuments, cellToPlain } from './regal-park-parse.mjs'

const PROJECT_ID = 'regal-park-crm'
const MAX_LEADS = 2000
const MAX_DOC_BYTES = 900 * 1024
const BATCH = 500

const USAGE = `Usage: node scripts/import-regal-park.mjs <workbook.xlsx> [--dry-run] [--out <file>] [--force] [--help]
  --dry-run  parse only; print counts and write a preview JSON (default: <tmpdir>/regal-park-preview.json)
  --out      preview path for --dry-run
  --force    overwrite leads that were already added in Firestore
Real runs write to project ${PROJECT_ID} using Application Default Credentials.`

function parseArgs(argv) {
  const args = { file: '', dryRun: false, force: false, out: '', help: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--dry-run') args.dryRun = true
    else if (arg === '--force') args.force = true
    else if (arg === '--help' || arg === '-h') args.help = true
    else if (arg === '--out') args.out = argv[++index] ?? ''
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`)
    else args.file = arg
  }
  return args
}

async function readWorkbook(file) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(file)
  const sheets = {}
  for (const sheet of workbook.worksheets) {
    const matrix = []
    for (let r = 1; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r)
      matrix.push(Array.from({ length: sheet.columnCount }, (_, c) => cellToPlain(row.getCell(c + 1).value)))
    }
    sheets[sheet.name] = matrix
  }
  return sheets
}

const bytesOf = value => Buffer.byteLength(JSON.stringify(value), 'utf8')

function checkLimits({ documents }) {
  if (documents.leads.added.length > MAX_LEADS) throw new Error(`Refusing: ${documents.leads.added.length} leads exceeds ${MAX_LEADS}`)
  for (const [id, doc] of Object.entries(documents)) {
    if (bytesOf(doc) > MAX_DOC_BYTES) throw new Error(`Refusing: document "${id}" exceeds 900 KiB`)
  }
}

async function writeAll(result, force) {
  const { initializeApp, applicationDefault } = await import('firebase-admin/app')
  const { getFirestore } = await import('firebase-admin/firestore')
  initializeApp({ credential: applicationDefault(), projectId: PROJECT_ID })
  const db = getFirestore()

  const existing = await db.doc('shared_documents/leads').get()
  const already = existing.exists ? (existing.data()?.doc?.added?.length ?? 0) : 0
  if (already > 0 && !force) throw new Error(`Refusing: Firestore already has ${already} added leads. Re-run with --force to replace them.`)

  const now = new Date().toISOString()
  for (const [id, doc] of Object.entries(result.documents)) await db.doc(`shared_documents/${id}`).set({ doc, updatedAt: now })
  for (const entry of result.allowlist) await db.doc(`allowlist/${entry.email}`).set({ role: entry.role })

  // Re-imports replace the previous imported timeline rather than duplicating it.
  const previous = await db.collection('lead_activities').where('meta.import', '==', true).get()
  for (let index = 0; index < previous.docs.length; index += BATCH) {
    const batch = db.batch()
    previous.docs.slice(index, index + BATCH).forEach(item => batch.delete(item.ref))
    await batch.commit()
  }
  for (let index = 0; index < result.activities.length; index += BATCH) {
    const batch = db.batch()
    result.activities.slice(index, index + BATCH).forEach(item => batch.set(db.collection('lead_activities').doc(), item))
    await batch.commit()
  }
  console.log(`Wrote ${Object.keys(result.documents).length} documents, ${result.allowlist.length} allowlist entries, ${result.activities.length} activities (deleted ${previous.size} previous).`)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || !args.file) {
    console.log(USAGE)
    return
  }
  const result = buildDocuments(await readWorkbook(args.file))
  checkLimits(result)
  console.log(JSON.stringify(result.stats, null, 2))
  if (args.dryRun) {
    const out = args.out || join(tmpdir(), 'regal-park-preview.json')
    writeFileSync(out, JSON.stringify(result, null, 2))
    console.log(`Dry run: preview written to ${out}`)
    return
  }
  await writeAll(result, args.force)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
